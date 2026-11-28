const express = require("express");
const { z } = require("zod");
const prisma = require("../lib/prisma");
const { requireAuth, requirePermission, requireFeature } = require("../middleware/auth");
const { logActivity } = require("../lib/activityLog");
const { getTenantSettings } = require("../lib/settings");
const { isDay, toDate, fromDate, todayIn } = require("../lib/days");
const { estimateLeg, haversineMeters, geocode, travelMatrix, travelTime, bestOrder, schedule, providerName } = require("../lib/routing");
const { smsConfigured, sendSms, toE164 } = require("../lib/sms");
const { sendMail, configuredProvider } = require("../lib/mailer");

// Delivery routes: for a day, each driver's ordered list of stops, the fastest order of those
// stops, arrival times, and letting customers know when the driver is on the way.
const router = express.Router();
router.use(requireAuth, requireFeature("deliveries"));

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:00");
const DONE = ["DELIVERED", "CANCELLED"];

const STOP_INCLUDE = {
  order: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      total: true,
      deliveryTime: true,
      deliveryNotes: true,
      notes: true,
      customer: { select: { id: true, name: true, phone: true, email: true, address: true, lat: true, lng: true, geocodedAddress: true } },
      items: { select: { quantity: true, product: { select: { name: true, unit: true } } } },
    },
  },
};
const ROUTE_INCLUDE = {
  driver: { select: { id: true, name: true } },
  stops: { orderBy: { position: "asc" }, include: STOP_INCLUDE },
};

const canPlan = (req) => req.permissions.has("deliveries.assign");

async function loadRoute(id) {
  return prisma.deliveryRoute.findUnique({ where: { id }, include: ROUTE_INCLUDE });
}

// Drivers only see and work their own routes
function mayWork(req, route) {
  return canPlan(req) || (Boolean(route.driverId) && route.driverId === req.user.id);
}

const minutesOf = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
// "14:05" -> "2:05 PM", for messages
const ampm = (hhmm) => {
  const m = minutesOf(hhmm);
  if (m == null) return hhmm;
  const h = Math.floor(m / 60) % 24;
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const clock = (mins) => `${String(Math.floor(mins / 60) % 24).padStart(2, "0")}:${String(Math.round(mins % 60)).padStart(2, "0")}`;

// What the screen gets: the stops with their address and arrival clock time, plus warnings
function present(route) {
  const start = minutesOf(route.startTime) ?? 480;
  const stops = route.stops.map((s) => {
    const customer = s.order?.customer;
    const arrival = s.arrivalOffset != null ? clock(start + s.arrivalOffset / 60) : null;
    const asked = minutesOf(s.order?.deliveryTime);
    const late = asked != null && s.arrivalOffset != null && start + s.arrivalOffset / 60 > asked + 15;
    return {
      ...s,
      address: customer ? customer.address : s.address,
      phone: customer?.phone || null,
      email: customer?.email || null,
      located: customer ? customer.lat != null && customer.geocodedAddress === customer.address : s.lat != null,
      point: customer ? (customer.lat != null && customer.geocodedAddress === customer.address ? { lat: customer.lat, lng: customer.lng } : null) : s.lat != null ? { lat: s.lat, lng: s.lng } : null,
      arrival,
      late,
    };
  });
  const finish = route.totalSeconds != null ? clock(start + route.totalSeconds / 60) : null;
  return {
    ...route,
    date: fromDate(route.date),
    finish,
    stops,
    done: stops.filter((s) => s.completedAt).length,
    warnings: [
      ...stops.filter((s) => !s.located && s.address && route.optimizedAt).map((s) => `Couldn't find "${s.address}" (${s.label}) on the map, so it is placed last. Check the address.`),
      ...stops.filter((s) => !s.address).map((s) => `${s.label} has no address.`),
      ...stops.filter((s) => s.late).map((s) => `${s.label} asked for ${ampm(s.order.deliveryTime)} but the driver arrives about ${ampm(s.arrival)}.`),
    ],
  };
}

// Map position of every place on the route, looked up once and remembered
async function locate(route) {
  let { startLat, startLng } = route;
  if (route.startAddress && (startLat == null || startLng == null)) {
    const found = await geocode(route.startAddress);
    if (found) {
      ({ lat: startLat, lng: startLng } = found);
      await prisma.deliveryRoute.update({ where: { id: route.id }, data: { startLat, startLng } });
    }
  }
  const points = [];
  for (const s of route.stops) {
    const c = s.order?.customer;
    if (c) {
      if (c.address && (c.lat == null || c.geocodedAddress !== c.address)) {
        const found = await geocode(c.address);
        await prisma.customer.update({ where: { id: c.id }, data: found ? { lat: found.lat, lng: found.lng, geocodedAddress: c.address } : { lat: null, lng: null, geocodedAddress: null } });
        if (found) Object.assign(c, { lat: found.lat, lng: found.lng, geocodedAddress: c.address });
      }
      points.push(c.lat != null && c.geocodedAddress === c.address ? { lat: c.lat, lng: c.lng } : null);
    } else {
      if (s.address && s.lat == null) {
        const found = await geocode(s.address);
        if (found) {
          await prisma.routeStop.update({ where: { id: s.id }, data: { lat: found.lat, lng: found.lng } });
          Object.assign(s, found);
        }
      }
      points.push(s.lat != null ? { lat: s.lat, lng: s.lng } : null);
    }
  }
  return { start: startLat != null ? { lat: startLat, lng: startLng } : null, points };
}

// Works out drive times; with reorder, also the fastest order. Stops that can't be found go last.
async function plan(routeId, { reorder }) {
  const route = await loadRoute(routeId);
  const { start, points } = await locate(route);
  const located = route.stops.map((s, i) => ({ s, p: points[i] })).filter((x) => x.p);
  const missing = route.stops.filter((_, i) => !points[i]);

  let ordered = located;
  let legs = [];
  let totalSeconds = null;
  let totalMeters = null;
  let provider = providerName();
  if (located.length) {
    // without a starting point the route simply begins at its first stop
    const origin = start || located[0].p;
    const matrix = await travelMatrix([origin, ...located.map((x) => x.p)]);
    provider = matrix.provider;
    if (!start) for (let j = 0; j < matrix.seconds.length; j++) matrix.seconds[0][j] = matrix.meters[0][j] = 0;
    const back = route.returnToStart && Boolean(start);
    const order = reorder ? bestOrder(matrix.seconds, back) : located.map((_, i) => i + 1);
    const service = [0, ...located.map((x) => x.s.serviceMinutes * 60)];
    const result = schedule(order, matrix, service, back);
    ordered = order.map((j) => located[j - 1]);
    legs = result.legs;
    totalSeconds = result.totalSeconds;
    totalMeters = result.totalMeters;
  }

  await prisma.$transaction([
    ...ordered.map((x, i) =>
      prisma.routeStop.update({ where: { id: x.s.id }, data: { position: i, legSeconds: legs[i].legSeconds, legMeters: legs[i].legMeters, arrivalOffset: legs[i].arrivalOffset } })
    ),
    ...missing.map((s, i) => prisma.routeStop.update({ where: { id: s.id }, data: { position: ordered.length + i, legSeconds: null, legMeters: null, arrivalOffset: null } })),
    prisma.deliveryRoute.update({ where: { id: routeId }, data: { totalSeconds, totalMeters, provider, ...(reorder ? { optimizedAt: new Date() } : {}) } }),
  ]);
  return loadRoute(routeId);
}

async function nextPosition(routeId) {
  const last = await prisma.routeStop.aggregate({ where: { routeId }, _max: { position: true } });
  return (last._max.position ?? -1) + 1;
}

async function addOrders(route, orderIds) {
  const orders = await prisma.order.findMany({ where: { id: { in: orderIds } }, include: { customer: true, routeStop: true } });
  if (orders.length !== orderIds.length) return "One of the orders wasn't found";
  const busy = orders.find((o) => o.routeStop && o.routeStop.routeId !== route.id);
  if (busy) return `${busy.orderNumber} is already on another route`;
  const cancelled = orders.find((o) => o.status === "CANCELLED");
  if (cancelled) return `${cancelled.orderNumber} is cancelled`;
  let position = await nextPosition(route.id);
  for (const o of orders.filter((o) => !o.routeStop)) {
    await prisma.routeStop.create({ data: { routeId: route.id, orderId: o.id, position: position++, label: o.customer.name } });
  }
  // the route's driver takes these orders
  if (route.driverId) await prisma.order.updateMany({ where: { id: { in: orderIds } }, data: { assignedDriverId: route.driverId } });
  // a route is for one day: orders without a day (or another day) are moved to it
  await prisma.order.updateMany({ where: { id: { in: orderIds } }, data: { deliveryDate: route.date } });
  return null;
}

async function validDriver(id) {
  if (!id) return true;
  const d = await prisma.user.findUnique({ where: { id } });
  return Boolean(d && d.role === "DRIVER" && d.active);
}

// ---------------------------------------------------------------- reading
router.get("/", requirePermission("deliveries.view"), async (req, res) => {
  const { date } = req.query;
  if (!isDay(date)) return res.status(400).json({ error: "Pick a valid date" });
  const isDriver = req.user.role === "DRIVER";
  const routes = await prisma.deliveryRoute.findMany({
    where: { date: toDate(date), ...(isDriver ? { driverId: req.user.id } : {}) },
    include: ROUTE_INCLUDE,
    orderBy: { createdAt: "asc" },
  });
  const settings = await getTenantSettings();
  let unrouted = [];
  if (canPlan(req)) {
    unrouted = await prisma.order.findMany({
      where: { deliveryDate: toDate(date), status: { notIn: DONE }, routeStop: null },
      select: { id: true, orderNumber: true, status: true, total: true, deliveryTime: true, assignedDriverId: true, customer: { select: { id: true, name: true, address: true } } },
      orderBy: [{ deliveryTime: "asc" }, { createdAt: "asc" }],
    });
  }
  res.json({
    date,
    routes: routes.map(present),
    unrouted,
    defaultStart: settings.address || null,
    provider: providerName(),
    notify: { sms: smsConfigured(), email: configuredProvider() !== "log" },
    companyName: settings.companyName,
    isDriver,
  });
});

// ---------------------------------------------------------------- planning
const routeSchema = z.object({
  date: z.string().refine(isDay, "Pick a valid date"),
  name: z.string().trim().max(60).optional().nullable().transform((v) => v || null),
  driverId: z.string().optional().nullable().transform((v) => v || null),
  startAddress: z.string().trim().max(300).optional().nullable().transform((v) => v || null),
  startTime: timeSchema.default("08:00"),
  returnToStart: z.boolean().default(true),
  orderIds: z.array(z.string()).max(100).default([]),
});

router.post("/", requirePermission("deliveries.assign"), async (req, res) => {
  const parsed = routeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { orderIds, date, ...data } = parsed.data;
  if (!(await validDriver(data.driverId))) return res.status(400).json({ error: "That person is not an active driver" });
  const settings = await getTenantSettings();
  const route = await prisma.deliveryRoute.create({ data: { ...data, date: toDate(date), startAddress: data.startAddress ?? settings.address ?? null } });
  if (orderIds.length) {
    const problem = await addOrders(route, orderIds);
    if (problem) {
      await prisma.deliveryRoute.delete({ where: { id: route.id } });
      return res.status(400).json({ error: problem });
    }
  }
  await logActivity({ userId: req.user.id, action: "CREATE", entityType: "DeliveryRoute", entityId: route.id, details: { date, driverId: data.driverId, stops: orderIds.length } });
  res.status(201).json(present(await loadRoute(route.id)));
});

router.patch("/:id", requirePermission("deliveries.assign"), async (req, res) => {
  const parsed = routeSchema.omit({ date: true, orderIds: true }).partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const route = await prisma.deliveryRoute.findUnique({ where: { id: req.params.id } });
  if (!route) return res.status(404).json({ error: "Route not found" });
  const data = Object.fromEntries(Object.entries(parsed.data).filter(([k]) => k in req.body));
  if ("driverId" in data && !(await validDriver(data.driverId))) return res.status(400).json({ error: "That person is not an active driver" });
  if ("startAddress" in data && data.startAddress !== route.startAddress) Object.assign(data, { startLat: null, startLng: null });
  await prisma.deliveryRoute.update({ where: { id: route.id }, data });
  if ("driverId" in data) {
    const stops = await prisma.routeStop.findMany({ where: { routeId: route.id, orderId: { not: null } }, select: { orderId: true } });
    await prisma.order.updateMany({ where: { id: { in: stops.map((s) => s.orderId) }, status: { notIn: DONE } }, data: { assignedDriverId: data.driverId } });
  }
  // times depend on the start: work them out again if the route had been planned
  const after = route.optimizedAt && ("startAddress" in data || "returnToStart" in data) ? await plan(route.id, { reorder: false }) : await loadRoute(route.id);
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "DeliveryRoute", entityId: route.id, details: data });
  res.json(present(after));
});

router.delete("/:id", requirePermission("deliveries.assign"), async (req, res) => {
  const route = await prisma.deliveryRoute.findUnique({ where: { id: req.params.id } });
  if (!route) return res.status(404).json({ error: "Route not found" });
  await prisma.deliveryRoute.delete({ where: { id: route.id } }); // its stops go with it; the orders stay
  await logActivity({ userId: req.user.id, action: "DELETE", entityType: "DeliveryRoute", entityId: route.id, details: { date: fromDate(route.date) } });
  res.json({ deleted: true });
});

const stopSchema = z.union([
  z.object({ orderIds: z.array(z.string()).min(1).max(100) }),
  z.object({
    label: z.string().trim().min(1, "Name the place").max(80),
    address: z.string().trim().min(3, "Enter the address").max(300),
    serviceMinutes: z.coerce.number().int().min(0).max(240).default(10),
    note: z.string().trim().max(300).optional().nullable().transform((v) => v || null),
  }),
]);

// Add orders, or any other place (a pickup, the bank ...)
router.post("/:id/stops", requirePermission("deliveries.assign"), async (req, res) => {
  const parsed = stopSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const route = await prisma.deliveryRoute.findUnique({ where: { id: req.params.id } });
  if (!route) return res.status(404).json({ error: "Route not found" });
  if ("orderIds" in parsed.data) {
    const problem = await addOrders(route, parsed.data.orderIds);
    if (problem) return res.status(400).json({ error: problem });
  } else {
    await prisma.routeStop.create({ data: { routeId: route.id, position: await nextPosition(route.id), ...parsed.data } });
  }
  res.status(201).json(present(await loadRoute(route.id)));
});

router.patch("/:id/stops/:stopId", requirePermission("deliveries.assign"), async (req, res) => {
  const parsed = z.object({ serviceMinutes: z.coerce.number().int().min(0).max(240).optional(), note: z.string().trim().max(300).optional().nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const stop = await prisma.routeStop.findFirst({ where: { id: req.params.stopId, routeId: req.params.id } });
  if (!stop) return res.status(404).json({ error: "Stop not found" });
  await prisma.routeStop.update({ where: { id: stop.id }, data: parsed.data });
  res.json(present(await loadRoute(req.params.id)));
});

router.delete("/:id/stops/:stopId", requirePermission("deliveries.assign"), async (req, res) => {
  const stop = await prisma.routeStop.findFirst({ where: { id: req.params.stopId, routeId: req.params.id } });
  if (!stop) return res.status(404).json({ error: "Stop not found" });
  await prisma.routeStop.delete({ where: { id: stop.id } });
  const rest = await prisma.routeStop.findMany({ where: { routeId: req.params.id }, orderBy: { position: "asc" } });
  await prisma.$transaction(rest.map((s, i) => prisma.routeStop.update({ where: { id: s.id }, data: { position: i } })));
  const route = await prisma.deliveryRoute.findUnique({ where: { id: req.params.id } });
  res.json(present(route.optimizedAt ? await plan(route.id, { reorder: false }) : await loadRoute(route.id)));
});

// Put the stops in the order given (by hand), then work the times out again
router.put("/:id/order", requirePermission("deliveries.assign"), async (req, res) => {
  const parsed = z.object({ stopIds: z.array(z.string()).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const stops = await prisma.routeStop.findMany({ where: { routeId: req.params.id } });
  if (!stops.length && !(await prisma.deliveryRoute.findUnique({ where: { id: req.params.id } }))) return res.status(404).json({ error: "Route not found" });
  const ids = parsed.data.stopIds;
  if (ids.length !== stops.length || !stops.every((s) => ids.includes(s.id))) return res.status(400).json({ error: "Send every stop of the route once" });
  await prisma.$transaction(ids.map((id, i) => prisma.routeStop.update({ where: { id }, data: { position: i } })));
  res.json(present(await plan(req.params.id, { reorder: false })));
});

// The fastest order of the stops, with arrival times
router.post("/:id/optimize", requirePermission("deliveries.assign"), async (req, res) => {
  const route = await prisma.deliveryRoute.findUnique({ where: { id: req.params.id } });
  if (!route) return res.status(404).json({ error: "Route not found" });
  const done = await plan(route.id, { reorder: true });
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "DeliveryRoute", entityId: route.id, details: { optimized: true, totalMinutes: done.totalSeconds != null ? Math.round(done.totalSeconds / 60) : null } });
  res.json(present(done));
});

// ---------------------------------------------------------------- on the road (driver)
async function stopForWork(req, res) {
  const stop = await prisma.routeStop.findUnique({ where: { id: req.params.stopId }, include: { ...STOP_INCLUDE, route: { include: { driver: { select: { id: true, name: true } } } } } });
  if (!stop) {
    res.status(404).json({ error: "Stop not found" });
    return null;
  }
  if (!mayWork(req, stop.route)) {
    res.status(403).json({ error: "This isn't your route" });
    return null;
  }
  return stop;
}

// Starting the route puts its orders "out for delivery"
router.post("/:id/start", requirePermission("deliveries.view"), async (req, res) => {
  const route = await loadRoute(req.params.id);
  if (!route) return res.status(404).json({ error: "Route not found" });
  if (!mayWork(req, route)) return res.status(403).json({ error: "This isn't your route" });
  const orderIds = route.stops.filter((s) => s.order && !DONE.includes(s.order.status)).map((s) => s.orderId);
  if (orderIds.length && !req.permissions.has("orders.status")) return res.status(403).json({ error: "You can't change order status" });
  await prisma.$transaction([
    prisma.order.updateMany({ where: { id: { in: orderIds } }, data: { status: "OUT_FOR_DELIVERY" } }),
    prisma.deliveryRoute.update({ where: { id: route.id }, data: { status: "STARTED", startedAt: new Date() } }),
  ]);
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "DeliveryRoute", entityId: route.id, details: { started: true, orders: orderIds.length } });
  res.json(present(await loadRoute(route.id)));
});

// How many minutes from where the driver is now (their phone's position) to this stop
router.post("/stops/:stopId/eta", requirePermission("deliveries.view"), async (req, res) => {
  const parsed = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Your position wasn't available" });
  const stop = await stopForWork(req, res);
  if (!stop) return;
  const { points } = await locate({ ...stop.route, startAddress: null, stops: [stop] });
  if (!points[0]) return res.status(400).json({ error: "This stop's address couldn't be found on the map" });
  const t = await travelTime(parsed.data, points[0]);
  res.json({ minutes: Math.max(1, Math.ceil(t.seconds / 60)), meters: t.meters, provider: t.provider });
});

const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "";

function defaultMessage({ customer, driver, company, orderNumber, minutes }) {
  return `Hi ${customer}, ${driver ? `${firstName(driver)} from ` : ""}${company} here. Your delivery${orderNumber ? ` (${orderNumber})` : ""} is on its way and should arrive in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

// Tell the customer the driver is on the way.
//   channel "sms"    - sent by the server through Twilio
//   channel "email"  - sent by the server by email
//   channel "manual" - the driver sent it from their own phone (the app opened their messaging app);
//                      the server only records it
router.post("/stops/:stopId/notify", requirePermission("deliveries.view"), async (req, res) => {
  const parsed = z
    .object({ minutes: z.coerce.number().int().min(1).max(600), channel: z.enum(["sms", "email", "manual"]), message: z.string().trim().max(600).optional() })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const stop = await stopForWork(req, res);
  if (!stop) return;
  const { minutes, channel } = parsed.data;
  const customer = stop.order?.customer;
  const settings = await getTenantSettings();
  const message = parsed.data.message || defaultMessage({ customer: customer?.name || stop.label, driver: stop.route.driver?.name || req.user.name, company: settings.companyName, orderNumber: stop.order?.orderNumber, minutes });

  try {
    if (channel === "sms") {
      if (!smsConfigured()) return res.status(400).json({ error: "Automatic text messages aren't set up. Send it from your phone instead." });
      const to = toE164(customer?.phone);
      if (!to) return res.status(400).json({ error: "This customer has no valid phone number" });
      await sendSms(to, message);
    } else if (channel === "email") {
      if (!customer?.email) return res.status(400).json({ error: "This customer has no email address" });
      if (configuredProvider() === "log") return res.status(400).json({ error: "Email isn't set up on the server" });
      await sendMail({ to: customer.email, subject: `Your ${settings.companyName} delivery is on its way`, text: message, html: `<p style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5">${message.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c])}</p>` });
    }
  } catch (err) {
    console.error("Customer notification failed:", err.message);
    return res.status(502).json({ error: "The message couldn't be sent. Try again, or send it from your phone." });
  }

  const updates = [prisma.routeStop.update({ where: { id: stop.id }, data: { notifiedAt: new Date(), notifiedEta: minutes, notifyChannel: channel } })];
  if (stop.order && ["PENDING", "PREPARING"].includes(stop.order.status) && req.permissions.has("orders.status")) {
    updates.push(prisma.order.update({ where: { id: stop.order.id }, data: { status: "OUT_FOR_DELIVERY" } }));
  }
  await prisma.$transaction(updates);
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "Order", entityId: stop.order?.id || null, details: { notifiedCustomer: true, minutes, channel, stop: stop.label } });
  res.json({ sent: channel !== "manual", channel, message });
});

// Arrived and done: the order is delivered
router.post("/stops/:stopId/complete", requirePermission("deliveries.view"), async (req, res) => {
  const parsed = z.object({ deliveryNotes: z.string().trim().max(500).optional().nullable() }).safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const stop = await stopForWork(req, res);
  if (!stop) return;
  if (stop.order && !req.permissions.has("orders.status")) return res.status(403).json({ error: "You can't change order status" });
  const updates = [prisma.routeStop.update({ where: { id: stop.id }, data: { completedAt: new Date() } })];
  if (stop.order && stop.order.status !== "CANCELLED") {
    updates.push(
      prisma.order.update({
        where: { id: stop.order.id },
        data: { status: "DELIVERED", ...(parsed.data.deliveryNotes !== undefined ? { deliveryNotes: parsed.data.deliveryNotes || null } : {}) },
      })
    );
  }
  await prisma.$transaction(updates);
  const left = await prisma.routeStop.count({ where: { routeId: stop.routeId, completedAt: null } });
  if (left === 0) await prisma.deliveryRoute.update({ where: { id: stop.routeId }, data: { status: "DONE" } });
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "Order", entityId: stop.order?.id || null, details: { delivered: true, stop: stop.label } });
  res.json(present(await loadRoute(stop.routeId)));
});

// Undo "done" on a stop (tapped by mistake)
router.post("/stops/:stopId/reopen", requirePermission("deliveries.view"), async (req, res) => {
  const stop = await stopForWork(req, res);
  if (!stop) return;
  const updates = [prisma.routeStop.update({ where: { id: stop.id }, data: { completedAt: null } }), prisma.deliveryRoute.update({ where: { id: stop.routeId }, data: { status: stop.route.startedAt ? "STARTED" : "PLANNED" } })];
  if (stop.order?.status === "DELIVERED" && req.permissions.has("orders.status")) updates.push(prisma.order.update({ where: { id: stop.order.id }, data: { status: "OUT_FOR_DELIVERY" } }));
  await prisma.$transaction(updates);
  res.json(present(await loadRoute(stop.routeId)));
});

// ---------------------------------------------------------------- live tracking
const STALE_MS = 10 * 60_000; // a position older than this isn't used for live times
const AT_STOP_METERS = 150;

// minutes since midnight now, in the company's time zone
function nowMinutes(timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
    return Number(parts.find((p) => p.type === "hour").value) * 60 + Number(parts.find((p) => p.type === "minute").value);
  } catch {
    const d = new Date();
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }
}

// Where the driver is, the next stop, when they'll get there and how far ahead or behind the plan they are
function live(route, timeZone, isToday) {
  const shown = present(route);
  const start = minutesOf(route.startTime) ?? 480;
  const fresh = route.lastSeenAt && Date.now() - new Date(route.lastSeenAt).getTime() < STALE_MS;
  const position = route.lastLat != null ? { lat: route.lastLat, lng: route.lastLng, accuracy: route.lastAccuracy, speed: route.lastSpeed, at: route.lastSeenAt, fresh: Boolean(fresh) } : null;
  const next = shown.stops.find((st) => !st.completedAt) || null;
  let eta = null;
  let delay = null;
  let finishEstimate = shown.finish;
  if (route.status === "STARTED" && next && isToday) {
    const now = nowMinutes(timeZone);
    let expected = null;
    if (fresh && next.point) {
      const meters = haversineMeters(position, next.point);
      expected = meters <= AT_STOP_METERS ? now : now + estimateLeg(position, next.point).seconds / 60;
    }
    if (expected != null) {
      eta = clock(expected);
      if (next.arrivalOffset != null) {
        // the nearest way round the clock, so a route running past midnight is not a day early or late
        const raw = expected - (start + next.arrivalOffset / 60);
        delay = Math.round((((raw % 1440) + 2160) % 1440) - 720);
        if (route.totalSeconds != null) finishEstimate = clock(start + route.totalSeconds / 60 + Math.max(delay, -30));
      }
    }
  }
  const finishedAt = route.status === "DONE" ? shown.stops.reduce((latest, st) => (st.completedAt && (!latest || st.completedAt > latest) ? st.completedAt : latest), null) : null;
  return {
    ...shown,
    start: route.startLat != null ? { lat: route.startLat, lng: route.startLng } : null,
    position,
    trail: (route.pings || []).map((p) => [p.lat, p.lng]),
    live: { nextStopId: next?.id || null, eta, delay, finishEstimate, finishedAt },
  };
}

// The admin's live view of a day: every route, where its driver is and how it is going
router.get("/tracking", requirePermission("deliveries.track"), async (req, res) => {
  const { date } = req.query;
  if (!isDay(date)) return res.status(400).json({ error: "Pick a valid date" });
  const settings = await getTenantSettings();
  const routes = await prisma.deliveryRoute.findMany({
    where: { date: toDate(date) },
    include: { ...ROUTE_INCLUDE, pings: { orderBy: { at: "asc" }, select: { lat: true, lng: true }, take: 2000 } },
    orderBy: { createdAt: "asc" },
  });
  const isToday = date === todayIn(settings.timezone);
  res.json({ date, isToday, now: new Date().toISOString(), routes: routes.map((r) => live(r, settings.timezone, isToday)) });
});

// The driver's phone reports where it is while the route is under way
router.post("/:id/location", requirePermission("deliveries.view"), async (req, res) => {
  const parsed = z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracy: z.number().min(0).max(100000).optional().nullable(),
      speed: z.number().min(0).max(100).optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "That position isn't valid" });
  const route = await prisma.deliveryRoute.findUnique({ where: { id: req.params.id } });
  if (!route) return res.status(404).json({ error: "Route not found" });
  if (route.driverId !== req.user.id) return res.status(403).json({ error: "This isn't your route" });
  // only while the route is under way: nothing is tracked before it starts or after it ends
  if (route.status !== "STARTED") return res.status(409).json({ error: "The route isn't under way", tracking: false });

  const { lat, lng, accuracy = null, speed = null } = parsed.data;
  const now = new Date();
  const writes = [prisma.deliveryRoute.update({ where: { id: route.id }, data: { lastLat: lat, lastLng: lng, lastAccuracy: accuracy, lastSpeed: speed, lastSeenAt: now } })];
  // the trail keeps one point every 15 seconds at most
  if (!route.lastSeenAt || now - route.lastSeenAt >= 15_000) writes.push(prisma.routePing.create({ data: { routeId: route.id, lat, lng, accuracy } }));
  await prisma.$transaction(writes);
  // now and then, forget trails older than 60 days
  if (Math.random() < 0.01) prisma.routePing.deleteMany({ where: { at: { lt: new Date(Date.now() - 60 * 86_400_000) } } }).catch(() => {});
  res.json({ tracking: true });
});

module.exports = router;

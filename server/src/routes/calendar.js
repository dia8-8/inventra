const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requirePermission } = require("../middleware/auth");
const { getTenantSettings } = require("../lib/settings");
const { generateDueOrders } = require("../lib/recurring");
const { isDay, toDate, fromDate, todayIn, addDays, diffDays, occurrences } = require("../lib/days");

const router = express.Router();
router.use(requireAuth);

const OPEN = ["PENDING", "PREPARING", "OUT_FOR_DELIVERY"];

// Everything to draw the calendar between two days:
//   orders      - orders with a delivery day in the range (cancelled ones left out)
//   planned     - days a fixed order will deliver that don't have their order yet
//   unscheduled - open orders with no delivery day, to drop onto the calendar
router.get("/", requirePermission("calendar.view"), async (req, res) => {
  const { from, to } = req.query;
  if (!isDay(from) || !isDay(to) || to < from) return res.status(400).json({ error: "Give a valid date range" });
  if (diffDays(from, to) > 62) return res.status(400).json({ error: "Show at most two months at a time" });

  // fixed orders that are due get their orders now, so what is shown is current
  try {
    await generateDueOrders();
  } catch (err) {
    console.error("Fixed orders run failed:", err);
  }

  const settings = await getTenantSettings();
  const today = todayIn(settings.timezone);
  const isDriver = req.user.role === "DRIVER";

  const orders = await prisma.order.findMany({
    where: {
      deliveryDate: { gte: toDate(from), lte: toDate(to) },
      status: { not: "CANCELLED" },
      ...(isDriver ? { assignedDriverId: req.user.id } : {}),
    },
    include: {
      customer: { select: { id: true, name: true, address: true, phone: true } },
      assignedDriver: { select: { id: true, name: true } },
      recurringOrder: { select: { id: true, name: true } },
      items: { select: { quantity: true, product: { select: { id: true, name: true, unit: true, category: true } } } },
    },
    orderBy: [{ deliveryDate: "asc" }, { deliveryTime: "asc" }, { createdAt: "asc" }],
  });

  let planned = [];
  let unscheduled = [];
  if (!isDriver) {
    const rules = await prisma.recurringOrder.findMany({
      where: { active: true },
      include: { customer: { select: { id: true, name: true } }, assignedDriver: { select: { id: true, name: true } } },
    });
    const taken = new Set(orders.filter((o) => o.recurringOrderId).map((o) => `${o.recurringOrderId}|${fromDate(o.deliveryDate)}`));
    // the cancelled ones also count as handled
    const cancelled = await prisma.order.findMany({
      where: { recurringOrderId: { in: rules.map((r) => r.id) }, deliveryDate: { gte: toDate(from), lte: toDate(to) }, status: "CANCELLED" },
      select: { recurringOrderId: true, deliveryDate: true },
    });
    for (const c of cancelled) taken.add(`${c.recurringOrderId}|${fromDate(c.deliveryDate)}`);

    const productIds = [...new Set(rules.flatMap((r) => (Array.isArray(r.items) ? r.items : []).map((i) => i.productId)))];
    const products = await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, unit: true, category: true } });
    const productMap = new Map(products.map((p) => [p.id, p]));

    const start = from > today ? from : today; // past days that never got an order aren't shown
    for (const rule of rules) {
      if (start > to) break;
      for (const day of occurrences(rule, start, to, { includeSkipped: true })) {
        if (taken.has(`${rule.id}|${day}`)) continue;
        planned.push({
          recurringOrderId: rule.id,
          date: day,
          name: rule.name,
          customer: rule.customer,
          deliveryTime: rule.deliveryTime,
          assignedDriver: rule.assignedDriver,
          skipped: rule.skipDates.includes(day),
          // should already have its order: something went wrong (shown with the reason)
          overdue: !rule.skipDates.includes(day) && day <= addDays(today, rule.leadDays),
          problem: rule.lastRunNote,
          createsOn: addDays(day, -rule.leadDays),
          items: (Array.isArray(rule.items) ? rule.items : []).map((i) => ({ quantity: Number(i.quantity), product: productMap.get(i.productId) || { id: i.productId, name: "Removed product", unit: null, category: null } })),
        });
      }
    }
    planned.sort((a, b) => (a.date === b.date ? String(a.deliveryTime || "").localeCompare(String(b.deliveryTime || "")) : a.date.localeCompare(b.date)));

    unscheduled = await prisma.order.findMany({
      where: { deliveryDate: null, status: { in: OPEN } },
      select: { id: true, orderNumber: true, status: true, total: true, createdAt: true, customer: { select: { id: true, name: true } } },
      orderBy: { createdAt: "asc" },
      take: 100,
    });
  }

  res.json({
    from,
    to,
    today,
    timezone: settings.timezone,
    orders: orders.map((o) => ({ ...o, deliveryDate: fromDate(o.deliveryDate) })),
    planned,
    unscheduled,
  });
});

module.exports = router;

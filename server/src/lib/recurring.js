// Fixed (recurring) orders: turning their schedule into real orders.
//
// Each fixed order creates its order `leadDays` before the delivery day, so the stock is set
// aside and the order shows up to be prepared. This runs on a timer for every company, and
// whenever the calendar is opened or a fixed order is saved. It is safe to run any number of
// times: a fixed order has at most one order per day (a unique index guarantees it).
const prisma = require("./prisma");
const { prismaRaw, runWithTenant, currentTenantId } = require("./db");
const { getTenantSettings } = require("./settings");
const { createOrder } = require("./orderService");
const { logActivity } = require("./activityLog");
const { todayIn, addDays, occurrences, toDate, fromDate } = require("./days");

const running = new Map(); // tenantId -> promise, so two runs for one company never overlap

function generateDueOrders() {
  const tenantId = currentTenantId();
  if (running.has(tenantId)) return running.get(tenantId);
  const job = runGeneration().finally(() => running.delete(tenantId));
  running.set(tenantId, job);
  return job;
}

async function runGeneration() {
  const settings = await getTenantSettings();
  const today = todayIn(settings.timezone);
  const rules = await prisma.recurringOrder.findMany({ where: { active: true } });
  const created = [];

  for (const rule of rules) {
    const days = occurrences(rule, today, addDays(today, rule.leadDays));
    let note = null;
    if (days.length) {
      const existing = await prisma.order.findMany({
        where: { recurringOrderId: rule.id, deliveryDate: { in: days.map(toDate) } },
        select: { deliveryDate: true },
      });
      const done = new Set(existing.map((o) => fromDate(o.deliveryDate)));
      for (const day of days.filter((d) => !done.has(d))) {
        try {
          const order = await createFromRule(rule, day);
          created.push(order);
        } catch (err) {
          if (err.code === "P2002") continue; // made a moment ago by another run
          note = `${day}: ${err.message}`;
        }
      }
    }
    if (note !== rule.lastRunNote) {
      await prisma.recurringOrder.update({ where: { id: rule.id }, data: { lastRunNote: note } });
    }
  }
  return created;
}

// Makes the order for one delivery day of a fixed order
async function createFromRule(rule, day) {
  const items = (Array.isArray(rule.items) ? rule.items : []).filter((i) => i && i.productId && Number(i.quantity) > 0);
  if (!items.length) throw Object.assign(new Error("This fixed order has no products"), { status: 400 });

  const products = await prisma.product.findMany({ where: { id: { in: items.map((i) => i.productId) } }, select: { id: true, name: true, active: true } });
  const gone = items.find((i) => !products.some((p) => p.id === i.productId && p.active));
  if (gone) throw Object.assign(new Error("A product on this fixed order is no longer sold. Edit the fixed order."), { status: 400 });

  // a driver who has left or changed role is not assigned
  let driverId = rule.assignedDriverId;
  if (driverId) {
    const driver = await prisma.user.findUnique({ where: { id: driverId }, select: { role: true, active: true } });
    if (!driver || driver.role !== "DRIVER" || !driver.active) driverId = null;
  }

  const order = await createOrder({
    customerId: rule.customerId,
    items: items.map((i) => ({ productId: i.productId, quantity: Number(i.quantity) })),
    discount: Number(rule.discount),
    deliveryFee: Number(rule.deliveryFee),
    notes: rule.notes,
    deliveryDate: day,
    deliveryTime: rule.deliveryTime,
    assignedDriverId: driverId,
    recurringOrderId: rule.id,
    userId: rule.createdById,
  });
  await logActivity({
    userId: null,
    action: "CREATE",
    entityType: "Order",
    entityId: order.id,
    details: { orderNumber: order.orderNumber, total: Number(order.total), deliveryDate: day, fixedOrder: rule.name || rule.id },
  });
  return order;
}

// Every company with an active fixed order whose licence is in good standing
async function generateForAllTenants() {
  const rows = await prismaRaw.recurringOrder.findMany({ where: { active: true }, select: { tenantId: true }, distinct: ["tenantId"] });
  if (!rows.length) return;
  const tenants = await prismaRaw.tenant.findMany({ where: { id: { in: rows.map((r) => r.tenantId) }, status: "ACTIVE" } });
  const now = new Date();
  for (const tenant of tenants) {
    if (tenant.expiresAt && tenant.expiresAt < now) continue;
    try {
      const made = await runWithTenant(tenant.id, generateDueOrders);
      if (made.length) console.log(`Fixed orders: created ${made.length} order(s) for ${tenant.name}`);
    } catch (err) {
      console.error(`Fixed orders failed for tenant ${tenant.id}:`, err);
    }
  }
}

function startRecurringScheduler() {
  const run = () => generateForAllTenants().catch((err) => console.error("Fixed orders run failed:", err));
  setTimeout(run, 15_000);
  setInterval(run, 30 * 60_000).unref();
}

module.exports = { generateDueOrders, createFromRule, startRecurringScheduler, generateForAllTenants };

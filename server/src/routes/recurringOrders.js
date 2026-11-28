const express = require("express");
const { z } = require("zod");
const prisma = require("../lib/prisma");
const { requireAuth, requirePermission, requireAnyPermission } = require("../middleware/auth");
const { logActivity } = require("../lib/activityLog");
const { getTenantSettings } = require("../lib/settings");
const { generateDueOrders, createFromRule } = require("../lib/recurring");
const { isDay, toDate, fromDate, todayIn, addDays, occurrences } = require("../lib/days");

const router = express.Router();
router.use(requireAuth);

const daySchema = z.string().refine(isDay, "Pick a valid date");

const ruleSchema = z
  .object({
    name: z
      .string()
      .trim()
      .max(60)
      .optional()
      .nullable()
      .transform((v) => v || null),
    customerId: z.string().min(1, "Choose a customer"),
    items: z
      .array(z.object({ productId: z.string().min(1), quantity: z.coerce.number().positive("Quantities must be more than 0") }))
      .min(1, "Add at least one product")
      .max(60),
    discount: z.coerce.number().nonnegative().default(0),
    deliveryFee: z.coerce.number().nonnegative().default(0),
    notes: z
      .string()
      .max(1000)
      .optional()
      .nullable()
      .transform((v) => v || null),
    frequency: z.enum(["WEEKLY", "MONTHLY"]),
    intervalWeeks: z.coerce.number().int().min(1).max(4).default(1),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    monthDay: z.coerce.number().int().min(1).max(31).optional().nullable(),
    startDate: daySchema,
    endDate: daySchema.optional().nullable().or(z.literal("")).transform((v) => v || null),
    deliveryTime: z
      .string()
      .trim()
      .max(20)
      .optional()
      .nullable()
      .transform((v) => v || null),
    leadDays: z.coerce.number().int().min(0).max(14).default(1),
    assignedDriverId: z
      .string()
      .optional()
      .nullable()
      .transform((v) => v || null),
    active: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.frequency === "WEEKLY" && v.weekdays.length === 0) ctx.addIssue({ code: "custom", message: "Pick at least one day of the week" });
    if (v.frequency === "MONTHLY" && !v.monthDay) ctx.addIssue({ code: "custom", message: "Pick the day of the month" });
    if (v.endDate && v.endDate < v.startDate) ctx.addIssue({ code: "custom", message: "The end date is before the start date" });
  });

const INCLUDE = {
  customer: { select: { id: true, name: true, address: true } },
  assignedDriver: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  _count: { select: { orders: true } },
};

// Adds what the screen needs: product names, an estimated total and the next delivery days
async function present(rules) {
  const settings = await getTenantSettings();
  const today = todayIn(settings.timezone);
  const productIds = [...new Set(rules.flatMap((r) => (Array.isArray(r.items) ? r.items : []).map((i) => i.productId)))];
  const products = await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, unit: true, category: true, sellingPrice: true, active: true } });
  const productMap = new Map(products.map((p) => [p.id, p]));
  const special = await prisma.customerPrice.findMany({ where: { productId: { in: productIds }, customerId: { in: [...new Set(rules.map((r) => r.customerId))] } } });
  const priceOf = (customerId, productId) => {
    const s = special.find((x) => x.customerId === customerId && x.productId === productId);
    return s ? Number(s.unitPrice) : Number(productMap.get(productId)?.sellingPrice || 0);
  };

  return rules.map((r) => {
    const items = (Array.isArray(r.items) ? r.items : []).map((i) => {
      const p = productMap.get(i.productId);
      return { productId: i.productId, quantity: Number(i.quantity), name: p?.name || "Removed product", unit: p?.unit || null, category: p?.category || null, available: Boolean(p?.active), unitPrice: priceOf(r.customerId, i.productId) };
    });
    const subtotal = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
    return {
      ...r,
      discount: Number(r.discount),
      deliveryFee: Number(r.deliveryFee),
      startDate: fromDate(r.startDate),
      endDate: fromDate(r.endDate),
      items,
      estimatedSubtotal: Math.round(subtotal * 100) / 100,
      ordersCreated: r._count?.orders || 0,
      nextDates: r.active ? occurrences(r, today, addDays(today, 180)).slice(0, 6) : [],
    };
  });
}

async function checkRefs(data) {
  const customer = await prisma.customer.findUnique({ where: { id: data.customerId } });
  if (!customer) return "Customer not found";
  const ids = [...new Set(data.items.map((i) => i.productId))];
  const found = await prisma.product.findMany({ where: { id: { in: ids }, active: true }, select: { id: true } });
  if (found.length !== ids.length) return "One of the products wasn't found";
  if (data.assignedDriverId) {
    const driver = await prisma.user.findUnique({ where: { id: data.assignedDriverId } });
    if (!driver || driver.role !== "DRIVER" || !driver.active) return "That person is not an active driver";
  }
  return null;
}

const toRow = (data) => ({
  ...data,
  weekdays: data.frequency === "WEEKLY" ? [...new Set(data.weekdays)].sort() : [],
  monthDay: data.frequency === "MONTHLY" ? data.monthDay : null,
  intervalWeeks: data.frequency === "WEEKLY" ? data.intervalWeeks : 1,
  startDate: toDate(data.startDate),
  endDate: data.endDate ? toDate(data.endDate) : null,
});

async function runQuietly() {
  try {
    return await generateDueOrders();
  } catch (err) {
    console.error("Fixed orders run failed:", err);
    return [];
  }
}

router.get("/", requireAnyPermission("recurring.manage", "calendar.view"), async (req, res) => {
  const rules = await prisma.recurringOrder.findMany({ include: INCLUDE, orderBy: [{ active: "desc" }, { createdAt: "desc" }] });
  res.json(await present(rules));
});

router.post("/", requirePermission("recurring.manage"), async (req, res) => {
  const parsed = ruleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const problem = await checkRefs(parsed.data);
  if (problem) return res.status(400).json({ error: problem });

  const rule = await prisma.recurringOrder.create({ data: { ...toRow(parsed.data), createdById: req.user.id } });
  await logActivity({ userId: req.user.id, action: "CREATE", entityType: "RecurringOrder", entityId: rule.id, details: { name: rule.name, customerId: rule.customerId } });
  // orders due within the lead time are created straight away
  const created = await runQuietly();
  const [shown] = await present([await prisma.recurringOrder.findUnique({ where: { id: rule.id }, include: INCLUDE })]);
  res.status(201).json({ ...shown, createdNow: created.filter((o) => o.recurringOrderId === rule.id).length });
});

router.patch("/:id", requirePermission("recurring.manage"), async (req, res) => {
  const existing = await prisma.recurringOrder.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Fixed order not found" });
  // pausing / resuming on its own
  if (Object.keys(req.body || {}).length === 1 && typeof req.body.active === "boolean") {
    await prisma.recurringOrder.update({ where: { id: existing.id }, data: { active: req.body.active, ...(req.body.active ? {} : { lastRunNote: null }) } });
    await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "RecurringOrder", entityId: existing.id, details: { active: req.body.active } });
  } else {
    const parsed = ruleSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    const problem = await checkRefs(parsed.data);
    if (problem) return res.status(400).json({ error: problem });
    await prisma.recurringOrder.update({ where: { id: existing.id }, data: { ...toRow(parsed.data), lastRunNote: null } });
    await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "RecurringOrder", entityId: existing.id, details: { name: parsed.data.name } });
  }
  const created = await runQuietly();
  const [shown] = await present([await prisma.recurringOrder.findUnique({ where: { id: existing.id }, include: INCLUDE })]);
  res.json({ ...shown, createdNow: created.filter((o) => o.recurringOrderId === existing.id).length });
});

// Orders it already created stay (they just stop pointing at it)
router.delete("/:id", requirePermission("recurring.manage"), async (req, res) => {
  const existing = await prisma.recurringOrder.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Fixed order not found" });
  await prisma.recurringOrder.delete({ where: { id: existing.id } });
  await logActivity({ userId: req.user.id, action: "DELETE", entityType: "RecurringOrder", entityId: existing.id, details: { name: existing.name } });
  res.json({ deleted: true });
});

// Skip one delivery day (a holiday, the customer is closed ...) or bring it back
router.post("/:id/skip", requireAnyPermission("recurring.manage", "orders.edit"), async (req, res) => {
  const parsed = z.object({ date: daySchema, skip: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const rule = await prisma.recurringOrder.findUnique({ where: { id: req.params.id } });
  if (!rule) return res.status(404).json({ error: "Fixed order not found" });
  const { date, skip } = parsed.data;
  const skipDates = skip ? [...new Set([...rule.skipDates, date])].sort() : rule.skipDates.filter((d) => d !== date);
  await prisma.recurringOrder.update({ where: { id: rule.id }, data: { skipDates } });
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "RecurringOrder", entityId: rule.id, details: { name: rule.name, [skip ? "skipped" : "unskipped"]: date } });
  const created = skip ? [] : await runQuietly();
  res.json({ skipDates, createdNow: created.filter((o) => o.recurringOrderId === rule.id).length });
});

// Create the order for one of its delivery days right now, without waiting for the lead time
router.post("/:id/create", requireAnyPermission("recurring.manage", "orders.create"), async (req, res) => {
  const parsed = z.object({ date: daySchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const rule = await prisma.recurringOrder.findUnique({ where: { id: req.params.id } });
  if (!rule) return res.status(404).json({ error: "Fixed order not found" });
  const { date } = parsed.data;
  if (!occurrences(rule, date, date, { includeSkipped: true }).length) {
    return res.status(400).json({ error: "This fixed order doesn't deliver on that day" });
  }
  const already = await prisma.order.findFirst({ where: { recurringOrderId: rule.id, deliveryDate: toDate(date) } });
  if (already) return res.status(409).json({ error: `Order ${already.orderNumber} already exists for that day` });
  try {
    const order = await createFromRule(rule, date);
    // it was skipped? creating it by hand un-skips it
    if (rule.skipDates.includes(date)) {
      await prisma.recurringOrder.update({ where: { id: rule.id }, data: { skipDates: rule.skipDates.filter((d) => d !== date) } });
    }
    res.status(201).json(order);
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ error: "The order for that day was just created" });
    if (err.status) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

module.exports = router;

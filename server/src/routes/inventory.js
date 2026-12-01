const express = require("express");
const { z } = require("zod");
const prisma = require("../lib/prisma");
const { requireAuth, requirePermission, requireAnyPermission } = require("../middleware/auth");
const { logActivity } = require("../lib/activityLog");

const router = express.Router();
router.use(requireAuth);

router.get("/movements", requirePermission("inventory.view"), async (req, res) => {
  const { productId } = req.query;
  const movements = await prisma.stockMovement.findMany({
    where: productId ? { productId: String(productId) } : {},
    include: {
      product: true,
      createdBy: { select: { id: true, name: true } },
      supplier: { select: { id: true, name: true } },
      order: { select: { id: true, orderNumber: true, customer: { select: { id: true, name: true } } } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  res.json(movements);
});

const movementSchema = z.object({
  productId: z.string().min(1),
  // PRODUCTION: + for what was made here, - for what was used up making it
  type: z.enum(["IN", "ADJUSTMENT", "WASTE", "PRODUCTION"]),
  quantity: z.coerce.number(),
  // how many of the product's second unit (e.g. boxes); only for products that have one
  packQty: z.coerce.number().optional().nullable(),
  reason: z.string().optional().nullable(),
  supplierId: z.string().optional().nullable(),
});

// IN increases stock. ADJUSTMENT is a delta (+/-). WASTE always decreases.
const signed = (type, n) => (n == null ? null : type === "IN" ? Math.abs(n) : type === "WASTE" ? -Math.abs(n) : n);
const round2 = (n) => Math.round(n * 100) / 100;

// Works out one product's stock change; returns an error message or the change to write
function planMovement(product, { type, quantity, packQty }) {
  const delta = signed(type, quantity) || 0;
  const packDelta = product.packUnit ? signed(type, packQty) || 0 : 0;
  if (!delta && !packDelta) return { error: `Nothing to change for ${product.name}` };
  const newQty = round2(Number(product.stockQty) + delta);
  const newPack = round2(Number(product.packStock) + packDelta);
  if (newQty < 0) return { error: `Not enough ${product.name} in stock (have ${Number(product.stockQty)} ${product.unit.toLowerCase()}, removing ${-delta})` };
  if (newPack < 0) return { error: `Not enough ${product.name} in stock (have ${Number(product.packStock)} ${product.packUnit.toLowerCase()}, removing ${-packDelta})` };
  return { delta, packDelta, newQty, newPack };
}

async function writeMovement(tx, product, plan, { type, reason, supplierId, userId }) {
  await tx.product.update({ where: { id: product.id }, data: { stockQty: plan.newQty, packStock: plan.newPack } });
  return tx.stockMovement.create({
    data: {
      productId: product.id,
      type,
      quantity: plan.delta,
      packQty: product.packUnit ? plan.packDelta : null,
      reason,
      createdById: userId,
      supplierId: type === "IN" ? supplierId || undefined : undefined, // not for production
    },
  });
}

// Records incoming stock, adjustments, or waste. Outgoing stock from orders is handled in orders.js.
router.post("/movements", requirePermission("inventory.adjust"), async (req, res) => {
  const parsed = movementSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { productId, type, quantity, packQty, reason, supplierId } = parsed.data;

  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product || !product.active) return res.status(404).json({ error: "Product not found" });
  if (supplierId && !(await prisma.supplier.findUnique({ where: { id: supplierId } }))) {
    return res.status(400).json({ error: "Supplier not found" });
  }
  const plan = planMovement(product, { type, quantity, packQty });
  if (plan.error) return res.status(400).json({ error: plan.error.startsWith("Not enough") ? "Resulting stock cannot be negative" : plan.error });

  const movement = await prisma.$transaction((tx) => writeMovement(tx, product, plan, { type, reason, supplierId, userId: req.user.id }));
  await logActivity({ userId: req.user.id, action: "STOCK_MOVEMENT", entityType: "Product", entityId: productId, details: { type, quantity: plan.delta, ...(product.packUnit ? { packQty: plan.packDelta } : {}), reason } });
  res.status(201).json(movement);
});

const batchSchema = z.object({
  // "IN" adds everything to stock; ADJUSTMENT or WASTE takes it out;
  // PRODUCTION adds it (made here) or takes it out (used in production), as direction says
  type: z.enum(["IN", "ADJUSTMENT", "WASTE", "PRODUCTION"]),
  direction: z.enum(["in", "out"]).optional(),
  reason: z.string().trim().max(200).optional().nullable(),
  supplierId: z.string().optional().nullable(),
  lines: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.coerce.number().nonnegative().default(0),
        packQty: z.coerce.number().nonnegative().optional().nullable(),
        note: z.string().trim().max(200).optional().nullable(),
      })
    )
    .min(1, "The list is empty")
    .max(500),
});

// A whole scanned list in one go: everything is added (or removed) or nothing is
router.post("/movements/batch", requirePermission("inventory.adjust"), async (req, res) => {
  const parsed = batchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { type, reason, supplierId, lines } = parsed.data;
  if (type === "PRODUCTION" && !parsed.data.direction) return res.status(400).json({ error: "Say whether the production adds stock or uses it" });
  if (supplierId && !(await prisma.supplier.findUnique({ where: { id: supplierId } }))) return res.status(400).json({ error: "Supplier not found" });

  const products = await prisma.product.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.productId))] }, active: true } });
  const byId = new Map(products.map((p) => [p.id, { ...p }]));
  // removals: the quantities taken out (ADJUSTMENT lines are removals here)
  const sign = type === "IN" || (type === "PRODUCTION" && parsed.data.direction === "in") ? 1 : -1;
  const plans = [];
  for (const line of lines) {
    const product = byId.get(line.productId);
    if (!product) return res.status(404).json({ error: "One of the products wasn't found" });
    const plan = planMovement(product, { type, quantity: sign * line.quantity, packQty: line.packQty == null ? null : sign * line.packQty });
    if (plan.error) return res.status(400).json({ error: plan.error });
    // later lines for the same product start from this line's result
    product.stockQty = plan.newQty;
    product.packStock = plan.newPack;
    plans.push({ product: { ...product }, plan, line });
  }

  const base =
    reason ||
    (type === "IN" ? "Scanned in" : type === "WASTE" ? "Scanned out (waste)" : type === "PRODUCTION" ? (sign > 0 ? "Made in production" : "Used in production") : "Scanned out");
  await prisma.$transaction(async (tx) => {
    for (const { product, plan, line } of plans) {
      await writeMovement(tx, product, plan, { type, reason: line.note ? `${base} · ${line.note}` : base, supplierId, userId: req.user.id });
    }
  });
  await logActivity({ userId: req.user.id, action: "STOCK_MOVEMENT", entityType: "Product", entityId: null, details: { type, lines: lines.length, reason: base } });
  res.status(201).json({ applied: plans.length });
});

module.exports = router;

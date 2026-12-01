const express = require("express");
const { z } = require("zod");
const prisma = require("../lib/prisma");
const { requireAuth, requirePermission, requireAnyPermission } = require("../middleware/auth");
const { logActivity } = require("../lib/activityLog");
const { shiftLocations, availableIn, transfer } = require("../lib/stockLocations");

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
      storageArea: { select: { id: true, name: true } },
      fromStorageArea: { select: { id: true, name: true } },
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
  // the storage area it goes into / comes out of; left out = the product's main area (in) or anywhere (out)
  storageAreaId: z.string().optional().nullable().transform((v) => v || null),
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

async function writeMovement(tx, product, plan, { type, reason, supplierId, userId, areaId = null }) {
  await tx.product.update({ where: { id: product.id }, data: { stockQty: plan.newQty, packStock: plan.newPack } });
  await shiftLocations(tx, product.id, plan.delta, plan.packDelta, areaId);
  const adding = plan.delta > 0 || plan.packDelta > 0;
  return tx.stockMovement.create({
    data: {
      productId: product.id,
      type,
      quantity: plan.delta,
      packQty: product.packUnit ? plan.packDelta : null,
      reason,
      createdById: userId,
      supplierId: type === "IN" ? supplierId || undefined : undefined, // not for production
      storageAreaId: areaId || (adding ? product.storageAreaId : null),
    },
  });
}

// Taking stock out of one area: is there that much in it?
async function checkArea(db, product, areaId, qtyOut, packOut) {
  if (!areaId || (qtyOut <= 0 && packOut <= 0)) return null;
  const have = await availableIn(db, product.id, areaId);
  const area = await db.storageArea.findUnique({ where: { id: areaId }, select: { name: true } });
  if (qtyOut > have.qty + 1e-9) return `Only ${have.qty} ${product.unit.toLowerCase()} of ${product.name} in ${area?.name || "that area"}`;
  if (packOut > have.pack + 1e-9) return `Only ${have.pack} ${String(product.packUnit).toLowerCase()} of ${product.name} in ${area?.name || "that area"}`;
  return null;
}

async function areaExists(areaId) {
  return !areaId || Boolean(await prisma.storageArea.findUnique({ where: { id: areaId }, select: { id: true } }));
}

// Records incoming stock, adjustments, or waste. Outgoing stock from orders is handled in orders.js.
router.post("/movements", requirePermission("inventory.adjust"), async (req, res) => {
  const parsed = movementSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { productId, type, quantity, packQty, reason, supplierId, storageAreaId } = parsed.data;
  if (!(await areaExists(storageAreaId))) return res.status(400).json({ error: "Storage area not found" });

  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product || !product.active) return res.status(404).json({ error: "Product not found" });
  if (supplierId && !(await prisma.supplier.findUnique({ where: { id: supplierId } }))) {
    return res.status(400).json({ error: "Supplier not found" });
  }
  const plan = planMovement(product, { type, quantity, packQty });
  if (plan.error) return res.status(400).json({ error: plan.error.startsWith("Not enough") ? "Resulting stock cannot be negative" : plan.error });

  const areaProblem = await checkArea(prisma, product, storageAreaId, -Math.min(0, plan.delta), -Math.min(0, plan.packDelta));
  if (areaProblem) return res.status(400).json({ error: areaProblem });
  const movement = await prisma.$transaction((tx) => writeMovement(tx, product, plan, { type, reason, supplierId, userId: req.user.id, areaId: storageAreaId }));
  await logActivity({ userId: req.user.id, action: "STOCK_MOVEMENT", entityType: "Product", entityId: productId, details: { type, quantity: plan.delta, ...(product.packUnit ? { packQty: plan.packDelta } : {}), reason } });
  res.status(201).json(movement);
});

const batchSchema = z.object({
  // "IN" adds everything to stock; ADJUSTMENT or WASTE takes it out;
  // PRODUCTION adds it (made here) or takes it out (used in production), as direction says
  type: z.enum(["IN", "ADJUSTMENT", "WASTE", "PRODUCTION"]),
  direction: z.enum(["in", "out"]).optional(),
  // the storage area it goes into / comes out of; left out = the product's main area (in) or anywhere (out)
  storageAreaId: z.string().optional().nullable().transform((v) => v || null),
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
  const { type, reason, supplierId, lines, storageAreaId } = parsed.data;
  if (!(await areaExists(storageAreaId))) return res.status(400).json({ error: "Storage area not found" });
  if (type === "PRODUCTION" && !parsed.data.direction) return res.status(400).json({ error: "Say whether the production adds stock or uses it" });
  if (supplierId && !(await prisma.supplier.findUnique({ where: { id: supplierId } }))) return res.status(400).json({ error: "Supplier not found" });

  const products = await prisma.product.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.productId))] }, active: true } });
  const byId = new Map(products.map((p) => [p.id, { ...p }]));
  const byIdOriginal = new Map(products.map((p) => [p.id, p]));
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

  // taking out of one area: enough in it for all the lines of each product?
  if (storageAreaId && sign < 0) {
    const out = new Map();
    for (const { product, line } of plans) {
      const o = out.get(product.id) || { product, qty: 0, pack: 0 };
      o.qty += line.quantity;
      o.pack += line.packQty || 0;
      out.set(product.id, o);
    }
    for (const o of out.values()) {
      const problem = await checkArea(prisma, byIdOriginal.get(o.product.id), storageAreaId, o.qty, o.product.packUnit ? o.pack : 0);
      if (problem) return res.status(400).json({ error: problem });
    }
  }

  const base =
    reason ||
    (type === "IN" ? "Scanned in" : type === "WASTE" ? "Scanned out (waste)" : type === "PRODUCTION" ? (sign > 0 ? "Made in production" : "Used in production") : "Scanned out");
  await prisma.$transaction(async (tx) => {
    for (const { product, plan, line } of plans) {
      await writeMovement(tx, product, plan, { type, reason: line.note ? `${base} · ${line.note}` : base, supplierId, userId: req.user.id, areaId: storageAreaId });
    }
  });
  await logActivity({ userId: req.user.id, action: "STOCK_MOVEMENT", entityType: "Product", entityId: null, details: { type, lines: lines.length, reason: base } });
  res.status(201).json({ applied: plans.length });
});

const transferSchema = z.object({
  productId: z.string().min(1),
  fromStorageAreaId: z.string().nullable(), // null = from what isn't placed
  toStorageAreaId: z.string().nullable(), // null = take it out of its area (not placed)
  quantity: z.coerce.number().nonnegative().default(0),
  packQty: z.coerce.number().nonnegative().optional().nullable(),
});

// Moves stock from one storage area to another. The total doesn't change.
router.post("/transfer", requirePermission("inventory.adjust"), async (req, res) => {
  const parsed = transferSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { productId, fromStorageAreaId: from, toStorageAreaId: to, quantity } = parsed.data;
  if (from === to) return res.status(400).json({ error: "Pick two different places" });
  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product || !product.active) return res.status(404).json({ error: "Product not found" });
  if (!(await areaExists(from)) || !(await areaExists(to))) return res.status(400).json({ error: "Storage area not found" });
  const pack = product.packUnit ? parsed.data.packQty || 0 : 0;
  if (!quantity && !pack) return res.status(400).json({ error: "Say how much to move" });
  const have = await availableIn(prisma, productId, from);
  const where = from ? (await prisma.storageArea.findUnique({ where: { id: from } })).name : "not placed";
  if (quantity > have.qty + 1e-9) return res.status(400).json({ error: `Only ${have.qty} ${product.unit.toLowerCase()} of ${product.name} ${from ? "in " : ""}${where}` });
  if (pack > have.pack + 1e-9) return res.status(400).json({ error: `Only ${have.pack} ${product.packUnit.toLowerCase()} of ${product.name} ${from ? "in " : ""}${where}` });

  const movement = await prisma.$transaction(async (tx) => {
    await transfer(tx, productId, from, to, quantity, pack);
    return tx.stockMovement.create({
      data: { productId, type: "TRANSFER", quantity, packQty: product.packUnit ? pack : null, reason: "Moved", storageAreaId: to, fromStorageAreaId: from, createdById: req.user.id },
    });
  });
  await logActivity({ userId: req.user.id, action: "STOCK_MOVEMENT", entityType: "Product", entityId: productId, details: { type: "TRANSFER", from, to, quantity, packQty: pack } });
  res.status(201).json(movement);
});

module.exports = router;

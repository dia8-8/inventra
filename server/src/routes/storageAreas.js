const express = require("express");
const { z } = require("zod");
const prisma = require("../lib/prisma");
const { requireAuth, requirePermission, requireAnyPermission } = require("../middleware/auth");
const { logActivity } = require("../lib/activityLog");
const { placeAll } = require("../lib/stockLocations");

// Where stock is kept (fridge, freezer, dry storage ...): the level above categories in Inventory.
const router = express.Router();
router.use(requireAuth);

const KINDS = ["FRIDGE", "FREEZER", "DRY", "OTHER"];
const cleanName = (v) => String(v || "").trim().replace(/\s+/g, " ");

const areaSchema = z.object({
  name: z
    .string()
    .transform(cleanName)
    .refine((v) => v.length >= 1, "Give it a name")
    .refine((v) => v.length <= 40, "Keep the name under 40 characters"),
  kind: z.enum(KINDS).default("OTHER"),
  temperature: z
    .string()
    .trim()
    .max(20)
    .optional()
    .nullable()
    .transform((v) => v || null),
});

const nameTaken = (name, exceptId) => prisma.storageArea.findFirst({ where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) } });

async function withCounts(areas) {
  const ids = areas.map((a) => a.id);
  const [main, stocked] = await Promise.all([
    prisma.product.findMany({ where: { active: true, storageAreaId: { in: ids } }, select: { id: true, storageAreaId: true } }),
    prisma.stockLocation.findMany({ where: { storageAreaId: { in: ids }, product: { active: true } }, select: { productId: true, storageAreaId: true } }),
  ]);
  const sets = new Map(ids.map((id) => [id, new Set()]));
  for (const p of main) sets.get(p.storageAreaId).add(p.id);
  for (const l of stocked) sets.get(l.storageAreaId).add(l.productId);
  return areas.map((a) => ({ ...a, productCount: sets.get(a.id).size }));
}

router.get("/", requireAnyPermission("products.view", "inventory.view", "inventory.adjust", "orders.create", "orders.edit"), async (req, res) => {
  const areas = await prisma.storageArea.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  res.json(await withCounts(areas));
});

router.post("/", requireAnyPermission("products.create", "products.edit"), async (req, res) => {
  const parsed = areaSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  if (await nameTaken(parsed.data.name)) return res.status(409).json({ error: `There is already a storage area called "${parsed.data.name}"` });
  const last = await prisma.storageArea.aggregate({ _max: { sortOrder: true } });
  const area = await prisma.storageArea.create({ data: { ...parsed.data, sortOrder: (last._max.sortOrder ?? -1) + 1 } });
  await logActivity({ userId: req.user.id, action: "CREATE", entityType: "StorageArea", entityId: area.id, details: parsed.data });
  res.status(201).json({ ...area, productCount: 0 });
});

router.patch("/:id", requirePermission("products.edit"), async (req, res) => {
  const parsed = areaSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const area = await prisma.storageArea.findUnique({ where: { id: req.params.id } });
  if (!area) return res.status(404).json({ error: "Storage area not found" });
  if (parsed.data.name && (await nameTaken(parsed.data.name, area.id))) return res.status(409).json({ error: `There is already a storage area called "${parsed.data.name}"` });
  // only what was sent changes (a temperature sent as "" clears it)
  const data = Object.fromEntries(Object.entries(parsed.data).filter(([k]) => k in req.body));
  const updated = await prisma.storageArea.update({ where: { id: area.id }, data });
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "StorageArea", entityId: area.id, details: { from: area.name, ...data } });
  res.json((await withCounts([updated]))[0]);
});

router.put("/order", requirePermission("products.edit"), async (req, res) => {
  const parsed = z.object({ ids: z.array(z.string()).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const known = new Set((await prisma.storageArea.findMany({ select: { id: true } })).map((a) => a.id));
  const ids = parsed.data.ids.filter((id) => known.has(id));
  await prisma.$transaction(ids.map((id, i) => prisma.storageArea.update({ where: { id }, data: { sortOrder: i } })));
  res.json({ ok: true });
});

// Its products move to another area (?moveTo=<id>), or become "not set" without one
router.delete("/:id", requirePermission("products.edit"), async (req, res) => {
  const area = await prisma.storageArea.findUnique({ where: { id: req.params.id } });
  if (!area) return res.status(404).json({ error: "Storage area not found" });
  let target = null;
  if (req.query.moveTo) {
    target = await prisma.storageArea.findUnique({ where: { id: String(req.query.moveTo) } });
    if (!target || target.id === area.id) return res.status(400).json({ error: "Choose another storage area" });
  }
  const moved = await prisma.$transaction(async (tx) => {
    const { count } = await tx.product.updateMany({ where: { storageAreaId: area.id }, data: { storageAreaId: target ? target.id : null } });
    if (target) {
      const here = await tx.stockLocation.findMany({ where: { storageAreaId: area.id } });
      for (const l of here) {
        await tx.stockLocation.upsert({
          where: { productId_storageAreaId: { productId: l.productId, storageAreaId: target.id } },
          update: { qty: { increment: l.qty }, packQty: { increment: l.packQty } },
          create: { productId: l.productId, storageAreaId: target.id, qty: l.qty, packQty: l.packQty },
        });
      }
    }
    await tx.storageArea.delete({ where: { id: area.id } }); // its stock rows go with it
    return count;
  });
  await logActivity({ userId: req.user.id, action: "DELETE", entityType: "StorageArea", entityId: area.id, details: { name: area.name, movedTo: target?.name || null, products: moved } });
  res.json({ deleted: true, moved, movedTo: target?.name || null });
});

// Put several products in one area at once (or take them out with storageAreaId: null)
router.post("/assign", requirePermission("products.edit"), async (req, res) => {
  const parsed = z.object({ productIds: z.array(z.string()).min(1).max(500), storageAreaId: z.string().nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { productIds, storageAreaId } = parsed.data;
  if (storageAreaId && !(await prisma.storageArea.findUnique({ where: { id: storageAreaId } }))) return res.status(404).json({ error: "Storage area not found" });
  const { count } = await prisma.product.updateMany({ where: { id: { in: productIds } }, data: { storageAreaId } });
  await prisma.$transaction(async (tx) => {
    for (const id of productIds) await placeAll(tx, id, storageAreaId);
  });
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "Product", entityId: null, details: { storageAreaId, products: count } });
  res.json({ updated: count });
});

module.exports = router;

const express = require("express");
const { z } = require("zod");
const prisma = require("../lib/prisma");
const { requireAuth, requirePermission, requireAnyPermission } = require("../middleware/auth");
const { logActivity } = require("../lib/activityLog");

const router = express.Router();
router.use(requireAuth);

const COLORS = ["red", "orange", "amber", "lime", "emerald", "teal", "sky", "indigo", "violet", "pink"];
const cleanName = (v) => String(v || "").trim().replace(/\s+/g, " ");

const nameSchema = z
  .string()
  .transform(cleanName)
  .refine((v) => v.length >= 1, "Give the category a name")
  .refine((v) => v.length <= 40, "Keep the name under 40 characters");
const colorSchema = z
  .string()
  .nullable()
  .optional()
  .transform((v) => v || null)
  .refine((v) => v === null || COLORS.includes(v), "Unknown color");

async function nameTaken(name, exceptId) {
  return prisma.category.findFirst({ where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
}

// Every category with how many (non-archived) products it holds
router.get("/", requireAnyPermission("products.view", "inventory.view", "orders.create", "orders.edit", "reports.view"), async (req, res) => {
  const [categories, counts] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    prisma.product.groupBy({ by: ["category"], where: { active: true }, _count: { _all: true } }),
  ]);
  const countOf = new Map(counts.map((c) => [c.category, c._count._all]));
  res.json(categories.map((c) => ({ id: c.id, name: c.name, color: c.color, sortOrder: c.sortOrder, productCount: countOf.get(c.name) || 0 })));
});

router.post("/", requireAnyPermission("products.create", "products.edit"), async (req, res) => {
  const parsed = z.object({ name: nameSchema, color: colorSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { name, color } = parsed.data;
  if (await nameTaken(name)) return res.status(409).json({ error: `There is already a category called "${name}"` });
  const last = await prisma.category.aggregate({ _max: { sortOrder: true } });
  const created = await prisma.category.create({ data: { name, color, sortOrder: (last._max.sortOrder ?? -1) + 1 } });
  await logActivity({ userId: req.user.id, action: "CREATE", entityType: "Category", entityId: created.id, details: { name, color } });
  res.status(201).json({ ...created, productCount: 0 });
});

// Rename and/or recolor. Renaming renames it on every product in it.
router.patch("/:id", requirePermission("products.edit"), async (req, res) => {
  const parsed = z.object({ name: nameSchema.optional(), color: colorSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const category = await prisma.category.findUnique({ where: { id: req.params.id } });
  if (!category) return res.status(404).json({ error: "Category not found" });
  const { name, color } = parsed.data;
  if (name && (await nameTaken(name, category.id))) {
    return res.status(409).json({ error: `There is already a category called "${name}". To combine the two, delete this one and move its products there.` });
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (name && name !== category.name) {
      await tx.product.updateMany({ where: { category: category.name }, data: { category: name } });
    }
    return tx.category.update({
      where: { id: category.id },
      data: { ...(name ? { name } : {}), ...("color" in req.body ? { color } : {}) },
    });
  });
  await logActivity({ userId: req.user.id, action: "UPDATE", entityType: "Category", entityId: category.id, details: { from: category.name, name: updated.name, color: updated.color } });
  const productCount = await prisma.product.count({ where: { category: updated.name, active: true } });
  res.json({ ...updated, productCount });
});

// New order of the list: the ids from first to last
router.put("/order", requirePermission("products.edit"), async (req, res) => {
  const parsed = z.object({ ids: z.array(z.string()).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const existing = await prisma.category.findMany({ select: { id: true } });
  const known = new Set(existing.map((c) => c.id));
  const ids = parsed.data.ids.filter((id) => known.has(id));
  await prisma.$transaction(ids.map((id, i) => prisma.category.update({ where: { id }, data: { sortOrder: i } })));
  res.json({ ok: true });
});

// Remove a category. If products are still in it they must go to another one (?moveTo=<id>).
router.delete("/:id", requirePermission("products.edit"), async (req, res) => {
  const category = await prisma.category.findUnique({ where: { id: req.params.id } });
  if (!category) return res.status(404).json({ error: "Category not found" });
  // archived products keep their category name; only active ones need a new home
  const inUse = await prisma.product.count({ where: { category: category.name, active: true } });
  let target = null;
  if (inUse > 0) {
    if (!req.query.moveTo) {
      return res.status(400).json({ error: `${inUse} product${inUse === 1 ? " is" : "s are"} in this category. Choose where to move ${inUse === 1 ? "it" : "them"} first.`, productCount: inUse });
    }
    target = await prisma.category.findUnique({ where: { id: String(req.query.moveTo) } });
    if (!target || target.id === category.id) return res.status(400).json({ error: "Choose another category to move the products to" });
  }
  await prisma.$transaction(async (tx) => {
    if (target) await tx.product.updateMany({ where: { category: category.name }, data: { category: target.name } });
    await tx.category.delete({ where: { id: category.id } });
  });
  await logActivity({ userId: req.user.id, action: "DELETE", entityType: "Category", entityId: category.id, details: { name: category.name, movedTo: target?.name || null, products: inUse } });
  res.json({ deleted: true, moved: inUse, movedTo: target?.name || null });
});

module.exports = router;

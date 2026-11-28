const prisma = require("./prisma");

// The category a product is saved under: an existing one if the name matches ignoring case and
// spaces ("beef " -> "Beef"), otherwise a new category is added to the list.
async function resolveCategory(rawName) {
  const name = String(rawName || "").trim().replace(/\s+/g, " ");
  if (!name) return null;
  const existing = await prisma.category.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });
  if (existing) return existing.name;
  try {
    const last = await prisma.category.aggregate({ _max: { sortOrder: true } });
    const created = await prisma.category.create({ data: { name, sortOrder: (last._max.sortOrder ?? -1) + 1 } });
    return created.name;
  } catch (err) {
    // created at the same moment by someone else
    if (err.code === "P2002") return name;
    throw err;
  }
}

module.exports = { resolveCategory };

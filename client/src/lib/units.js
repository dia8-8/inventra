// Units and the products that count stock in two of them (e.g. kg + boxes).

export const UNITS = ["KG", "BOX", "PIECE", "BAG", "CARTON", "PALLET"];
const NAMES = { KG: ["kg", "kg"], BOX: ["box", "boxes"], PIECE: ["piece", "pieces"], BAG: ["bag", "bags"], CARTON: ["carton", "cartons"], PALLET: ["pallet", "pallets"] };

export const num = (n) => Number(Number(n || 0).toFixed(3));
export function unitName(unit, n = 2) {
  const [one, many] = NAMES[unit] || [String(unit || "").toLowerCase(), String(unit || "").toLowerCase()];
  return Math.abs(Number(n)) === 1 ? one : many;
}
export const amount = (n, unit) => `${num(n)} ${unitName(unit, n)}`;

// "12 boxes · 289.4 kg" (second unit first: it is what people count on the shelf)
export function stockText(product, qty = product?.stockQty, packs = product?.packStock) {
  if (!product) return "";
  const main = amount(qty, product.unit);
  return product.packUnit ? `${amount(packs, product.packUnit)} · ${main}` : main;
}

// average weight of one pack, when the main unit is kg: "~24.1 kg per box"
export function perPack(product) {
  if (!product?.packUnit || product.unit !== "KG" || !Number(product.packStock)) return null;
  return `~${num(Number(product.stockQty) / Number(product.packStock)).toFixed(1)} kg per ${unitName(product.packUnit, 1)}`;
}

// How a scan becomes stock: a weight goes to whichever unit is kg, a count to the other one.
// Returns { quantity, packQty } in the product's own units (null = to be filled in).
export function scanAmounts(product, { weightKg = null, count = null, perScan = 1 }) {
  const main = product.unit;
  const pack = product.packUnit;
  if (main === "KG") {
    return { quantity: weightKg ?? (pack ? null : perScan), packQty: pack ? count ?? 1 : null };
  }
  if (pack === "KG") return { quantity: count ?? perScan, packQty: weightKg };
  return { quantity: count ?? perScan, packQty: null }; // neither unit is a weight: the other count is filled in by hand
}

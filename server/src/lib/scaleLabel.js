// Scale-printed labels (meat, deli): one barcode holds an item code and the weight.
// Each product has its own layout (Product.scaleLabel) because every scale / supplier prints differently:
//   { prefix, itemCode, itemStart, itemLength, weightStart, weightLength, decimals, unit: "kg" | "lb" }
// Positions are 0-based digit offsets in the scanned code. The client has the same reader (lib/scaleLabel.js).

const LB_TO_KG = 0.45359237;

function readScaleLabel(code, f) {
  if (!f || !code) return null;
  const itemStart = Number(f.itemStart) || 0;
  const itemLength = Number(f.itemLength) || 0;
  const weightStart = Number(f.weightStart) || 0;
  const weightLength = Number(f.weightLength) || 0;
  const decimals = Number(f.decimals) || 0;
  if (f.prefix && !code.startsWith(f.prefix)) return null;
  if (itemLength <= 0 || weightLength <= 0) return null;
  if (code.length < Math.max(itemStart + itemLength, weightStart + weightLength)) return null;
  const itemCode = code.slice(itemStart, itemStart + itemLength);
  const digits = code.slice(weightStart, weightStart + weightLength);
  if (!/^\d+$/.test(digits)) return null;
  if (f.itemCode && itemCode !== String(f.itemCode)) return null;
  const weight = Number(digits) / 10 ** decimals;
  if (!Number.isFinite(weight) || weight <= 0) return null;
  const unit = f.unit === "lb" ? "lb" : "kg";
  return { itemCode, weight, unit, weightKg: Math.round((unit === "lb" ? weight * LB_TO_KG : weight) * 1000) / 1000 };
}

module.exports = { readScaleLabel };

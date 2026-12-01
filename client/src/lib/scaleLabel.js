// Scale-printed labels (item code + weight in one barcode), read with a product's own layout.
// Same rules as the server (server/src/lib/scaleLabel.js); used here for the test box in the product form.
const LB_TO_KG = 0.45359237;

export const DEFAULT_LAYOUT = { prefix: "2", itemCode: "", itemStart: 1, itemLength: 5, weightStart: 6, weightLength: 5, decimals: 3, unit: "kg" };

export function readScaleLabel(code, f, { ignoreItemCode = false } = {}) {
  if (!f || !code) return null;
  const n = (v) => Number(v) || 0;
  const [itemStart, itemLength, weightStart, weightLength, decimals] = [n(f.itemStart), n(f.itemLength), n(f.weightStart), n(f.weightLength), n(f.decimals)];
  if (f.prefix && !code.startsWith(f.prefix)) return { error: `It doesn't start with ${f.prefix}` };
  if (itemLength <= 0 || weightLength <= 0) return { error: "Set the lengths" };
  if (code.length < Math.max(itemStart + itemLength, weightStart + weightLength)) return { error: "The code is too short for these positions" };
  const itemCode = code.slice(itemStart, itemStart + itemLength);
  const digits = code.slice(weightStart, weightStart + weightLength);
  if (!/^\d+$/.test(digits)) return { error: "The weight part isn't digits" };
  if (!ignoreItemCode && f.itemCode && itemCode !== String(f.itemCode)) return { error: `The item code in it is ${itemCode}, not ${f.itemCode}`, itemCode };
  const weight = Number(digits) / 10 ** decimals;
  const unit = f.unit === "lb" ? "lb" : "kg";
  return { itemCode, weight, unit, weightKg: Math.round((unit === "lb" ? weight * LB_TO_KG : weight) * 1000) / 1000 };
}

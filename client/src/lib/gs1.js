// Reads GS1-128 labels: the long barcodes on supplier cartons that pack several facts into one
// code, e.g.  01 90076338246802  3201 000552  11 261110  21 0102006281
//   (01) product code (GTIN-14)   (320n) net weight in pounds   (11) production date   (21) serial
// Each fact starts with a 2-4 digit "application identifier" (AI).

const LB_TO_KG = 0.45359237;

// How long each application identifier (AI) is, and how long its value is.
// From the GS1 General Specifications: the first two digits decide the AI's own length;
// some values always have the same length, all others run up to a separator (FNC1 / GS) or the end.
const AI_LENGTH = (two) => {
  const n = Number(two);
  if (n <= 22 || n === 30 || n === 37 || n >= 90) return 2;
  if ((n >= 23 && n <= 25) || (n >= 40 && n <= 42) || n === 71) return 3;
  return 4; // 31-36, 39, 43, 70, 72, 80-89 ...
};
// values of a fixed length, by AI prefix
const FIXED_VALUE = { "00": 18, "01": 14, "02": 14, "03": 14, "04": 16, "11": 6, "12": 6, "13": 6, "14": 6, "15": 6, "16": 6, "17": 6, "18": 6, "19": 6, "20": 2, "41": 13 };
const fixedLength = (ai) => {
  if (/^3[1-6]/.test(ai)) return 6; // weights and measures: 6 digits, the 4th AI digit is the decimals
  return FIXED_VALUE[ai.slice(0, 2)] ?? null;
};
const VARIABLE_MAX = (ai) => (ai.startsWith("24") || ai.startsWith("25") || ai.startsWith("40") || ai.startsWith("42") || ai.startsWith("7") || ai.startsWith("8") || ai.startsWith("9") ? 90 : 30);
const GS = "\x1d"; // the separator that follows a variable-length value

// AIs that appear on real labels; used to judge where a value ends when a scanner leaves out the separator
const KNOWN_START = /^(0[0-4]|1[0-7]|2[0-2]|3[0-6]\d\d|30|37|39\d\d|4[0-2]\d|7\d{2,3}|8\d{3}|9\d)/;

export function gtinCheckDigitOk(gtin) {
  if (!/^\d{8}$|^\d{12,14}$/.test(gtin)) return false;
  const digits = gtin.split("").map(Number);
  const check = digits.pop();
  let sum = 0;
  digits.reverse().forEach((d, i) => (sum += d * (i % 2 === 0 ? 3 : 1)));
  return (10 - (sum % 10)) % 10 === check;
}

// Splits the code into its fields, from position i. Returns null when it doesn't read as GS1.
// When a variable-length value has no separator after it (some scanners drop it), every possible
// end is tried and the one that lets the rest read cleanly is kept.
function readFrom(s, i, depth = 0) {
  if (depth > 20) return null;
  while (s[i] === GS) i++;
  if (i >= s.length) return {};
  const two = s.slice(i, i + 2);
  if (!/^\d\d$/.test(two)) return null;
  const ai = s.slice(i, i + AI_LENGTH(two));
  if (!/^\d+$/.test(ai) || ai.length < AI_LENGTH(two)) return null;
  let at = i + ai.length;
  const fixed = fixedLength(ai);
  if (fixed) {
    const value = s.slice(at, at + fixed);
    if (value.length < fixed || !/^\d+$/.test(value)) return null;
    const rest = readFrom(s, at + fixed, depth + 1);
    return rest ? { [ai]: value, ...rest } : null;
  }
  const max = VARIABLE_MAX(ai);
  const sep = s.indexOf(GS, at);
  if (sep >= 0) {
    const value = s.slice(at, sep);
    if (!value || value.length > max) return null;
    const rest = readFrom(s, sep + 1, depth + 1);
    return rest ? { [ai]: value, ...rest } : null;
  }
  // no separator: the value may run to the end, or stop where another field begins
  const tail = s.length - at;
  if (tail > 0 && tail <= max && !/[^\x20-\x7e]/.test(s.slice(at))) {
    // prefer a split that reads the rest as GS1 fields (a weight or a date after a lot number)
    for (let len = 1; len < Math.min(tail, max); len++) {
      if (!KNOWN_START.test(s.slice(at + len))) continue;
      const rest = readFrom(s, at + len, depth + 1);
      if (rest && Object.keys(rest).some((k) => fixedLength(k))) return { [ai]: s.slice(at, at + len), ...rest };
    }
    return { [ai]: s.slice(at) };
  }
  return null;
}

function parseFields(raw) {
  // scanners sometimes prefix a symbology identifier such as "]C1", or type the separator as "<GS>"
  const s = String(raw || "")
    .trim()
    .replace(/^\][A-Za-z]\d/, "")
    .replace(/<GS>|\u241d|~1/gi, GS);
  if (!s) return null;

  // human-readable form: (01)90076338246802(3201)000552 ...
  if (s.includes("(")) {
    const fields = {};
    for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) fields[m[1]] = m[2].replace(new RegExp(GS, "g"), "").replace(/\s+/g, ""); // printed text has spaces, the barcode does not
    return Object.keys(fields).length ? fields : null;
  }
  // only digits, letters and separators; anything else isn't a GS1 code
  if (!/^[\x1d\x20-\x7e]+$/.test(s)) return null;
  return readFrom(s, 0);
}

function toDate(yymmdd) {
  if (!/^\d{6}$/.test(yymmdd || "")) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const year = yy <= 50 ? 2000 + yy : 1900 + yy;
  const day = yymmdd.slice(4);
  return `${year}-${yymmdd.slice(2, 4)}${day === "00" ? "" : `-${day}`}`;
}

function measure(fields, prefix) {
  for (let decimals = 0; decimals <= 5; decimals++) {
    const v = fields[`${prefix}${decimals}`];
    if (v) return Number(v) / Math.pow(10, decimals);
  }
  return null;
}

// Returns null unless this really is a GS1 label with a valid product code in it.
export function parseGs1(raw) {
  const fields = parseFields(raw);
  const gtin = fields?.["01"] || fields?.["02"];
  if (!gtin || gtin.length !== 14 || !gtinCheckDigitOk(gtin)) return null;

  const netKg = measure(fields, "310");
  const netLb = measure(fields, "320");
  return {
    gtin,
    netWeightKg: netKg ?? (netLb != null ? netLb * LB_TO_KG : null),
    netWeightLb: netLb ?? (netKg != null ? netKg / LB_TO_KG : null),
    weightFromLb: netKg == null && netLb != null,
    lot: fields["10"] || null,
    serial: fields["21"] || null,
    count: fields["37"] ? Number(fields["37"]) : null,
    productionDate: toDate(fields["11"]),
    packDate: toDate(fields["13"]),
    bestBefore: toDate(fields["15"]),
    expiry: toDate(fields["17"]),
  };
}

// The same product can be saved with its barcode written a few different ways
export function gtinVariants(gtin) {
  const variants = [gtin, gtin.replace(/^0+/, "")];
  if (gtin.startsWith("0")) variants.push(gtin.slice(1));
  return [...new Set(variants.filter(Boolean))];
}

const round2 = (n) => Math.round(n * 100) / 100;

// How much stock one label adds. Products counted in KG take the label's net weight;
// otherwise the label's piece count, if it has one. null = use the "Qty per scan" box.
export function gs1Quantity(product, info) {
  if (product?.unit === "KG" && info.netWeightKg != null) return { quantity: round2(info.netWeightKg), unit: "kg" };
  if (info.count != null && info.count > 0) return { quantity: info.count, unit: product?.unit ? product.unit.toLowerCase() : "" };
  return { quantity: null, unit: "" };
}

export function describeGs1(info) {
  const bits = [`case label ${info.gtin}`];
  if (info.netWeightLb != null && info.weightFromLb) bits.push(`net ${round2(info.netWeightLb)} lb (${round2(info.netWeightKg)} kg)`);
  else if (info.netWeightKg != null) bits.push(`net ${round2(info.netWeightKg)} kg`);
  if (info.count != null) bits.push(`${info.count} pcs`);
  if (info.lot) bits.push(`lot ${info.lot}`);
  if (info.productionDate) bits.push(`produced ${info.productionDate}`);
  if (info.expiry) bits.push(`expires ${info.expiry}`);
  if (info.serial) bits.push(`serial ${info.serial}`);
  return bits.join(" · ");
}

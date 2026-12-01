import { useState } from "react";
import { DEFAULT_LAYOUT, readScaleLabel } from "../lib/scaleLabel";

// A product's own scale-label layout: where the item code and the weight sit in the barcode its
// scale (or supplier) prints. value = the layout, or null when the product has no scale labels.
export default function ScaleLabelEditor({ value, onChange, barcode }) {
  const [sample, setSample] = useState("");
  const on = Boolean(value);
  const f = value || DEFAULT_LAYOUT;
  const set = (patch) => onChange({ ...f, ...patch });

  // paste a real label first: we guess the item code from it
  function useSample() {
    const read = readScaleLabel(sample.trim(), { ...f, itemCode: "" }, { ignoreItemCode: true });
    if (read && !read.error) set({ itemCode: read.itemCode });
  }

  const tested = sample.trim() ? readScaleLabel(sample.trim(), f) : null;
  const num = (key, props = {}) => (
    <label className="block text-xs text-gray-600 dark:text-gray-400">
      {props.label}
      <input type="number" min={props.min ?? 0} max={props.max ?? 60} value={f[key]} onChange={(e) => set({ [key]: e.target.value === "" ? "" : Number(e.target.value) })} className="input w-full mt-1" />
    </label>
  );

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3 space-y-3">
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => onChange(e.target.checked ? { ...DEFAULT_LAYOUT, itemCode: /^\d{4,14}$/.test(barcode || "") ? barcode : "" } : null)}
          className="mt-0.5 h-4 w-4 rounded border-gray-300 dark:border-gray-600 text-brand-500 focus:ring-brand-500"
        />
        <span>
          <span className="block text-sm font-medium text-gray-800 dark:text-gray-200">Scale label</span>
          <span className="block text-xs text-gray-500 dark:text-gray-400">This product comes with labels printed by a scale: one barcode with an item code and the weight.</span>
        </span>
      </label>

      {on && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <label className="block text-xs text-gray-600 dark:text-gray-400">
              Starts with
              <input value={f.prefix} maxLength={5} onChange={(e) => set({ prefix: e.target.value.replace(/\D/g, "") })} placeholder="2" className="input w-full mt-1 font-mono" />
            </label>
            <label className="block text-xs text-gray-600 dark:text-gray-400">
              Item code in the label
              <input value={f.itemCode} maxLength={30} onChange={(e) => set({ itemCode: e.target.value.replace(/\D/g, "") })} placeholder="12345" className="input w-full mt-1 font-mono" />
            </label>
            <label className="block text-xs text-gray-600 dark:text-gray-400">
              Weight in
              <select value={f.unit} onChange={(e) => set({ unit: e.target.value })} className="input w-full mt-1">
                <option value="kg">kg</option>
                <option value="lb">lb (converted to kg)</option>
              </select>
            </label>
            {num("itemStart", { label: "Item code starts at" })}
            {num("itemLength", { label: "Item code length", min: 1, max: 30 })}
            {num("decimals", { label: "Decimals in weight", max: 4 })}
            {num("weightStart", { label: "Weight starts at" })}
            {num("weightLength", { label: "Weight length", min: 1, max: 8 })}
          </div>
          <p className="text-[11px] text-gray-500 dark:text-gray-400">Positions count from 0: in 2123450085003 the “2” is at 0 and the item code 12345 starts at 1.</p>

          <div className="rounded-lg bg-gray-50 dark:bg-gray-900/50 p-2.5 space-y-1.5">
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-300">Try a label (scan or type one)</label>
            <div className="flex gap-2">
              <input value={sample} onChange={(e) => setSample(e.target.value)} placeholder="e.g. 2123450085003" className="input flex-1 min-w-0 font-mono" />
              {!f.itemCode && sample.trim() && (
                <button type="button" onClick={useSample} className="btn-secondary btn-sm shrink-0">
                  Take item code
                </button>
              )}
            </div>
            {tested &&
              (tested.error ? (
                <p className="text-xs text-red-600 dark:text-red-400">{tested.error}</p>
              ) : (
                <p className="text-xs text-green-700 dark:text-green-400">
                  Item <span className="font-mono font-semibold">{tested.itemCode}</span> · weight{" "}
                  <span className="font-semibold">
                    {tested.weight} {tested.unit}
                  </span>
                  {tested.unit === "lb" && ` = ${tested.weightKg} kg`}
                </p>
              ))}
          </div>
        </>
      )}
    </div>
  );
}

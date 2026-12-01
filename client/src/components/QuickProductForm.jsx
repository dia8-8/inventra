import { useState } from "react";
import api from "../api/client";
import Modal from "./Modal";
import { errorMessage } from "../context/NotifyContext";
import { useCategories, reloadCategories } from "../lib/categories";
import { useStorageAreas } from "../lib/storageAreas";
import { UNITS, unitName } from "../lib/units";
import { barcodeType } from "../lib/barcodeType";

// A new product made straight from a scanned code that no product has yet.
// code = the barcode to save on it; gs1 = what a supplier case label said (weight, dates ...), if it was one.
export default function QuickProductForm({ code, gs1, describe, onClose, onCreated }) {
  const categories = useCategories();
  const areas = useStorageAreas();
  // a case label with a weight: sold by the kg, counted in boxes too
  const weighed = gs1?.netWeightKg != null;
  const [form, setForm] = useState({
    name: "",
    category: "",
    newCategory: null, // null = decide once the category list has loaded
    unit: weighed ? "KG" : "PIECE",
    packUnit: weighed ? "BOX" : "",
    costPrice: "",
    sellingPrice: "",
    storageAreaId: "",
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  // the list loads after the form opens: until a choice is made, follow it
  const isNew = form.newCategory ?? categories.length === 0;
  const category = isNew ? form.category : form.category || categories[0]?.name || "";
  const label = "block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1";

  async function submit(e) {
    e.preventDefault();
    setError("");
    setSaving(true);
    try {
      const { data } = await api.post("/products", {
        name: form.name.trim(),
        category: category.trim(),
        unit: form.unit,
        packUnit: form.packUnit || null,
        costPrice: Number(form.costPrice) || 0,
        sellingPrice: Number(form.sellingPrice) || 0,
        stockQty: 0, // the stock comes from the scanned list
        packStock: 0,
        barcode: code,
        storageAreaId: form.storageAreaId || null,
      });
      reloadCategories();
      onCreated(data);
    } catch (err) {
      setError(errorMessage(err, "Couldn't create the product"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="New product" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div className="rounded-lg bg-gray-50 dark:bg-gray-900/50 px-3 py-2 text-xs text-gray-600 dark:text-gray-300">
          Barcode <span className="font-mono font-semibold break-all">{code}</span> <span className="text-gray-400">({barcodeType(code)})</span>
          {describe && <div className="mt-0.5 text-gray-500 dark:text-gray-400">{describe}</div>}
        </div>
        {error && <div className="bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm px-3 py-2 rounded-lg">{error}</div>}

        <div>
          <label className={label}>Name</label>
          <input required autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Grain-fed chicken, tied 16/cs" className="input w-full" />
        </div>

        <div>
          <label className={label}>Category</label>
          {isNew ? (
            <div className="flex gap-2">
              <input required value={form.category} onChange={(e) => set({ category: e.target.value })} placeholder="e.g. Chicken" className="input flex-1 min-w-0" />
              {categories.length > 0 && (
                <button type="button" onClick={() => set({ newCategory: false, category: categories[0].name })} className="btn-ghost btn-sm shrink-0">
                  Pick one
                </button>
              )}
            </div>
          ) : (
            <select
              required
              value={category}
              onChange={(e) => (e.target.value === "__new" ? set({ newCategory: true, category: "" }) : set({ category: e.target.value }))}
              className="input w-full"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
              <option value="__new">+ New category…</option>
            </select>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label}>Counted in</label>
            <select value={form.unit} onChange={(e) => set({ unit: e.target.value, packUnit: form.packUnit === e.target.value ? "" : form.packUnit })} className="input w-full">
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {unitName(u)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>Also count in</label>
            <select value={form.packUnit} onChange={(e) => set({ packUnit: e.target.value })} className="input w-full">
              <option value="">Nothing else</option>
              {UNITS.filter((u) => u !== form.unit).map((u) => (
                <option key={u} value={u}>
                  {unitName(u)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>Cost price</label>
            <input type="number" min="0" step="0.01" inputMode="decimal" value={form.costPrice} onChange={(e) => set({ costPrice: e.target.value })} placeholder="0.00" className="input w-full" />
          </div>
          <div>
            <label className={label}>Selling price</label>
            <input type="number" min="0" step="0.01" inputMode="decimal" value={form.sellingPrice} onChange={(e) => set({ sellingPrice: e.target.value })} placeholder="0.00" className="input w-full" />
          </div>
        </div>
        <p className="-mt-1 text-xs text-gray-500 dark:text-gray-400">Prices are per {unitName(form.unit, 1)}. You can fill them in later on the Products page.</p>

        {areas.length > 0 && (
          <div>
            <label className={label}>Storage</label>
            <select value={form.storageAreaId} onChange={(e) => set({ storageAreaId: e.target.value })} className="input w-full">
              <option value="">Not set</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.temperature ? ` (${a.temperature})` : ""}
                </option>
              ))}
            </select>
          </div>
        )}

        <button type="submit" disabled={saving || !form.name.trim() || !category.trim()} className="btn-primary w-full !py-2.5">
          {saving ? "Creating…" : "Create product & add to the list"}
        </button>
      </form>
    </Modal>
  );
}

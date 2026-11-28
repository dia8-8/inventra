import { useState } from "react";
import api from "../api/client";
import Modal from "./Modal";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { COLOR_OPTIONS, COLOR_KEYS, colorForCategory } from "../lib/categoryColor";
import { reloadCategories, useCategories } from "../lib/categories";

// Add, rename, recolor, reorder and remove product categories
export default function CategoryManager({ onClose, onChanged }) {
  const notify = useNotify();
  const categories = useCategories();
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState(null); // { id, name, color }
  const [removing, setRemoving] = useState(null); // { category, moveTo }
  const [busy, setBusy] = useState(false);

  async function run(fn, success) {
    setBusy(true);
    try {
      await fn();
      await reloadCategories();
      onChanged?.();
      if (success) notify.success(success);
      return true;
    } catch (err) {
      notify.error(errorMessage(err, "Something went wrong"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    if (await run(() => api.post("/categories", { name }), `Added ${name}`)) setNewName("");
  }

  async function saveEdit(e) {
    e.preventDefault();
    if (await run(() => api.patch(`/categories/${editing.id}`, { name: editing.name, color: editing.color || null }), "Category saved")) setEditing(null);
  }

  async function move(index, delta) {
    const ids = categories.map((c) => c.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + delta, 0, id);
    await run(() => api.put("/categories/order", { ids }));
  }

  async function remove() {
    const { category, moveTo } = removing;
    const query = category.productCount > 0 ? `?moveTo=${encodeURIComponent(moveTo)}` : "";
    if (await run(() => api.delete(`/categories/${category.id}${query}`), `Removed ${category.name}`)) setRemoving(null);
  }

  return (
    <Modal title="Product categories" onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-4">
        <form onSubmit={add} className="flex gap-2">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={40} placeholder="New category, e.g. Lamb" className="input flex-1 min-w-0" />
          <button type="submit" disabled={busy || !newName.trim()} className="btn-primary shrink-0">
            Add
          </button>
        </form>

        {categories.length === 0 && <p className="text-sm text-gray-500 dark:text-gray-400">No categories yet. Add one above, or type a new one when you add a product.</p>}

        <ul className="divide-y divide-gray-100 dark:divide-gray-700 rounded-xl border border-gray-100 dark:border-gray-700">
          {categories.map((cat, i) => (
            <li key={cat.id} className="p-3">
              {editing?.id === cat.id ? (
                <form onSubmit={saveEdit} className="space-y-2">
                  <input autoFocus value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} maxLength={40} className="input w-full" aria-label="Category name" />
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Color">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!editing.color}
                      onClick={() => setEditing({ ...editing, color: "" })}
                      className={`h-7 px-2 rounded-full text-[11px] border ${!editing.color ? "border-brand-500 text-brand-600 dark:text-brand-300" : "border-gray-200 dark:border-gray-600 text-gray-500"}`}
                    >
                      Auto
                    </button>
                    {COLOR_KEYS.map((k) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={editing.color === k}
                        aria-label={k}
                        onClick={() => setEditing({ ...editing, color: k })}
                        className={`h-7 w-7 rounded-full ${COLOR_OPTIONS[k].dot} ${editing.color === k ? "ring-2 ring-offset-2 ring-brand-500 dark:ring-offset-gray-800" : ""}`}
                      />
                    ))}
                  </div>
                  {editing.name.trim() !== cat.name && cat.productCount > 0 && (
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      The {cat.productCount} product{cat.productCount === 1 ? "" : "s"} in it move to the new name.
                    </p>
                  )}
                  <div className="flex gap-2 justify-end">
                    <button type="button" onClick={() => setEditing(null)} className="btn-ghost btn-sm">
                      Cancel
                    </button>
                    <button type="submit" disabled={busy || !editing.name.trim()} className="btn-primary btn-sm">
                      Save
                    </button>
                  </div>
                </form>
              ) : removing?.category.id === cat.id ? (
                <div className="space-y-2">
                  {cat.productCount > 0 ? (
                    <>
                      <p className="text-sm dark:text-gray-200">
                        Move its {cat.productCount} product{cat.productCount === 1 ? "" : "s"} to:
                      </p>
                      <select value={removing.moveTo} onChange={(e) => setRemoving({ ...removing, moveTo: e.target.value })} className="input w-full">
                        <option value="">Choose a category…</option>
                        {categories
                          .filter((c) => c.id !== cat.id)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </>
                  ) : (
                    <p className="text-sm dark:text-gray-200">Remove “{cat.name}”? No products use it.</p>
                  )}
                  <div className="flex gap-2 justify-end">
                    <button type="button" onClick={() => setRemoving(null)} className="btn-ghost btn-sm">
                      Cancel
                    </button>
                    <button type="button" onClick={remove} disabled={busy || (cat.productCount > 0 && !removing.moveTo)} className="btn-danger btn-sm">
                      Remove
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  <span className={`h-3 w-3 rounded-full shrink-0 ${colorForCategory(cat.name).dot}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium truncate dark:text-gray-100">{cat.name}</div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {cat.productCount} product{cat.productCount === 1 ? "" : "s"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button type="button" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${cat.name} up`} className="btn-ghost !p-1.5 disabled:opacity-30">
                      ↑
                    </button>
                    <button type="button" disabled={busy || i === categories.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${cat.name} down`} className="btn-ghost !p-1.5 disabled:opacity-30">
                      ↓
                    </button>
                    <button type="button" onClick={() => setEditing({ id: cat.id, name: cat.name, color: cat.color || "" })} className="btn-secondary btn-sm">
                      Edit
                    </button>
                    <button type="button" onClick={() => setRemoving({ category: cat, moveTo: "" })} aria-label={`Remove ${cat.name}`} className="btn-ghost !p-1.5 text-gray-400 hover:text-red-500">
                      ✕
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-gray-400 dark:text-gray-500">The order here is the order used in lists and when picking products on an order.</p>
      </div>
    </Modal>
  );
}

import { useState } from "react";
import api from "../api/client";
import Modal from "./Modal";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { STARTER_AREAS, STORAGE_KINDS, StorageIcon, kindOf, reloadStorageAreas, useStorageAreas } from "../lib/storageAreas";

const empty = { name: "", kind: "FRIDGE", temperature: STORAGE_KINDS.FRIDGE.temp };

// Add, edit, reorder and remove storage areas (fridge, freezer, dry storage ...)
export default function StorageManager({ onClose, onChanged }) {
  const notify = useNotify();
  const areas = useStorageAreas();
  const [draft, setDraft] = useState(empty);
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null); // { area, moveTo }
  const [busy, setBusy] = useState(false);

  async function run(fn, success) {
    setBusy(true);
    try {
      await fn();
      await reloadStorageAreas();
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
    if (await run(() => api.post("/storage-areas", draft), `Added ${draft.name.trim()}`)) setDraft(empty);
  }

  async function addStarters() {
    await run(async () => {
      for (const a of STARTER_AREAS) await api.post("/storage-areas", a);
    }, "Added Fridge, Freezer and Dry storage");
  }

  async function saveEdit(e) {
    e.preventDefault();
    if (await run(() => api.patch(`/storage-areas/${editing.id}`, { name: editing.name, kind: editing.kind, temperature: editing.temperature }), "Saved")) setEditing(null);
  }

  async function move(index, delta) {
    const ids = areas.map((a) => a.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + delta, 0, id);
    await run(() => api.put("/storage-areas/order", { ids }));
  }

  async function remove() {
    const { area, moveTo } = removing;
    if (await run(() => api.delete(`/storage-areas/${area.id}${moveTo ? `?moveTo=${encodeURIComponent(moveTo)}` : ""}`), `Removed ${area.name}`)) setRemoving(null);
  }

  const fields = (value, onChange) => (
    <div className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_9rem_6.5rem] gap-2">
      <input value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} maxLength={40} placeholder="Name, e.g. Walk-in cooler" aria-label="Name" className="input min-w-0 col-span-2 sm:col-span-1" />
      <select
        value={value.kind}
        onChange={(e) => onChange({ ...value, kind: e.target.value, temperature: value.temperature && value.temperature !== kindOf(value).temp ? value.temperature : STORAGE_KINDS[e.target.value].temp })}
        aria-label="Type"
        className="input"
      >
        {Object.entries(STORAGE_KINDS).map(([k, v]) => (
          <option key={k} value={k}>
            {v.label}
          </option>
        ))}
      </select>
      <input value={value.temperature || ""} onChange={(e) => onChange({ ...value, temperature: e.target.value })} maxLength={20} placeholder="Temp." aria-label="Temperature" className="input min-w-0" />
    </div>
  );

  return (
    <Modal title="Storage areas" onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-4">
        <p className="text-sm text-gray-500 dark:text-gray-400">Where your stock is kept. Inventory groups products by storage area first, then by category.</p>

        {areas.length === 0 && (
          <div className="rounded-xl bg-gray-50 dark:bg-gray-900/40 p-3 flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm text-gray-600 dark:text-gray-300">No storage areas yet.</span>
            <button type="button" onClick={addStarters} disabled={busy} className="btn-secondary btn-sm">
              Add Fridge, Freezer and Dry storage
            </button>
          </div>
        )}

        <form onSubmit={add} className="space-y-2">
          {fields(draft, setDraft)}
          <div className="flex justify-end">
            <button type="submit" disabled={busy || !draft.name.trim()} className="btn-primary btn-sm">
              Add storage area
            </button>
          </div>
        </form>

        {areas.length > 0 && (
          <ul className="divide-y divide-gray-100 dark:divide-gray-700 rounded-xl border border-gray-100 dark:border-gray-700">
            {areas.map((a, i) => (
              <li key={a.id} className="p-3">
                {editing?.id === a.id ? (
                  <form onSubmit={saveEdit} className="space-y-2">
                    {fields(editing, setEditing)}
                    <div className="flex gap-2 justify-end">
                      <button type="button" onClick={() => setEditing(null)} className="btn-ghost btn-sm">
                        Cancel
                      </button>
                      <button type="submit" disabled={busy || !editing.name.trim()} className="btn-primary btn-sm">
                        Save
                      </button>
                    </div>
                  </form>
                ) : removing?.area.id === a.id ? (
                  <div className="space-y-2">
                    <p className="text-sm dark:text-gray-200">
                      Remove “{a.name}”?
                      {a.productCount > 0 && ` Its ${a.productCount} product${a.productCount === 1 ? "" : "s"} can move to:`}
                    </p>
                    {a.productCount > 0 && (
                      <select value={removing.moveTo} onChange={(e) => setRemoving({ ...removing, moveTo: e.target.value })} className="input w-full">
                        <option value="">Nowhere (storage not set)</option>
                        {areas
                          .filter((x) => x.id !== a.id)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </select>
                    )}
                    <div className="flex gap-2 justify-end">
                      <button type="button" onClick={() => setRemoving(null)} className="btn-ghost btn-sm">
                        Cancel
                      </button>
                      <button type="button" onClick={remove} disabled={busy} className="btn-danger btn-sm">
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <span className={`h-8 w-8 shrink-0 rounded-lg flex items-center justify-center ${kindOf(a).chip}`}>
                      <StorageIcon kind={a.kind} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate dark:text-gray-100">
                        {a.name}
                        {a.temperature && <span className="ml-1.5 text-xs font-normal text-gray-500 dark:text-gray-400">{a.temperature}</span>}
                      </div>
                      <div className="text-xs text-gray-500 dark:text-gray-400">
                        {kindOf(a).label} · {a.productCount} product{a.productCount === 1 ? "" : "s"}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${a.name} up`} className="btn-ghost !p-1.5 disabled:opacity-30">
                        ↑
                      </button>
                      <button type="button" disabled={busy || i === areas.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${a.name} down`} className="btn-ghost !p-1.5 disabled:opacity-30">
                        ↓
                      </button>
                      <button type="button" onClick={() => setEditing({ id: a.id, name: a.name, kind: a.kind, temperature: a.temperature || "" })} className="btn-secondary btn-sm">
                        Edit
                      </button>
                      <button type="button" onClick={() => setRemoving({ area: a, moveTo: "" })} aria-label={`Remove ${a.name}`} className="btn-ghost !p-1.5 text-gray-400 hover:text-red-500">
                        ✕
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

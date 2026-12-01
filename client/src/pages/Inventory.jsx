import { useEffect, useState } from "react";
import api from "../api/client";
import { useAuth } from "../context/AuthContext";
import { Skeleton } from "../components/ui";
import { useNotify, errorMessage } from "../context/NotifyContext";
import Modal from "../components/Modal";
import { productColor, colorForCategory, groupByCategory } from "../lib/categoryColor";
import { useCategories } from "../lib/categories";
import { useStorageAreas, reloadStorageAreas, kindOf, StorageIcon } from "../lib/storageAreas";
import StorageManager from "../components/StorageManager";
import { stockText, perPack, amount, unitName } from "../lib/units";

const NOT_SET = "__none";
const chip = (on) =>
  `shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${on ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900" : "bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700"}`;

const TYPE_LABELS = { IN: "Incoming stock", OUT: "Sale", ADJUSTMENT: "Adjustment", WASTE: "Waste / damaged", PRODUCTION: "Production", TRANSFER: "Moved" };
const r2 = (n) => Math.round(Number(n) * 100) / 100;

export default function Inventory() {
  const notify = useNotify();
  const { can } = useAuth();
  const [products, setProducts] = useState([]);
  const [movements, setMovements] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modalProduct, setModalProduct] = useState(null);
  const [moving, setMoving] = useState(null); // { product, from, to, quantity, packQty }
  const [form, setForm] = useState({ type: "IN", quantity: "", packQty: "", reason: "", supplierId: "" });
  const [error, setError] = useState("");
  const categories = useCategories();
  const [categoryFilter, setCategoryFilter] = useState("");
  const [onlyLow, setOnlyLow] = useState(false);
  const areas = useStorageAreas();
  const [areaFilter, setAreaFilter] = useState(""); // "" = all, an area id, or NOT_SET
  const [showStorage, setShowStorage] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [moveTo, setMoveTo] = useState("");
  const canOrganize = can("products.edit");

  function load() {
    setLoading(true);
    Promise.all([api.get("/products"), api.get("/inventory/movements")])
      .then(([p, m]) => {
        setProducts(p.data);
        setMovements(m.data);
      })
      .finally(() => setLoading(false));
  }

  useEffect(load, []);
  useEffect(() => {
    if (!can("inventory.adjust")) return;
    api
      .get("/suppliers")
      .then(({ data }) => setSuppliers(data))
      .catch(() => {});
  }, []);

  function openMovement(product, area = "") {
    setForm({ type: "IN", quantity: "", packQty: "", reason: "", supplierId: product.supplierId || "", area: area === NOT_SET ? "" : area || "" });
    setError("");
    setModalProduct(product);
  }

  // production: what was made is added (+), what was used up is taken out (−)
  const produce = (v) => {
    const n = Number(v) || 0;
    if (form.type === "PRODUCTION_IN") return Math.abs(n);
    if (form.type === "PRODUCTION_OUT") return -Math.abs(n);
    return n;
  };

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      await api.post("/inventory/movements", {
        productId: modalProduct.id,
        ...form,
        type: form.type.startsWith("PRODUCTION") ? "PRODUCTION" : form.type,
        quantity: produce(form.quantity),
        packQty: modalProduct.packUnit && form.packQty !== "" ? produce(form.packQty) : null,
        supplierId: form.type === "IN" ? form.supplierId || null : null,
        storageAreaId: form.area || null,
      });
      notify.success(`Stock updated for ${modalProduct.name}`);
      setModalProduct(null);
      load();
    } catch (err) {
      setError(err.response?.data?.error || "Something went wrong");
    }
  }

  async function submitMove(e) {
    e.preventDefault();
    try {
      await api.post("/inventory/transfer", {
        productId: moving.product.id,
        fromStorageAreaId: moving.from || null,
        toStorageAreaId: moving.to || null,
        quantity: Number(moving.quantity) || 0,
        packQty: moving.product.packUnit ? Number(moving.packQty) || 0 : null,
      });
      notify.success(`Moved ${moving.product.name}`);
      setMoving(null);
      load();
    } catch (err) {
      notify.error(errorMessage(err, "Couldn't move the stock"));
    }
  }

  const isLow = (p) => Number(p.stockQty) <= Number(p.lowStockThreshold);
  const lowStock = products.filter(isLow);
  const known = new Set(areas.map((a) => a.id));
  const areaOf = (p) => (p.storageAreaId && known.has(p.storageAreaId) ? p.storageAreaId : NOT_SET);
  const areaName = (id) => (id && id !== NOT_SET ? areas.find((a) => a.id === id)?.name || "?" : "Not placed");
  // where a product's stock is: one place per storage area holding some, plus what isn't placed
  const placesOf = (p) => {
    if (!areas.length) return [{ area: NOT_SET, qty: Number(p.stockQty), pack: Number(p.packStock) }];
    const locs = (p.locations || []).filter((l) => known.has(l.storageAreaId) && (Number(l.qty) > 0 || Number(l.packQty) > 0));
    const places = locs.map((l) => ({ area: l.storageAreaId, qty: Number(l.qty), pack: Number(l.packQty) }));
    const loose = { area: NOT_SET, qty: r2(Number(p.stockQty) - places.reduce((t, x) => t + x.qty, 0)), pack: r2(Number(p.packStock) - places.reduce((t, x) => t + x.pack, 0)) };
    if (loose.qty > 0 || loose.pack > 0) places.push(loose);
    // nothing in stock: shown under its main area
    if (!places.length) places.push({ area: areaOf(p), qty: 0, pack: 0 });
    return places;
  };
  const entries = products.flatMap((p) => {
    const places = placesOf(p);
    return places.map((place) => ({ ...p, key: `${p.id}|${place.area}`, place, others: places.filter((x) => x !== place).map((x) => areaName(x.area)) }));
  });
  const inArea = (e) => !areaFilter || e.place.area === areaFilter;
  const inAreaEntries = entries.filter(inArea);
  const shown = inAreaEntries.filter((p) => (!categoryFilter || p.category === categoryFilter) && (!onlyLow || isLow(p)));
  const distinct = (list) => new Set(list.map((e) => e.id)).size;
  const countIn = (name) => distinct(inAreaEntries.filter((p) => p.category === name));
  const lowIn = (name) => distinct(inAreaEntries.filter((p) => p.category === name && isLow(p)));
  const notSetCount = distinct(entries.filter((e) => e.place.area === NOT_SET));

  // storage area > category > product. Without any storage areas there is a single section.
  const sections = areas.length
    ? [...areas.map((a) => ({ key: a.id, area: a })), { key: NOT_SET, area: null }]
        .map((sec) => ({ ...sec, list: shown.filter((e) => e.place.area === sec.key) }))
        .filter((sec) => sec.list.length)
    : [{ key: "all", area: null, list: shown }];

  function togglePick(ids, on) {
    setPicked((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });
  }

  async function movePicked() {
    try {
      const { data } = await api.post("/storage-areas/assign", { productIds: [...picked], storageAreaId: moveTo === NOT_SET ? null : moveTo });
      const where = moveTo === NOT_SET ? "no storage area" : areas.find((a) => a.id === moveTo)?.name;
      notify.success(`Moved ${data.updated} product${data.updated === 1 ? "" : "s"} to ${where}`);
      setPicked(new Set());
      setMoveTo("");
      load();
      reloadStorageAreas();
    } catch (err) {
      notify.error(errorMessage(err, "Couldn't move the products"));
    }
  }

  return (
    <div className={`space-y-6 ${organizing && picked.size ? "pb-24" : ""}`}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold dark:text-gray-100">Inventory</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">Stock levels and movement history</p>
        </div>
        {canOrganize && (
          <div className="flex gap-2">
            {areas.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setOrganizing((o) => !o);
                  setPicked(new Set());
                }}
                aria-pressed={organizing}
                className={organizing ? "btn-primary" : "btn-secondary"}
              >
                {organizing ? "Done organizing" : "Organize"}
              </button>
            )}
            <button type="button" onClick={() => setShowStorage(true)} className="btn-secondary">
              Storage areas
            </button>
          </div>
        )}
      </div>

      {lowStock.length > 0 && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/40 rounded-2xl p-4">
          <h2 className="text-sm font-semibold text-red-700 dark:text-red-400 mb-2">⚠️ Low stock ({lowStock.length})</h2>
          <div className="flex flex-wrap gap-2">
            {lowStock.map((p) => (
              <span key={p.id} className="text-xs bg-white dark:bg-gray-800 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-400 px-2.5 py-1 rounded-full">
                {p.name}: {stockText(p)}
              </span>
            ))}
          </div>
        </div>
      )}

      {areas.length === 0 && canOrganize && !loading && products.length > 0 && (
        <div className="rounded-2xl border border-dashed border-gray-300 dark:border-gray-600 p-4 flex items-center justify-between gap-3 flex-wrap">
          <p className="text-sm text-gray-600 dark:text-gray-300">Group your stock by where it is kept: fridge, freezer, dry storage…</p>
          <button type="button" onClick={() => setShowStorage(true)} className="btn-soft btn-sm">
            Set up storage areas
          </button>
        </div>
      )}

      <div className="space-y-2">
        {areas.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter by storage area">
            <button type="button" onClick={() => setAreaFilter("")} aria-pressed={!areaFilter} className={chip(!areaFilter)}>
              All storage
            </button>
            {areas.map((a) => (
              <button key={a.id} type="button" onClick={() => setAreaFilter(areaFilter === a.id ? "" : a.id)} aria-pressed={areaFilter === a.id} className={chip(areaFilter === a.id)}>
                <StorageIcon kind={a.kind} className="h-3.5 w-3.5" />
                {a.name}
                <span className="opacity-60">{a.productCount}</span>
              </button>
            ))}
            {notSetCount > 0 && (
              <button type="button" onClick={() => setAreaFilter(areaFilter === NOT_SET ? "" : NOT_SET)} aria-pressed={areaFilter === NOT_SET} className={chip(areaFilter === NOT_SET)}>
                Not placed <span className="opacity-60">{notSetCount}</span>
              </button>
            )}
          </div>
        )}

        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter by category">
          <button type="button" onClick={() => setCategoryFilter("")} aria-pressed={!categoryFilter} className={chip(!categoryFilter)}>
            All categories
          </button>
          {categories
            .filter((cat) => countIn(cat.name) > 0)
            .map((cat) => (
              <button key={cat.id} type="button" onClick={() => setCategoryFilter(categoryFilter === cat.name ? "" : cat.name)} aria-pressed={categoryFilter === cat.name} className={chip(categoryFilter === cat.name)}>
                <span className={`h-2 w-2 rounded-full ${colorForCategory(cat.name).dot}`} aria-hidden="true" />
                <span className="capitalize">{cat.name}</span>
                {lowIn(cat.name) > 0 && <span className="text-red-500">{lowIn(cat.name)} low</span>}
              </button>
            ))}
          <label className="shrink-0 inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 px-2 cursor-pointer">
            <input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} className="h-3.5 w-3.5 rounded border-gray-300 text-brand-500 focus:ring-brand-500" />
            Low stock only
          </label>
        </div>
      </div>

      {organizing && <p className="-mt-3 text-xs text-gray-500 dark:text-gray-400">Tick the products to move, then choose where they go at the bottom of the screen.</p>}

      <div className="space-y-4">
        {loading && (
          <div className="card p-4 space-y-3" role="status" aria-label="Loading">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        )}
        {!loading && products.length === 0 && <div className="card p-4 text-sm text-gray-500 dark:text-gray-400">No products yet.</div>}
        {!loading && products.length > 0 && shown.length === 0 && <div className="card p-4 text-sm text-gray-500 dark:text-gray-400">Nothing matches these filters.</div>}
        {!loading &&
          sections.map((sec) => {
            const low = sec.list.filter(isLow).length;
            const allPicked = sec.list.every((p) => picked.has(p.id));
            return (
              <section key={sec.key} className="card overflow-hidden" aria-label={sec.area ? sec.area.name : "Current stock"}>
                <div className="px-4 py-3 flex items-center gap-3 bg-gray-50 dark:bg-gray-900/60 border-b border-gray-100 dark:border-gray-700">
                  {organizing && (
                    <input type="checkbox" checked={allPicked} onChange={(e) => togglePick(sec.list.map((p) => p.id), e.target.checked)} aria-label={`Select everything in ${sec.area?.name || "this section"}`} className="h-4 w-4 rounded border-gray-300 text-brand-500 focus:ring-brand-500" />
                  )}
                  {sec.area && (
                    <span className={`h-8 w-8 shrink-0 rounded-lg flex items-center justify-center ${kindOf(sec.area).chip}`}>
                      <StorageIcon kind={sec.area.kind} />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-semibold dark:text-gray-100">
                      {sec.area ? sec.area.name : areas.length ? "Not placed" : "Current Stock"}
                      {sec.area?.temperature && <span className="ml-2 text-xs font-normal text-gray-500 dark:text-gray-400">{sec.area.temperature}</span>}
                    </h2>
                    {(areas.length > 0 || low > 0) && (
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        {sec.list.length} item{sec.list.length === 1 ? "" : "s"}
                        {low > 0 && <span className="text-red-500 dark:text-red-400"> · {low} low</span>}
                      </p>
                    )}
                  </div>
                </div>
                {groupByCategory(sec.list, categories).map(([category, list]) => (
                  <div key={category}>
                    <div className="px-4 py-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 bg-gray-50/60 dark:bg-gray-900/30">
                      <span className={`h-2 w-2 rounded-full ${colorForCategory(category).dot}`} aria-hidden="true" />
                      <span>{category}</span>
                      <span className="font-normal normal-case tracking-normal">· {list.length} item{list.length === 1 ? "" : "s"}</span>
                    </div>
                    <div className="divide-y divide-gray-100 dark:divide-gray-700">
                      {list.map((p) => (
                        <div key={p.key} className="relative p-4 pl-5 flex items-center gap-3">
                          <span aria-hidden="true" className={`absolute left-0 inset-y-0 w-1.5 ${productColor(p).dot}`} />
                          {organizing && (
                            <input type="checkbox" checked={picked.has(p.id)} onChange={(e) => togglePick([p.id], e.target.checked)} aria-label={`Select ${p.name}`} className="h-4 w-4 shrink-0 rounded border-gray-300 text-brand-500 focus:ring-brand-500" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-sm truncate dark:text-gray-100">{p.name}</div>
                            {p.others.length > 0 && <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">Also in {p.others.join(", ")} · {stockText(p)} in all</div>}
                            {isLow(p) && (
                              <div className="text-xs text-red-500 dark:text-red-400">
                                Low: reorder at {Number(p.lowStockThreshold)} {p.unit.toLowerCase()}
                              </div>
                            )}
                          </div>
                          <div className={`text-sm font-semibold shrink-0 w-28 sm:w-36 text-right ${isLow(p) ? "text-red-600 dark:text-red-400" : "text-gray-900 dark:text-gray-100"}`}>
                            {p.others.length ? stockText(p, p.place.qty, p.place.pack) : stockText(p)}
                            {!p.others.length && perPack(p) && <div className="text-[11px] font-normal text-gray-400 dark:text-gray-500">{perPack(p)}</div>}
                          </div>
                          {can("inventory.adjust") && !organizing && (
                            <div className="flex flex-col sm:flex-row gap-1.5 shrink-0">
                              <button onClick={() => openMovement(p, p.place.area)} className="btn-soft btn-sm w-20 text-center">
                                Adjust
                              </button>
                              {areas.length > 0 && (Number(p.stockQty) > 0 || Number(p.packStock) > 0) && (
                                <button
                                  onClick={() => {
                                    const from = p.place.area === NOT_SET ? "" : p.place.area;
                                    setMoving({ product: p, from, to: areas.find((a) => a.id !== from)?.id || "", quantity: "", packQty: "" });
                                  }}
                                  className="btn-secondary btn-sm w-20 text-center"
                                >
                                  Move
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </section>
            );
          })}
      </div>

      {organizing && picked.size > 0 && (
        <div className="fixed inset-x-0 bottom-16 md:bottom-4 z-40 px-4 md:pl-72 print:hidden">
          <div className="mx-auto max-w-3xl card shadow-lg p-3 flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium dark:text-gray-100">
              {picked.size} selected
            </span>
            <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label="Move to" className="input flex-1 min-w-[10rem]">
              <option value="">Move to…</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
              <option value={NOT_SET}>No storage area</option>
            </select>
            <button type="button" onClick={movePicked} disabled={!moveTo} className="btn-primary">
              Move
            </button>
            <button type="button" onClick={() => setPicked(new Set())} className="btn-ghost">
              Clear
            </button>
          </div>
        </div>
      )}

      {showStorage && <StorageManager onClose={() => setShowStorage(false)} onChanged={load} />}

      <div className="card divide-y divide-gray-100 dark:divide-gray-700 overflow-hidden">
        <div className="px-4 py-3 text-sm font-semibold bg-gray-50 dark:bg-gray-900/60 dark:text-gray-100">Recent Movements</div>
        {movements.length === 0 && <div className="p-4 text-sm text-gray-500 dark:text-gray-400">No movements recorded yet.</div>}
        {movements.slice(0, 30).map((m) => (
          <div key={m.id} className="p-3 flex items-center justify-between gap-3 text-sm">
            <div className="min-w-0">
              <div className="font-medium truncate dark:text-gray-100">{m.product.name}</div>
              <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                {m.type === "TRANSFER" ? `Moved ${m.fromStorageArea?.name || "not placed"} → ${m.storageArea?.name || "not placed"}` : m.reason || TYPE_LABELS[m.type] || m.type}
                {m.type !== "TRANSFER" && m.storageArea ? ` · ${m.storageArea.name}` : ""}
                {m.order ? ` (${Math.abs(Number(m.quantity))} ${m.product.unit.toLowerCase()})` : ""}
                {m.supplier ? ` · ${m.supplier.name}` : ""}
                {m.order?.customer ? ` · ${m.order.customer.name}` : ""} · {m.createdBy?.name || "System"} ·{" "}
                {new Date(m.createdAt).toLocaleString()}
              </div>
            </div>
            <div className={`font-semibold shrink-0 ${m.type === "TRANSFER" ? "text-gray-600 dark:text-gray-300" : Number(m.quantity) < 0 ? "text-red-600 dark:text-red-400" : "text-green-600 dark:text-green-400"}`}>
              {m.type === "TRANSFER" ? "⇄ " : Number(m.quantity) > 0 ? "+" : ""}
              {Number(m.quantity) ? amount(m.quantity, m.product.unit) : ""}
              {m.packQty != null && Number(m.packQty) !== 0 && m.product.packUnit && (
                <div className="text-xs font-medium">
                  {m.type === "TRANSFER" ? "" : Number(m.packQty) > 0 ? "+" : ""}
                  {amount(m.packQty, m.product.packUnit)}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {moving && (() => {
        const p = moving.product;
        const from = placesOf(p).find((x) => x.area === (moving.from || NOT_SET)) || { qty: 0, pack: 0 };
        return (
          <Modal title={`Move ${p.name}`} onClose={() => setMoving(null)}>
            <form onSubmit={submitMove} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm text-gray-700 dark:text-gray-300">
                  From
                  <select value={moving.from} onChange={(e) => setMoving({ ...moving, from: e.target.value })} className="input w-full mt-1">
                    {placesOf(p)
                      .filter((x) => x.qty > 0 || x.pack > 0)
                      .map((x) => (
                        <option key={x.area} value={x.area === NOT_SET ? "" : x.area}>
                          {areaName(x.area)}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="block text-sm text-gray-700 dark:text-gray-300">
                  To
                  <select value={moving.to} onChange={(e) => setMoving({ ...moving, to: e.target.value })} className="input w-full mt-1">
                    {areas
                      .filter((a) => a.id !== moving.from)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    {moving.from && <option value="">Not placed</option>}
                  </select>
                </label>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                In {areaName(moving.from || NOT_SET)} now: {stockText(p, from.qty, from.pack)}.{" "}
                <button type="button" onClick={() => setMoving({ ...moving, quantity: String(from.qty), packQty: String(from.pack) })} className="text-brand-600 dark:text-brand-400 underline">
                  Move all
                </button>
              </p>
              <div className="grid grid-cols-2 gap-3">
                {p.packUnit && (
                  <label className="block text-sm text-gray-700 dark:text-gray-300">
                    {unitName(p.packUnit)}
                    <input type="number" min="0" step="1" inputMode="numeric" value={moving.packQty} onChange={(e) => setMoving({ ...moving, packQty: e.target.value })} className="input w-full mt-1" />
                  </label>
                )}
                <label className="block text-sm text-gray-700 dark:text-gray-300">
                  {unitName(p.unit)}
                  <input type="number" min="0" step="0.01" inputMode="decimal" value={moving.quantity} onChange={(e) => setMoving({ ...moving, quantity: e.target.value })} className="input w-full mt-1" />
                </label>
              </div>
              <button type="submit" disabled={!(Number(moving.quantity) > 0 || Number(moving.packQty) > 0) || moving.from === moving.to} className="btn-primary w-full">
                Move
              </button>
            </form>
          </Modal>
        );
      })()}

      {modalProduct && (
        <Modal title={`Adjust Stock — ${modalProduct.name}`} onClose={() => setModalProduct(null)}>
          <form onSubmit={handleSubmit} className="space-y-3">
            {error && <div className="bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm px-3 py-2 rounded-lg">{error}</div>}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Movement type</label>
              <select
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
                className="input w-full"
              >
                <option value="IN">Incoming stock (new delivery)</option>
                <option value="ADJUSTMENT">Adjustment (correct a count, +/-)</option>
                <option value="WASTE">Waste / damaged product</option>
                <option value="PRODUCTION_IN">Production: made here (+)</option>
                <option value="PRODUCTION_OUT">Production: used to make something (−)</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {modalProduct.packUnit ? unitName(modalProduct.unit) : "Quantity"} {form.type === "ADJUSTMENT" ? "(use negative to reduce)" : ""}
              </label>
              <input
                type="number"
                step="0.01"
                required={!modalProduct.packUnit}
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                className="input w-full"
              />
            </div>
            {modalProduct.packUnit && (
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {unitName(modalProduct.packUnit)} {form.type === "ADJUSTMENT" ? "(use negative to reduce)" : ""}
                </label>
                <input type="number" step="1" value={form.packQty} onChange={(e) => setForm({ ...form, packQty: e.target.value })} className="input w-full" />
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">In stock now: {stockText(modalProduct)}. Fill in one or both.</p>
              </div>
            )}
            {areas.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Storage area</label>
                <select value={form.area || ""} onChange={(e) => setForm({ ...form, area: e.target.value })} className="input w-full">
                  <option value="">
                    {form.type === "IN" || form.type === "PRODUCTION_IN"
                      ? modalProduct.storageAreaId
                        ? `Its main area (${areaName(modalProduct.storageAreaId)})`
                        : "Not placed"
                      : "Anywhere (what isn't placed first, then the main area)"}
                  </option>
                  {areas.map((a) => {
                    const l = (modalProduct.locations || []).find((x) => x.storageAreaId === a.id);
                    return (
                      <option key={a.id} value={a.id}>
                        {a.name}
                        {l ? ` (has ${stockText(modalProduct, l.qty, l.packQty)})` : ""}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
            {form.type === "IN" && (
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Supplier</label>
                <select
                  value={form.supplierId}
                  onChange={(e) => setForm({ ...form, supplierId: e.target.value })}
                  className="input w-full"
                >
                  <option value="">— None —</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Reason / notes</label>
              <input
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
                placeholder="e.g. Supplier delivery, spoilage, recount"
                className="input w-full"
              />
            </div>
            <button type="submit" className="btn-primary w-full">
              Save Movement
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}

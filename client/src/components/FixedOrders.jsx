import { useEffect, useMemo, useState } from "react";
import api from "../api/client";
import Modal from "./Modal";
import { EmptyState } from "./ui";
import { useAuth } from "../context/AuthContext";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { addDays, formatDay, formatTime, localToday, weekday, WEEKDAYS, WEEKDAYS_LONG } from "../lib/days";
import { groupByCategory } from "../lib/categoryColor";
import { useCategories } from "../lib/categories";

const money = (n) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(Number(n) || 0);
const ordinal = (n) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function describeSchedule(r) {
  if (r.frequency === "MONTHLY") return r.monthDay >= 29 ? `Monthly on the ${ordinal(r.monthDay)} (or the last day)` : `Monthly on the ${ordinal(r.monthDay)}`;
  const days = WEEK_ORDER.filter((d) => r.weekdays.includes(d)).map((d) => WEEKDAYS[d]);
  const list = days.length === 7 ? "every day" : days.join(", ");
  return r.intervalWeeks > 1 ? `Every ${r.intervalWeeks} weeks: ${list}` : days.length === 7 ? "Every day" : `Every ${list}`;
}

// Same rule as the server (lib/days.js), for the preview in the form
function previewDates(f, count = 5) {
  const out = [];
  if (!f.startDate) return out;
  const today = localToday();
  let day = f.startDate > today ? f.startDate : today;
  const mondayOf = (d) => addDays(d, -((weekday(d) + 6) % 7));
  for (let guard = 0; guard < 400 && out.length < count; guard++, day = addDays(day, 1)) {
    if (f.endDate && day > f.endDate) break;
    if (f.frequency === "MONTHLY") {
      const [y, m, d] = day.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (d === Math.min(Number(f.monthDay) || 1, last)) out.push(day);
    } else if (f.weekdays.includes(weekday(day))) {
      const weeks = Math.round((Date.parse(mondayOf(day)) - Date.parse(mondayOf(f.startDate))) / (7 * 86_400_000));
      if (weeks >= 0 && weeks % (Number(f.intervalWeeks) || 1) === 0) out.push(day);
    }
  }
  return out;
}

const blank = () => ({
  name: "",
  customerId: "",
  items: [{ productId: "", quantity: "" }],
  frequency: "WEEKLY",
  intervalWeeks: 1,
  weekdays: [weekday(addDays(localToday(), 1))],
  monthDay: 1,
  startDate: localToday(),
  endDate: "",
  deliveryTime: "",
  leadDays: 1,
  assignedDriverId: "",
  deliveryFee: "0",
  discount: "0",
  notes: "",
  active: true,
});

export default function FixedOrders({ onChanged }) {
  const { can, hasFeature } = useAuth();
  const notify = useNotify();
  const canManage = can("recurring.manage");
  const [rules, setRules] = useState(null);
  const [editing, setEditing] = useState(null); // null | {} (new) | rule

  function load() {
    return api
      .get("/recurring-orders")
      .then(({ data }) => setRules(data))
      .catch((err) => notify.error(errorMessage(err, "Couldn't load the fixed orders")));
  }
  useEffect(() => {
    load();
  }, []);

  async function act(fn, success) {
    try {
      await fn();
      notify.success(success);
      await load();
      onChanged?.();
    } catch (err) {
      notify.error(errorMessage(err, "Something went wrong"));
    }
  }

  async function remove(r) {
    const ok = await notify.confirm({
      title: "Delete this fixed order?",
      message: `No more orders will be created for ${r.customer.name}. The ${r.ordersCreated} order${r.ordersCreated === 1 ? "" : "s"} it already created stay as they are.`,
      confirmText: "Delete",
      danger: true,
    });
    if (ok) act(() => api.delete(`/recurring-orders/${r.id}`), "Fixed order deleted");
  }

  if (!rules) return <div className="card p-6 text-sm text-gray-500 dark:text-gray-400">Loading…</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-sm text-gray-500 dark:text-gray-400 max-w-2xl">
          A fixed order delivers the same products to a customer on a regular schedule. Its order is created automatically a set number of days before each delivery, so the stock is set aside and it shows up to be prepared.
        </p>
        {canManage && (
          <button type="button" onClick={() => setEditing({})} className="btn-primary">
            + New fixed order
          </button>
        )}
      </div>

      {rules.length === 0 ? (
        <div className="card">
          <EmptyState title="No fixed orders yet" text="Set one up for customers who get the same delivery every week or month." />
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {rules.map((r) => (
            <article key={r.id} className={`card p-4 space-y-2.5 ${r.active ? "" : "opacity-70"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold dark:text-gray-100">
                    {r.customer.name}
                    {r.name && <span className="ml-1.5 font-normal text-gray-500 dark:text-gray-400">· {r.name}</span>}
                  </h3>
                  <p className="text-xs text-gray-600 dark:text-gray-300">
                    {describeSchedule(r)}
                    {r.deliveryTime && ` at ${formatTime(r.deliveryTime)}`}
                    {r.assignedDriver && ` · ${r.assignedDriver.name}`}
                  </p>
                </div>
                <span className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full ${r.active ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200" : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300"}`}>
                  {r.active ? "Active" : "Paused"}
                </span>
              </div>
              <ul className="text-xs text-gray-600 dark:text-gray-300 space-y-0.5">
                {r.items.map((it) => (
                  <li key={it.productId} className={it.available ? "" : "text-red-600 dark:text-red-400"}>
                    {Number(it.quantity)} {String(it.unit || "").toLowerCase()} {it.name}
                    {!it.available && " (no longer sold)"}
                  </li>
                ))}
              </ul>
              <div className="text-xs text-gray-500 dark:text-gray-400">
                About {money(r.estimatedSubtotal - r.discount + r.deliveryFee)} before tax per delivery · created {r.leadDays === 0 ? "on the day" : `${r.leadDays} day${r.leadDays === 1 ? "" : "s"} before`}
                {r.ordersCreated > 0 && ` · ${r.ordersCreated} order${r.ordersCreated === 1 ? "" : "s"} so far`}
              </div>
              {r.active && r.nextDates.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {r.nextDates.slice(0, 5).map((d) => (
                    <span key={d} className="text-[11px] px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300">
                      {formatDay(d)}
                    </span>
                  ))}
                </div>
              )}
              {r.active && r.nextDates.length === 0 && <p className="text-xs text-gray-500 dark:text-gray-400">No more deliveries: it has ended.</p>}
              {r.lastRunNote && <p className="text-xs text-red-600 dark:text-red-400">Couldn't create an order: {r.lastRunNote}</p>}
              {canManage && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button type="button" onClick={() => setEditing(r)} className="btn-secondary btn-sm">
                    Edit
                  </button>
                  <button type="button" onClick={() => act(() => api.patch(`/recurring-orders/${r.id}`, { active: !r.active }), r.active ? "Paused" : "Resumed")} className="btn-secondary btn-sm">
                    {r.active ? "Pause" : "Resume"}
                  </button>
                  <button type="button" onClick={() => remove(r)} className="btn-ghost btn-sm text-red-600 dark:text-red-400">
                    Delete
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {editing && (
        <FixedOrderForm
          rule={editing.id ? editing : null}
          showDrivers={can("deliveries.assign") && hasFeature("deliveries")}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            notify.success(saved.createdNow ? `Saved. ${saved.createdNow} order${saved.createdNow === 1 ? " was" : "s were"} created for the next days.` : "Fixed order saved");
            load();
            onChanged?.();
          }}
        />
      )}
    </div>
  );
}

function FixedOrderForm({ rule, showDrivers, onClose, onSaved }) {
  const categories = useCategories();
  const [form, setForm] = useState(() =>
    rule
      ? {
          name: rule.name || "",
          customerId: rule.customerId,
          items: rule.items.map((i) => ({ productId: i.productId, quantity: String(i.quantity) })),
          frequency: rule.frequency,
          intervalWeeks: rule.intervalWeeks,
          weekdays: rule.weekdays,
          monthDay: rule.monthDay || 1,
          startDate: rule.startDate,
          endDate: rule.endDate || "",
          deliveryTime: rule.deliveryTime || "",
          leadDays: rule.leadDays,
          assignedDriverId: rule.assignedDriverId || "",
          deliveryFee: String(rule.deliveryFee),
          discount: String(rule.discount),
          notes: rule.notes || "",
          active: rule.active,
        }
      : blank()
  );
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [drivers, setDrivers] = useState([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get("/customers").then(({ data }) => setCustomers(data)).catch(() => {});
    api.get("/products").then(({ data }) => setProducts(data)).catch(() => {});
    if (showDrivers) api.get("/orders/drivers").then(({ data }) => setDrivers(data)).catch(() => {});
  }, [showDrivers]);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setItem = (i, patch) => set({ items: form.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const preview = useMemo(() => previewDates(form), [form]);
  const productGroups = useMemo(() => groupByCategory(products, categories), [products, categories]);

  async function save(e) {
    e.preventDefault();
    setError("");
    const items = form.items.filter((i) => i.productId && Number(i.quantity) > 0).map((i) => ({ productId: i.productId, quantity: Number(i.quantity) }));
    if (!form.customerId) return setError("Choose a customer");
    if (!items.length) return setError("Add at least one product with a quantity");
    const payload = {
      ...form,
      items,
      intervalWeeks: Number(form.intervalWeeks),
      monthDay: Number(form.monthDay),
      leadDays: Number(form.leadDays),
      deliveryFee: Number(form.deliveryFee || 0),
      discount: Number(form.discount || 0),
      endDate: form.endDate || null,
      assignedDriverId: form.assignedDriverId || null,
    };
    setSaving(true);
    try {
      const { data } = rule ? await api.patch(`/recurring-orders/${rule.id}`, payload) : await api.post("/recurring-orders", payload);
      onSaved(data);
    } catch (err) {
      setError(errorMessage(err, "Couldn't save the fixed order"));
    } finally {
      setSaving(false);
    }
  }

  const label = "block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1";

  return (
    <Modal title={rule ? "Edit fixed order" : "New fixed order"} onClose={onClose} maxWidth="max-w-xl">
      <form onSubmit={save} className="space-y-4">
        {error && <div className="bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm px-3 py-2 rounded-lg">{error}</div>}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={label}>Customer</label>
            <select required value={form.customerId} onChange={(e) => set({ customerId: e.target.value })} className="input w-full">
              <option value="">Choose a customer…</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>Name (optional)</label>
            <input value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} placeholder="e.g. Weekly restock" className="input w-full" />
          </div>
        </div>

        <div>
          <label className={label}>Products</label>
          <div className="space-y-2">
            {form.items.map((it, i) => {
              const p = products.find((x) => x.id === it.productId);
              return (
                <div key={i} className="flex gap-2 items-center">
                  <select value={it.productId} onChange={(e) => setItem(i, { productId: e.target.value })} aria-label={`Product ${i + 1}`} className="input flex-1 min-w-0">
                    <option value="">Choose a product…</option>
                    {productGroups.map(([cat, list]) => (
                      <optgroup key={cat} label={cat}>
                        {list.map((prod) => (
                          <option key={prod.id} value={prod.id}>
                            {prod.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  <input type="number" min="0" step="0.01" value={it.quantity} onChange={(e) => setItem(i, { quantity: e.target.value })} placeholder="Qty" aria-label={`Quantity ${i + 1}`} className="input w-20" />
                  <span className="w-10 text-xs text-gray-500 dark:text-gray-400">{p ? p.unit.toLowerCase() : ""}</span>
                  <button type="button" onClick={() => set({ items: form.items.filter((_, j) => j !== i) })} disabled={form.items.length === 1} aria-label={`Remove product ${i + 1}`} className="btn-ghost !p-1.5 text-gray-400 hover:text-red-500 disabled:opacity-30">
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => set({ items: [...form.items, { productId: "", quantity: "" }] })} className="mt-2 text-sm text-brand-600 dark:text-brand-400">
            + Add a product
          </button>
        </div>

        <fieldset className="rounded-xl border border-gray-100 dark:border-gray-700 p-3 space-y-3">
          <legend className="px-1 text-sm font-medium text-gray-700 dark:text-gray-300">Schedule</legend>
          <div className="inline-flex rounded-lg bg-gray-100 dark:bg-gray-800 p-1 text-sm" role="radiogroup" aria-label="How often">
            {[
              ["WEEKLY", "Weekly"],
              ["MONTHLY", "Monthly"],
            ].map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={form.frequency === k} onClick={() => set({ frequency: k })} className={`rounded-md px-3 py-1 ${form.frequency === k ? "bg-white dark:bg-gray-700 shadow-sm dark:text-white" : "text-gray-500 dark:text-gray-400"}`}>
                {l}
              </button>
            ))}
          </div>

          {form.frequency === "WEEKLY" ? (
            <>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Delivery days">
                {WEEK_ORDER.map((d) => {
                  const on = form.weekdays.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      aria-label={WEEKDAYS_LONG[d]}
                      onClick={() => set({ weekdays: on ? form.weekdays.filter((x) => x !== d) : [...form.weekdays, d] })}
                      className={`h-9 w-11 rounded-lg text-sm font-medium border transition ${on ? "bg-brand-500 border-brand-500 text-white" : "border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300"}`}
                    >
                      {WEEKDAYS[d]}
                    </button>
                  );
                })}
              </div>
              <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                Every
                <select value={form.intervalWeeks} onChange={(e) => set({ intervalWeeks: Number(e.target.value) })} className="input !py-1 w-auto">
                  <option value={1}>week</option>
                  <option value={2}>2 weeks</option>
                  <option value={3}>3 weeks</option>
                  <option value={4}>4 weeks</option>
                </select>
              </label>
            </>
          ) : (
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              On the
              <select value={form.monthDay} onChange={(e) => set({ monthDay: Number(e.target.value) })} className="input !py-1 w-auto">
                {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {ordinal(d)}
                  </option>
                ))}
              </select>
              of each month
            </label>
          )}
          {form.frequency === "MONTHLY" && form.monthDay >= 29 && <p className="text-xs text-gray-500 dark:text-gray-400">In shorter months it delivers on the last day.</p>}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>Starts</label>
              <input type="date" required value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} className="input w-full" />
            </div>
            <div>
              <label className={label}>Ends (optional)</label>
              <input type="date" value={form.endDate} min={form.startDate} onChange={(e) => set({ endDate: e.target.value })} className="input w-full" />
            </div>
            <div>
              <label className={label}>Delivery time (optional)</label>
              <input type="time" value={form.deliveryTime} onChange={(e) => set({ deliveryTime: e.target.value })} className="input w-full" />
            </div>
            <div>
              <label className={label}>Create the order</label>
              <select value={form.leadDays} onChange={(e) => set({ leadDays: Number(e.target.value) })} className="input w-full">
                <option value={0}>On the delivery day</option>
                {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                  <option key={n} value={n}>
                    {n} day{n === 1 ? "" : "s"} before
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="text-xs text-gray-600 dark:text-gray-300">
            {preview.length ? (
              <>
                Next deliveries: <span className="font-medium">{preview.map((d) => formatDay(d)).join(" · ")}</span>
              </>
            ) : (
              <span className="text-amber-600 dark:text-amber-400">No delivery days with these settings.</span>
            )}
          </div>
        </fieldset>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {showDrivers && (
            <div className="col-span-2 sm:col-span-1">
              <label className={label}>Driver</label>
              <select value={form.assignedDriverId} onChange={(e) => set({ assignedDriverId: e.target.value })} className="input w-full">
                <option value="">No driver</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className={label}>Delivery fee</label>
            <input type="number" min="0" step="0.01" value={form.deliveryFee} onChange={(e) => set({ deliveryFee: e.target.value })} className="input w-full" />
          </div>
          <div>
            <label className={label}>Discount</label>
            <input type="number" min="0" step="0.01" value={form.discount} onChange={(e) => set({ discount: e.target.value })} className="input w-full" />
          </div>
        </div>

        <div>
          <label className={label}>Notes on each order (optional)</label>
          <textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} className="input w-full" />
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400">Prices are the customer's prices on the day each order is created. Taxes are added as on any order.</p>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-ghost">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="btn-primary">
            {saving ? "Saving…" : rule ? "Save changes" : "Create fixed order"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

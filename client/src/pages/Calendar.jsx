import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api/client";
import { useAuth } from "../context/AuthContext";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { PageHeader } from "../components/ui";
import FixedOrders from "../components/FixedOrders";
import { formatDay, formatTime, localToday, monthGrid, WEEKDAYS } from "../lib/days";
import { colorForCategory, groupByCategory } from "../lib/categoryColor";
import { useCategories } from "../lib/categories";

const money = (n) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(Number(n) || 0);

const STATUS_LABELS = { PENDING: "Pending", PREPARING: "Preparing", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered" };
const STATUS_CHIP = {
  PENDING: "bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200",
  PREPARING: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  OUT_FOR_DELIVERY: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
  DELIVERED: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200",
};
const STATUS_DOT = { PENDING: "bg-gray-400", PREPARING: "bg-amber-500", OUT_FOR_DELIVERY: "bg-blue-500", DELIVERED: "bg-green-500" };
const NEXT_STATUS = { PENDING: "PREPARING", PREPARING: "OUT_FOR_DELIVERY", OUT_FOR_DELIVERY: "DELIVERED" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const unitLabel = (u) => (u ? String(u).toLowerCase() : "");
const qty = (n) => Number(Number(n).toFixed(2));

export default function Calendar() {
  const { can, hasFeature } = useAuth();
  const notify = useNotify();
  const categories = useCategories();
  const [tab, setTab] = useState("calendar");
  const [cursor, setCursor] = useState(() => {
    const [y, m] = localToday().split("-").map(Number);
    return { y, m };
  });
  const [selected, setSelected] = useState(localToday());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [drivers, setDrivers] = useState([]);
  const [includePlanned, setIncludePlanned] = useState(true);
  const [dragOver, setDragOver] = useState(null);

  const canSchedule = can("orders.edit") || can("deliveries.assign");
  const canStatus = can("orders.status");
  const canAssign = can("deliveries.assign") && hasFeature("deliveries");
  const canCreatePlanned = can("recurring.manage") || can("orders.create");
  const canSkip = can("recurring.manage") || can("orders.edit");

  const days = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor]);
  const today = data?.today || localToday();

  function load() {
    setLoading(true);
    return api
      .get("/calendar", { params: { from: days[0], to: days[days.length - 1] } })
      .then(({ data }) => setData(data))
      .catch((err) => notify.error(errorMessage(err, "Couldn't load the calendar")))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, [days]);

  useEffect(() => {
    if (!canAssign) return;
    api
      .get("/orders/drivers")
      .then(({ data }) => setDrivers(data))
      .catch(() => {});
  }, [canAssign]);

  const byDay = useMemo(() => {
    const map = new Map();
    const bucket = (d) => {
      if (!map.has(d)) map.set(d, { orders: [], planned: [] });
      return map.get(d);
    };
    for (const o of data?.orders || []) bucket(o.deliveryDate).orders.push(o);
    for (const p of data?.planned || []) bucket(p.date).planned.push(p);
    return map;
  }, [data]);

  function shiftMonth(delta) {
    setCursor(({ y, m }) => {
      const d = new Date(Date.UTC(y, m - 1 + delta, 1));
      return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 };
    });
  }

  function goToday() {
    const t = localToday();
    const [y, m] = t.split("-").map(Number);
    setCursor({ y, m });
    setSelected(t);
  }

  async function act(fn, success) {
    try {
      await fn();
      if (success) notify.success(success);
      await load();
    } catch (err) {
      notify.error(errorMessage(err, "Something went wrong"));
    }
  }

  const schedule = (orderId, deliveryDate, extra = {}) => act(() => api.patch(`/orders/${orderId}/schedule`, { deliveryDate, ...extra }), deliveryDate ? `Scheduled for ${formatDay(deliveryDate)}` : "Taken off the calendar");
  const setStatus = (order, status) => act(() => api.patch(`/orders/${order.id}/status`, { status }), `${order.orderNumber}: ${STATUS_LABELS[status]}`);
  const setDriver = (order, assignedDriverId) => act(() => api.patch(`/orders/${order.id}/assign-driver`, { assignedDriverId: assignedDriverId || null }), assignedDriverId ? "Driver assigned" : "Driver removed");
  const createPlanned = (p) => act(() => api.post(`/recurring-orders/${p.recurringOrderId}/create`, { date: p.date }), `Order created for ${formatDay(p.date)}`);
  const skipPlanned = (p, skip) => act(() => api.post(`/recurring-orders/${p.recurringOrderId}/skip`, { date: p.date, skip }), skip ? `Skipped ${formatDay(p.date)}` : `${formatDay(p.date)} is back on`);

  function onDrop(e, day) {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData("text/x-order-id");
    if (!id) return;
    const order = (data?.orders || []).find((o) => o.id === id);
    if (order && order.deliveryDate === day) return;
    setSelected(day);
    schedule(id, day);
  }

  const dragProps = (order) =>
    canSchedule && order.status !== "DELIVERED"
      ? {
          draggable: true,
          onDragStart: (e) => {
            e.dataTransfer.setData("text/x-order-id", order.id);
            e.dataTransfer.effectAllowed = "move";
          },
        }
      : {};

  const day = byDay.get(selected) || { orders: [], planned: [] };

  // everything to get ready for the selected day, added up per product
  const prep = useMemo(() => {
    const rows = new Map();
    const add = (product, quantity, source) => {
      if (!product) return;
      const row = rows.get(product.id) || { id: product.id, name: product.name, unit: product.unit, category: product.category, confirmed: 0, planned: 0 };
      row[source] += Number(quantity);
      rows.set(product.id, row);
    };
    for (const o of day.orders) for (const it of o.items) add(it.product, it.quantity, "confirmed");
    if (includePlanned) for (const p of day.planned) if (!p.skipped) for (const it of p.items) add(it.product, it.quantity, "planned");
    return groupByCategory([...rows.values()].sort((a, b) => a.name.localeCompare(b.name)), categories);
  }, [day, includePlanned, categories]);

  const dayTotal = day.orders.reduce((s, o) => s + Number(o.total), 0);
  const activePlanned = day.planned.filter((p) => !p.skipped);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Calendar"
        subtitle="Deliveries by day, fixed orders, and what to get ready"
        actions={
          <div role="tablist" aria-label="Calendar views" className="inline-flex rounded-xl bg-gray-100 dark:bg-gray-800 p-1 text-sm font-medium print:hidden">
            {[
              ["calendar", "Calendar"],
              ["fixed", "Fixed orders"],
            ].map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`rounded-lg px-3 py-1.5 transition ${tab === key ? "bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm" : "text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"}`}
              >
                {label}
              </button>
            ))}
          </div>
        }
      />

      {tab === "fixed" ? (
        <FixedOrders onChanged={load} />
      ) : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px] items-start">
          {/* ------------------------------------------------ the month */}
          <section className="card p-3 sm:p-4 print:hidden">
            <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => shiftMonth(-1)} aria-label="Previous month" className="btn-ghost !px-2.5">
                  ‹
                </button>
                <h2 className="text-base font-semibold w-40 text-center dark:text-gray-100" aria-live="polite">
                  {MONTHS[cursor.m - 1]} {cursor.y}
                </h2>
                <button type="button" onClick={() => shiftMonth(1)} aria-label="Next month" className="btn-ghost !px-2.5">
                  ›
                </button>
                <button type="button" onClick={goToday} className="btn-secondary btn-sm ml-1">
                  Today
                </button>
              </div>
              <div className="hidden sm:flex items-center gap-3 text-[11px] text-gray-500 dark:text-gray-400">
                {Object.entries(STATUS_LABELS).map(([k, label]) => (
                  <span key={k} className="inline-flex items-center gap-1">
                    <span className={`h-2 w-2 rounded-full ${STATUS_DOT[k]}`} />
                    {label}
                  </span>
                ))}
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full border border-dashed border-violet-500" />
                  Fixed order (planned)
                </span>
              </div>
            </div>

            <div className="grid grid-cols-7 text-center text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500 mb-1">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <div key={d} className="py-1">
                  {WEEKDAYS[d]}
                </div>
              ))}
            </div>
            <div className={`grid grid-cols-7 gap-px rounded-xl overflow-hidden bg-gray-200 dark:bg-gray-700 ${loading && !data ? "animate-pulse" : ""}`}>
              {days.map((d) => {
                const inMonth = Number(d.slice(5, 7)) === cursor.m;
                const entry = byDay.get(d);
                const orders = entry?.orders || [];
                const planned = (entry?.planned || []).filter((p) => !p.skipped);
                const problem = planned.some((p) => p.overdue);
                const items = [...orders.map((o) => ({ kind: "order", o })), ...planned.map((p) => ({ kind: "planned", p }))];
                const isSel = d === selected;
                return (
                  <div
                    key={d}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSel}
                    aria-label={`${formatDay(d, { weekday: "long", month: "long", day: "numeric" })}: ${orders.length} deliveries${planned.length ? `, ${planned.length} planned` : ""}`}
                    onClick={() => setSelected(d)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setSelected(d))}
                    onDragOver={(e) => {
                      if (!canSchedule) return;
                      e.preventDefault();
                      setDragOver(d);
                    }}
                    onDragLeave={() => setDragOver((cur) => (cur === d ? null : cur))}
                    onDrop={(e) => onDrop(e, d)}
                    className={`relative min-h-[64px] sm:min-h-[104px] p-1 sm:p-1.5 text-left cursor-pointer transition-colors ${
                      inMonth ? "bg-white dark:bg-gray-800" : "bg-gray-50 dark:bg-gray-800/50"
                    } ${isSel ? "ring-2 ring-inset ring-brand-500" : "hover:bg-gray-50 dark:hover:bg-gray-700/60"} ${dragOver === d ? "!bg-brand-50 dark:!bg-brand-900/30" : ""}`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-xs font-medium h-6 w-6 inline-flex items-center justify-center rounded-full ${
                          d === today ? "bg-brand-500 text-white" : inMonth ? "text-gray-700 dark:text-gray-200" : "text-gray-400 dark:text-gray-500"
                        }`}
                      >
                        {Number(d.slice(8))}
                      </span>
                      {problem && <span className="text-[10px] font-bold text-red-500" title="A fixed order couldn't create its order">!</span>}
                    </div>
                    {/* phones: dots only */}
                    <div className="sm:hidden flex flex-wrap gap-0.5 mt-1">
                      {items.slice(0, 6).map((it, i) =>
                        it.kind === "order" ? <span key={i} className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[it.o.status]}`} /> : <span key={i} className="h-1.5 w-1.5 rounded-full border border-violet-500" />
                      )}
                    </div>
                    <div className="hidden sm:block space-y-0.5 mt-0.5">
                      {items.slice(0, 3).map((it) =>
                        it.kind === "order" ? (
                          <div
                            key={it.o.id}
                            {...dragProps(it.o)}
                            title={`${it.o.orderNumber} · ${it.o.customer.name}${it.o.deliveryTime ? ` · ${formatTime(it.o.deliveryTime)}` : ""}`}
                            className={`truncate rounded px-1.5 py-0.5 text-[11px] leading-4 ${STATUS_CHIP[it.o.status]} ${dragProps(it.o).draggable ? "cursor-grab active:cursor-grabbing" : ""}`}
                          >
                            {it.o.deliveryTime && <span className="font-semibold mr-1">{formatTime(it.o.deliveryTime).replace(":00", "")}</span>}
                            {it.o.customer.name}
                          </div>
                        ) : (
                          <div
                            key={`${it.p.recurringOrderId}-${it.p.date}`}
                            title={`Fixed order · ${it.p.customer.name}`}
                            className={`truncate rounded px-1.5 py-0.5 text-[11px] leading-4 border border-dashed ${it.p.overdue ? "border-red-400 text-red-600 dark:text-red-300" : "border-violet-400 text-violet-700 dark:text-violet-300"}`}
                          >
                            ↻ {it.p.customer.name}
                          </div>
                        )
                      )}
                      {items.length > 3 && <div className="text-[10px] text-gray-500 dark:text-gray-400 px-1">+{items.length - 3} more</div>}
                    </div>
                  </div>
                );
              })}
            </div>
            {canSchedule && <p className="hidden sm:block mt-2 text-[11px] text-gray-400 dark:text-gray-500">Drag a delivery onto another day to move it. Click a day to see everything on it.</p>}
          </section>

          {/* ------------------------------------------------ the selected day */}
          <div className="space-y-4">
            <section className="card p-4 space-y-4 print:shadow-none print:border-0">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold dark:text-gray-100">{formatDay(selected, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {day.orders.length} deliver{day.orders.length === 1 ? "y" : "ies"}
                    {day.orders.length > 0 && ` · ${money(dayTotal)}`}
                    {activePlanned.length > 0 && ` · ${activePlanned.length} fixed order${activePlanned.length === 1 ? "" : "s"} planned`}
                  </p>
                </div>
                {(day.orders.length > 0 || activePlanned.length > 0) && (
                  <div className="flex gap-2 shrink-0 print:hidden">
                    {canAssign && day.orders.length > 0 && (
                      <Link to={`/deliveries?date=${selected}`} className="btn-soft btn-sm">
                        Plan routes
                      </Link>
                    )}
                    <button type="button" onClick={() => window.print()} className="btn-secondary btn-sm">
                      Print day
                    </button>
                  </div>
                )}
              </div>

              {day.orders.length === 0 && day.planned.length === 0 && <p className="text-sm text-gray-500 dark:text-gray-400">Nothing on this day.</p>}

              {day.orders.length > 0 && (
                <ul className="space-y-2.5">
                  {day.orders.map((o) => (
                    <li key={o.id} className="rounded-xl border border-gray-100 dark:border-gray-700 p-3 space-y-2 break-inside-avoid">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium dark:text-gray-100">
                            {o.deliveryTime && <span className="mr-1.5 text-brand-600 dark:text-brand-400">{formatTime(o.deliveryTime)}</span>}
                            {o.customer.name}
                          </div>
                          {o.customer.address && <div className="text-xs text-gray-500 dark:text-gray-400 truncate">{o.customer.address}</div>}
                          <div className="text-[11px] text-gray-400 dark:text-gray-500">
                            {o.orderNumber} · {money(o.total)}
                            {o.recurringOrder && <span className="ml-1 text-violet-600 dark:text-violet-300">· fixed order</span>}
                            {o.customer.phone && ` · ${o.customer.phone}`}
                          </div>
                        </div>
                        <span className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full ${STATUS_CHIP[o.status]}`}>{STATUS_LABELS[o.status]}</span>
                      </div>
                      <div className="text-xs text-gray-600 dark:text-gray-300">
                        {o.items.map((it) => `${qty(it.quantity)} ${unitLabel(it.product.unit)} ${it.product.name}`).join(" · ")}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 print:hidden">
                        {canStatus && NEXT_STATUS[o.status] && (
                          <button type="button" onClick={() => setStatus(o, NEXT_STATUS[o.status])} className="btn-soft btn-sm">
                            Mark {STATUS_LABELS[NEXT_STATUS[o.status]].toLowerCase()}
                          </button>
                        )}
                        {canAssign && o.status !== "DELIVERED" && (
                          <select value={o.assignedDriver?.id || ""} onChange={(e) => setDriver(o, e.target.value)} aria-label={`Driver for ${o.orderNumber}`} className="input !py-1 text-xs max-w-[9rem]">
                            <option value="">No driver</option>
                            {drivers.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>
                        )}
                        {!canAssign && o.assignedDriver && <span className="text-xs text-gray-500 dark:text-gray-400">Driver: {o.assignedDriver.name}</span>}
                        {canSchedule && o.status !== "DELIVERED" && (
                          <>
                            <input
                              type="time"
                              defaultValue={o.deliveryTime || ""}
                              aria-label={`Time for ${o.orderNumber}`}
                              onBlur={(e) => e.target.value !== (o.deliveryTime || "") && schedule(o.id, o.deliveryDate, { deliveryTime: e.target.value || null })}
                              className="input !py-1 text-xs w-[7.75rem]"
                            />
                            <input
                              type="date"
                              value={o.deliveryDate}
                              aria-label={`Move ${o.orderNumber} to another day`}
                              onChange={(e) => e.target.value && schedule(o.id, e.target.value)}
                              className="input !py-1 text-xs w-[8.5rem]"
                            />
                            <button type="button" onClick={() => schedule(o.id, null)} className="btn-ghost btn-sm text-gray-500">
                              Unschedule
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {day.planned.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-violet-600 dark:text-violet-300">Fixed orders</h3>
                  {day.planned.map((p) => (
                    <div key={p.recurringOrderId} className={`rounded-xl border border-dashed p-3 space-y-1.5 break-inside-avoid ${p.skipped ? "opacity-60 border-gray-300 dark:border-gray-600" : p.overdue ? "border-red-300 dark:border-red-800" : "border-violet-300 dark:border-violet-800"}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium dark:text-gray-100">
                            {p.deliveryTime && <span className="mr-1.5 text-violet-600 dark:text-violet-300">{formatTime(p.deliveryTime)}</span>}
                            {p.customer.name}
                            {p.name && <span className="ml-1.5 text-xs font-normal text-gray-500 dark:text-gray-400">{p.name}</span>}
                          </div>
                          <div className="text-xs text-gray-600 dark:text-gray-300">{p.items.map((it) => `${qty(it.quantity)} ${unitLabel(it.product.unit)} ${it.product.name}`).join(" · ")}</div>
                        </div>
                        {p.skipped && <span className="shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">Skipped</span>}
                      </div>
                      {!p.skipped &&
                        (p.overdue ? (
                          <p className="text-xs text-red-600 dark:text-red-400">The order couldn't be created{p.problem ? `: ${p.problem.replace(/^\d{4}-\d{2}-\d{2}: /, "")}` : "."}</p>
                        ) : (
                          <p className="text-[11px] text-gray-500 dark:text-gray-400">The order is created automatically on {formatDay(p.createsOn)}.</p>
                        ))}
                      <div className="flex gap-2 print:hidden">
                        {!p.skipped && canCreatePlanned && (
                          <button type="button" onClick={() => createPlanned(p)} className="btn-soft btn-sm">
                            {p.overdue ? "Try again" : "Create order now"}
                          </button>
                        )}
                        {canSkip && (
                          <button type="button" onClick={() => skipPlanned(p, !p.skipped)} className="btn-ghost btn-sm text-gray-500">
                            {p.skipped ? "Deliver this day after all" : "Skip this day"}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {prep.length > 0 && (
              <section className="card p-4 space-y-3 break-inside-avoid print:shadow-none print:border-0">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold dark:text-gray-100">Prep list</h2>
                  {activePlanned.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 print:hidden">
                      <input type="checkbox" checked={includePlanned} onChange={(e) => setIncludePlanned(e.target.checked)} className="h-3.5 w-3.5 rounded border-gray-300 text-brand-500 focus:ring-brand-500" />
                      Include planned fixed orders
                    </label>
                  )}
                </div>
                {prep.map(([category, rows]) => (
                  <div key={category}>
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-1">
                      <span className={`h-2 w-2 rounded-full ${colorForCategory(category).dot}`} />
                      {category}
                    </div>
                    <ul className="text-sm divide-y divide-gray-100 dark:divide-gray-700/60">
                      {rows.map((r) => (
                        <li key={r.id} className="flex items-center justify-between gap-3 py-1.5">
                          <span className="dark:text-gray-200">{r.name}</span>
                          <span className="tabular-nums font-semibold dark:text-gray-100">
                            {qty(r.confirmed + r.planned)} {unitLabel(r.unit)}
                            {r.planned > 0 && r.confirmed > 0 && <span className="ml-1 text-[11px] font-normal text-violet-600 dark:text-violet-300">({qty(r.planned)} planned)</span>}
                            {r.planned > 0 && r.confirmed === 0 && <span className="ml-1 text-[11px] font-normal text-violet-600 dark:text-violet-300">(planned)</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            )}

            {data?.unscheduled?.length > 0 && canSchedule && (
              <section className="card p-4 space-y-2 print:hidden">
                <h2 className="text-sm font-semibold dark:text-gray-100">Orders without a delivery day ({data.unscheduled.length})</h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">Drag one onto the calendar, or put it on {formatDay(selected)}.</p>
                <ul className="space-y-1.5 max-h-72 overflow-auto">
                  {data.unscheduled.map((o) => (
                    <li
                      key={o.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/x-order-id", o.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      className="flex items-center justify-between gap-2 rounded-lg border border-gray-100 dark:border-gray-700 px-2.5 py-2 cursor-grab active:cursor-grabbing"
                    >
                      <div className="min-w-0">
                        <div className="text-sm truncate dark:text-gray-100">{o.customer.name}</div>
                        <div className="text-[11px] text-gray-400 dark:text-gray-500">
                          {o.orderNumber} · {money(o.total)} · {STATUS_LABELS[o.status]}
                        </div>
                      </div>
                      <button type="button" onClick={() => schedule(o.id, selected)} className="btn-soft btn-sm shrink-0">
                        Put on {formatDay(selected, { month: "short", day: "numeric" })}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {selected < today && day.orders.length === 0 && (
              <p className="text-xs text-gray-400 dark:text-gray-500 print:hidden">
                Past days only show orders that had a delivery day. See all orders on the <Link to="/orders" className="underline">Orders</Link> page.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}


import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import api from "../api/client";
import { ListSkeleton } from "../components/ui";
import Modal from "../components/Modal";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { useAuth } from "../context/AuthContext";
import { addDays, formatDay, formatTime, localToday } from "../lib/days";

// the map library is only loaded when someone opens the tracking view
const LiveTracking = lazy(() => import("../components/LiveTracking"));

const money = (n) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(Number(n) || 0);

const STATUS_LABELS = { PENDING: "Pending", PREPARING: "Preparing", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled" };
const STATUS_COLORS = {
  PENDING: "bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300",
  PREPARING: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  OUT_FOR_DELIVERY: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  DELIVERED: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  CANCELLED: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
};

const duration = (seconds) => {
  if (seconds == null) return "";
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
};
const km = (meters) => (meters == null ? "" : `${(meters / 1000).toFixed(meters < 10_000 ? 1 : 0)} km`);
const mapsDirections = (address) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}&travelmode=driving`;

// The whole route in Google Maps (Maps links take up to 9 stops in between)
function mapsRoute(route) {
  const places = route.stops.filter((s) => !s.completedAt && s.address).map((s) => s.address);
  if (!places.length) return null;
  const origin = route.startAddress;
  const destination = route.returnToStart && origin ? origin : places[places.length - 1];
  const between = (route.returnToStart && origin ? places : places.slice(0, -1)).slice(0, 9);
  const params = new URLSearchParams({ api: "1", destination, travelmode: "driving" });
  if (origin) params.set("origin", origin);
  if (between.length) params.set("waypoints", between.join("|"));
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

function useDay() {
  const [params, setParams] = useSearchParams();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") || "") ? params.get("date") : localToday();
  const setDate = (d) =>
    setParams((p) => {
      p.set("date", d);
      return p;
    });
  return [date, setDate];
}

function DayPicker({ date, setDate }) {
  return (
    <div className="flex items-center gap-1">
      <button type="button" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day" className="btn-ghost !px-2.5">
        ‹
      </button>
      <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Day" className="input !py-1.5" />
      <button type="button" onClick={() => setDate(addDays(date, 1))} aria-label="Next day" className="btn-ghost !px-2.5">
        ›
      </button>
      {date !== localToday() && (
        <button type="button" onClick={() => setDate(localToday())} className="btn-secondary btn-sm ml-1">
          Today
        </button>
      )}
    </div>
  );
}

export default function Deliveries() {
  const { user, can } = useAuth();
  if (user?.role === "DRIVER") return <DriverView />;
  if (can("deliveries.assign")) return <DispatchView />;
  if (can("deliveries.track")) return <TrackingOnly />;
  return <DriverView readOnly />;
}

function ViewTabs({ view, setView }) {
  return (
    <div role="tablist" aria-label="Deliveries views" className="inline-flex rounded-xl bg-gray-100 dark:bg-gray-800 p-1 text-sm font-medium">
      {[
        ["plan", "Plan routes"],
        ["live", "Live tracking"],
      ].map(([key, label]) => (
        <button
          key={key}
          role="tab"
          aria-selected={view === key}
          onClick={() => setView(key)}
          className={`rounded-lg px-3 py-1.5 transition ${view === key ? "bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm" : "text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"}`}
        >
          {key === "live" && <span className="inline-block h-2 w-2 rounded-full bg-red-500 mr-1.5 align-middle animate-pulse" aria-hidden="true" />}
          {label}
        </button>
      ))}
    </div>
  );
}

function useView() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "live" ? "live" : "plan";
  const setView = (v) =>
    setParams((p) => {
      v === "live" ? p.set("view", "live") : p.delete("view");
      return p;
    });
  return [view, setView];
}

function TrackingOnly() {
  const [date, setDate] = useDay();
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold dark:text-gray-100">Live tracking</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">{formatDay(date, { weekday: "long", month: "long", day: "numeric" })}</p>
        </div>
        <DayPicker date={date} setDate={setDate} />
      </div>
      <Suspense fallback={<ListSkeleton />}>
        <LiveTracking date={date} />
      </Suspense>
    </div>
  );
}

function useRoutes(date) {
  const notify = useNotify();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  function load() {
    setLoading(true);
    return api
      .get("/delivery-routes", { params: { date } })
      .then(({ data }) => setData(data))
      .catch((err) => notify.error(errorMessage(err, "Couldn't load the routes")))
      .finally(() => setLoading(false));
  }
  useEffect(() => {
    load();
  }, [date]);
  const replaceRoute = (route) => setData((d) => ({ ...d, routes: d.routes.map((r) => (r.id === route.id ? route : r)) }));
  return { data, loading, load, replaceRoute };
}

// ======================================================================= planning
function DispatchView() {
  const { can } = useAuth();
  const [view, setView] = useView();
  const [date, setDate] = useDay();
  const canTrack = can("deliveries.track");
  if (view === "live" && canTrack) {
    return (
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-xl font-semibold dark:text-gray-100">Deliveries</h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">{formatDay(date, { weekday: "long", month: "long", day: "numeric" })}: where your drivers are</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <ViewTabs view={view} setView={setView} />
            <DayPicker date={date} setDate={setDate} />
          </div>
        </div>
        <Suspense fallback={<ListSkeleton />}>
          <LiveTracking date={date} />
        </Suspense>
      </div>
    );
  }
  return <RoutePlanner date={date} setDate={setDate} tabs={canTrack ? <ViewTabs view={view} setView={setView} /> : null} />;
}

function RoutePlanner({ date, setDate, tabs }) {
  const notify = useNotify();
  const { data, loading, load, replaceRoute } = useRoutes(date);
  const [drivers, setDrivers] = useState([]);
  const [picked, setPicked] = useState(() => new Set());
  const [newRoute, setNewRoute] = useState(null); // form for a new route
  const [busy, setBusy] = useState("");

  useEffect(() => {
    api
      .get("/orders/drivers")
      .then(({ data }) => setDrivers(data))
      .catch(() => {});
  }, []);
  useEffect(() => setPicked(new Set((data?.unrouted || []).map((o) => o.id))), [data?.unrouted]);

  async function run(key, fn, success) {
    setBusy(key);
    try {
      const result = await fn();
      if (success) notify.success(typeof success === "function" ? success(result) : success);
      return result;
    } catch (err) {
      notify.error(errorMessage(err, "Something went wrong"));
      return null;
    } finally {
      setBusy("");
    }
  }

  async function createRoute(e) {
    e.preventDefault();
    const ok = await run("create", () => api.post("/delivery-routes", { date, ...newRoute, orderIds: [...picked] }), "Route created");
    if (ok) {
      setNewRoute(null);
      load();
    }
  }

  async function addToRoute(routeId) {
    const ok = await run("add", () => api.post(`/delivery-routes/${routeId}/stops`, { orderIds: [...picked] }), "Added to the route");
    if (ok) load();
  }

  const routes = data?.routes || [];
  const unrouted = data?.unrouted || [];

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold dark:text-gray-100">Deliveries</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">{formatDay(date, { weekday: "long", month: "long", day: "numeric" })}: plan the routes and their fastest order</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {tabs}
          <DayPicker date={date} setDate={setDate} />
        </div>
      </div>

      {data?.provider === "estimate" && routes.length > 0 && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Drive times are estimated from distance. Add a Google Maps server key on the server (GOOGLE_MAPS_SERVER_KEY) for real road and traffic times.
        </p>
      )}

      {loading && !data ? (
        <ListSkeleton />
      ) : (
        <>
          {unrouted.length > 0 && (
            <section className="card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="text-sm font-semibold dark:text-gray-100">Orders for this day not on a route ({unrouted.length})</h2>
                <div className="flex gap-2 flex-wrap">
                  {routes.length > 0 && (
                    <select value="" onChange={(e) => e.target.value && addToRoute(e.target.value)} disabled={!picked.size || busy === "add"} aria-label="Add the selected orders to a route" className="input !py-1.5 text-sm">
                      <option value="">Add selected to…</option>
                      {routes.map((r, i) => (
                        <option key={r.id} value={r.id}>
                          {r.name || r.driver?.name || `Route ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  )}
                  <button type="button" disabled={!picked.size} onClick={() => setNewRoute({ driverId: "", startAddress: data.defaultStart || "", startTime: "08:00", returnToStart: true })} className="btn-primary btn-sm">
                    New route with {picked.size} selected
                  </button>
                </div>
              </div>
              <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                {unrouted.map((o) => (
                  <li key={o.id} className="py-2 flex items-center gap-3">
                    <input
                      type="checkbox"
                      checked={picked.has(o.id)}
                      onChange={(e) =>
                        setPicked((prev) => {
                          const next = new Set(prev);
                          e.target.checked ? next.add(o.id) : next.delete(o.id);
                          return next;
                        })
                      }
                      aria-label={`Select ${o.orderNumber}`}
                      className="h-4 w-4 rounded border-gray-300 text-brand-500 focus:ring-brand-500"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm dark:text-gray-100">
                        {o.deliveryTime && <span className="mr-1.5 font-medium text-brand-600 dark:text-brand-400">{formatTime(o.deliveryTime)}</span>}
                        {o.customer.name}
                      </div>
                      <div className="text-xs text-gray-500 dark:text-gray-400 truncate">{o.customer.address || "No address"}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-xs text-gray-500 dark:text-gray-400">{o.orderNumber}</div>
                      <div className="text-sm dark:text-gray-200">{money(o.total)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {routes.length === 0 && unrouted.length === 0 && (
            <div className="card p-6 text-center text-sm text-gray-500 dark:text-gray-400">
              No deliveries on this day. Give orders a delivery day (on the order, or from the Calendar) to plan routes.
            </div>
          )}

          {routes.map((r, i) => (
            <RouteCard key={r.id} route={r} index={i} drivers={drivers} onChange={replaceRoute} onReload={load} />
          ))}
        </>
      )}

      {newRoute && (
        <Modal title="New route" onClose={() => setNewRoute(null)}>
          <form onSubmit={createRoute} className="space-y-3">
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {picked.size} order{picked.size === 1 ? "" : "s"} on {formatDay(date)}. You can add other places and optimize the order next.
            </p>
            <RouteFields value={newRoute} onChange={setNewRoute} drivers={drivers} />
            <button type="submit" disabled={busy === "create"} className="btn-primary w-full">
              {busy === "create" ? "Creating…" : "Create route"}
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}

function RouteFields({ value, onChange, drivers }) {
  const label = "block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1";
  return (
    <>
      <div>
        <label className={label}>Driver</label>
        <select value={value.driverId || ""} onChange={(e) => onChange({ ...value, driverId: e.target.value })} className="input w-full">
          <option value="">No driver yet</option>
          {drivers.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className={label}>Starts from</label>
        <input value={value.startAddress || ""} onChange={(e) => onChange({ ...value, startAddress: e.target.value })} placeholder="Your warehouse address" className="input w-full" />
      </div>
      <div className="grid grid-cols-2 gap-3 items-end">
        <div>
          <label className={label}>Leaves at</label>
          <input type="time" required value={value.startTime} onChange={(e) => onChange({ ...value, startTime: e.target.value })} className="input w-full" />
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 pb-2">
          <input type="checkbox" checked={value.returnToStart} onChange={(e) => onChange({ ...value, returnToStart: e.target.checked })} className="h-4 w-4 rounded border-gray-300 text-brand-500 focus:ring-brand-500" />
          Comes back at the end
        </label>
      </div>
    </>
  );
}

function RouteCard({ route, index, drivers, onChange, onReload }) {
  const notify = useNotify();
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState(null);
  const [place, setPlace] = useState(null);

  async function run(key, fn, success) {
    setBusy(key);
    try {
      const { data } = await fn();
      if (data?.id) onChange(data);
      if (success) notify.success(typeof success === "function" ? success(data) : success);
      return data;
    } catch (err) {
      notify.error(errorMessage(err, "Something went wrong"));
      return null;
    } finally {
      setBusy("");
    }
  }

  const optimize = () => run("optimize", () => api.post(`/delivery-routes/${route.id}/optimize`), (d) => (d.totalSeconds != null ? `Fastest order found: ${duration(d.totalSeconds)} in all` : "Route updated"));
  const move = (i, delta) => {
    const ids = route.stops.map((s) => s.id);
    const [id] = ids.splice(i, 1);
    ids.splice(i + delta, 0, id);
    run("order", () => api.put(`/delivery-routes/${route.id}/order`, { stopIds: ids }));
  };
  const removeStop = (s) => run("remove", () => api.delete(`/delivery-routes/${route.id}/stops/${s.id}`), `${s.label} removed from the route`).then((d) => d && onReload());

  async function saveSettings(e) {
    e.preventDefault();
    const data = await run("save", () => api.patch(`/delivery-routes/${route.id}`, { driverId: editing.driverId || null, startAddress: editing.startAddress, startTime: editing.startTime, returnToStart: editing.returnToStart }), "Route saved");
    if (data) setEditing(null);
  }

  async function addPlace(e) {
    e.preventDefault();
    const data = await run("place", () => api.post(`/delivery-routes/${route.id}/stops`, place), `${place.label} added`);
    if (data) setPlace(null);
  }

  async function removeRoute() {
    const ok = await notify.confirm({ title: "Delete this route?", message: "Its orders stay as they are and go back to the list of orders without a route.", confirmText: "Delete", danger: true });
    if (!ok) return;
    try {
      await api.delete(`/delivery-routes/${route.id}`);
      notify.success("Route deleted");
      onReload();
    } catch (err) {
      notify.error(errorMessage(err, "Couldn't delete the route"));
    }
  }

  const link = mapsRoute(route);
  const planned = route.totalSeconds != null;

  return (
    <section className="card overflow-hidden" aria-label={`Route ${index + 1}`}>
      <div className="p-4 border-b border-gray-100 dark:border-gray-700 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h2 className="text-base font-semibold dark:text-gray-100">
              {route.name || `Route ${index + 1}`}
              <span className="ml-2 text-sm font-normal text-gray-500 dark:text-gray-400">{route.driver ? route.driver.name : "No driver yet"}</span>
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Leaves {formatTime(route.startTime)} from {route.startAddress || "the first stop"}
              {route.returnToStart && route.startAddress ? ", comes back at the end" : ""}
            </p>
            {planned && (
              <p className="text-sm mt-1 dark:text-gray-200">
                <span className="font-semibold">{route.stops.length} stops</span> · {duration(route.totalSeconds)} · {km(route.totalMeters)} · done by <span className="font-semibold">{formatTime(route.finish)}</span>
                <span className="ml-2 text-[11px] text-gray-400 dark:text-gray-500">{route.provider === "google" ? "Google traffic times" : "estimated times"}</span>
              </p>
            )}
          </div>
          <span className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full ${route.status === "DONE" ? STATUS_COLORS.DELIVERED : route.status === "STARTED" ? STATUS_COLORS.OUT_FOR_DELIVERY : STATUS_COLORS.PENDING}`}>
            {route.status === "DONE" ? "Done" : route.status === "STARTED" ? `On the road · ${route.done}/${route.stops.length}` : "Planned"}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={optimize} disabled={busy === "optimize" || !route.stops.length} className="btn-primary btn-sm">
            {busy === "optimize" ? "Finding the fastest order…" : planned ? "Optimize again" : "Optimize route"}
          </button>
          <button type="button" onClick={() => setPlace({ label: "", address: "", serviceMinutes: 10 })} className="btn-secondary btn-sm">
            + Add a place
          </button>
          <button type="button" onClick={() => setEditing({ driverId: route.driverId || "", startAddress: route.startAddress || "", startTime: route.startTime, returnToStart: route.returnToStart })} className="btn-secondary btn-sm">
            Driver & start
          </button>
          {link && (
            <a href={link} target="_blank" rel="noreferrer" className="btn-secondary btn-sm">
              Open in Google Maps
            </a>
          )}
          <button type="button" onClick={removeRoute} className="btn-ghost btn-sm text-red-600 dark:text-red-400">
            Delete route
          </button>
        </div>
        {route.warnings.length > 0 && (
          <ul className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded-lg p-2.5 space-y-1">
            {route.warnings.map((w) => (
              <li key={w}>⚠ {w}</li>
            ))}
          </ul>
        )}
      </div>

      <ol className="divide-y divide-gray-100 dark:divide-gray-700">
        {route.stops.length === 0 && <li className="p-4 text-sm text-gray-500 dark:text-gray-400">No stops yet.</li>}
        {route.stops.map((s, i) => (
          <li key={s.id} className={`p-3 sm:px-4 flex items-start gap-3 ${s.completedAt ? "opacity-60" : ""}`}>
            <span className={`mt-0.5 h-7 w-7 shrink-0 rounded-full text-xs font-bold flex items-center justify-center ${s.completedAt ? "bg-green-500 text-white" : "bg-brand-500 text-white"}`}>{s.completedAt ? "✓" : i + 1}</span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium dark:text-gray-100">
                {s.arrival && <span className={`mr-1.5 ${s.late ? "text-red-600 dark:text-red-400" : "text-brand-600 dark:text-brand-400"}`}>{formatTime(s.arrival)}</span>}
                {s.label}
                {!s.order && <span className="ml-1.5 text-[11px] font-normal px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300">place</span>}
              </div>
              <div className="text-xs text-gray-500 dark:text-gray-400 truncate">{s.address || "No address"}</div>
              <div className="text-[11px] text-gray-400 dark:text-gray-500">
                {s.order && (
                  <>
                    {s.order.orderNumber} · <span className={`px-1.5 rounded ${STATUS_COLORS[s.order.status]}`}>{STATUS_LABELS[s.order.status]}</span>
                    {s.order.deliveryTime && ` · asked for ${formatTime(s.order.deliveryTime)}`}
                  </>
                )}
                {s.legSeconds != null && ` · ${duration(s.legSeconds)} drive (${km(s.legMeters)})`}
                {` · ${s.serviceMinutes} min there`}
                {s.notifiedAt && ` · customer told ${s.notifiedEta} min`}
              </div>
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              <button type="button" disabled={!!busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${s.label} earlier`} className="btn-ghost !p-1.5 disabled:opacity-30">
                ↑
              </button>
              <button type="button" disabled={!!busy || i === route.stops.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${s.label} later`} className="btn-ghost !p-1.5 disabled:opacity-30">
                ↓
              </button>
              <button type="button" disabled={!!busy} onClick={() => removeStop(s)} aria-label={`Remove ${s.label} from the route`} className="btn-ghost !p-1.5 text-gray-400 hover:text-red-500">
                ✕
              </button>
            </div>
          </li>
        ))}
      </ol>

      {editing && (
        <Modal title="Driver & start" onClose={() => setEditing(null)}>
          <form onSubmit={saveSettings} className="space-y-3">
            <RouteFields value={editing} onChange={setEditing} drivers={drivers} />
            <button type="submit" disabled={busy === "save"} className="btn-primary w-full">
              Save
            </button>
          </form>
        </Modal>
      )}
      {place && (
        <Modal title="Add a place to the route" onClose={() => setPlace(null)}>
          <form onSubmit={addPlace} className="space-y-3">
            <p className="text-sm text-gray-500 dark:text-gray-400">Any other stop on the way: a supplier pickup, the bank, a second warehouse…</p>
            <input required value={place.label} onChange={(e) => setPlace({ ...place, label: e.target.value })} maxLength={80} placeholder="Name, e.g. Supplier pickup" className="input w-full" />
            <input required value={place.address} onChange={(e) => setPlace({ ...place, address: e.target.value })} maxLength={300} placeholder="Address" className="input w-full" />
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              Time spent there
              <input type="number" min="0" max="240" value={place.serviceMinutes} onChange={(e) => setPlace({ ...place, serviceMinutes: Number(e.target.value) })} className="input w-20" />
              min
            </label>
            <button type="submit" disabled={busy === "place"} className="btn-primary w-full">
              Add place
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}

// ======================================================================= on the road
const SEND_EVERY_MS = 20_000;

// While one of the driver's routes is under way, send the phone's position to the office.
// Browsers only do this while the page is open, so the screen can be kept on.
function useShareLocation(route, enabled) {
  const [state, setState] = useState("off"); // off | sharing | denied | unavailable
  const lastSent = useRef(0);
  const routeId = route?.id;
  useEffect(() => {
    if (!enabled || !routeId) return setState("off");
    if (!navigator.geolocation) return setState("unavailable");
    let stopped = false;
    const send = (pos) => {
      if (stopped || Date.now() - lastSent.current < SEND_EVERY_MS) return;
      lastSent.current = Date.now();
      const { latitude, longitude, accuracy, speed } = pos.coords;
      api
        .post(`/delivery-routes/${routeId}/location`, { lat: latitude, lng: longitude, accuracy: accuracy ?? null, speed: speed ?? null })
        .then(() => !stopped && setState("sharing"))
        .catch((err) => {
          if (err.response?.status === 409) stopped = true; // the route ended
        });
    };
    const id = navigator.geolocation.watchPosition(send, (err) => setState(err.code === 1 ? "denied" : "unavailable"), { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 });
    // watchPosition only fires when the phone moves; also send while standing still
    const tick = setInterval(() => navigator.geolocation.getCurrentPosition(send, () => {}, { maximumAge: 15_000, timeout: 15_000 }), SEND_EVERY_MS);
    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(id);
      clearInterval(tick);
    };
  }, [enabled, routeId]);
  return state;
}

function useWakeLock() {
  const [on, setOn] = useState(false);
  const lock = useRef(null);
  const supported = typeof navigator !== "undefined" && "wakeLock" in navigator;
  useEffect(() => {
    if (!on || !supported) return;
    let released = false;
    const grab = () =>
      navigator.wakeLock
        .request("screen")
        .then((l) => (released ? l.release() : (lock.current = l)))
        .catch(() => setOn(false));
    grab();
    // the lock is dropped when the page is hidden; take it again on return
    const again = () => document.visibilityState === "visible" && grab();
    document.addEventListener("visibilitychange", again);
    return () => {
      released = true;
      document.removeEventListener("visibilitychange", again);
      lock.current?.release().catch(() => {});
      lock.current = null;
    };
  }, [on, supported]);
  return { supported, on, setOn };
}

function DriverView({ readOnly = false }) {
  const notify = useNotify();
  const [date, setDate] = useDay();
  const { data, loading, replaceRoute } = useRoutes(date);
  const [notifying, setNotifying] = useState(null); // { route, stop }
  const [finishing, setFinishing] = useState(null); // stop
  const routes = data?.routes || [];
  const { user } = useAuth();
  const underWay = routes.find((r) => r.status === "STARTED" && r.driver?.id === user?.id);
  const sharing = useShareLocation(underWay, !readOnly && date === localToday());
  const wake = useWakeLock();

  async function call(fn, success) {
    try {
      const { data } = await fn();
      if (data?.id) replaceRoute(data);
      if (success) notify.success(success);
    } catch (err) {
      notify.error(errorMessage(err, "Something went wrong"));
    }
  }

  async function start(route) {
    const ok = await notify.confirm({ title: "Start this route?", message: "Its orders will be marked out for delivery.", confirmText: "Start" });
    if (ok) call(() => api.post(`/delivery-routes/${route.id}/start`), "Route started. Drive safe!");
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold dark:text-gray-100">{readOnly ? "Deliveries" : "My route"}</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">{formatDay(date, { weekday: "long", month: "long", day: "numeric" })}</p>
        </div>
        <DayPicker date={date} setDate={setDate} />
      </div>

      {underWay && !readOnly && date === localToday() && (
        <div
          className={`rounded-xl px-3 py-2.5 text-sm flex items-center justify-between gap-3 flex-wrap ${sharing === "denied" || sharing === "unavailable" ? "bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-200" : "bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-200"}`}
          role="status"
        >
          <span>
            {sharing === "denied"
              ? "Location is blocked, so the office can't see where you are. Allow location for this site in your browser settings."
              : sharing === "unavailable"
                ? "Your position isn't available right now."
                : "📍 Sharing your location with the office while your route is under way. Keep this page open."}
          </span>
          {wake.supported && (
            <button type="button" onClick={() => wake.setOn(!wake.on)} aria-pressed={wake.on} className="btn-secondary btn-sm">
              {wake.on ? "Screen stays on ✓" : "Keep screen on"}
            </button>
          )}
        </div>
      )}

      {loading && !data ? (
        <ListSkeleton />
      ) : routes.length === 0 ? (
        <div className="card p-6 text-center text-sm text-gray-500 dark:text-gray-400">No route for this day.</div>
      ) : (
        routes.map((route) => {
          const next = route.stops.find((s) => !s.completedAt);
          const link = mapsRoute(route);
          return (
            <section key={route.id} className="space-y-3">
              <div className="card p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm dark:text-gray-200">
                    <span className="font-semibold">
                      {route.done}/{route.stops.length} stops done
                    </span>
                    {route.finish && <span className="text-gray-500 dark:text-gray-400"> · planned to finish {formatTime(route.finish)}</span>}
                  </div>
                  {link && (
                    <a href={link} target="_blank" rel="noreferrer" className="btn-secondary btn-sm shrink-0">
                      Whole route in Maps
                    </a>
                  )}
                </div>
                <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                  <div className="h-full bg-green-500 transition-all" style={{ width: `${route.stops.length ? (route.done / route.stops.length) * 100 : 0}%` }} />
                </div>
                {route.status === "PLANNED" && !readOnly && (
                  <button type="button" onClick={() => start(route)} className="btn-primary w-full">
                    Start route
                  </button>
                )}
              </div>

              <ol className="space-y-2">
                {route.stops.map((s, i) => {
                  const isNext = next?.id === s.id;
                  return (
                    <li key={s.id} className={`card p-4 ${isNext ? "ring-2 ring-brand-500" : ""} ${s.completedAt ? "opacity-60" : ""}`}>
                      <div className="flex items-start gap-3">
                        <span className={`h-8 w-8 shrink-0 rounded-full text-sm font-bold flex items-center justify-center ${s.completedAt ? "bg-green-500 text-white" : isNext ? "bg-brand-500 text-white" : "bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300"}`}>
                          {s.completedAt ? "✓" : i + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-semibold text-sm dark:text-gray-100">{s.label}</div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">{s.address || "No address"}</div>
                            </div>
                            {s.arrival && !s.completedAt && <div className="text-sm font-semibold text-brand-600 dark:text-brand-400 shrink-0">~{formatTime(s.arrival)}</div>}
                          </div>
                          {s.order && (
                            <div className="mt-1 text-xs text-gray-600 dark:text-gray-300">
                              {s.order.orderNumber} · {s.order.items.map((it) => `${Number(it.quantity)} ${String(it.product.unit).toLowerCase()} ${it.product.name}`).join(" · ")}
                            </div>
                          )}
                          {s.order?.notes && <div className="mt-1 text-xs text-gray-500 dark:text-gray-400 italic">{s.order.notes}</div>}
                          {s.notifiedAt && !s.completedAt && (
                            <div className="mt-1 text-[11px] text-green-700 dark:text-green-400">
                              Customer told ~{s.notifiedEta} min at {new Date(s.notifiedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
                            </div>
                          )}
                          {!s.completedAt && !readOnly && (
                            <div className="mt-3 grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
                              {s.address && (
                                <a href={mapsDirections(s.address)} target="_blank" rel="noreferrer" className="btn-secondary btn-sm justify-center">
                                  Navigate
                                </a>
                              )}
                              {s.phone && (
                                <a href={`tel:${s.phone}`} className="btn-secondary btn-sm justify-center">
                                  Call
                                </a>
                              )}
                              {s.order && (
                                <button type="button" onClick={() => setNotifying({ route, stop: s })} className="btn-soft btn-sm justify-center">
                                  {s.notifiedAt ? "Notify again" : "Notify customer"}
                                </button>
                              )}
                              <button type="button" onClick={() => setFinishing(s)} className="btn-sm justify-center rounded-lg bg-green-600 hover:bg-green-700 text-white font-medium px-3 py-1.5">
                                {s.order ? "Delivered" : "Done"}
                              </button>
                            </div>
                          )}
                          {s.completedAt && !readOnly && (
                            <button type="button" onClick={() => call(() => api.post(`/delivery-routes/stops/${s.id}/reopen`), "Stop reopened")} className="mt-1 text-xs text-gray-500 underline">
                              Undo
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })
      )}

      {notifying && (
        <NotifyModal
          stop={notifying.stop}
          route={notifying.route}
          companyName={data?.companyName}
          options={data?.notify || {}}
          onClose={() => setNotifying(null)}
          onSent={() => {
            setNotifying(null);
            api.get("/delivery-routes", { params: { date } }).then(({ data: d }) => d.routes.forEach(replaceRoute));
          }}
        />
      )}
      {finishing && (
        <FinishModal
          stop={finishing}
          onClose={() => setFinishing(null)}
          onDone={(notes) => {
            setFinishing(null);
            call(() => api.post(`/delivery-routes/stops/${finishing.id}/complete`, notes ? { deliveryNotes: notes } : {}), finishing.order ? `${finishing.label}: delivered` : `${finishing.label}: done`);
          }}
        />
      )}
    </div>
  );
}

function FinishModal({ stop, onClose, onDone }) {
  const [notes, setNotes] = useState(stop.order?.deliveryNotes || "");
  return (
    <Modal title={stop.order ? `Delivered to ${stop.label}?` : `Done at ${stop.label}?`} onClose={onClose}>
      <div className="space-y-3">
        {stop.order && (
          <label className="block text-sm text-gray-700 dark:text-gray-300">
            Delivery notes (optional)
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. left at the back door" className="input w-full mt-1" />
          </label>
        )}
        <button type="button" onClick={() => onDone(notes.trim())} className="w-full rounded-lg bg-green-600 hover:bg-green-700 text-white font-medium py-2.5">
          {stop.order ? "Mark delivered" : "Mark done"}
        </button>
      </div>
    </Modal>
  );
}

// "+1 514 555 0123" style digits for wa.me links
function intlDigits(phone) {
  const raw = String(phone || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (raw.startsWith("+")) return digits;
  return digits.length === 10 ? `1${digits}` : digits;
}

function NotifyModal({ stop, route, companyName, options, onClose, onSent }) {
  const notify = useNotify();
  const { user } = useAuth();
  const [minutes, setMinutes] = useState(null);
  const [source, setSource] = useState("Working out how far you are…");
  const [edited, setEdited] = useState(null); // text the driver typed; null = use the template
  const [sending, setSending] = useState("");

  // minutes from where the phone is now; else from the plan
  useEffect(() => {
    let cancelled = false;
    const fallback = () => {
      const planned = stop.legSeconds ? Math.max(1, Math.round(stop.legSeconds / 60)) : 15;
      if (!cancelled) {
        setMinutes(planned);
        setSource("From the route plan. Adjust it if needed.");
      }
    };
    if (!navigator.geolocation) return fallback();
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { data } = await api.post(`/delivery-routes/stops/${stop.id}/eta`, { lat: pos.coords.latitude, lng: pos.coords.longitude });
          if (cancelled) return;
          setMinutes(data.minutes);
          setSource(data.provider === "google" ? "From where you are now, with current traffic." : "From where you are now (estimated drive).");
        } catch {
          fallback();
        }
      },
      fallback,
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
    );
    return () => {
      cancelled = true;
    };
  }, [stop.id]);

  const driver = (route.driver?.name || user?.name || "").split(" ")[0];
  const template = useMemo(
    () => `Hi ${stop.label}, ${driver ? `${driver} from ` : ""}${companyName || "us"} here. Your delivery (${stop.order?.orderNumber}) is on its way and should arrive in about ${minutes ?? "…"} minute${minutes === 1 ? "" : "s"}.`,
    [stop, driver, companyName, minutes]
  );
  const message = edited ?? template;

  async function record(channel) {
    setSending(channel);
    try {
      await api.post(`/delivery-routes/stops/${stop.id}/notify`, { minutes, channel, message });
      return true;
    } catch (err) {
      notify.error(errorMessage(err, "Couldn't send the message"));
      return false;
    } finally {
      setSending("");
    }
  }

  async function viaServer(channel) {
    if (await record(channel)) {
      notify.success(channel === "sms" ? "Text message sent" : "Email sent");
      onSent();
    }
  }

  async function viaPhone(kind) {
    if (!(await record("manual"))) return;
    const url = kind === "whatsapp" ? `https://wa.me/${intlDigits(stop.phone)}?text=${encodeURIComponent(message)}` : `sms:${stop.phone}?&body=${encodeURIComponent(message)}`;
    if (kind === "whatsapp") window.open(url, "_blank", "noopener");
    else window.location.href = url;
    onSent();
  }

  const ready = minutes != null && !sending;
  const step = (d) => setMinutes((m) => Math.max(1, Math.min(600, (m || 0) + d)));

  return (
    <Modal title={`Tell ${stop.label} you're on the way`} onClose={onClose}>
      <div className="space-y-4">
        <div>
          <div className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Arriving in</div>
          <div className="flex items-center justify-center gap-2">
            <button type="button" onClick={() => step(-5)} disabled={minutes == null} className="btn-secondary !px-3">
              −5
            </button>
            <button type="button" onClick={() => step(-1)} disabled={minutes == null} className="btn-secondary !px-3">
              −1
            </button>
            <div className="w-24 text-center">
              <div className="text-3xl font-bold tabular-nums dark:text-gray-100" aria-live="polite">
                {minutes ?? "…"}
              </div>
              <div className="text-xs text-gray-500 dark:text-gray-400">minutes</div>
            </div>
            <button type="button" onClick={() => step(1)} disabled={minutes == null} className="btn-secondary !px-3">
              +1
            </button>
            <button type="button" onClick={() => step(5)} disabled={minutes == null} className="btn-secondary !px-3">
              +5
            </button>
          </div>
          <p className="mt-2 text-center text-xs text-gray-500 dark:text-gray-400">{source}</p>
        </div>

        <label className="block text-sm text-gray-700 dark:text-gray-300">
          Message
          <textarea value={message} onChange={(e) => setEdited(e.target.value)} rows={4} maxLength={600} className="input w-full mt-1 text-sm" />
        </label>
        {edited !== null && (
          <button type="button" onClick={() => setEdited(null)} className="-mt-2 text-xs text-brand-600 dark:text-brand-400">
            Use the standard message
          </button>
        )}

        <div className="space-y-2">
          {options.sms && stop.phone && (
            <button type="button" disabled={!ready} onClick={() => viaServer("sms")} className="btn-primary w-full">
              {sending === "sms" ? "Sending…" : "Send text message"}
            </button>
          )}
          {stop.phone && (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={!ready} onClick={() => viaPhone("sms")} className={options.sms ? "btn-secondary" : "btn-primary"}>
                Text from my phone
              </button>
              <button type="button" disabled={!ready} onClick={() => viaPhone("whatsapp")} className="btn-secondary">
                WhatsApp
              </button>
            </div>
          )}
          {options.email && stop.email && (
            <button type="button" disabled={!ready} onClick={() => viaServer("email")} className="btn-secondary w-full">
              {sending === "email" ? "Sending…" : `Email ${stop.email}`}
            </button>
          )}
          {!stop.phone && !(options.email && stop.email) && <p className="text-sm text-amber-600 dark:text-amber-400">This customer has no phone number{options.email ? " or email" : ""}. Add one on the Customers page.</p>}
        </div>
      </div>
    </Modal>
  );
}

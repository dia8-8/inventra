import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import api from "../api/client";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { formatTime } from "../lib/days";

// Live view of the day's routes for the office: where each driver is, their trail, the stops,
// and whether they are on time. Map: Leaflet with OpenStreetMap tiles (free, no key).
const REFRESH_MS = 15_000;
const COLORS = ["#dc2626", "#2563eb", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#db2777", "#65a30d"];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = (iso, now) => {
  if (!iso) return null;
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min ago`;
};
const clockOf = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function delayBadge(delay) {
  if (delay == null) return null;
  if (delay > 5) return { text: `${delay} min late`, cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" };
  if (delay < -5) return { text: `${-delay} min early`, cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300" };
  return { text: "On time", cls: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300" };
}

function stopIcon(n, state, color) {
  const bg = state === "done" ? "#16a34a" : state === "next" ? color : "#6b7280";
  const ring = state === "next" ? `box-shadow:0 0 0 4px ${color}55;` : "";
  return L.divIcon({
    className: "",
    html: `<div style="width:26px;height:26px;border-radius:9999px;background:${bg};color:#fff;font:700 12px/26px Inter,sans-serif;text-align:center;border:2px solid #fff;${ring}">${state === "done" ? "✓" : n}</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

function driverIcon(name, color, fresh) {
  const bg = fresh ? color : "#9ca3af";
  return L.divIcon({
    className: "",
    html: `<div style="display:flex;align-items:center;gap:4px;transform:translate(-14px,-14px)">
      <div style="width:28px;height:28px;border-radius:9999px;background:${bg};border:3px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;font-size:14px">🚚</div>
      <div style="background:#fff;color:#111827;font:600 11px Inter,sans-serif;padding:2px 6px;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.25);white-space:nowrap">${esc(name)}</div>
    </div>`,
    iconSize: [0, 0],
  });
}

const homeIcon = L.divIcon({
  className: "",
  html: `<div style="width:26px;height:26px;border-radius:7px;background:#111827;color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)">🏠</div>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

export default function LiveTracking({ date }) {
  const notify = useNotify();
  const [data, setData] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [focus, setFocus] = useState(null); // route id to zoom on
  const mapEl = useRef(null);
  const map = useRef(null);
  const layer = useRef(null);
  const fitted = useRef(false);

  // load, then keep refreshing while it is today
  useEffect(() => {
    let timer;
    let stopped = false;
    fitted.current = false;
    async function load() {
      try {
        const { data } = await api.get("/delivery-routes/tracking", { params: { date } });
        if (stopped) return;
        setData(data);
        if (data.isToday) timer = setTimeout(load, REFRESH_MS);
      } catch (err) {
        if (!stopped) notify.error(errorMessage(err, "Couldn't load the tracking"));
      }
    }
    load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [date]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  // the map itself
  useEffect(() => {
    if (!mapEl.current || map.current) return;
    map.current = L.map(mapEl.current, { zoomControl: true, attributionControl: true }).setView([45.5, -73.6], 11);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, []);

  const colorOf = useMemo(() => {
    const m = new Map();
    (data?.routes || []).forEach((r, i) => m.set(r.id, COLORS[i % COLORS.length]));
    return m;
  }, [data]);

  // draw everything again on each refresh
  useEffect(() => {
    if (!map.current || !data) return;
    const group = layer.current;
    group.clearLayers();
    const bounds = [];
    const focusBounds = [];
    for (const r of data.routes) {
      const color = colorOf.get(r.id);
      const mine = (pt) => {
        bounds.push(pt);
        if (r.id === focus) focusBounds.push(pt);
      };
      if (r.start) {
        L.marker([r.start.lat, r.start.lng], { icon: homeIcon, title: "Start" }).addTo(group);
        mine([r.start.lat, r.start.lng]);
      }
      // the planned path, faint
      const planned = [r.start, ...r.stops.map((s) => s.point)].filter(Boolean).map((p) => [p.lat, p.lng]);
      if (r.returnToStart && r.start) planned.push([r.start.lat, r.start.lng]);
      if (planned.length > 1) L.polyline(planned, { color, weight: 3, opacity: 0.35, dashArray: "6 8" }).addTo(group);
      // where the driver actually went
      if (r.trail.length > 1) L.polyline(r.trail, { color, weight: 4, opacity: 0.9 }).addTo(group);
      r.stops.forEach((s, i) => {
        if (!s.point) return;
        const state = s.completedAt ? "done" : s.id === r.live.nextStopId ? "next" : "todo";
        L.marker([s.point.lat, s.point.lng], { icon: stopIcon(i + 1, state, color), zIndexOffset: state === "next" ? 500 : 0 })
          .bindPopup(
            `<b>${esc(s.label)}</b><br>${esc(s.address || "")}<br>${s.completedAt ? `Done at ${clockOf(s.completedAt)}` : s.arrival ? `Planned ${esc(formatTime(s.arrival))}` : ""}`
          )
          .addTo(group);
        mine([s.point.lat, s.point.lng]);
      });
      if (r.position) {
        L.marker([r.position.lat, r.position.lng], { icon: driverIcon(r.driver?.name || "Driver", color, r.position.fresh), zIndexOffset: 1000 })
          .bindPopup(`<b>${esc(r.driver?.name || "Driver")}</b><br>Seen ${esc(ago(r.position.at, Date.now()))}`)
          .addTo(group);
        if (r.position.accuracy && r.position.accuracy < 2000) L.circle([r.position.lat, r.position.lng], { radius: r.position.accuracy, color, weight: 1, opacity: 0.4, fillOpacity: 0.08 }).addTo(group);
        mine([r.position.lat, r.position.lng]);
      }
    }
    if (focus && focusBounds.length) map.current.fitBounds(focusBounds, { padding: [40, 40], maxZoom: 15 });
    else if (!fitted.current && bounds.length) {
      map.current.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
      fitted.current = true;
    }
  }, [data, focus, colorOf]);

  const routes = data?.routes || [];

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px] items-start">
      <div className="card overflow-hidden">
        <div ref={mapEl} className="h-[420px] sm:h-[560px] w-full z-0" role="region" aria-label="Map of the deliveries" />
        <div className="px-3 py-2 text-[11px] text-gray-500 dark:text-gray-400 flex justify-between gap-2 flex-wrap">
          <span>Solid line: where the driver went · dashed: the plan · 🏠 start</span>
          {data?.isToday ? <span>Updates every {REFRESH_MS / 1000} s</span> : <span>Not today: nothing live</span>}
        </div>
      </div>

      <div className="space-y-3">
        {data && routes.length === 0 && <div className="card p-4 text-sm text-gray-500 dark:text-gray-400">No routes on this day.</div>}
        {routes.map((r) => {
          const color = colorOf.get(r.id);
          const next = r.stops.find((s) => s.id === r.live.nextStopId);
          const badge = delayBadge(r.live.delay);
          const seen = ago(r.position?.at, now);
          const events = [
            r.startedAt && { at: r.startedAt, text: "Started the route" },
            ...r.stops.flatMap((s) => [s.notifiedAt && { at: s.notifiedAt, text: `Told ${s.label}: ~${s.notifiedEta} min` }, s.completedAt && { at: s.completedAt, text: s.order ? `Delivered to ${s.label}` : `Done at ${s.label}` }]),
          ]
            .filter(Boolean)
            .sort((a, b) => new Date(b.at) - new Date(a.at));
          return (
            <section key={r.id} className={`card p-4 space-y-3 cursor-pointer transition ${focus === r.id ? "ring-2 ring-brand-500" : ""}`} onClick={() => setFocus(focus === r.id ? null : r.id)} aria-label={`Route of ${r.driver?.name || "no driver"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold flex items-center gap-2 dark:text-gray-100">
                    <span className="h-3 w-3 rounded-full shrink-0" style={{ background: color }} />
                    {r.driver?.name || "No driver"}
                    {r.name && <span className="font-normal text-gray-500 dark:text-gray-400">· {r.name}</span>}
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {r.status === "PLANNED" && `Not started · leaves ${formatTime(r.startTime)}`}
                    {r.status === "STARTED" && (seen ? `Last seen ${seen}${r.position.fresh ? "" : " (phone not sending)"}` : "Started, waiting for the phone's position")}
                    {r.status === "DONE" && r.live.finishedAt && `Finished at ${clockOf(r.live.finishedAt)}`}
                  </p>
                </div>
                {badge && <span className={`shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-full ${badge.cls}`}>{badge.text}</span>}
              </div>

              <div>
                <div className="flex justify-between text-xs text-gray-600 dark:text-gray-300 mb-1">
                  <span>
                    {r.done}/{r.stops.length} stops
                  </span>
                  {r.live.finishEstimate && r.status !== "DONE" && (
                    <span>
                      Done by ~{formatTime(r.live.finishEstimate)}
                      {r.finish && r.live.finishEstimate !== r.finish && <span className="text-gray-400"> (plan {formatTime(r.finish)})</span>}
                    </span>
                  )}
                </div>
                <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                  <div className="h-full transition-all" style={{ width: `${r.stops.length ? (r.done / r.stops.length) * 100 : 0}%`, background: color }} />
                </div>
              </div>

              {next && r.status === "STARTED" && (
                <div className="rounded-lg bg-gray-50 dark:bg-gray-900/40 px-3 py-2 text-sm">
                  <div className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Next stop</div>
                  <div className="font-medium dark:text-gray-100">{next.label}</div>
                  <div className="text-xs text-gray-600 dark:text-gray-300">
                    {r.live.eta ? `Arriving ~${formatTime(r.live.eta)}` : "Arrival unknown"}
                    {next.arrival && ` · planned ${formatTime(next.arrival)}`}
                    {next.notifiedAt && ` · customer told ~${next.notifiedEta} min`}
                  </div>
                </div>
              )}

              {events.length > 0 && (
                <ol className="space-y-1 max-h-40 overflow-auto text-xs">
                  {events.slice(0, 12).map((e, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="w-16 shrink-0 tabular-nums text-gray-400 dark:text-gray-500">{clockOf(e.at)}</span>
                      <span className="text-gray-700 dark:text-gray-300">{e.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          );
        })}
        <p className="text-[11px] text-gray-400 dark:text-gray-500">
          A driver's position is sent from their phone while their route is under way and the app is open. Tap a driver to zoom to their route.
        </p>
      </div>
    </div>
  );
}

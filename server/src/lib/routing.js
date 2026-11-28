// Route planning: where places are (geocoding), how long it takes to drive between them, and the
// order of stops that finishes the day soonest.
//
// With GOOGLE_MAPS_SERVER_KEY set (a key with the Geocoding API and the Routes API enabled), addresses
// are found by Google and drive times come from real roads and current traffic. Without it, addresses
// are found with OpenStreetMap (Nominatim) and drive times are estimated from the distance.

const GOOGLE_KEY = () => process.env.GOOGLE_MAPS_SERVER_KEY || "";
const GEOCODE_URL = () => process.env.GOOGLE_GEOCODE_URL || "https://maps.googleapis.com/maps/api/geocode/json";
const MATRIX_URL = () => process.env.GOOGLE_ROUTES_MATRIX_URL || "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
const NOMINATIM_URL = () => process.env.NOMINATIM_URL || "https://nominatim.openstreetmap.org/search";

// Estimates when no map service is available: roads are ~1.35x the straight line, ~38 km/h average
const ROAD_FACTOR = 1.35;
const AVERAGE_KMH = 38;
const EXACT_LIMIT = 12; // up to this many stops every possible order is checked

const providerName = () => (GOOGLE_KEY() ? "google" : "estimate");

// ---------------------------------------------------------------- geocoding
let lastNominatim = 0;
async function politeWait() {
  // Nominatim allows one request per second
  const wait = lastNominatim + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
}

async function geocode(address) {
  const query = String(address || "").trim();
  if (!query) return null;
  try {
    if (GOOGLE_KEY()) {
      const url = `${GEOCODE_URL()}?address=${encodeURIComponent(query)}&key=${encodeURIComponent(GOOGLE_KEY())}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      const data = await res.json();
      const loc = data?.results?.[0]?.geometry?.location;
      return loc ? { lat: loc.lat, lng: loc.lng } : null;
    }
    await politeWait();
    const url = `${NOMINATIM_URL()}?format=json&limit=1&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { "User-Agent": "Inventra delivery planner", Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.[0] ? { lat: Number(data[0].lat), lng: Number(data[0].lon) } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- drive times
function haversineMeters(a, b) {
  const R = 6_371_000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function estimateLeg(a, b) {
  const meters = Math.round(haversineMeters(a, b) * ROAD_FACTOR);
  const seconds = Math.round(meters / ((AVERAGE_KMH * 1000) / 3600)) + (meters > 0 ? 60 : 0); // + a minute to get going and park
  return { meters, seconds };
}

function estimateMatrix(points) {
  const n = points.length;
  const seconds = Array.from({ length: n }, () => Array(n).fill(0));
  const meters = Array.from({ length: n }, () => Array(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const leg = estimateLeg(points[i], points[j]);
      seconds[i][j] = leg.seconds;
      meters[i][j] = leg.meters;
    }
  return { seconds, meters, provider: "estimate" };
}

const waypoint = (p) => ({ waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } });

// Google Routes API: one request gives every origin -> destination pair (up to 25 x 25)
async function googleMatrix(points) {
  const res = await fetch(MATRIX_URL(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_KEY(),
      "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,condition",
    },
    body: JSON.stringify({ origins: points.map(waypoint), destinations: points.map(waypoint), travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE" }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Routes API responded ${res.status}`);
  const elements = await res.json();
  const n = points.length;
  const fallback = estimateMatrix(points);
  const seconds = fallback.seconds.map((r) => r.slice());
  const meters = fallback.meters.map((r) => r.slice());
  for (const el of Array.isArray(elements) ? elements : []) {
    const i = el.originIndex ?? 0;
    const j = el.destinationIndex ?? 0;
    if (i === j || i >= n || j >= n || (el.condition && el.condition !== "ROUTE_EXISTS")) continue;
    seconds[i][j] = parseInt(String(el.duration || "0").replace("s", ""), 10) || seconds[i][j];
    meters[i][j] = el.distanceMeters ?? meters[i][j];
  }
  return { seconds, meters, provider: "google" };
}

async function travelMatrix(points) {
  if (GOOGLE_KEY() && points.length <= 25) {
    try {
      return await googleMatrix(points);
    } catch (err) {
      console.error("Google route matrix failed, using estimates:", err.message);
    }
  }
  return estimateMatrix(points);
}

// Drive time from one point to another (for "how far is the driver from the customer")
async function travelTime(from, to) {
  const m = await travelMatrix([from, to]);
  return { seconds: m.seconds[0][1], meters: m.meters[0][1], provider: m.provider };
}

// ---------------------------------------------------------------- the best order
// cost[i][j]: seconds from point i to j; point 0 is the start. Stops are 1..n.
// Returns the visiting order of stops (as point indexes) with the smallest total time.
function bestOrder(cost, returnToStart) {
  const n = cost.length - 1;
  if (n <= 1) return n === 1 ? [1] : [];
  if (n <= EXACT_LIMIT) return exactOrder(cost, n, returnToStart);
  return improve(nearestNeighbour(cost, n), cost, returnToStart);
}

// Held-Karp: checks every order, in O(2^n * n^2)
function exactOrder(cost, n, returnToStart) {
  const FULL = 1 << n;
  const best = new Float64Array(FULL * n).fill(Infinity);
  const prev = new Int8Array(FULL * n).fill(-1);
  for (let k = 0; k < n; k++) best[(1 << k) * n + k] = cost[0][k + 1];
  for (let mask = 1; mask < FULL; mask++) {
    for (let last = 0; last < n; last++) {
      const here = best[mask * n + last];
      if (!(mask & (1 << last)) || here === Infinity) continue;
      for (let next = 0; next < n; next++) {
        if (mask & (1 << next)) continue;
        const m2 = mask | (1 << next);
        const value = here + cost[last + 1][next + 1];
        if (value < best[m2 * n + next]) {
          best[m2 * n + next] = value;
          prev[m2 * n + next] = last;
        }
      }
    }
  }
  const all = FULL - 1;
  let end = 0;
  let endValue = Infinity;
  for (let last = 0; last < n; last++) {
    const value = best[all * n + last] + (returnToStart ? cost[last + 1][0] : 0);
    if (value < endValue) {
      endValue = value;
      end = last;
    }
  }
  const order = [];
  for (let mask = all, cur = end; cur !== -1; ) {
    order.push(cur + 1);
    const p = prev[mask * n + cur];
    mask &= ~(1 << cur);
    cur = p;
  }
  return order.reverse();
}

function nearestNeighbour(cost, n) {
  const left = new Set(Array.from({ length: n }, (_, i) => i + 1));
  const order = [];
  let at = 0;
  while (left.size) {
    let pick = null;
    for (const j of left) if (pick === null || cost[at][j] < cost[at][pick]) pick = j;
    order.push(pick);
    left.delete(pick);
    at = pick;
  }
  return order;
}

function tourCost(order, cost, returnToStart) {
  let total = 0;
  let at = 0;
  for (const j of order) {
    total += cost[at][j];
    at = j;
  }
  return total + (returnToStart ? cost[at][0] : 0);
}

// 2-opt (reverse a stretch) and or-opt (move one stop) until nothing gets shorter
function improve(order, cost, returnToStart) {
  let bestOrderSoFar = order.slice();
  let bestCost = tourCost(bestOrderSoFar, cost, returnToStart);
  let better = true;
  for (let round = 0; better && round < 200; round++) {
    better = false;
    for (let i = 0; i < bestOrderSoFar.length - 1; i++)
      for (let k = i + 1; k < bestOrderSoFar.length; k++) {
        const candidate = [...bestOrderSoFar.slice(0, i), ...bestOrderSoFar.slice(i, k + 1).reverse(), ...bestOrderSoFar.slice(k + 1)];
        const c = tourCost(candidate, cost, returnToStart);
        if (c < bestCost - 1e-6) {
          bestOrderSoFar = candidate;
          bestCost = c;
          better = true;
        }
      }
    for (let i = 0; i < bestOrderSoFar.length; i++)
      for (let k = 0; k < bestOrderSoFar.length; k++) {
        if (i === k) continue;
        const rest = bestOrderSoFar.filter((_, idx) => idx !== i);
        const candidate = [...rest.slice(0, k), bestOrderSoFar[i], ...rest.slice(k)];
        const c = tourCost(candidate, cost, returnToStart);
        if (c < bestCost - 1e-6) {
          bestOrderSoFar = candidate;
          bestCost = c;
          better = true;
        }
      }
  }
  return bestOrderSoFar;
}

// Arrival times along a given order. serviceSeconds[j] = time spent at point j.
function schedule(order, matrix, serviceSeconds, returnToStart) {
  let t = 0;
  let meters = 0;
  let at = 0;
  const legs = order.map((j) => {
    const legSeconds = matrix.seconds[at][j];
    const legMeters = matrix.meters[at][j];
    t += legSeconds;
    meters += legMeters;
    const arrival = t;
    t += serviceSeconds[j] || 0;
    at = j;
    return { point: j, legSeconds, legMeters, arrivalOffset: arrival };
  });
  if (returnToStart && order.length) {
    t += matrix.seconds[at][0];
    meters += matrix.meters[at][0];
  }
  return { legs, totalSeconds: t, totalMeters: meters };
}

module.exports = { estimateLeg, geocode, travelMatrix, travelTime, bestOrder, schedule, tourCost, providerName, haversineMeters, EXACT_LIMIT };

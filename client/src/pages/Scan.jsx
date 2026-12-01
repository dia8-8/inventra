import { useEffect, useMemo, useRef, useState } from "react";
import { CameraScanner } from "../lib/cameraScanner";
import api from "../api/client";
import { parseGs1, gtinVariants, describeGs1 } from "../lib/gs1";
import { scanAmounts, unitName, amount, num } from "../lib/units";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { useAuth } from "../context/AuthContext";
import Modal from "../components/Modal";
import QuickProductForm from "../components/QuickProductForm";
import { useStorageAreas } from "../lib/storageAreas";

const LIST_KEY = "inventra.scanList";
const loadList = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(LIST_KEY) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
};
const lineId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// Scanned products go into a list first. From the list they are added to stock or taken out,
// all at once; lines can be corrected or removed before that, and the list can be printed.
export default function Scan() {
  const notify = useNotify();
  const { user, can } = useAuth();
  const areas = useStorageAreas();
  const [creating, setCreating] = useState(null); // the unknown scan a new product is being made for
  const [quantity, setQuantity] = useState("1");
  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [companyName, setCompanyName] = useState("");
  const [barcodeInput, setBarcodeInput] = useState("");
  const [status, setStatus] = useState(null);
  const [lines, setLines] = useState(loadList);
  const [action, setAction] = useState(null); // { mode: "IN" | "OUT", type, supplierId, reason }
  const [applying, setApplying] = useState(false);
  const [lastApplied, setLastApplied] = useState(null);
  const [printing, setPrinting] = useState(null); // what the printed sheet shows
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [linkProductId, setLinkProductId] = useState("");
  const [processing, setProcessing] = useState(false);
  const [torch, setTorch] = useState({ supported: false, on: false });
  const [zoom, setZoom] = useState(null); // { min, max, step, value } when the phone can zoom
  const audioRef = useRef(null);

  const inputRef = useRef(null);
  const lastScanRef = useRef({ code: "", time: 0 });
  const scannerRef = useRef(null);
  const videoRef = useRef(null);
  const handleScanRef = useRef(null);
  const [engine, setEngine] = useState("");
  const [flash, setFlash] = useState(false);
  const flashTimer = useRef(null);

  useEffect(() => {
    api.get("/suppliers").then(({ data }) => setSuppliers(data)).catch(() => {});
    api.get("/products").then(({ data }) => setProducts(data)).catch(() => {});
    api.get("/settings").then(({ data }) => setCompanyName(data.companyName)).catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      scannerRef.current?.stop();
    };
  }, []);

  // the list survives a page refresh on this device
  useEffect(() => {
    try {
      localStorage.setItem(LIST_KEY, JSON.stringify(lines));
    } catch {
      /* private mode: the list just isn't kept */
    }
  }, [lines]);

  useEffect(() => {
    const hasMouse = window.matchMedia?.("(pointer: fine)").matches;
    if (hasMouse && !cameraOn && status?.type !== "notfound" && !action) {
      inputRef.current?.focus();
    }
  }, [cameraOn, status, action]);

  // the "added" message on the camera picture goes away after a moment
  const [toast, setToast] = useState(false);
  useEffect(() => {
    if (status?.type !== "added") return setToast(false);
    setToast(true);
    const t = setTimeout(() => setToast(false), 2500);
    return () => clearTimeout(t);
  }, [status]);

  // print once the sheet has rendered
  useEffect(() => {
    if (!printing) return;
    const t = setTimeout(() => window.print(), 50);
    const done = () => setPrinting(null);
    window.addEventListener("afterprint", done, { once: true });
    return () => clearTimeout(t);
  }, [printing]);

  // Camera access must be requested directly inside the click handler (not a
  // useEffect fired afterward) — some mobile browsers silently refuse
  // getUserMedia if it isn't triggered synchronously by a user gesture.
  async function toggleCamera() {
    if (cameraOn) {
      scannerRef.current?.stop();
      scannerRef.current = null;
      setCameraOn(false);
      setTorch({ supported: false, on: false });
      setZoom(null);
      setEngine("");
      return;
    }

    setCameraError("");
    setCameraStarting(true);
    try {
      audioRef.current = audioRef.current || new (window.AudioContext || window.webkitAudioContext)();
    } catch {
      // no sound on this browser; scanning still works
    }
    const scanner = new CameraScanner(videoRef.current, (value) => {
      setFlash(true);
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(false), 500);
      handleScanRef.current(value, true);
    });
    try {
      const info = await scanner.start();
      scannerRef.current = scanner;
      setCameraOn(true);
      setEngine(info.engine);
      setTorch({ supported: info.torch, on: false });
      setZoom(info.zoom);
    } catch (err) {
      scanner.stop();
      const denied = err?.name === "NotAllowedError" || err?.name === "SecurityError";
      const busy = err?.name === "NotReadableError";
      setCameraError(
        denied
          ? "Camera access was blocked. Allow the camera for this site in your browser settings, then try again."
          : busy
            ? "The camera is being used by another app. Close it and try again."
            : err?.message && typeof err.message === "string" && err.message.length < 200
              ? err.message
              : "Could not start the camera."
      );
    } finally {
      setCameraStarting(false);
    }
  }

  async function toggleTorch() {
    try {
      await scannerRef.current.setTorch(!torch.on);
      setTorch((t) => ({ ...t, on: !t.on }));
    } catch {
      setCameraError("This browser couldn't switch the flashlight on.");
    }
  }

  async function changeZoom(value) {
    setZoom((z) => ({ ...z, value }));
    try {
      await scannerRef.current.setZoom(value);
    } catch {
      // ignore: the picture just won't zoom
    }
  }

  // One-shot autofocus (tap the picture), then back to continuous focus
  function refocus() {
    scannerRef.current?.refocus().catch(() => {});
  }

  // A short beep and vibration so you know a scan went through without looking at the screen
  function confirmScan() {
    try {
      navigator.vibrate?.(80);
    } catch {
      // not supported
    }
    try {
      const ctx = audioRef.current;
      if (!ctx) return;
      if (ctx.state === "suspended") ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
    } catch {
      // no sound
    }
  }

  async function lookupProduct(code) {
    try {
      const { data: product } = await api.get(`/products/by-barcode/${encodeURIComponent(code)}`);
      return product;
    } catch (err) {
      if (err.response?.status === 404) return null;
      throw err;
    }
  }

  async function lookupFirst(codes) {
    for (const c of codes) {
      const product = await lookupProduct(c);
      if (product) return product;
    }
    return null;
  }

  // a product's own scale label (item code + weight)
  async function lookupLabel(code) {
    if (!/^\d{8,}$/.test(code)) return null;
    try {
      const { data } = await api.get(`/products/by-label/${encodeURIComponent(code)}`);
      return data;
    } catch (err) {
      if (err.response?.status === 404) return null;
      throw err;
    }
  }

  function submitTyped(e) {
    e?.preventDefault();
    const code = barcodeInput.trim();
    setBarcodeInput("");
    if (code) handleScan(code);
  }

  function handleKeyDown(e) {
    if (e.key === "Enter") {
      e.preventDefault();
      const code = barcodeInput.trim();
      setBarcodeInput("");
      if (code) handleScan(code);
    }
  }

  const perScan = () => Number(quantity) || 1;

  // count = how many of the unit that isn't kg one case stands for
  function caseCount(product, gs1) {
    const other = product.unit === "KG" ? product.packUnit : product.unit;
    return other === "PIECE" && gs1?.count ? gs1.count : 1;
  }

  // Puts a scan in the list. Every scan counts: scanning a code that is already in the list adds it
  // again on that line (× 2, × 3 …). Plain barcodes of one product share a line; labels with a weight
  // (a case, a scale label) get a line per label, which doubles when the same label is scanned again.
  function addLine(product, { code, kind, weightKg = null, count = null, note = null }) {
    // stock is kept to 0.01
    const amounts = scanAmounts(product, { weightKg: weightKg == null ? null : Math.round(weightKg * 100) / 100, count, perScan: perScan() });
    const matches = (l) => (kind === "plain" ? l.kind === "plain" && l.productId === product.id : l.code === code);
    const existing = lines.find(matches);
    const times = existing ? (existing.scans || 1) + 1 : 1;
    setLines((prev) => {
      const same = prev.find(matches);
      if (same) {
        const add = (a, b) => (a == null && b == null ? null : num((a || 0) + (b || 0)));
        // the line moves to the top, so the last scan is always the first line
        const merged = { ...same, eachQty: same.eachQty ?? amounts.quantity, eachPack: same.eachPack ?? amounts.packQty, quantity: add(same.quantity, amounts.quantity), packQty: add(same.packQty, amounts.packQty), scans: (same.scans || 1) + 1, time: Date.now() };
        return [merged, ...prev.filter((l) => l !== same)];
      }
      return [
        {
          id: lineId(),
          productId: product.id,
          name: product.name,
          category: product.category,
          unit: product.unit,
          packUnit: product.packUnit || null,
          quantity: amounts.quantity,
          packQty: amounts.packQty,
          eachQty: amounts.quantity,
          eachPack: amounts.packQty,
          code,
          kind,
          note,
          scans: 1,
          time: Date.now(),
        },
        ...prev,
      ];
    });
    confirmScan();
    const what = [amounts.packQty != null && product.packUnit ? amount(amounts.packQty, product.packUnit) : null, amounts.quantity != null ? amount(amounts.quantity, product.unit) : null].filter(Boolean).join(" · ");
    setStatus({ type: "added", product, what, times, missing: amounts.quantity == null || (product.packUnit && amounts.packQty == null) });
  }

  async function handleScan(rawCode, fromCamera = false) {
    const code = String(rawCode).trim();
    if (!code || processing) return;
    // the camera sees the same barcode many times a second: one read per 2.5 s. A hand scanner scans on purpose.
    const now = Date.now();
    if (fromCamera && code === lastScanRef.current.code && now - lastScanRef.current.time < 2500) return;
    lastScanRef.current = { code, time: now };

    setProcessing(true);
    setStatus(null);
    try {
      // Supplier case labels: the product code, the weight and often a serial number in one barcode
      const gs1 = parseGs1(code);
      if (gs1) {
        const product = await lookupFirst(gtinVariants(gs1.gtin));
        if (product) return addLine(product, { code, kind: "case", weightKg: gs1.netWeightKg ?? null, count: caseCount(product, gs1), note: describeGs1(gs1) });
        setStatus({ type: "notfound", code: gs1.gtin, raw: code, gs1 });
        return;
      }

      const direct = await lookupProduct(code);
      if (direct) return addLine(direct, { code, kind: "plain" });

      // a scale label: read with the layout set on the product
      const label = await lookupLabel(code);
      if (label) {
        return addLine(label.product, {
          code,
          kind: "label",
          weightKg: label.weightKg,
          count: 1,
          note: `scale label ${label.weight} ${label.unit}${label.unit === "lb" ? ` (${label.weightKg} kg)` : ""}`,
        });
      }
      setStatus({ type: "notfound", code, raw: code });
    } catch (err) {
      setStatus({ type: "error", message: err.response?.data?.error || "Lookup failed" });
    } finally {
      setProcessing(false);
    }
  }

  handleScanRef.current = handleScan;

  // an unknown code: remember it on a product, then put the scan in the list
  // a code that wasn't known, now that it belongs to a product
  function addUnknown(product, scan) {
    if (scan.gs1) addLine(product, { code: scan.raw, kind: "case", weightKg: scan.gs1.netWeightKg ?? null, count: caseCount(product, scan.gs1), note: describeGs1(scan.gs1) });
    else addLine(product, { code: scan.raw, kind: "plain" });
  }

  async function linkAndAdd() {
    if (!linkProductId || !status?.code) return;
    setProcessing(true);
    try {
      const target = products.find((p) => p.id === linkProductId);
      const body = target?.barcode
        ? { barcodes: [...(target.barcodes || []).map((b) => ({ code: b.code, label: b.label })), { code: status.code, label: status.gs1 ? "Case label" : null }] }
        : { barcode: status.code };
      const { data: product } = await api.patch(`/products/${linkProductId}`, body);
      setProducts((prev) => prev.map((p) => (p.id === product.id ? product : p)));
      addUnknown(product, status);
      setLinkProductId("");
    } catch (err) {
      setStatus({ type: "error", message: err.response?.data?.error || "Could not link barcode" });
    } finally {
      setProcessing(false);
    }
  }

  const updateLine = (id, patch) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));

  // what one scan of this line is worth (older saved lines: the total divided by the count)
  const eachOf = (l) => ({
    qty: l.eachQty ?? (l.quantity != null ? l.quantity / (l.scans || 1) : null),
    pack: l.eachPack ?? (l.packQty != null ? l.packQty / (l.scans || 1) : null),
  });
  // − / + on a line: the count changes and its amounts are worked out again
  function setCount(l, n) {
    const scans = Math.max(1, Math.min(999, Math.round(n) || 1));
    const each = eachOf(l);
    updateLine(l.id, {
      scans,
      eachQty: each.qty,
      eachPack: each.pack,
      quantity: each.qty == null ? l.quantity : num(each.qty * scans),
      packQty: each.pack == null ? l.packQty : num(each.pack * scans),
    });
  }
  // typing an amount by hand: the per-scan value follows, so − / + keep working from it
  const editAmount = (l, key, value) => {
    const v = value === "" ? null : Number(value);
    updateLine(l.id, { [key]: v, [key === "quantity" ? "eachQty" : "eachPack"]: v == null ? null : v / (l.scans || 1) });
  };
  const removeLine = (id) => setLines((prev) => prev.filter((l) => l.id !== id));

  async function clearList() {
    const ok = await notify.confirm({ title: "Clear the scanned list?", message: `The ${lines.length} scanned line${lines.length === 1 ? "" : "s"} will be removed. Stock is not changed.`, confirmText: "Clear", danger: true });
    if (ok) setLines([]);
  }

  // totals per product, for the summary and the printed sheet
  const totals = useMemo(() => summarize(lines), [lines]);
  const incomplete = lines.filter((l) => !(Number(l.quantity) > 0) && !(Number(l.packQty) > 0));

  async function apply() {
    const out = action.mode === "OUT";
    setApplying(true);
    try {
      const payload = {
        type: action.type,
        ...(action.type === "PRODUCTION" ? { direction: out ? "out" : "in" } : {}),
        reason: action.reason.trim() || null,
        supplierId: action.type === "IN" && action.supplierId ? action.supplierId : null,
        storageAreaId: action.area || null,
        lines: lines.map((l) => ({ productId: l.productId, quantity: Number(l.quantity) || 0, packQty: l.packUnit && l.packQty != null && l.packQty !== "" ? Number(l.packQty) : null, note: l.note })),
      };
      await api.post("/inventory/movements/batch", payload);
      const done = { lines, mode: action.mode, type: payload.type, at: new Date().toISOString(), supplier: suppliers.find((s) => s.id === payload.supplierId)?.name || null, reason: payload.reason };
      setLastApplied(done);
      setLines([]);
      setAction(null);
      setStatus(null);
      notify.success(out ? `Removed ${done.lines.length} line${done.lines.length === 1 ? "" : "s"} from stock` : `Added ${done.lines.length} line${done.lines.length === 1 ? "" : "s"} to stock`);
      api.get("/products").then(({ data }) => setProducts(data)).catch(() => {});
    } catch (err) {
      notify.error(errorMessage(err, "Couldn't update the stock"));
    } finally {
      setApplying(false);
    }
  }

  const iconBtn = "h-10 w-10 rounded-full bg-black/55 text-white flex items-center justify-center backdrop-blur-sm active:scale-95 transition";
  const added = status?.type === "added" ? status : null;

  return (
    <div className="space-y-4">
      <div className={`print:hidden space-y-4 ${lines.length ? "pb-20 lg:pb-0" : ""}`}>
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold dark:text-gray-100">Scan</h1>
            <p className="text-sm text-gray-500 dark:text-gray-400 hidden sm:block">Scan products into a list, then add them to stock or take them out in one go</p>
          </div>
          {lines.length > 0 && (
            <span className="lg:hidden shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-200">
              {lines.length} in list
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] items-start">
          {/* ------------------------------------------------ scanning */}
          <section className="card overflow-hidden lg:sticky lg:top-20" aria-label="Scanner">
            {/* the camera picture; the video stays in the page so the camera can start from the tap */}
            <div
              onClick={refocus}
              className={`relative bg-black transition-[height] duration-300 ${cameraOn || cameraStarting ? "h-[46vh] min-h-[240px] max-h-[420px]" : "h-0"}`}
            >
              <video ref={videoRef} playsInline muted className={`absolute inset-0 w-full h-full object-cover ${cameraOn ? "" : "invisible"}`} />
              {cameraStarting && <div className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Starting the camera…</div>}
              {cameraOn && (
                <>
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                    {/* aim guide: wide and short, to suit long case labels */}
                    <div
                      className={`w-[88%] h-[42%] max-h-[180px] rounded-xl border-2 transition-colors duration-500 ${flash ? "border-green-400 bg-green-400/10" : "border-white/80"}`}
                      style={{ boxShadow: "0 0 0 9999px rgba(0,0,0,0.28)" }}
                    />
                    <div className="absolute left-[8%] right-[8%] h-0.5 bg-red-500/70" />
                  </div>
                  <div className="absolute top-2 right-2 flex gap-2" onClick={(e) => e.stopPropagation()}>
                    {torch.supported && (
                      <button type="button" onClick={toggleTorch} aria-pressed={torch.on} aria-label={torch.on ? "Flashlight off" : "Flashlight on"} className={`${iconBtn} ${torch.on ? "!bg-amber-400 !text-black" : ""}`}>
                        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M9 2h6l-1 6h-4zM10 8h4v12a2 2 0 0 1-4 0z" />
                        </svg>
                      </button>
                    )}
                    <button type="button" onClick={toggleCamera} aria-label="Stop the camera" className={iconBtn}>
                      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                        <path d="M6 6l12 12M18 6L6 18" />
                      </svg>
                    </button>
                  </div>
                  <div className="absolute top-3 left-3 text-[11px] text-white/80 pointer-events-none">Tap to focus</div>
                  {added && toast && (
                    <div className="absolute left-3 right-3 bottom-14 flex justify-center pointer-events-none" role="status">
                      <div className="max-w-full truncate rounded-full bg-green-600/95 text-white text-sm font-medium px-4 py-2 shadow-lg">
                        ✓ {added.product.name}
                        {added.what && ` · ${added.what}`}
                        {added.times > 1 && <span className="ml-1 font-bold">(× {added.times})</span>}
                      </div>
                    </div>
                  )}
                  {zoom && (
                    <div className="absolute left-3 right-3 bottom-3 flex items-center gap-2 rounded-full bg-black/55 px-3 py-1.5 backdrop-blur-sm" onClick={(e) => e.stopPropagation()}>
                      <span className="text-[11px] text-white/90">Zoom</span>
                      <input type="range" min={zoom.min} max={zoom.max} step={zoom.step} value={zoom.value} onChange={(e) => changeZoom(Number(e.target.value))} aria-label="Camera zoom" className="flex-1 accent-white" />
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="p-3 sm:p-4 space-y-3">
              {!cameraOn && (
                <button type="button" onClick={toggleCamera} disabled={cameraStarting} className="btn-primary w-full !py-3 text-base">
                  <svg viewBox="0 0 24 24" className="h-5 w-5 mr-2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10" />
                  </svg>
                  {cameraStarting ? "Starting the camera…" : "Scan with camera"}
                </button>
              )}
              {cameraError && <p className="text-xs text-red-600 dark:text-red-400">{cameraError}</p>}

              <form onSubmit={submitTyped} className="flex gap-2">
                <input
                  ref={inputRef}
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  inputMode="numeric"
                  enterKeyHint="done"
                  autoComplete="off"
                  aria-label="Barcode"
                  placeholder="Type a code, or use a scanner"
                  className="input flex-1 min-w-0"
                />
                <button type="submit" disabled={!barcodeInput.trim() || processing} className="btn-secondary shrink-0">
                  Add
                </button>
              </form>

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-gray-600 dark:text-gray-300">Each plain scan counts as</span>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => setQuantity((q) => String(Math.max(1, (Number(q) || 1) - 1)))} aria-label="Less per scan" className="btn-secondary btn-sm !px-2.5">
                    −
                  </button>
                  <input type="number" min="0.01" step="0.01" value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-label="Quantity per plain scan" className="input !py-1 w-16 text-center" />
                  <button type="button" onClick={() => setQuantity((q) => String((Number(q) || 0) + 1))} aria-label="More per scan" className="btn-secondary btn-sm !px-2.5">
                    +
                  </button>
                </div>
              </div>

              <details className="text-xs text-gray-500 dark:text-gray-400">
                <summary className="cursor-pointer select-none">Tips for long case labels</summary>
                <p className="mt-1">
                  Hold the phone 20–30 cm away with the bars level, use Zoom to fill the box, and tap the picture to focus. A sharp picture matters more than being close. Case and scale labels use the weight printed on them.
                  {engine && ` Reader: ${engine === "built-in" ? "your phone's built-in barcode reader" : "ZXing"}.`}
                </p>
              </details>
            </div>
          </section>

          {/* ------------------------------------------------ the list */}
          <div className="space-y-3">
            {added && !cameraOn && (
              <div className="rounded-xl bg-green-50 dark:bg-green-900/20 px-3 py-2 text-sm text-green-700 dark:text-green-300" role="status">
                ✓ <span className="font-semibold">{added.product.name}</span>
                {added.what && ` · ${added.what}`}
                        {added.times > 1 && <span className="ml-1 font-bold">(× {added.times})</span>}
                {added.missing && <span className="block text-xs text-amber-700 dark:text-amber-300">Fill in the missing amount on its line.</span>}
              </div>
            )}
            {added?.missing && cameraOn && <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">{added.product.name}: fill in the missing amount on its line.</div>}
            {status?.type === "error" && <div className="rounded-xl bg-red-50 dark:bg-red-900/20 px-3 py-2 text-sm text-red-700 dark:text-red-300">{status.message}</div>}
            {status?.type === "notfound" && (
              <div className="rounded-2xl bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-900/40 p-3 space-y-2">
                <div className="text-sm text-amber-800 dark:text-amber-200">
                  Unknown code <span className="font-mono break-all">{status.code}</span>
                </div>
                {status.gs1 && <div className="text-xs text-amber-700/80 dark:text-amber-300/80">{describeGs1(status.gs1)}</div>}
                {can("products.create") && (
                  <button type="button" onClick={() => setCreating(status)} className="btn-primary w-full">
                    + Create a new product with this code
                  </button>
                )}
                {products.length > 0 && can("products.create") && <div className="text-center text-[11px] text-amber-700/80 dark:text-amber-300/80">or it is a product you already have:</div>}
                <select value={linkProductId} onChange={(e) => setLinkProductId(e.target.value)} className="input w-full" aria-label="Product to link this barcode to">
                  <option value="">Which product is it?</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <button type="button" onClick={linkAndAdd} disabled={!linkProductId || processing} className={`${can("products.create") ? "btn-secondary" : "btn-primary"} flex-1`}>
                    Link &amp; add to list
                  </button>
                  <button type="button" onClick={() => setStatus(null)} className="btn-ghost">
                    Skip
                  </button>
                </div>
                <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80">The code is saved on the product so it's recognized next time. For scale labels, set the label layout on the product instead.</p>
              </div>
            )}

            {lastApplied && !lines.length && (
              <div className="card p-3 flex items-center justify-between gap-3">
                <div className="text-sm dark:text-gray-200 min-w-0">
                  <span className="font-semibold">{lastApplied.mode === "OUT" ? "Removed from stock" : "Added to stock"}</span>
                  <span className="text-gray-500 dark:text-gray-400">
                    {" "}
                    · {lastApplied.lines.length} line{lastApplied.lines.length === 1 ? "" : "s"} · {new Date(lastApplied.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
                  </span>
                </div>
                <button type="button" onClick={() => setPrinting(lastApplied)} className="btn-secondary btn-sm shrink-0">
                  Print
                </button>
              </div>
            )}

            <section className="card overflow-hidden" aria-label="Scanned list">
              <div className="px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 bg-gray-50 dark:bg-gray-900/60 border-b border-gray-100 dark:border-gray-700">
                <h2 className="text-sm font-semibold dark:text-gray-100">
                  Scanned list <span className="font-normal text-gray-500 dark:text-gray-400">({lines.length})</span>
                </h2>
                {lines.length > 0 && (
                  <div className="flex gap-1">
                    <button type="button" onClick={() => setPrinting({ lines, mode: null, at: new Date().toISOString() })} className="btn-ghost btn-sm">
                      Print
                    </button>
                    <button type="button" onClick={clearList} className="btn-ghost btn-sm text-gray-500">
                      Clear
                    </button>
                  </div>
                )}
              </div>
              {lines.length === 0 ? (
                <p className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">Nothing scanned yet. Each product you scan shows up here.</p>
              ) : (
                <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                  {lines.map((l) => {
                    const missing = !(Number(l.quantity) > 0) && !(Number(l.packQty) > 0);
                    return (
                      <li key={l.id} className={`px-3 sm:px-4 py-2.5 ${missing ? "bg-amber-50/70 dark:bg-amber-900/10" : ""}`}>
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium leading-snug dark:text-gray-100">
                              {l.name}
                            </div>
                            <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{l.note || `barcode ${l.code}`}</div>
                          </div>
                          <button type="button" onClick={() => removeLine(l.id)} aria-label={`Remove ${l.name} from the list`} className="h-8 w-8 -mr-1 shrink-0 rounded-full flex items-center justify-center text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-gray-700">
                            ✕
                          </button>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
                          <div className="flex items-center rounded-lg border border-gray-200 dark:border-gray-600 overflow-hidden" role="group" aria-label={`How many times ${l.name} is counted`}>
                            <button type="button" onClick={() => (l.scans || 1) > 1 ? setCount(l, (l.scans || 1) - 1) : removeLine(l.id)} aria-label={(l.scans || 1) > 1 ? "One less" : `Remove ${l.name}`} className="h-8 w-7 flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-200">
                              −
                            </button>
                            <input
                              type="number"
                              inputMode="numeric"
                              min="1"
                              step="1"
                              value={l.scans || 1}
                              onChange={(e) => e.target.value !== "" && setCount(l, Number(e.target.value))}
                              aria-label={`Count of ${l.name}`}
                              className="w-9 h-8 text-center text-sm font-semibold bg-transparent border-x border-gray-200 dark:border-gray-600 dark:text-gray-100 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <button type="button" onClick={() => setCount(l, (l.scans || 1) + 1)} aria-label="One more" className="h-8 w-7 flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-200">
                              +
                            </button>
                          </div>
                          {l.packUnit && (
                            <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
                              <input
                                type="number"
                                inputMode="numeric"
                                min="0"
                                step="1"
                                value={l.packQty ?? ""}
                                onChange={(e) => editAmount(l, "packQty", e.target.value)}
                                className="input !py-1 !px-1.5 w-14 text-right"
                                aria-label={`${unitName(l.packUnit)} of ${l.name}`}
                              />
                              {unitName(l.packUnit)}
                            </label>
                          )}
                          <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="0.01"
                              value={l.quantity ?? ""}
                              placeholder={l.quantity == null ? "?" : ""}
                              onChange={(e) => editAmount(l, "quantity", e.target.value)}
                              className={`input !py-1 !px-1.5 w-[4.5rem] text-right ${l.quantity == null ? "!border-amber-400" : ""}`}
                              aria-label={`${unitName(l.unit)} of ${l.name}`}
                            />
                            {unitName(l.unit)}
                          </label>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {lines.length > 0 && (
                <div className="px-3 sm:px-4 py-2.5 border-t border-gray-100 dark:border-gray-700 space-y-1 text-xs text-gray-600 dark:text-gray-300 bg-gray-50/60 dark:bg-gray-900/30">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">Totals</div>
                  {totals.map((t) => (
                    <div key={t.productId} className="flex justify-between gap-3">
                      <span className="truncate">{t.name}</span>
                      <span className="font-semibold tabular-nums shrink-0">{t.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* on computers the buttons sit under the list */}
            {lines.length > 0 && (
              <div className="hidden lg:grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setAction({ mode: "IN", type: "IN", supplierId: "", reason: "" })} className="btn-primary">
                  Add to stock
                </button>
                <button type="button" onClick={() => setAction({ mode: "OUT", type: "ADJUSTMENT", supplierId: "", reason: "" })} className="btn-secondary">
                  Remove from stock
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* on phones they stay at the bottom of the screen, above the menu */}
      {lines.length > 0 && !action && (
        <div className="lg:hidden fixed inset-x-0 bottom-16 z-30 px-3 pb-[env(safe-area-inset-bottom)] print:hidden">
          <div className="card shadow-lg p-2 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setAction({ mode: "IN", type: "IN", supplierId: "", reason: "" })} className="btn-primary !py-2.5">
              Add {lines.length} to stock
            </button>
            <button type="button" onClick={() => setAction({ mode: "OUT", type: "ADJUSTMENT", supplierId: "", reason: "" })} className="btn-secondary !py-2.5">
              Remove
            </button>
          </div>
        </div>
      )}

      {action && (
        <Modal title={action.mode === "IN" ? "Add the list to stock" : "Remove the list from stock"} onClose={() => !applying && setAction(null)}>
          <div className="space-y-3">
            <div className="rounded-lg bg-gray-50 dark:bg-gray-900/50 p-2.5 text-xs text-gray-600 dark:text-gray-300 space-y-0.5 max-h-32 overflow-auto">
              {totals.map((t) => (
                <div key={t.productId} className="flex justify-between gap-3">
                  <span className="truncate">{t.name}</span>
                  <span className="font-semibold tabular-nums shrink-0">{t.text}</span>
                </div>
              ))}
            </div>
            {action.mode === "IN" && (
              <label className="block text-sm text-gray-700 dark:text-gray-300">
                Why
                <select value={action.type} onChange={(e) => setAction({ ...action, type: e.target.value })} className="input w-full mt-1">
                  <option value="IN">Received (delivery, purchase …)</option>
                  <option value="PRODUCTION">Made in production</option>
                </select>
              </label>
            )}
            {action.mode === "IN" && action.type === "IN" ? (
              <label className="block text-sm text-gray-700 dark:text-gray-300">
                Supplier (optional)
                <select value={action.supplierId} onChange={(e) => setAction({ ...action, supplierId: e.target.value })} className="input w-full mt-1">
                  <option value="">None</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : action.mode === "OUT" ? (
              <label className="block text-sm text-gray-700 dark:text-gray-300">
                Why
                <select value={action.type} onChange={(e) => setAction({ ...action, type: e.target.value })} className="input w-full mt-1">
                  <option value="ADJUSTMENT">Correction (count, returned …)</option>
                  <option value="WASTE">Waste / damaged</option>
                  <option value="PRODUCTION">Used in production</option>
                </select>
              </label>
            ) : null}
            {areas.length > 0 && (
              <label className="block text-sm text-gray-700 dark:text-gray-300">
                {action.mode === "IN" ? "Put it in" : "Take it from"}
                <select value={action.area || ""} onChange={(e) => setAction({ ...action, area: e.target.value })} className="input w-full mt-1">
                  <option value="">{action.mode === "IN" ? "Each product's main area" : "Anywhere (what isn't placed first, then the main area)"}</option>
                  {areas.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block text-sm text-gray-700 dark:text-gray-300">
              Note (optional)
              <input value={action.reason} onChange={(e) => setAction({ ...action, reason: e.target.value })} maxLength={200} placeholder={action.type === "PRODUCTION" ? "e.g. Batch of sausages" : action.mode === "IN" ? "e.g. Monday delivery" : "e.g. Expired"} className="input w-full mt-1" />
            </label>
            {incomplete.length > 0 && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {incomplete.length} line{incomplete.length === 1 ? " has" : "s have"} no amount. Fill it in or remove {incomplete.length === 1 ? "it" : "them"}.
              </p>
            )}
            <button type="button" onClick={apply} disabled={applying || incomplete.length > 0} className={`w-full !py-2.5 ${action.mode === "IN" ? "btn-primary" : "btn-danger"}`}>
              {applying ? "Saving…" : action.mode === "IN" ? `Add ${lines.length} line${lines.length === 1 ? "" : "s"} to stock` : `Remove ${lines.length} line${lines.length === 1 ? "" : "s"} from stock`}
            </button>
          </div>
        </Modal>
      )}

      {creating && (
        <QuickProductForm
          code={creating.code}
          gs1={creating.gs1}
          describe={creating.gs1 ? describeGs1(creating.gs1) : null}
          onClose={() => setCreating(null)}
          onCreated={(product) => {
            setProducts((prev) => [...prev, product].sort((a, b) => a.name.localeCompare(b.name)));
            addUnknown(product, creating);
            setCreating(null);
            notify.success(`${product.name} created`);
          }}
        />
      )}

      {printing && <PrintSheet sheet={printing} companyName={companyName} userName={user?.name} />}
    </div>
  );
}

// totals per product: "3 boxes · 72.4 kg"
function summarize(lines) {
  const map = new Map();
  for (const l of lines) {
    const t = map.get(l.productId) || { productId: l.productId, name: l.name, category: l.category, unit: l.unit, packUnit: l.packUnit, quantity: 0, packQty: 0, lines: 0 };
    t.quantity += Number(l.quantity) || 0;
    t.packQty += Number(l.packQty) || 0;
    t.lines += 1;
    map.set(l.productId, t);
  }
  return [...map.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({ ...t, text: [t.packUnit ? amount(t.packQty, t.packUnit) : null, amount(t.quantity, t.unit)].filter(Boolean).join(" · ") }));
}

// The printed list: every line, then the totals per product
function PrintSheet({ sheet, companyName, userName }) {
  const totals = summarize(sheet.lines);
  const title =
    sheet.type === "PRODUCTION"
      ? sheet.mode === "IN"
        ? "Made in production"
        : "Used in production"
      : sheet.mode === "IN"
        ? "Stock received"
        : sheet.mode === "OUT"
          ? sheet.type === "WASTE"
            ? "Stock removed (waste)"
            : "Stock removed"
          : "Scanned items";
  const cell = "border-b border-gray-300 py-1.5 px-2 text-left align-top";
  return (
    <div className="hidden print:block text-black bg-white text-[12px]">
      <div className="flex justify-between items-end mb-4">
        <div>
          <div className="text-lg font-bold">{companyName}</div>
          <div className="text-base font-semibold">{title}</div>
        </div>
        <div className="text-right">
          <div>{new Date(sheet.at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" })}</div>
          {userName && <div>By {userName}</div>}
          {sheet.supplier && <div>Supplier: {sheet.supplier}</div>}
          {sheet.reason && <div>{sheet.reason}</div>}
        </div>
      </div>
      <table className="w-full border-collapse mb-5">
        <thead>
          <tr>
            {["#", "Product", "Category", "Details", "Count", "Quantity"].map((h) => (
              <th key={h} className={`${cell} border-b-2 border-black font-semibold`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.lines
            .slice()
            .reverse()
            .map((l, i) => (
              <tr key={l.id}>
                <td className={cell}>{i + 1}</td>
                <td className={cell}>{l.name}</td>
                <td className={cell}>{l.category}</td>
                <td className={cell}>{l.note || `barcode ${l.code}`}</td>
                <td className={cell}>{l.packUnit && l.packQty != null ? amount(l.packQty, l.packUnit) : ""}</td>
                <td className={cell}>{l.quantity != null ? amount(l.quantity, l.unit) : ""}</td>
              </tr>
            ))}
        </tbody>
      </table>
      <div className="font-semibold mb-1">Totals</div>
      <table className="w-full border-collapse">
        <tbody>
          {totals.map((t) => (
            <tr key={t.productId}>
              <td className={cell}>{t.name}</td>
              <td className={cell}>
                {t.lines} line{t.lines === 1 ? "" : "s"}
              </td>
              <td className={`${cell} text-right font-semibold`}>{t.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-8 grid grid-cols-2 gap-10 text-[11px]">
        <div className="border-t border-black pt-1">Checked by</div>
        <div className="border-t border-black pt-1">Signature</div>
      </div>
    </div>
  );
}

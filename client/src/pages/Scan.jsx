import { useEffect, useMemo, useRef, useState } from "react";
import { CameraScanner } from "../lib/cameraScanner";
import api from "../api/client";
import { parseGs1, gtinVariants, describeGs1 } from "../lib/gs1";
import { scanAmounts, unitName, amount, num } from "../lib/units";
import { useNotify, errorMessage } from "../context/NotifyContext";
import { useAuth } from "../context/AuthContext";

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
  const { user } = useAuth();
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
    if (!cameraOn && status?.type !== "notfound" && !action) {
      inputRef.current?.focus();
    }
  }, [cameraOn, status, action]);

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

  // Puts a scan in the list. Plain barcodes of the same product add up on one line;
  // labels with a weight (a case, a scale label) each get their own line.
  function addLine(product, { code, kind, weightKg = null, count = null, note = null }) {
    // stock is kept to 0.01
    const amounts = scanAmounts(product, { weightKg: weightKg == null ? null : Math.round(weightKg * 100) / 100, count, perScan: perScan() });
    setLines((prev) => {
      if (kind === "plain") {
        const same = prev.find((l) => l.kind === "plain" && l.productId === product.id);
        if (same) {
          const add = (a, b) => (a == null && b == null ? null : num((a || 0) + (b || 0)));
          return prev.map((l) => (l === same ? { ...l, quantity: add(l.quantity, amounts.quantity), packQty: add(l.packQty, amounts.packQty), scans: (l.scans || 1) + 1, time: Date.now() } : l));
        }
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
    setStatus({ type: "added", product, what, missing: amounts.quantity == null || (product.packUnit && amounts.packQty == null) });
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
        if (gs1.serial && lines.some((l) => l.code === code)) {
          setStatus({ type: "duplicate", message: `This case (serial ${gs1.serial}) is already in the list.` });
          return;
        }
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
      if (status.gs1) addLine(product, { code: status.raw, kind: "case", weightKg: status.gs1.netWeightKg ?? null, count: caseCount(product, status.gs1), note: describeGs1(status.gs1) });
      else addLine(product, { code: status.raw, kind: "plain" });
      setLinkProductId("");
    } catch (err) {
      setStatus({ type: "error", message: err.response?.data?.error || "Could not link barcode" });
    } finally {
      setProcessing(false);
    }
  }

  const updateLine = (id, patch) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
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
        type: out ? action.type : "IN",
        reason: action.reason.trim() || null,
        supplierId: !out && action.supplierId ? action.supplierId : null,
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

  return (
    <div className="space-y-4">
      <div className="print:hidden space-y-4">
        <div>
          <h1 className="text-xl font-semibold dark:text-gray-100">Scan</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">Scan products into a list, then add them to stock or take them out in one go</p>
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] items-start">
          <div className="space-y-4">
            <div className="card p-4">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Quantity per plain scan</label>
              <input type="number" min="0.01" step="0.01" value={quantity} onChange={(e) => setQuantity(e.target.value)} className="input w-full" />
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">For barcodes without a weight. Case and scale labels use the weight printed on them.</p>
            </div>

            <div className="card p-4 space-y-3">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Hardware scanner</label>
              <input
                ref={inputRef}
                autoFocus
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Click here, then scan…"
                className="w-full border-2 border-brand-200 dark:border-brand-900/50 focus:border-brand-500 rounded-lg px-3 py-3 text-base dark:bg-gray-900 dark:text-gray-100 focus:outline-none"
              />
              <p className="text-xs text-gray-400 dark:text-gray-500">
                Keep this field focused — most USB/Bluetooth scanners type the code then press Enter automatically.
              </p>
      
              <button
                type="button"
                onClick={toggleCamera}
                disabled={cameraStarting}
                className="btn-soft"
              >
                {cameraStarting ? "Requesting camera…" : cameraOn ? "Stop Camera" : "Use Camera Instead"}
              </button>
              {cameraError && <p className="text-xs text-red-600 dark:text-red-400">{cameraError}</p>}
      
              <div onClick={refocus} className="relative mt-2 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 h-[320px] bg-gray-50 dark:bg-gray-900/60">
                <video ref={videoRef} playsInline muted className={`w-full h-full object-cover ${cameraOn ? "" : "invisible"}`} />
                {cameraOn && (
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                    {/* aim guide: wide and short, to suit long case labels */}
                    <div
                      className={`w-[92%] h-[55%] max-h-[200px] rounded-xl border-2 transition-colors duration-500 ${flash ? "border-green-400 bg-green-400/10" : "border-white/70"}`}
                      style={{ boxShadow: "0 0 0 9999px rgba(0,0,0,0.25)" }}
                    />
                    <div className="absolute left-[6%] right-[6%] h-0.5 bg-red-500/70" />
                  </div>
                )}
                {!cameraOn && (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400 dark:text-gray-500 pointer-events-none px-4 text-center">
                    {cameraStarting ? "Requesting camera access…" : "Camera preview will appear here"}
                  </div>
                )}
              </div>
              {cameraOn && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <span className="text-[11px] text-gray-400 dark:text-gray-500 w-full">
                    Reader: {engine === "built-in" ? "your phone's built-in barcode reader" : "ZXing (zxing-cpp)"} · Code 128 / GS1-128, EAN, UPC, DataBar, QR, Data Matrix
                  </span>
                  <button type="button" onClick={refocus} className="btn-secondary btn-sm">
                    Refocus
                  </button>
                  {torch.supported && (
                    <button type="button" onClick={toggleTorch} aria-pressed={torch.on} className="btn-secondary btn-sm">
                      {torch.on ? "Flashlight off" : "Flashlight"}
                    </button>
                  )}
                  {zoom && (
                    <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
                      Zoom
                      <input
                        type="range"
                        min={zoom.min}
                        max={zoom.max}
                        step={zoom.step}
                        value={zoom.value}
                        onChange={(e) => changeZoom(Number(e.target.value))}
                        aria-label="Camera zoom"
                        className="w-32 accent-brand-500"
                      />
                    </label>
                  )}
                </div>
              )}
              <p className="text-xs text-gray-400 dark:text-gray-500">
                Long case labels: hold the phone about 20–30 cm away with the bars level, use Zoom to fill the window, and tap the picture to refocus. A sharp image matters more than getting close.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {status?.type === "added" && (
              <div className="bg-green-50 dark:bg-green-900/20 border border-green-100 dark:border-green-900/40 rounded-2xl p-3 text-sm text-green-700 dark:text-green-300">
                Added to the list: <span className="font-semibold">{status.product.name}</span>
                {status.what && ` · ${status.what}`}
                {status.missing && <span className="block text-xs text-amber-700 dark:text-amber-300">Fill in the missing amount on its line.</span>}
              </div>
            )}
            {status?.type === "duplicate" && <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-900/40 rounded-2xl p-3 text-sm text-amber-700 dark:text-amber-300">{status.message}</div>}
            {status?.type === "notfound" && (
              <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-900/40 rounded-2xl p-4 space-y-2">
                <div className="text-sm text-amber-700 dark:text-amber-300">
                  No product matches <span className="font-mono">{status.code}</span>.
                </div>
                {status.gs1 && <div className="text-xs text-amber-700/80 dark:text-amber-300/80">{describeGs1(status.gs1)}</div>}
                <div className="flex gap-2">
                  <select value={linkProductId} onChange={(e) => setLinkProductId(e.target.value)} className="input flex-1 px-2 min-w-0" aria-label="Product to link this barcode to">
                    <option value="">Link it to a product…</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={linkAndAdd} disabled={!linkProductId || processing} className="btn-primary shrink-0">
                    Link &amp; add to list
                  </button>
                </div>
                <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80">The code is saved on the product, so next time it is recognized. For scale labels, set the label layout on the product instead.</p>
              </div>
            )}
            {status?.type === "error" && <div className="bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/40 rounded-2xl p-3 text-sm text-red-700 dark:text-red-300">{status.message}</div>}

            {lastApplied && !lines.length && (
              <div className="card p-4 flex items-center justify-between gap-3 flex-wrap">
                <div className="text-sm dark:text-gray-200">
                  <span className="font-semibold">{lastApplied.mode === "OUT" ? "Removed from stock" : "Added to stock"}:</span> {lastApplied.lines.length} line{lastApplied.lines.length === 1 ? "" : "s"} at{" "}
                  {new Date(lastApplied.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
                </div>
                <button type="button" onClick={() => setPrinting(lastApplied)} className="btn-secondary btn-sm">
                  Print this list
                </button>
              </div>
            )}

            <section className="card overflow-hidden" aria-label="Scanned list">
              <div className="px-4 py-3 flex items-center justify-between gap-2 flex-wrap bg-gray-50 dark:bg-gray-900/60 border-b border-gray-100 dark:border-gray-700">
                <h2 className="text-sm font-semibold dark:text-gray-100">
                  Scanned list <span className="font-normal text-gray-500 dark:text-gray-400">({lines.length})</span>
                </h2>
                {lines.length > 0 && (
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setPrinting({ lines, mode: null, at: new Date().toISOString() })} className="btn-secondary btn-sm">
                      Print list
                    </button>
                    <button type="button" onClick={clearList} className="btn-ghost btn-sm text-gray-500">
                      Clear
                    </button>
                  </div>
                )}
              </div>
              {lines.length === 0 ? (
                <p className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">Nothing scanned yet. Scan with the scanner or the camera; each product appears here.</p>
              ) : (
                <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                  {lines.map((l) => {
                    const missing = !(Number(l.quantity) > 0) && !(Number(l.packQty) > 0);
                    return (
                      <li key={l.id} className={`p-3 sm:px-4 ${missing ? "bg-amber-50/60 dark:bg-amber-900/10" : ""}`}>
                        <div className="flex items-start gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium dark:text-gray-100">
                              {l.name}
                              {l.scans > 1 && <span className="ml-1.5 text-xs font-normal text-gray-500 dark:text-gray-400">× {l.scans} scans</span>}
                            </div>
                            <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{l.note || `barcode ${l.code}`}</div>
                          </div>
                          <button type="button" onClick={() => removeLine(l.id)} aria-label={`Remove ${l.name} from the list`} className="btn-ghost !p-1.5 text-gray-400 hover:text-red-500 shrink-0">
                            ✕
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {l.packUnit && (
                            <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
                              <input type="number" min="0" step="1" value={l.packQty ?? ""} onChange={(e) => updateLine(l.id, { packQty: e.target.value === "" ? null : Number(e.target.value) })} className="input !py-1 w-20" aria-label={`${unitName(l.packUnit)} of ${l.name}`} />
                              {unitName(l.packUnit)}
                            </label>
                          )}
                          <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={l.quantity ?? ""}
                              placeholder={l.quantity == null ? "?" : ""}
                              onChange={(e) => updateLine(l.id, { quantity: e.target.value === "" ? null : Number(e.target.value) })}
                              className={`input !py-1 w-24 ${l.quantity == null ? "border-amber-400" : ""}`}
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
                <div className="px-4 py-3 border-t border-gray-100 dark:border-gray-700 space-y-1 text-xs text-gray-600 dark:text-gray-300">
                  {totals.map((t) => (
                    <div key={t.productId} className="flex justify-between gap-3">
                      <span>{t.name}</span>
                      <span className="font-semibold tabular-nums">{t.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {lines.length > 0 && !action && (
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setAction({ mode: "IN", type: "IN", supplierId: "", reason: "" })} className="btn-primary">
                  Add to stock
                </button>
                <button type="button" onClick={() => setAction({ mode: "OUT", type: "ADJUSTMENT", supplierId: "", reason: "" })} className="btn-secondary">
                  Remove from stock
                </button>
              </div>
            )}

            {action && (
              <div className="card p-4 space-y-3">
                <h2 className="text-sm font-semibold dark:text-gray-100">{action.mode === "IN" ? "Add the list to stock" : "Remove the list from stock"}</h2>
                {action.mode === "IN" ? (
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
                ) : (
                  <label className="block text-sm text-gray-700 dark:text-gray-300">
                    Why
                    <select value={action.type} onChange={(e) => setAction({ ...action, type: e.target.value })} className="input w-full mt-1">
                      <option value="ADJUSTMENT">Correction (count, returned, used …)</option>
                      <option value="WASTE">Waste / damaged</option>
                    </select>
                  </label>
                )}
                <label className="block text-sm text-gray-700 dark:text-gray-300">
                  Note (optional)
                  <input value={action.reason} onChange={(e) => setAction({ ...action, reason: e.target.value })} maxLength={200} placeholder={action.mode === "IN" ? "e.g. Monday delivery" : "e.g. Expired"} className="input w-full mt-1" />
                </label>
                {incomplete.length > 0 && <p className="text-xs text-red-600 dark:text-red-400">{incomplete.length} line{incomplete.length === 1 ? " has" : "s have"} no amount. Fill it in or remove {incomplete.length === 1 ? "it" : "them"}.</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setAction(null)} className="btn-ghost">
                    Cancel
                  </button>
                  <button type="button" onClick={apply} disabled={applying || incomplete.length > 0} className={action.mode === "IN" ? "btn-primary" : "btn-danger"}>
                    {applying ? "Saving…" : action.mode === "IN" ? `Add ${lines.length} line${lines.length === 1 ? "" : "s"}` : `Remove ${lines.length} line${lines.length === 1 ? "" : "s"}`}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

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
  const title = sheet.mode === "IN" ? "Stock received" : sheet.mode === "OUT" ? (sheet.type === "WASTE" ? "Stock removed (waste)" : "Stock removed") : "Scanned items";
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

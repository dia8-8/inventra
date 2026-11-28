import { useEffect, useRef, useState } from "react";
import { CameraScanner } from "../lib/cameraScanner";
import api from "../api/client";
import { parseVariableWeightCode } from "../lib/variableWeightBarcode";
import { parseGs1, gtinVariants, gs1Quantity, describeGs1 } from "../lib/gs1";

export default function Scan() {
  const [quantity, setQuantity] = useState("1");
  const [reason, setReason] = useState("");
  const [suppliers, setSuppliers] = useState([]);
  const [supplierId, setSupplierId] = useState("");
  const [products, setProducts] = useState([]);
  const [settings, setSettings] = useState(null);
  const [barcodeInput, setBarcodeInput] = useState("");
  const [status, setStatus] = useState(null);
  const [recent, setRecent] = useState([]);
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
    api.get("/suppliers").then(({ data }) => setSuppliers(data));
    api.get("/products").then(({ data }) => setProducts(data));
    api.get("/settings").then(({ data }) => setSettings(data));
  }, []);

  useEffect(() => {
    return () => {
      scannerRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!cameraOn && status?.type !== "notfound") {
      inputRef.current?.focus();
    }
  }, [cameraOn, status]);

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
      handleScanRef.current(value);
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

  async function lookupFirst(codes) {
    for (const c of codes) {
      const product = await lookupProduct(c);
      if (product) return product;
    }
    return null;
  }

  function handleKeyDown(e) {
    if (e.key === "Enter") {
      e.preventDefault();
      const code = barcodeInput.trim();
      setBarcodeInput("");
      if (code) handleScan(code);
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

  async function handleScan(rawCode) {
    const code = String(rawCode).trim();
    if (!code || processing) return;
    const now = Date.now();
    if (code === lastScanRef.current.code && now - lastScanRef.current.time < 2500) return;
    lastScanRef.current = { code, time: now };

    setProcessing(true);
    setStatus(null);
    try {
      // Supplier case labels carry the product code and weight inside one long barcode.
      const gs1 = parseGs1(code);
      if (gs1) {
        const product = await lookupFirst(gtinVariants(gs1.gtin));
        if (product) {
          const q = gs1Quantity(product, gs1);
          await addStock(product, gs1.gtin, q.quantity, { unit: q.unit, note: describeGs1(gs1) });
          return;
        }
        setStatus({ type: "notfound", code: gs1.gtin, gs1 });
        return;
      }

      // Try the raw scanned code first (fixed-barcode products).
      const direct = await lookupProduct(code);
      if (direct) {
        await addStock(direct, code, null);
        return;
      }

      // Fall back to variable-weight parsing (scale labels encoding item + weight).
      const parsed = parseVariableWeightCode(code, settings);
      if (parsed) {
        const product = await lookupProduct(parsed.itemCode);
        if (product) {
          await addStock(product, parsed.itemCode, parsed.weight);
          return;
        }
        setStatus({ type: "notfound", code: parsed.itemCode, weight: parsed.weight });
        return;
      }

      setStatus({ type: "notfound", code });
    } catch (err) {
      setStatus({ type: "error", message: err.response?.data?.error || "Lookup failed" });
    } finally {
      setProcessing(false);
    }
  }

  handleScanRef.current = handleScan;

  async function addStock(product, code, weightOverride, meta) {
    const usesWeight = weightOverride != null;
    const qty = usesWeight ? weightOverride : Number(quantity) || 1;
    const unit = meta?.unit ?? (usesWeight ? settings?.variableWeightUnit || "" : "");
    try {
      await api.post("/inventory/movements", {
        productId: product.id,
        type: "IN",
        quantity: qty,
        reason: reason || (meta?.note ? `Scanned ${meta.note}` : `Scanned${code ? ` (${code})` : ""}${usesWeight ? ` · ${qty}${unit}` : ""}`),
        supplierId: supplierId || null,
      });
      confirmScan();
      setStatus({ type: "success", product, quantity: qty, unit });
      setRecent((prev) =>
        [{ id: `${Date.now()}-${product.id}`, name: product.name, quantity: qty, unit, time: new Date() }, ...prev].slice(0, 15)
      );
    } catch (err) {
      setStatus({ type: "error", message: err.response?.data?.error || "Could not add stock" });
    }
  }

  async function linkAndAdd() {
    if (!linkProductId || !status?.code) return;
    setProcessing(true);
    try {
      // A product that already has a barcode keeps it: the scanned code is added as another one
      const target = products.find((p) => p.id === linkProductId);
      const body = target?.barcode
        ? { barcodes: [...(target.barcodes || []).map((b) => ({ code: b.code, label: b.label })), { code: status.code, label: status.gs1 ? "Case label" : null }] }
        : { barcode: status.code };
      const { data: product } = await api.patch(`/products/${linkProductId}`, body);
      setProducts((prev) => prev.map((p) => (p.id === product.id ? product : p)));
      if (status.gs1) {
        const q = gs1Quantity(product, status.gs1);
        await addStock(product, status.code, q.quantity, { unit: q.unit, note: describeGs1(status.gs1) });
      } else {
        await addStock(product, status.code, status.weight ?? null);
      }
      setLinkProductId("");
    } catch (err) {
      setStatus({ type: "error", message: err.response?.data?.error || "Could not link barcode" });
    } finally {
      setProcessing(false);
    }
  }

  return (
    <div className="space-y-4 max-w-xl">
      <div>
        <h1 className="text-xl font-semibold dark:text-gray-100">Scan to Stock In</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400">Scan a barcode with a scanner or your camera to add stock instantly</p>
        {settings && !settings.variableWeightEnabled && (
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
            Scale labels that encode item + weight in one barcode? Turn on variable-weight parsing in Settings.
          </p>
        )}
      </div>

      <div className="card p-4 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Qty per scan</label>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="input w-full"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Supplier (optional)</label>
            <select
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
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
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Reason / note (optional)</label>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Weekly supplier delivery"
            className="input w-full"
          />
        </div>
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

      {status?.type === "success" && (
        <div className="bg-green-50 dark:bg-green-900/20 border border-green-100 dark:border-green-900/40 rounded-2xl p-4 text-sm text-green-700 dark:text-green-300">
          Added {status.quantity}
          {status.unit ? ` ${status.unit}` : ""} to <span className="font-semibold">{status.product.name}</span>.
        </div>
      )}
      {status?.type === "notfound" && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-900/40 rounded-2xl p-4 space-y-2">
          <div className="text-sm text-amber-700 dark:text-amber-300">
            No product matches barcode <span className="font-mono">{status.code}</span>
            {status.weight != null && (
              <>
                {" "}
                · parsed weight <span className="font-semibold">{status.weight} {settings?.variableWeightUnit}</span>
              </>
            )}
            .
          </div>
          {status.gs1 && <div className="text-xs text-amber-700/80 dark:text-amber-300/80">{describeGs1(status.gs1)}</div>}
          {products.find((p) => p.id === linkProductId)?.barcode && (
            <div className="text-xs text-amber-700/80 dark:text-amber-300/80">This product already has a barcode. The scanned code is added as another one for the same item.</div>
          )}
          <div className="flex gap-2">
            <select
              value={linkProductId}
              onChange={(e) => setLinkProductId(e.target.value)}
              className="input flex-1 px-2 min-w-0"
            >
              <option value="">Select a product to link…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.barcode ? ` · ${p.barcode.length > 14 ? p.barcode.slice(0, 14) + "…" : p.barcode}` : ""}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={linkAndAdd}
              disabled={!linkProductId || processing}
              className="btn-primary disabled:opacity-50 shrink-0"
            >
              Link &amp; Add
            </button>
          </div>
        </div>
      )}
      {status?.type === "error" && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/40 rounded-2xl p-4 text-sm text-red-700 dark:text-red-300">
          {status.message}
        </div>
      )}

      {recent.length > 0 && (
        <div className="card divide-y divide-gray-100 dark:divide-gray-700 overflow-hidden">
          <div className="px-4 py-3 text-sm font-semibold bg-gray-50 dark:bg-gray-900/60 dark:text-gray-100">This Session</div>
          {recent.map((r) => (
            <div key={r.id} className="p-3 flex items-center justify-between text-sm dark:text-gray-200">
              <span>{r.name}</span>
              <span className="flex items-center gap-3">
                <span className="text-green-600 dark:text-green-400 font-semibold">
                  +{r.quantity}
                  {r.unit ? ` ${r.unit}` : ""}
                </span>
                <span className="text-xs text-gray-400 dark:text-gray-500">{r.time.toLocaleTimeString()}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

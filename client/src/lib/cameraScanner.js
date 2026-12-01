// Phone / webcam barcode scanning.
//
// Reading the barcodes is done by the BarcodeDetector API:
//  - Chrome on Android has one built in (Google's ML Kit), which copes well with blur;
//  - everywhere else (iPhone, desktop) we use github.com/Sec-ant/barcode-detector, which provides
//    the same API on top of zxing-cpp compiled to WebAssembly.
// The camera itself is driven directly with getUserMedia so we control resolution, focus,
// zoom and the flashlight.
import { BarcodeDetector as ZXingBarcodeDetector, prepareZXingModule } from "barcode-detector/ponyfill";
import zxingWasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { parseGs1, gtinCheckDigitOk } from "./gs1";

// Serve the decoder from our own site instead of a public CDN
prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) => (path.endsWith(".wasm") ? zxingWasmUrl : prefix + path),
  },
});

// Everything a food distributor is likely to meet: retail codes, supplier case labels
// (GS1-128 is Code 128), carton ITF-14, GS1 DataBar on fresh meat, and QR / Data Matrix.
// Code 39, Code 93 and Codabar are left out: they are rare here and a dense case label
// seen half in focus too easily "reads" as one of them.
const WANTED = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "itf", "databar", "databar_expanded", "data_matrix", "qr_code"];
// formats without a strong checksum: only accept them once the same value is read twice in a row
const NEEDS_CONFIRMATION = new Set(["itf"]);
const SCAN_INTERVAL_MS = 90;
const FULL_FRAME_EVERY = 4; // every 4th look is at the whole picture, in case the code is outside the box
const MAX_CROP_WIDTH = 1600;

// The aim box drawn on the screen, as a share of the camera view (see the Scan page)
export const AIM_BOX = { width: 0.88, height: 0.42, maxHeightPx: 180 };

// A read we can trust: ITF only as a carton code (ITF-14 with a valid check digit)
function trustworthy(code) {
  if (!code?.rawValue) return false;
  if (code.format === "itf") return /^\d{14}$/.test(code.rawValue) && gtinCheckDigitOk(code.rawValue);
  return true;
}

async function makeDetector() {
  const Native = globalThis.BarcodeDetector;
  if (Native && Native !== ZXingBarcodeDetector) {
    try {
      const supported = await Native.getSupportedFormats();
      if (supported.includes("code_128") && supported.includes("ean_13")) {
        return { detector: new Native({ formats: WANTED.filter((f) => supported.includes(f)) }), engine: "built-in" };
      }
    } catch {
      /* fall through to zxing */
    }
  }
  const supported = await ZXingBarcodeDetector.getSupportedFormats();
  return { detector: new ZXingBarcodeDetector({ formats: WANTED.filter((f) => supported.includes(f)) }), engine: "zxing" };
}

export class CameraScanner {
  constructor(video, onDetect) {
    this.video = video;
    this.onDetect = onDetect;
    this.stream = null;
    this.track = null;
    this.running = false;
    this.busy = false;
    this.timer = null;
    this.pending = null; // { value, format } waiting for a second identical read
    this.engine = null;
  }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser doesn't support camera access.");
    }
    // ask for the camera first: on phones this must happen straight from the tap
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        advanced: [{ focusMode: "continuous" }],
      },
    });
    this.track = this.stream.getVideoTracks()[0];
    this.video.srcObject = this.stream;
    this.video.setAttribute("playsinline", "true");
    this.video.muted = true;
    await this.video.play();

    const { detector, engine } = await makeDetector();
    this.detector = detector;
    this.engine = engine;
    this.running = true;
    this.loop();
    return { engine, ...this.capabilities() };
  }

  capabilities() {
    let caps = {};
    try {
      caps = this.track?.getCapabilities?.() || {};
    } catch {
      caps = {};
    }
    const settings = this.track?.getSettings?.() || {};
    return {
      torch: Boolean(caps.torch),
      zoom: caps.zoom && caps.zoom.max > caps.zoom.min ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1, value: settings.zoom ?? caps.zoom.min } : null,
      focus: Array.isArray(caps.focusMode) ? caps.focusMode : [],
    };
  }

  // The part of the camera picture inside the aim box (plus a margin), in the picture's own pixels.
  // The video is shown with object-fit: cover, so the screen shows only the middle of the picture.
  aimRegion() {
    const v = this.video;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const cw = v.clientWidth;
    const ch = v.clientHeight;
    if (!vw || !vh || !cw || !ch) return null;
    const scale = Math.max(cw / vw, ch / vh); // screen px per picture px
    const boxW = (cw * AIM_BOX.width) / scale;
    const boxH = Math.min(ch * AIM_BOX.height, AIM_BOX.maxHeightPx) / scale;
    // a little room around the box: people don't aim perfectly
    const w = Math.min(vw, boxW * 1.1);
    const h = Math.min(vh, boxH * 1.6);
    return { x: Math.round((vw - w) / 2), y: Math.round((vh - h) / 2), w: Math.round(w), h: Math.round(h) };
  }

  // what to read this time: usually just the aim box, sometimes the whole picture
  frame() {
    this.looks = (this.looks || 0) + 1;
    const r = this.looks % FULL_FRAME_EVERY === 0 ? null : this.aimRegion();
    if (!r) return { source: this.video, region: null };
    const scale = Math.min(1, MAX_CROP_WIDTH / r.w);
    if (!this.canvas) this.canvas = document.createElement("canvas");
    this.canvas.width = Math.round(r.w * scale);
    this.canvas.height = Math.round(r.h * scale);
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(this.video, r.x, r.y, r.w, r.h, 0, 0, this.canvas.width, this.canvas.height);
    return { source: this.canvas, region: r };
  }

  loop() {
    if (!this.running) return;
    this.timer = setTimeout(async () => {
      if (!this.running) return;
      if (!this.busy && this.video.readyState >= 2) {
        this.busy = true;
        try {
          const { source } = this.frame();
          const found = await this.detector.detect(source);
          this.handle(found, source);
        } catch {
          /* a frame that couldn't be read: try the next one */
        } finally {
          this.busy = false;
        }
      }
      this.loop();
    }, SCAN_INTERVAL_MS);
  }

  handle(found, source) {
    const usable = (found || []).filter(trustworthy);
    if (!usable.length) {
      this.pending = null;
      return;
    }
    // several codes in view: a supplier case label first, then the one nearest the middle, then the longest
    const cx = (source?.width || source?.videoWidth || 0) / 2;
    const cy = (source?.height || source?.videoHeight || 0) / 2;
    const distance = (b) => (b.boundingBox ? Math.hypot(b.boundingBox.x + b.boundingBox.width / 2 - cx, b.boundingBox.y + b.boundingBox.height / 2 - cy) : 0);
    const rank = (b) => [parseGs1(b.rawValue) ? 0 : 1, distance(b), -b.rawValue.length];
    const best = [...usable].sort((a, b) => {
      const [ra, rb] = [rank(a), rank(b)];
      return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2];
    })[0];
    if (NEEDS_CONFIRMATION.has(best.format)) {
      if (this.pending?.value !== best.rawValue) {
        this.pending = { value: best.rawValue, format: best.format };
        return;
      }
    }
    this.pending = null;
    this.onDetect(best.rawValue, best.format, best);
  }

  async setTorch(on) {
    await this.track.applyConstraints({ advanced: [{ torch: on }] });
  }

  async setZoom(value) {
    await this.track.applyConstraints({ advanced: [{ zoom: value }] });
  }

  // one autofocus pass (tap on the picture), then back to continuous focus
  async refocus() {
    const modes = this.capabilities().focus;
    if (!modes.includes("single-shot")) return;
    await this.track.applyConstraints({ advanced: [{ focusMode: "single-shot" }] });
    setTimeout(() => this.track?.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {}), 1500);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
    if (this.video) this.video.srcObject = null;
  }
}

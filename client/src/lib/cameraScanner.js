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

// Serve the decoder from our own site instead of a public CDN
prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) => (path.endsWith(".wasm") ? zxingWasmUrl : prefix + path),
  },
});

// Everything a food distributor is likely to meet: retail codes, supplier case labels
// (GS1-128 is Code 128), GS1 DataBar on fresh meat, and QR / Data Matrix.
const WANTED = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "codabar", "itf", "databar", "databar_expanded", "data_matrix", "qr_code"];
// formats without a strong checksum: only accept them once the same value is read twice in a row
const NEEDS_CONFIRMATION = new Set(["code_39", "codabar", "itf"]);
const SCAN_INTERVAL_MS = 90;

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

  loop() {
    if (!this.running) return;
    this.timer = setTimeout(async () => {
      if (!this.running) return;
      if (!this.busy && this.video.readyState >= 2) {
        this.busy = true;
        try {
          const found = await this.detector.detect(this.video);
          this.handle(found);
        } catch {
          /* a frame that couldn't be read: try the next one */
        } finally {
          this.busy = false;
        }
      }
      this.loop();
    }, SCAN_INTERVAL_MS);
  }

  handle(found) {
    if (!found?.length) {
      this.pending = null;
      return;
    }
    // the biggest code in view is the one being aimed at
    const area = (b) => (b.boundingBox ? b.boundingBox.width * b.boundingBox.height : 0);
    const best = [...found].sort((a, b) => area(b) - area(a))[0];
    if (!best.rawValue) return;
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

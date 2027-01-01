// One private processing worker. Keep a single unrotated edit for lossless
// quarter-turns. The first edit still comes from the saved frame, as in v1.
import * as V from "./vision.js";
import { openCleaner } from "./blood.js";
import { inspectPage } from "./quality.js";

const jsOnly = new URL(self.location.href).searchParams.get("engine") === "js";
let cache = null;
async function init() {
  if (jsOnly) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(new URL("./scancat.wasm", import.meta.url), { signal: controller.signal });
    if (!res.ok) return null;
    return await openCleaner(await res.arrayBuffer());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let cleaner;
const ready = init().then((value) => {
  cleaner = value;
});

self.onmessage = async ({ data: msg }) => {
  const { id, op, key, rot = 0 } = msg;
  await ready;
  try {
    if (op === "forget") {
      cache = null;
      cleaner?.clear();
      return;
    }
    let result;
    if (op === "rotate") {
      if (!cache || key !== cache.key) {
        self.postMessage({ id, miss: true });
        return;
      }
      result = cache;
    } else if (op === "process") {
      cache = null;
      const { data, w, h, corners, mode, maxSide } = msg;
      const size = V.outputSize(corners, maxSide || 2600);
      const crop = V.warp(data, w, h, corners, size.w, size.h);
      const warning = inspectPage(crop, size.w, size.h);
      let pixels = crop;
      let engine = "original";
      if (mode !== "original") {
        if (cleaner) {
          try {
            pixels = cleaner.run(crop, size.w, size.h, mode);
            engine = "blood";
          } catch {
            // The original crop is untouched on failure. Retire a trapped instance.
            cleaner = null;
          }
        }
        if (!cleaner) {
          pixels = V.enhance(crop, size.w, size.h, mode);
          engine = "js";
        }
      }
      result = { ...size, pixels, engine, key, warning };
      if (key) cache = result;
    } else throw new Error("Unknown scan operation");
    const { pixels, w, h, engine, warning } = result;
    const r = !rot && !key ? { data: pixels, w, h } : V.rotate(pixels, w, h, rot);
    self.postMessage({ id, data: r.data, w: r.w, h: r.h, engine, warning, wasmBytes: cleaner?.bytes() || 0 }, [
      r.data.buffer,
    ]);
  } catch (error) {
    self.postMessage({ id, error: error.message || String(error) });
  }
};

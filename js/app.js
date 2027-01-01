// Scancat — UI: camera, live detection, capture, tray, editor, export.

import * as V from "./vision.js";
import { buildPdf, pdfBlob } from "./pdf.js";
import { canvasBlob, decodePhoto, photoCorners } from "./photos.js";
import { comparePages, redact, fileSize } from "./documents.js";
import { makeSample } from "./sample.js";

const $ = (id) => document.getElementById(id);

const DET_W = 384;           // detection frame width (px)
const LOOP_MS = 66;          // ~15 detections per second
const STEADY_FRAMES = 10;    // hold still this many frames to auto-capture
const MIN_SCORE = 0.22;      // below this a quad is ignored
const GOOD_SUPPORT = 0.6;    // above this the outline turns teal
const MAX_SIDE = 2600;       // longest side of a scanned page (px)

const S = {
  stream: null, running: false, pages: [], seq: 0,
  mode: "color", pageSize: "fit", auto: true, sound: true, deviceId: null,
  busy: 0, editing: null, corner: null, selected: null, retake: null, importing: false, cancel: false,
  det: { smooth: null, stable: 0, lost: 99, armed: true, lastCap: null, score: 0, support: 0, ms: 0, w: 0, h: 0 },
};

/* ---------- prefs ---------- */

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem("scancat-blood:prefs") || "{}");
    if (V.MODES.includes(p.mode)) S.mode = p.mode;
    if (["fit", "a4", "letter"].includes(p.pageSize)) S.pageSize = p.pageSize;
    if (typeof p.auto === "boolean") S.auto = p.auto;
    if (typeof p.sound === "boolean") S.sound = p.sound;
    if (typeof p.deviceId === "string") S.deviceId = p.deviceId;
  } catch { /* ignore */ }
}
function savePrefs() {
  try {
    localStorage.setItem("scancat-blood:prefs", JSON.stringify({ mode: S.mode, pageSize: S.pageSize, auto: S.auto, sound: S.sound, deviceId: S.deviceId }));
  } catch { /* ignore */ }
}

/* ---------- worker ---------- */

const jsOnly = new URLSearchParams(location.search).get("engine") === "js";
const worker = new Worker("js/worker.js" + (jsOnly ? "?engine=js" : ""), { type: "module" });
const pending = new Map();
let wid = 0;
worker.onmessage = (e) => {
  const { id, error } = e.data;
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (error) p.reject(new Error(error)); else p.resolve(e.data);
};
worker.onerror = (e) => { for (const p of pending.values()) p.reject(new Error(e.message || "worker failed")); pending.clear(); };
function callWorker(msg, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++wid;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, ...msg }, transfer);
  });
}

/* ---------- helpers ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pillHold = 0;
/** Status line. A `holdMs` keeps a transient message on screen despite the live loop. */
function setPill(text, cls = "", holdMs = 0) {
  if (!holdMs && performance.now() < pillHold) return;
  const pill = $("pill");
  if (pill.textContent !== text) pill.textContent = text;
  pill.className = `pill mono ${cls}`.trim();
  if (holdMs) pillHold = performance.now() + holdMs;
}

function setRing(frac) {
  const ring = $("ring");
  if (frac == null) { ring.hidden = true; return; }
  ring.hidden = false;
  $("ringfg").style.strokeDashoffset = String(97.4 * (1 - Math.max(0, Math.min(1, frac))));
}

function showErr(msg) {
  const el = $("camerr");
  el.textContent = msg;
  el.hidden = !msg;
}

function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

let actx = null;
function shutterSound() {
  if (!S.sound) return;
  try {
    actx = actx || new AudioContext();
    const sr = actx.sampleRate, t = actx.currentTime;
    const burst = (at, len, freq, gain) => {
      const buf = actx.createBuffer(1, Math.round(sr * len), sr);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * len * 0.18));
      const src = actx.createBufferSource(); src.buffer = buf;
      const f = actx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = freq; f.Q.value = 0.8;
      const g = actx.createGain(); g.gain.value = gain;
      src.connect(f).connect(g).connect(actx.destination);
      src.start(at);
    };
    burst(t, 0.05, 3200, 0.5);
    burst(t + 0.07, 0.08, 1600, 0.35);
  } catch { /* no audio, no problem */ }
}

function flash() {
  const el = $("flash");
  el.classList.remove("go");
  void el.offsetWidth;
  el.classList.add("go");
}

/* ---------- camera ---------- */

let cameraRequest = 0;
function stopStream() {
  ++cameraRequest;
  S.retake = null;
  if (S.stream) for (const t of S.stream.getTracks()) t.stop();
  S.stream = null;
  S.running = false;
  cancelAnimationFrame(loopId);
  $("video").srcObject = null;
  fullCanvas.width = detCanvas.width = 0;
}

function cameraError(e) {
  if (!window.isSecureContext) return "Camera access needs a secure page (https or localhost).";
  switch (e && e.name) {
    case "NotAllowedError": case "SecurityError":
      return "Camera access was blocked. Allow it for this site (the camera icon in the address bar, or the browser's site settings) and press Start camera again.";
    case "NotFoundError": case "OverconstrainedError": return "No camera was found on this device.";
    case "NotReadableError": case "AbortError": return "The camera is busy in another app. Close it (or pick another camera) and try again.";
    default: return `Couldn't start the camera: ${e && e.message || e}`;
  }
}

async function startCamera(deviceId) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showErr("This browser can't access the camera. Try a current Chrome, Safari, Firefox or Edge.");
    return false;
  }
  stopStream();
  updateStage();
  const request = cameraRequest;
  const base = { width: { ideal: 3840 }, height: { ideal: 2160 } };
  const constraints = deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: "environment" };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
  } catch (e) {
    if (request !== cameraRequest) return false;
    if (deviceId && ["OverconstrainedError", "NotFoundError", "NotReadableError"].includes(e.name)) return startCamera(null);
    showErr(cameraError(e));
    return false;
  }
  if (request !== cameraRequest) {
    for (const track of stream.getTracks()) track.stop();
    return false;
  }
  showErr("");
  S.stream = stream;
  const video = $("video");
  video.srcObject = stream;
  await new Promise((res) => {
    if (video.readyState >= 1 && video.videoWidth) return res();
    video.addEventListener("loadedmetadata", () => res(), { once: true });
  });
  try { await video.play(); } catch { /* autoplay is muted so this shouldn't fail */ }
  if (request !== cameraRequest) return false;
  const track = stream.getVideoTracks()[0];
  const st = track.getSettings ? track.getSettings() : {};
  S.deviceId = st.deviceId || deviceId || null;
  savePrefs();
  const vw = video.videoWidth, vh = video.videoHeight;
  $("viewport").style.aspectRatio = `${vw} / ${vh}`;
  $("res").textContent = `${vw}×${vh}`;
  track.addEventListener("ended", () => {
    if (S.stream === stream) { stopStream(); updateStage(); showErr("Camera disconnected. You can still edit your scans."); }
  });
  await refreshDevices();
  if (S.stream !== stream) return false;
  S.running = true;
  updateStage();
  resetDetection();
  setPill("looking for a page…");
  loopId = requestAnimationFrame(loop);
  return true;
}

async function refreshDevices() {
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput"); } catch { /* ignore */ }
  const sel = $("camera");
  sel.innerHTML = "";
  devs.forEach((d, i) => {
    const o = document.createElement("option");
    o.value = d.deviceId;
    o.textContent = d.label || `camera ${i + 1}`;
    sel.appendChild(o);
  });
  if (S.deviceId && devs.some((d) => d.deviceId === S.deviceId)) sel.value = S.deviceId;
  sel.parentElement.hidden = devs.length < 2;
}

/* ---------- detection loop ---------- */

const detCanvas = document.createElement("canvas");
const detCtx = detCanvas.getContext("2d", { willReadFrequently: true });
let lastTick = 0, loopId = 0;

function resetDetection() {
  Object.assign(S.det, { smooth: null, stable: 0, lost: 99, armed: true, lastCap: null, score: 0, support: 0 });
  drawOverlay(null);
  setRing(null);
}

function loop(ts) {
  if (!S.running) return;
  loopId = requestAnimationFrame(loop);
  if (ts - lastTick < LOOP_MS || document.hidden || S.editing || S.importing || S.busy) return;
  lastTick = ts;
  const video = $("video");
  if (video.readyState < 2 || !video.videoWidth) return;
  const vw = video.videoWidth, vh = video.videoHeight;
  const dw = DET_W, dh = Math.max(8, Math.round(vh * dw / vw));
  if (detCanvas.width !== dw || detCanvas.height !== dh) { detCanvas.width = dw; detCanvas.height = dh; }
  detCtx.drawImage(video, 0, 0, dw, dh);
  const img = detCtx.getImageData(0, 0, dw, dh);
  const t0 = performance.now();
  let q = null;
  try { q = V.detectDocument(img.data, dw, dh); } catch (e) { console.error(e); }
  S.det.ms = performance.now() - t0;
  S.det.w = dw; S.det.h = dh;
  track(q, dw, dh);
}

function maxShift(a, b) {
  let m = 0;
  for (let i = 0; i < 4; i++) m = Math.max(m, Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]));
  return m;
}

function track(q, dw, dh) {
  const D = S.det;
  if (S.busy) { setPill("processing…"); setRing(null); return; }
  if (!q || q.score < MIN_SCORE) {
    D.lost++;
    if (D.lost > 3) { D.smooth = null; D.stable = 0; drawOverlay(null); setRing(null); D.score = 0; D.support = 0; }
    if (D.lost > 8) D.armed = true;
    if (D.lost > 3) setPill(S.pages.length && !D.armed ? "captured — next page" : "looking for a page — hold it up, fill the frame");
    return;
  }
  D.lost = 0;
  D.score = q.score; D.support = q.support;
  if (!D.smooth) { D.smooth = q.corners.map((c) => [c[0], c[1]]); D.stable = 0; }
  else {
    const shift = maxShift(q.corners, D.smooth);
    for (let i = 0; i < 4; i++) {
      D.smooth[i][0] += (q.corners[i][0] - D.smooth[i][0]) * 0.45;
      D.smooth[i][1] += (q.corners[i][1] - D.smooth[i][1]) * 0.45;
    }
    if (shift < 0.02 * dw) D.stable++; else D.stable = 0;
  }
  if (!D.armed && D.lastCap && maxShift(D.smooth, D.lastCap) > 0.15 * dw) D.armed = true;
  drawOverlay(D.smooth, q.support >= GOOD_SUPPORT);
  if (S.auto && D.armed && !S.retake) {
    const frac = D.stable / STEADY_FRAMES;
    setRing(frac);
    setPill(D.stable < 2 ? "page found — hold still" : "hold still…", q.support >= GOOD_SUPPORT ? "ok" : "");
    if (D.stable >= STEADY_FRAMES) {
      D.armed = false; D.stable = 0; D.lastCap = D.smooth.map((c) => [c[0], c[1]]);
      setRing(null);
      capture("auto");
    }
  } else {
    setRing(null);
    setPill(!D.armed && S.auto && !S.retake ? "captured — move to the next page" : "page found — space to capture", q.support >= GOOD_SUPPORT ? "ok" : "");
  }
}

function drawOverlay(corners, good = true) {
  const svg = $("overlay"), poly = $("quad"), dots = $("dots");
  if (!corners) { poly.setAttribute("points", ""); dots.innerHTML = ""; return; }
  svg.setAttribute("viewBox", `0 0 ${S.det.w} ${S.det.h}`);
  poly.setAttribute("points", corners.map((c) => `${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(" "));
  poly.classList.toggle("weak", !good);
  if (dots.childElementCount !== 4) {
    dots.innerHTML = "";
    for (let i = 0; i < 4; i++) { const c = document.createElementNS("http://www.w3.org/2000/svg", "circle"); c.setAttribute("r", "4"); dots.appendChild(c); }
  }
  Array.from(dots.children).forEach((c, i) => { c.setAttribute("cx", corners[i][0].toFixed(1)); c.setAttribute("cy", corners[i][1].toFixed(1)); });
}

/* ---------- pages ---------- */

const fullCanvas = document.createElement("canvas");
const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });

function shrinkQuad(corners, frac) {
  const cx = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4;
  const cy = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4;
  return corners.map(([x, y]) => [x + (cx - x) * frac, y + (cy - y) * frac]);
}

async function capture(source = "manual") {
  const video = $("video");
  if (!S.running || S.busy || video.readyState < 2 || !video.videoWidth) return null;
  const replace = S.retake;
  const vw = video.videoWidth, vh = video.videoHeight;
  const det = S.det.smooth;
  const f = vw / (S.det.w || DET_W);
  const corners = det ? shrinkQuad(det.map(([x, y]) => [x * f, y * f]), 0.008) : V.frameCorners(vw, vh);
  if (fullCanvas.width !== vw || fullCanvas.height !== vh) { fullCanvas.width = vw; fullCanvas.height = vh; }
  fullCtx.drawImage(video, 0, 0, vw, vh);
  const img = fullCtx.getImageData(0, 0, vw, vh);
  flash();
  shutterSound();
  if (source === "manual") { S.det.armed = false; S.det.lastCap = det ? det.map((c) => [c[0], c[1]]) : null; S.det.stable = 0; }
  const page = { id: ++S.seq, fw: vw, fh: vh, corners, rot: 0, mode: replace?.mode || null, frame: null, out: null, url: "", w: 0, h: 0, cropped: !!det };
  page.frameReady = canvasBlob(fullCanvas, "image/jpeg", .92).then(b => (page.frame = b), () => null);
  S.busy++;
  $("cancelRetake").disabled = true;
  setPill("processing…");
  try {
    await processPage(page, img);
    if (!await page.frameReady) {
      URL.revokeObjectURL(page.url);
      throw new Error("Could not preserve the camera frame");
    }
    if (replace) {
      // Only commit a retake if the same page is still waiting for it.
      if (S.retake !== replace || !S.pages.includes(replace)) {
        URL.revokeObjectURL(page.url);
        return null;
      }
      S.pages[S.pages.indexOf(replace)] = page;
      URL.revokeObjectURL(replace.url);
      S.retake = null;
    } else S.pages.push(page);
    S.selected = page;
    const number = S.pages.indexOf(page) + 1;
    setPill(`page ${number} captured` + (det ? "" : " (whole frame — no page edges found)"), det ? "ok" : "", 1500);
  } catch (e) {
    console.error(e);
    setPill(`couldn't process that page: ${e.message}`, "bad", 4000);
  } finally {
    S.busy--;
    $("cancelRetake").disabled = false;
    renderTray();
  }
  return page;
}

async function processPage(page, img = null, cache = false) {
  const mode = page.mode || S.mode;
  const key = cache ? JSON.stringify([page.id, page.corners, mode]) : null;
  let res;
  if (key && page.cacheKey === key) res = await callWorker({ op: "rotate", key, rot: page.rot });
  if (!res || res.miss) {
    img ||= await decodePhoto(page.frame, page.fw, page.fh);
    res = await callWorker({
      op: "process", data: img.data, w: img.width, h: img.height,
      corners: page.corners, mode, rot: page.rot, maxSide: MAX_SIDE, key,
    }, [img.data.buffer]);
  }
  const c = document.createElement("canvas");
  c.width = res.w; c.height = res.h;
  c.getContext("2d").putImageData(new ImageData(res.data, res.w, res.h), 0, 0);
  const blob = await canvasBlob(c);
  c.width = c.height = 0;
  if (page.url) URL.revokeObjectURL(page.url);
  page.out = blob; page.url = URL.createObjectURL(blob); page.w = res.w; page.h = res.h;
  page.cacheKey = key;
  page.engine = res.engine;
  page.warning = res.warning || (!page.cropped ? "No clear edges. Check the crop." : "");
  return page;
}

function progress(message = "") {
  $("progress").hidden = !message;
  $("progressmsg").textContent = message;
}

// Commit geometry and the encoded output together, only after a successful encode.
async function reprocess(page, changes) {
  if (S.busy) return;
  S.busy++;
  lock(true);
  const li = $("pages").querySelector(`[data-id="${page.id}"]`);
  li?.classList.add("busy");
  showErr("");
  try {
    const next = await processPage({ ...page, ...changes }, null, true);
    Object.assign(page, next);
  } catch (e) {
    showErr("Page unchanged. " + e.message);
    closeEditor();
  } finally {
    S.busy--; lock(false); li?.classList.remove("busy");
    renderTray();
    if (S.editing === page) openEditor(page, false);
  }
}

async function reprocessAll(mode) {
  if (S.busy) { $("mode").value = S.mode; return; }
  const targets = S.pages.filter(p => !p.mode);
  const updated = [];
  S.busy++;
  lock(true);
  showErr("");
  try {
    // Overlap decode/encode with the worker. Stage compressed results until
    // the whole batch succeeds, so exports never mix two global looks.
    for (let i = 0; i < targets.length; i += 2) {
      progress(`Updating pages · ${i + 1} of ${targets.length}`);
      const jobs = targets.slice(i, i + 2).map(page =>
        processPage({ ...page, mode, url: "" }).then(next => updated.push([page, next])));
      const results = await Promise.allSettled(jobs);
      const failure = results.find(r => r.status === "rejected");
      if (failure) throw failure.reason;
    }
    for (const [page, next] of updated) {
      URL.revokeObjectURL(page.url);
      Object.assign(page, next, { mode: null });
    }
    S.mode = mode;
    savePrefs();
  } catch (e) {
    for (const [,next] of updated) URL.revokeObjectURL(next.url);
    $("mode").value = S.mode;
    showErr("Pages unchanged. " + e.message);
  } finally {
    progress(); S.busy--; lock(false); renderTray();
  }
}

function lock(busy) {
  for (const el of document.querySelectorAll("#scanner button, #mode, #camera, #editor button, #edmode")) {
    if (el.id === "cameraToggle" && S.running) continue;
    if (el.id !== "cancelImport" && el.id !== "edclose") el.disabled = busy;
  }
  if (!busy) updateStage();
}

function updateStage() {
  const page = S.selected, live = S.running;
  $("engine").textContent = ({ blood: "Blood · WASM", js: "JavaScript", original: "Original" })[page?.engine] || "";
  $("retaking").hidden = !S.retake;
  if (S.retake) $("retakeHint").textContent = `Press capture to replace page ${S.pages.indexOf(S.retake) + 1}. Auto-capture paused.`;
  $("retake").hidden = !live;
  const active = live || S.pages.length > 0 || S.importing;
  document.body.classList.toggle("live", active);
  $("scanner").hidden = !active;
  $("cameraToggle").textContent = live ? "Stop camera" : "Start camera";
  $("viewport").hidden = !live;
  $("desk").hidden = live || !page;
  for (const id of ["auto","sound","camera"]) {
    $(id).closest("label").hidden = !live || (id === "camera" && $("camera").options.length < 2);
  }
  $("res").hidden = $("shutter").hidden = !live;
  $("keys").textContent = (live ? "space captures · " : "") + "⌫ removes the last page · ⌘S / ctrl+S downloads the PDF";
  if (!live && page) {
    const i = S.pages.indexOf(page);
    if ($("current").src !== page.url) $("current").src = page.url;
    $("current").alt = `Scanned page ${i+1}`;
    $("position").textContent = `${i+1} / ${S.pages.length}`;
    $("prev").disabled = i <= 0 || !!S.busy;
    $("next").disabled = i >= S.pages.length-1 || !!S.busy;
    $("assessment").textContent = page.warning;
    $("assessment").hidden = !page.warning;
  } else $("current").removeAttribute("src");
}

async function importPhotos(files, replacement = null, sample = false) {
  if (!files.length || S.busy || (S.editing && S.editing !== replacement)) return;
  S.retake = null;
  S.busy++; S.importing = true; S.cancel = false;
  showErr(""); closeEditor(); updateStage(); lock(true);
  $("cancelImport").hidden = files.length < 2;
  let failures = 0, first = null;
  try {
    for (let i=0; i<files.length && !S.cancel; i++) {
      const file = files[i];
      progress(`Scanning photo ${i+1} of ${files.length}…`);
      try {
        if (!["image/png","image/jpeg","image/webp"].includes(file.type)) throw new Error("Unsupported file");
        const img = await decodePhoto(file);
        const corners = sample ? V.frameCorners(img.width,img.height) : photoCorners(img);
        const page = await processPage({
          id: ++S.seq, fw: img.width, fh: img.height, rot: 0, mode: replacement?.mode || null,
          corners: corners || V.frameCorners(img.width,img.height), cropped: !!corners,
          frame: file, frameReady: Promise.resolve(file),
        }, img);
        if (replacement) {
          S.pages[S.pages.indexOf(replacement)] = page;
          URL.revokeObjectURL(replacement.url);
        } else S.pages.push(page);
        first ||= page;
        S.selected = first;
        renderTray();
      } catch { failures++; }
    }
  } finally {
    S.importing = false; S.busy--;
    $("cancelImport").hidden = true;
    progress(); lock(false); renderTray();
    if (failures) showErr(`Skipped ${failures} unreadable or unsupported file${failures === 1 ? "" : "s"}. Use JPG, PNG or WebP.`);
    if (replacement && first) openEditor(first);
  }
}

function removePage(page) {
  const i = S.pages.indexOf(page);
  if (i < 0) return;
  if (S.retake === page) S.retake = null;
  S.pages.splice(i, 1);
  if (S.selected === page) S.selected = S.pages[Math.min(i,S.pages.length-1)] || null;
  worker.postMessage({ op: "forget" });
  if (page.url) URL.revokeObjectURL(page.url);
  if (S.editing === page) closeEditor();
  renderTray();
}

function movePage(from, to) {
  if (from === to || from < 0 || to < 0 || from >= S.pages.length || to >= S.pages.length) return;
  const [p] = S.pages.splice(from, 1);
  S.pages.splice(to, 0, p);
  if (S.editing) openEditor(S.editing, false);
  renderTray();
}

/* ---------- tray ---------- */

let dragId = null;

function renderTray() {
  const ol = $("pages");
  const n = S.pages.length;
  $("count").textContent = n ? `${n} page${n === 1 ? "" : "s"}` : "no pages yet";
  $("trayhint").hidden = n > 0;
  $("pair").hidden = n < 2;
  updateFileSizes();
  $("pdf").disabled = $("jpgs").disabled = $("clear").disabled = !n || S.importing;
  const flagged = S.pages.filter(p => p.warning).length;
  $("review").hidden = !flagged;
  $("review").textContent = `Review ${flagged} flagged page${flagged === 1 ? "" : "s"} →`;
  updateStage();
  const seen = new Set();
  S.pages.forEach((p, i) => {
    seen.add(p.id);
    let li = ol.querySelector(`[data-id="${p.id}"]`);
    if (!li) {
      li = document.createElement("li");
      li.className = "page";
      li.dataset.id = p.id;
      li.draggable = true;
      li.tabIndex = 0;
      li.innerHTML = `<img alt=""><span class="num mono"></span><div class="acts"><button type="button" data-act="rot" title="Rotate right">⟳</button><button type="button" data-act="del" title="Delete">×</button></div>`;
      li.addEventListener("click", (e) => {
        const act = e.target.dataset && e.target.dataset.act;
        if (S.busy) return;
        if (act === "rot") reprocess(p, { rot: (p.rot + 1) % 4 });
        else if (act === "del") removePage(p);
        else openEditor(p);
      });
      li.addEventListener("keydown", (e) => { if (e.target === li && e.key === "Enter" && !S.busy) openEditor(p); });
      li.addEventListener("dragstart", (e) => { dragId = p.id; li.classList.add("drag"); e.dataTransfer.effectAllowed = "move"; });
      li.addEventListener("dragend", () => { dragId = null; li.classList.remove("drag"); ol.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); });
      li.addEventListener("dragover", (e) => { if (dragId != null) { e.preventDefault(); li.classList.add("over"); } });
      li.addEventListener("dragleave", () => li.classList.remove("over"));
      li.addEventListener("drop", (e) => {
        e.preventDefault();
        if (S.busy) return;
        const from = S.pages.findIndex((x) => x.id === dragId), to = S.pages.findIndex((x) => x.id === p.id);
        movePage(from, to);
      });
      ol.appendChild(li);
    }
    const img = li.querySelector("img");
    if (img.src !== p.url) img.src = p.url;
    img.alt = `page ${i + 1}`;
    li.classList.toggle("selected", !S.running && p === S.selected);
    li.classList.toggle("flagged", !!p.warning);
    li.title = p.warning || "Edit page";
    li.querySelector(".num").textContent = String(i + 1);
    li.setAttribute("aria-label", `page ${i+1} ${p.warning || ""}`);
    if (ol.children[i] !== li) ol.insertBefore(li, ol.children[i] || null);
  });
  Array.from(ol.children).forEach((li) => { if (!seen.has(+li.dataset.id)) li.remove(); });
}

/* ---------- editor ---------- */

function showSource(show) {
  const p = S.editing;
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  sourceUrl = null;
  if (p && show) sourceUrl = URL.createObjectURL(p.frame);
  if (p) $("edimg").src = sourceUrl || p.url;
  $("compare").textContent = show ? "View scan" : "View source";
  $("compare").setAttribute("aria-pressed", String(show));
}
let sourceUrl = null;

function openEditor(page, focus = true) {
  if (!page || S.busy) return;
  S.retake = null;
  for (const el of document.querySelectorAll("header, main, footer")) el.inert = true;
  S.selected = page;
  S.editing = page;
  showSource(false);
  $("edwarning").textContent = [page.redacted ? "Redactions applied to this copy." : "", page.warning].filter(Boolean).join(" ");
  $("edwarning").hidden = !$("edwarning").textContent;
  $("earlier").disabled = page === S.pages[0];
  $("later").disabled = page === S.pages.at(-1);
  $("edtools").hidden = false;
  $("edtitle").textContent = `page ${S.pages.indexOf(page) + 1} of ${S.pages.length}`;
  $("edmode").value = page.mode || "";
  leaveCornerMode();
  $("editor").hidden = false;
  if (focus) $("edclose").focus();
}

function closeEditor() {
  const wasOpen = !!S.editing;
  for (const el of document.querySelectorAll("header, main, footer")) el.inert = false;
  S.editing = null;
  showSource(false);
  $("edimg").removeAttribute("src");
  if (wasOpen) renderTray();
  leaveCornerMode();
  $("editor").hidden = true;
}

function leaveCornerMode() {
  S.corner = null;
  $("edtools").hidden = false;
  $("cornercv").width = $("cornercv").height = 0;
  $("cornerpane").hidden = true;
  $("edview").hidden = false;
}

async function enterCornerMode() {
  const page = S.editing;
  if (!page) return;
  showSource(false);
  await page.frameReady;
  const bmp = await createImageBitmap(page.frame);
  if (page !== S.editing) { bmp.close(); return; }
  $("edtools").hidden = true;
  const cv = $("cornercv");
  const maxW = Math.min(960, window.innerWidth - 80), maxH = Math.max(240, window.innerHeight - 260);
  const k = Math.min(1, maxW / bmp.width, maxH / bmp.height);
  cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close();
  const svg = $("cornersvg");
  svg.setAttribute("viewBox", `0 0 ${page.fw} ${page.fh}`);
  S.corner = { page, pts: page.corners.map((c) => [c[0], c[1]]), drag: -1 };
  drawCornerUI();
  $("edview").hidden = true;
  $("cornerpane").hidden = false;
}

function drawCornerUI() {
  const C = S.corner; if (!C) return;
  const valid = C.pts.every(([x,y],i) => {
    const [u,v] = C.pts[(i+1)%4], [s,t] = C.pts[(i+2)%4];
    return Math.hypot(u-x,v-y) >= 8 && (u-x)*(t-y) - (v-y)*(s-x) > 0;
  });
  $("cornerapply").disabled = !valid;
  $("cornerhint").textContent = valid ? "Drag the corners onto the page’s corners" : "Keep the four corners apart and the edges uncrossed";
  $("cornerpoly").setAttribute("points", C.pts.map((c) => `${c[0]},${c[1]}`).join(" "));
  $("cornersvg").querySelectorAll(".h").forEach((h, i) => { h.setAttribute("cx", C.pts[i][0]); h.setAttribute("cy", C.pts[i][1]); });
}

function cornerPointer(e) {
  const C = S.corner, svg = $("cornersvg");
  const r = svg.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width * C.page.fw, y = (e.clientY - r.top) / r.height * C.page.fh;
  return [Math.max(0, Math.min(C.page.fw, x)), Math.max(0, Math.min(C.page.fh, y))];
}

function wireCornerEditor() {
  const svg = $("cornersvg");
  svg.addEventListener("pointerdown", (e) => {
    const C = S.corner; if (!C) return;
    const [x, y] = cornerPointer(e);
    let best = -1, bd = Infinity;
    C.pts.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = i; } });
    const r = svg.getBoundingClientRect();
    if (bd * r.width / C.page.fw > 40) return;
    C.drag = best;
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  svg.addEventListener("pointermove", (e) => {
    const C = S.corner; if (!C || C.drag < 0) return;
    C.pts[C.drag] = cornerPointer(e);
    drawCornerUI();
  });
  const up = () => { if (S.corner) S.corner.drag = -1; };
  svg.addEventListener("pointerup", up);
  svg.addEventListener("pointercancel", up);
  $("cornerfull").addEventListener("click", () => { const C = S.corner; if (!C) return; C.pts = V.frameCorners(C.page.fw, C.page.fh); drawCornerUI(); });
  $("cornercancel").addEventListener("click", leaveCornerMode);
  $("cornerapply").addEventListener("click", async () => {
    const C = S.corner; if (!C) return;
    const corners = V.orderCorners(C.pts.map(c => [...c]));
    leaveCornerMode();
    await reprocess(C.page, { corners, cropped: true });
  });
}

async function pagePng(page) {
  const bmp = await createImageBitmap(page.out);
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  c.getContext("2d").drawImage(bmp, 0, 0);
  bmp.close();
  return new Promise((r) => c.toBlob(r, "image/png"));
}

/* ---------- export ---------- */

function makePdf() {
  const pages = S.pages.map(p => ({ jpeg: p.out, width: p.w, height: p.h }));
  return pdfBlob(pages, { pageSize: S.pageSize, title: `Scan ${stamp()}` });
}

function updateFileSizes() {
  const visible = S.pages.length && !S.busy;
  $("sizes").hidden = !visible;
  $("share").hidden = true;
  if (!visible) return;
  const pdf = makePdf();
  const total = S.pages.reduce((bytes,p) => bytes + p.out.size, 0);
  $("sizes").textContent = `PDF ${fileSize(pdf.size)} · JPEGs ${fileSize(total)}`;
  $("sizes").title = `${pdf.size} PDF bytes · ${total} JPEG bytes`;
  if (navigator.share && navigator.canShare) {
    try {
      const file = new File([pdf], "scan.pdf", { type: pdf.type });
      $("share").hidden = !navigator.canShare({files:[file]});
    } catch { /* The download option always works without a share sheet. */ }
  }
}

async function sharePdf() {
  if (S.busy || !S.pages.length) return;
  S.busy++;
  try {
    const pdf = makePdf();
    const file = new File([pdf], `scancat-${stamp()}.pdf`, {type: pdf.type});
    await navigator.share({files: [file]});
  } catch (e) {
    if (e.name !== "AbortError") showErr("Could not share this file. Use Download PDF instead.");
  } finally { S.busy--; }
}

async function downloadPdf() {
  if (!S.pages.length || S.busy) return null;
  S.busy++;
  setPill("writing PDF…");
  try {
    const blob = makePdf();
    download(blob, `scancat-${stamp()}.pdf`);
    setPill(`PDF saved — ${S.pages.length} page${S.pages.length === 1 ? "" : "s"}, ${fileSize(blob.size)}`, "ok", 3000);
    return blob;
  } finally { S.busy--; }
}

async function downloadJpegs() {
  if (S.busy) return;
  const base = `scancat-${stamp()}`;
  const images = S.pages.map(p => p.out);
  for (let i = 0; i < images.length; i++) {
    download(images[i], `${base}-p${String(i + 1).padStart(2, "0")}.jpg`);
    await sleep(350);
  }
}

/* ---------- wiring ---------- */

function wirePhotos() {
  for (const id of ["import","add"]) $(id).onclick = () => $("photos").click();
  $("photos").onchange = e => {
    const files = Array.from(e.target.files);
    e.target.value = "";
    importPhotos(files);
  };
  $("retake").onclick = () => {
    if (!S.running || !S.editing || S.busy) return;
    S.retake = S.editing;
    closeEditor();
    resetDetection();
    $("shutter").focus();
  };
  $("cancelRetake").onclick = () => {
    S.retake = null;
    S.det.stable = 0;
    updateStage();
  };
  $("replace").onclick = () => $("replacefile").click();
  $("replacefile").onchange = e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file && S.editing) importPhotos([file], S.editing);
  };
  $("cancelImport").onclick = () => { S.cancel = true; progress("Finishing the current page…"); };
  document.addEventListener("dragover", e => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    if (!S.editing && !S.busy) document.body.classList.add("dragging");
  });
  document.addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
  document.addEventListener("drop", e => {
    document.body.classList.remove("dragging");
    if (e.dataTransfer.files.length) { e.preventDefault(); importPhotos(Array.from(e.dataTransfer.files)); }
  });
  document.addEventListener("paste", e => {
    if (e.clipboardData?.files.length) importPhotos(Array.from(e.clipboardData.files));
  });
  $("cameraToggle").onclick = async () => {
    if (S.running) { stopStream(); updateStage(); renderTray(); return; }
    $("cameraToggle").disabled = true;
    try { await startCamera(S.deviceId); }
    finally { $("cameraToggle").disabled = false; }
  };
  for (const [id,delta] of [["prev",-1],["next",1]]) $(id).onclick = () => {
    const p = S.pages[S.pages.indexOf(S.selected)+delta];
    if (p) { S.selected = p; renderTray(); }
  };
  for (const id of ["preview","edit"]) $(id).onclick = () => openEditor(S.selected);
  for (const [id,delta] of [["earlier",-1],["later",1]]) $(id).onclick = () => {
    const i = S.pages.indexOf(S.editing);
    movePage(i,i+delta);
  };
  $("compare").onclick = () => showSource(!sourceUrl);
  $("review").onclick = () => {
    const i = S.pages.indexOf(S.selected);
    const p = [...S.pages.slice(i+1),...S.pages.slice(0,i+1)].find(p=>p.warning);
    if (p) openEditor(p);
  };
  const before = $("before"), after = $("after");
  const img = makeSample(before);
  const ctx = after.getContext("2d");
  ctx.drawImage(before, 0, 0);
  const { width: w, height: h, data } = img;
  callWorker({ op: "process", data, w, h, mode: "color", corners: V.frameCorners(w,h) }, [data.buffer])
    .then(res => ctx.putImageData(new ImageData(res.data, res.w, res.h), 0, 0))
    .catch(() => showErr("Could not load the scan preview. Reload to try again."));
  $("reveal").oninput = e => before.parentElement.style.setProperty("--split", e.target.value + "%");
  $("sample").onclick = async () => importPhotos([await canvasBlob(before, "image/png")], null, true);
}

function wire() {
  loadPrefs();
  $("mode").value = S.mode; $("pagesize").value = S.pageSize;
  $("auto").checked = S.auto; $("sound").checked = S.sound;

  $("start").addEventListener("click", async () => {
    $("start").disabled = true;
    const ok = await startCamera(S.deviceId);
    $("start").disabled = false;
    if (ok) $("shutter").focus();
  });
  $("camera").addEventListener("change", (e) => { startCamera(e.target.value); });
  navigator.mediaDevices?.addEventListener?.("devicechange", () => { if (S.running) refreshDevices(); });

  $("shutter").addEventListener("click", () => capture("manual"));
  $("auto").addEventListener("change", (e) => { S.auto = e.target.checked; savePrefs(); });
  $("sound").addEventListener("change", (e) => { S.sound = e.target.checked; savePrefs(); });
  $("pagesize").addEventListener("change", (e) => { S.pageSize = e.target.value; savePrefs(); updateFileSizes(); });
  $("mode").addEventListener("change", e => reprocessAll(e.target.value));

  $("pair").onclick = async () => {
    if (S.busy || S.pages.length < 2) return;
    S.busy++;
    try { await comparePages(S.pages, S.selected); }
    finally { S.busy--; }
  };
  $("blackout").onclick = async () => {
    const page = S.editing;
    if (!page || S.busy) return;
    showSource(false);
    leaveCornerMode();
    S.busy++;
    try {
      const out = await redact(page);
      if (!out || S.editing !== page) return;
      const url = URL.createObjectURL(out);
      URL.revokeObjectURL(page.url);
      // All future edits start with the flattened scan. Do not retain a
      // reference to the original frame or the old rotation cache.
      Object.assign(page, { id: ++S.seq, url, out, frame: out, frameReady: Promise.resolve(out),
        fw: page.w, fh: page.h, rot: 0, mode: "original", engine: "original",
        corners: V.frameCorners(page.w,page.h), cacheKey: null, redacted: true, cropped: true });
      fullCanvas.width = 0;
      worker.postMessage({op:"forget"});
    } catch {
      showErr("The page was not redacted. Try again before sharing.");
      closeEditor();
    } finally {
      S.busy--;
      renderTray();
      if (S.editing === page) openEditor(page);
    }
  };
  $("share").onclick = sharePdf;
  $("pdf").addEventListener("click", downloadPdf);
  $("jpgs").addEventListener("click", downloadJpegs);
  $("clear").addEventListener("click", () => {
    if (S.busy || !S.pages.length) return;
    if (!confirm(`Discard all ${S.pages.length} scanned page${S.pages.length === 1 ? "" : "s"}?`)) return;
    for (const p of S.pages.splice(0)) if (p.url) URL.revokeObjectURL(p.url);
    S.selected = S.retake = null;
    fullCanvas.width = 0;
    worker.postMessage({ op: "forget" });
    closeEditor();
    renderTray();
    resetDetection();
    setPill("cleared", "", 1500);
  });

  $("edclose").addEventListener("click", closeEditor);
  $("editor").addEventListener("click", (e) => { if (e.target === $("editor")) closeEditor(); });
  for (const [id, delta] of [["edrotl",3], ["edrotr",1]]) {
    $(id).addEventListener("click", () => reprocess(S.editing, { rot: (S.editing.rot + delta) % 4 }));
  }
  $("edmode").addEventListener("change", e => reprocess(S.editing, { mode: e.target.value || null }));
  $("edcorners").addEventListener("click", enterCornerMode);
  $("eddel").addEventListener("click", () => { if (S.editing) removePage(S.editing); });
  $("eddl").addEventListener("click", () => { const p = S.editing; if (p) download(p.out, `scancat-${stamp()}-p${String(S.pages.indexOf(p) + 1).padStart(2, "0")}.jpg`); });
  $("edcopy").addEventListener("click", async () => {
    const p = S.editing; if (!p) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pagePng(p) })]);
      $("edcopy").textContent = "copied";
    } catch (e) {
      $("edcopy").textContent = "copy failed";
    }
    setTimeout(() => { $("edcopy").textContent = "copy"; }, 1500);
  });
  wireCornerEditor();

  document.addEventListener("keydown", (e) => {
    if ($("redactor").open || $("comparer").open) return;
    if (e.target.matches("input, select, textarea")) return;
    if (S.editing) { if (e.key === "Escape") closeEditor(); return; }
    if (S.busy || (!S.running && !S.pages.length)) return;
    if (S.running && (e.code === "Space" || e.key === "Enter")) {
      if (e.target.matches("button, a, li") && (e.key === "Enter" || e.target !== $("shutter"))) return;
      e.preventDefault();
      capture("manual");
    } else if (e.key === "Backspace" || e.key === "Delete") {
      if (S.pages.length) { e.preventDefault(); removePage(S.pages[S.pages.length - 1]); }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      downloadPdf();
    }
  });

  window.addEventListener("pagehide", () => { stopStream(); updateStage(); });
  wirePhotos();

  // test hooks
  window.__scancat = { S, capture, downloadPdf, processPage, V, buildPdf, startCamera };
}

wire();

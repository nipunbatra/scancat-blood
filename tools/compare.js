// On-device diagnostic. Alternate order each round and exclude warm-ups.
import { makeSample } from "../js/sample.js";
import { decodePhoto, photoCorners } from "../js/photos.js";
import { frameCorners } from "../js/vision.js";

const $ = (id) => document.getElementById(id);
const buttons = document.querySelectorAll("button, select");
const sample = document.createElement("canvas");
sample.width = 1520;
sample.height = 1040;
const sheet = makeSample(sample);
let photo;
fetch("sizes.json")
  .then((r) => r.json())
  .then((s) => {
    const kb = (n) => (n / 1000).toFixed(1) + " kB";
    $("weight").textContent =
      "App assets before compression · Original " +
      kb(s.original.raw) +
      " · Blood build " +
      kb(s.blood.raw) +
      " including " +
      kb(s.wasm) +
      " WASM";
  })
  .catch(() => {});

async function compare() {
  const workers = [];
  buttons.forEach((el) => (el.disabled = true));
  $("result").textContent = "Comparing the same page…";
  $("oldTime").textContent = $("newTime").textContent = "";
  try {
    const img = photo ? await decodePhoto(photo, undefined, undefined, 1600) : sheet;
    const { width: w, height: h } = img;
    const corners = (photo && photoCorners(img)) || frameCorners(w, h);
    const mode = $("look").value;
    const times = [[], []],
      outputs = [];
    for (const url of ["../baseline/js/worker.js", "../js/worker.js"]) {
      workers.push(new Worker(url, { type: "module" }));
    }
    for (let round = -2; round < 9; round++) {
      for (const i of round % 2 ? [1, 0] : [0, 1]) {
        const worker = workers[i],
          data = img.data.slice();
        const start = performance.now();
        outputs[i] = await new Promise((resolve, reject) => {
          worker.onerror = () => reject(Error("The worker could not start."));
          worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data));
          worker.postMessage({ op: "process", id: 1, data, w, h, corners, mode, rot: 0 }, [data.buffer]);
        });
        if (round >= 0) times[i].push(performance.now() - start);
      }
    }
    const [a, b] = outputs;
    const same = a.w === b.w && a.h === b.h && a.data.every((v, i) => v === b.data[i]);
    const [old, next] = times.map((t) => t.sort((x, y) => x - y)[4]);
    $("newLabel").textContent = b.engine === "blood" ? "Blood · WASM" : "JavaScript fallback";
    $("oldTime").textContent = old.toFixed(1) + " ms";
    $("newTime").textContent = next.toFixed(1) + " ms";
    const ratio = next > 0 && old > 0 ? " · " + (old / next).toFixed(2) + "× original speed" : "";
    $("result").textContent =
      (same ? "Identical pixels" : "Outputs differ") + " · " + a.w + " × " + a.h + ratio;
    for (const [i, id] of ["old", "new"].entries()) {
      const canvas = $(id),
        out = outputs[i];
      canvas.width = out.w;
      canvas.height = out.h;
      canvas.getContext("2d").putImageData(new ImageData(out.data, out.w, out.h), 0, 0);
    }
  } catch (e) {
    for (const id of ["old", "new"]) $(id).width = 0;
    $("result").textContent = "Comparison failed. " + e.message;
  } finally {
    workers.forEach((worker) => worker.terminate());
    buttons.forEach((el) => (el.disabled = false));
  }
}

$("file").onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  photo = file;
  e.target.value = "";
  $("reset").hidden = false;
  compare();
};
$("choose").onclick = () => $("file").click();
$("reset").onclick = () => {
  photo = null;
  $("reset").hidden = true;
  compare();
};
$("look").onchange = $("run").onclick = compare;
compare();

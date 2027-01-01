// Small scan-only tools. Every operation stays in this tab, including previews.
import { canvasBlob } from "./photos.js";
const $ = (id) => document.getElementById(id);

export function fileSize(bytes) {
  if (bytes < 1000) return bytes + " B";
  if (bytes < 1e6) return (bytes / 1000).toFixed(bytes < 10000 ? 1 : 0) + " kB";
  return (bytes / 1e6).toFixed(2) + " MB";
}

export function comparePages(pages, selected) {
  const dialog = $("comparer"),
    a = $("leftPage"),
    b = $("rightPage");
  const left = $("leftScan"),
    right = $("rightScan"),
    range = $("blendRatio");
  for (const select of [a, b]) {
    select.replaceChildren(...pages.map((_, i) => new Option("Page " + (i + 1), String(i))));
  }
  a.selectedIndex = Math.max(0, pages.indexOf(selected));
  b.selectedIndex = a.selectedIndex === pages.length - 1 ? a.selectedIndex - 1 : a.selectedIndex + 1;
  if (a.selectedIndex > b.selectedIndex)
    [a.selectedIndex, b.selectedIndex] = [b.selectedIndex, a.selectedIndex];

  function refresh() {
    left.src = pages[a.selectedIndex].url;
    right.src = pages[b.selectedIndex].url;
    $("leftName").textContent = left.alt = a.selectedOptions[0].text;
    $("rightName").textContent = right.alt = b.selectedOptions[0].text;
    for (const option of b.options) option.disabled = option.index === a.selectedIndex;
    for (const option of a.options) option.disabled = option.index === b.selectedIndex;
  }
  function overlay(on) {
    $("pairView").classList.toggle("overlap", on);
    $("overlaySwitch").setAttribute("aria-pressed", String(on));
    $("overlaySwitch").textContent = on ? "Separate" : "Overlay";
    $("blend").hidden = !on;
    right.style.opacity = on ? range.value / 100 : 1;
  }
  range.value = 50;
  overlay(false);
  refresh();
  a.onchange = b.onchange = refresh;
  range.oninput = () => overlay(true);
  $("overlaySwitch").onclick = () => overlay($("blend").hidden);
  $("closePair").onclick = () => dialog.close();
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => {
      left.removeAttribute("src");
      right.removeAttribute("src");
      a.onchange = b.onchange = range.oninput = $("overlaySwitch").onclick = dialog.onclose = null;
      resolve();
    };
  });
}

export async function redact(page) {
  const dialog = $("redactor"),
    canvas = $("markCanvas"),
    apply = $("applyMarks");
  const undo = $("undoMark"),
    cancel = $("cancelMark"),
    info = $("markInfo");
  const c = canvas.getContext("2d");
  const marks = [];
  let pointer,
    start,
    saved = null,
    writing = false,
    bitmap;
  function point(e) {
    const r = canvas.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * canvas.width,
      Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * canvas.height,
    ];
  }
  function rect(e) {
    const [x, y] = point(e);
    // Round outwards so fractional scaling never exposes the edge of a mark.
    const l = Math.floor(Math.min(x, start[0])),
      t = Math.floor(Math.min(y, start[1]));
    return [l, t, Math.ceil(Math.max(x, start[0])) - l, Math.ceil(Math.max(y, start[1])) - t];
  }
  function paint(extra) {
    c.drawImage(bitmap, 0, 0);
    c.fillStyle = "#000";
    for (const mark of marks) c.fillRect(...mark);
    if (extra) c.fillRect(...extra);
    apply.disabled = undo.disabled = !marks.length || !!start;
    info.textContent = "Applying replaces this page in the stack. The original file stays unchanged.";
  }
  dialog.showModal();
  try {
    apply.disabled = undo.disabled = cancel.disabled = true;
    info.textContent = "Opening scan…";
    bitmap = await createImageBitmap(page.out);
    if (!dialog.open) return null;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    paint();
    cancel.disabled = false;
    canvas.onpointerdown = (e) => {
      if (writing || start || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      pointer = e.pointerId;
      start = point(e);
      paint();
    };
    canvas.onpointermove = (e) => {
      if (start && e.pointerId === pointer) paint(rect(e));
    };
    canvas.onpointerup = (e) => {
      if (!start || e.pointerId !== pointer) return;
      const region = rect(e);
      if (region[2] >= 2 && region[3] >= 2) marks.push(region);
      start = null;
      paint();
    };
    canvas.onpointercancel = canvas.onlostpointercapture = (e) => {
      if (start && e.pointerId === pointer) {
        start = null;
        paint();
      }
    };
    undo.onclick = () => {
      marks.pop();
      paint();
    };
    cancel.onclick = () => dialog.close();
    dialog.oncancel = (e) => {
      if (writing) e.preventDefault();
    };
    apply.onclick = async () => {
      if (writing || !marks.length || start) return;
      writing = apply.disabled = undo.disabled = cancel.disabled = true;
      info.textContent = "Applying redactions…";
      try {
        saved = await canvasBlob(canvas, "image/jpeg", 0.95);
        dialog.close();
      } catch {
        writing = apply.disabled = undo.disabled = cancel.disabled = false;
        info.textContent = "Could not apply redactions. Try again or cancel.";
      }
    };
    await new Promise((resolve) => {
      dialog.onclose = resolve;
    });
    return saved;
  } finally {
    if (dialog.open) dialog.close();
    bitmap?.close();
    canvas.width = canvas.height = 0;
    canvas.onpointerdown = canvas.onpointermove = canvas.onpointerup = null;
    canvas.onpointercancel = canvas.onlostpointercapture = null;
    apply.onclick = undo.onclick = cancel.onclick = dialog.onclose = dialog.oncancel = null;
  }
}

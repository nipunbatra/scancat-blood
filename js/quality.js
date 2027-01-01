// Inspect the unenhanced crop. Sample the interior so a sharp desk boundary
// alone cannot make a blurry sheet look sharp. These are hints, never vetoes.
export function inspectPage(pixels, w, h) {
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 32000)));
  const dx = Math.max(1, Math.floor(w / 18)),
    dy = Math.max(1, Math.floor(h / 18));
  let total = 0,
    sum = 0,
    edges = 0,
    crisp = 0;
  for (let y = dy; y < h - dy; y += step) {
    for (let x = dx; x < w - dx; x += step) {
      const i = 4 * (y * w + x) + 1;
      const c = pixels[i];
      sum += c;
      total++;
      const delta = Math.max(Math.abs(c - pixels[i - 4]), Math.abs(c - pixels[i - 4 * w]));
      if (delta > 10) edges++;
      if (delta > 45) crisp++;
    }
  }
  if (sum < 85 * total) return "Very dark. Try brighter, even lighting.";
  if (edges < total * 0.003) return "Little detail. Check for a blank page or faint text.";
  if (crisp < edges * 0.045) return "Possibly blurred. Check small text before saving.";
  return "";
}

// Keep imports local. Decode one image at a time and keep the compressed
// original for later edits. Every decode follows the same orientation rules.
import * as V from "./vision.js";

export function canvasBlob(canvas, type = "image/jpeg", quality = 0.9) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode this page"))), type, quality),
  );
}

export async function decodePhoto(blob, width, height, maxSide = 4096) {
  const bmp = await createImageBitmap(blob);
  try {
    // Bound the working frame, including very tall phone panoramas.
    const k = Math.min(
      1,
      maxSide / Math.max(bmp.width, bmp.height),
      Math.sqrt(12000000 / (bmp.width * bmp.height)),
    );
    const c = document.createElement("canvas");
    c.width = width || Math.round(bmp.width * k);
    c.height = height || Math.round(bmp.height * k);
    if (Math.min(c.width, c.height) < 8) throw new Error("Image is too small");
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const image = ctx.getImageData(0, 0, c.width, c.height);
    c.width = c.height = 0;
    return image;
  } finally {
    bmp.close();
  }
}

export function photoCorners(image) {
  const { width: w, height: h } = image;
  const small = V.boxDownscale(image.data, w, h, (384 * w) / Math.max(w, h));
  if (Math.min(small.w, small.h) < 8) return null;
  const q = V.detectDocument(small.data, small.w, small.h);
  // Conservative on imports. When the paper is ambiguous, keep every pixel.
  if (!q || q.support < 0.65 || q.areaFrac < 0.16) return null;
  const points = q.corners.map(([x, y]) => [(x * w) / small.w, (y * h) / small.h]);
  if (points.some(([x, y]) => x < 0 || y < 0 || x > w || y > h)) return null;
  return points;
}

// A local practice sheet. The slider and Try this page use the same pixels.
// Generation is deterministic and requires neither a camera nor a network.
export function makeSample(canvas) {
  const c = canvas.getContext("2d");
  const w = canvas.width,
    h = canvas.height;
  c.save();
  c.scale(w / 760, h / 520);
  c.fillStyle = "#f6f3e9";
  c.fillRect(0, 0, 760, 520);
  c.fillStyle = "#183c35";
  c.fillRect(48, 42, 24, 24);
  c.font = "bold 17px monospace";
  c.fillText("FIELD NOTES     /     NARMADA", 86, 61);
  c.fillText("05   AUG", 619, 61);
  c.fillRect(48, 86, 664, 3);
  c.font = "bold 51px Georgia, serif";
  c.fillText("Rainfall, by week", 48, 156);
  c.font = "21px Georgia, serif";
  c.fillText("Observations from the river basin", 49, 193);
  c.font = "16px monospace";
  c.fillStyle = "#54605b";
  for (let i = 0; i < 4; i++) {
    c.fillText(String(60 - 20 * i), 49, 255 + i * 52);
    c.fillStyle = "#aab1a6";
    c.fillRect(90, 250 + i * 52, 620, 1);
    c.fillStyle = "#54605b";
  }
  const points = [5, 10, 17, 34, 22, 43, 28, 38, 55, 32, 45, 34, 22, 9, 15, 7];
  c.lineWidth = 4;
  c.strokeStyle = "#127453";
  c.beginPath();
  points.forEach((y, i) => {
    const x = 109 + i * 39;
    c.fillStyle = "#b3d3bc";
    c.fillRect(x - 11, 405 - y * 2.6, 22, y * 2.6);
    c.lineTo(x, 406 - y * 2.6);
  });
  c.stroke();
  c.fillStyle = "#1d4037";
  c.fillText("MAY", 95, 438);
  c.fillText("JUN", 260, 438);
  c.fillText("JUL", 417, 438);
  c.fillText("AUG", 578, 438);
  c.fillRect(48, 460, 664, 2);
  c.textAlign = "center";
  c.fillText("SAMPLE    /    PRECIPITATION IN MM", 380, 492);
  const shadow = c.createLinearGradient(5, 400, 420, 35);
  shadow.addColorStop(0, "rgba(30,26,14,.58)");
  shadow.addColorStop(1, "rgba(30,26,14,.06)");
  c.fillStyle = shadow;
  c.fillRect(0, 0, 760, 520);
  c.restore();
  return c.getImageData(0, 0, w, h);
}

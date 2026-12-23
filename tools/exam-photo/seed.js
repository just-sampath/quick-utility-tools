const $ = (id) => document.getElementById(id);
function noise(g, w, h, amount) {
  const d = g.getImageData(0, 0, w, h);
  for (let i = 0; i < d.data.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d.data[i] += n; d.data[i + 1] += n; d.data[i + 2] += n;
  }
  g.putImageData(d, 0, 0);
}
function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return [c, c.getContext("2d", { willReadFrequently: true })];
}
function photo(w, h) {
  const [c, g] = canvas(w, h);
  const u = h / 2400;
  g.fillStyle = "#f4f4f2"; g.fillRect(0, 0, w, h);
  g.translate(w / 2, h * 0.47); g.scale(u, u);
  const ell = (x, y, a, b, f) => { g.fillStyle = f; g.beginPath(); g.ellipse(x, y, a, b, 0, 0, 7); g.fill(); };
  ell(0, 1250, 850, 620, "#2f5d7c");
  g.fillStyle = "#b47b58"; g.fillRect(-150, 380, 300, 330);
  ell(0, -120, 520, 640, "#231a16");
  ell(-470, 40, 70, 120, "#b47b58"); ell(470, 40, 70, 120, "#b47b58");
  const skin = g.createRadialGradient(-120, -100, 60, 0, 0, 620);
  skin.addColorStop(0, "#dba981"); skin.addColorStop(1, "#b98160");
  ell(0, 30, 450, 560, skin);
  g.fillStyle = "#231a16"; g.beginPath(); g.ellipse(0, -330, 470, 260, 0, Math.PI, 0); g.fill();
  for (const s of [-1, 1]) { ell(s * 170, 0, 72, 38, "#fff"); ell(s * 170, 0, 34, 36, "#2a1a12"); g.fillStyle = "#231a16"; g.fillRect(s * 170 - 90, -100, 180, 22); }
  g.strokeStyle = "#8d5a40"; g.lineWidth = 16; g.beginPath(); g.moveTo(0, 40); g.lineTo(-40, 210); g.lineTo(30, 220); g.stroke();
  g.strokeStyle = "#8c3b3b"; g.lineWidth = 26; g.beginPath(); g.arc(0, 260, 130, 0.35, Math.PI - 0.35); g.stroke();
  g.resetTransform(); noise(g, w, h, 14);
  return c;
}
function stroke(g, x, y, s) {
  g.save(); g.translate(x, y); g.scale(s, s); g.strokeStyle = "#111"; g.lineWidth = 9; g.lineCap = "round"; g.lineJoin = "round"; g.beginPath();
  g.moveTo(0, 90); g.bezierCurveTo(60, -90, 130, -70, 70, 60); g.bezierCurveTo(30, 150, -10, 120, 50, 60);
  for (let i = 0; i < 7; i++) g.bezierCurveTo(110 + i * 65, -20 + (i % 3) * 14, 130 + i * 65, 100, 150 + i * 65, 40);
  g.bezierCurveTo(720, -60, 640, 150, 160, 130); g.stroke(); g.restore();
}
function paper(w, h, n) {
  const [c, g] = canvas(w, h);
  const bg = g.createLinearGradient(0, 0, w, h); bg.addColorStop(0, "#fbfaf6"); bg.addColorStop(1, "#ece9e1");
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) stroke(g, w * 0.16, (h * (i + 0.5)) / n - 60 * (w / 1000), w / 1000);
  noise(g, w, h, 10);
  return c;
}
function send(c, name) {
  c.toBlob((b) => {
    const dt = new DataTransfer();
    dt.items.add(new File([b], name, { type: "image/jpeg" }));
    $("fileInput").files = dt.files;
    $("fileInput").dispatchEvent(new Event("change", { bubbles: true }));
  }, "image/jpeg", 0.93);
}
$("seedPhoto").onclick = () => send(photo(3000, 4000), "IMG_2041.jpg");
$("seedSig").onclick = () => send(paper(2400, 1300, 1), "signature-scan.jpg");
$("seedTriple").onclick = () => send(paper(2200, 2300, 3), "three-signatures.jpg");
$("seedTiny").onclick = () => send(photo(120, 160), "tiny.jpg");
$("outputImg").addEventListener("load", () => ($("seedLog").textContent += `${$("outputImg").naturalWidth}x${$("outputImg").naturalHeight} ${$("checks").textContent} | ${$("resultNote").textContent} ${$("resultFlag").textContent}\n`));
$("seedHeic").onclick = async () => {
  const res = await fetch("https://cdn.jsdelivr.net/gh/just-sampath/quick-utility-tools@docs/exam-photo-screenshots/tools/exam-photo/sample.heic");
  const dt = new DataTransfer();
  dt.items.add(new File([await res.blob()], "IMG_0001.HEIC", { type: "image/heic" }));
  $("fileInput").files = dt.files;
  $("fileInput").dispatchEvent(new Event("change", { bubbles: true }));
};

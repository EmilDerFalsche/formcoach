// Teilen-Bild: das Ergebnis eines Satzes als Hochkant-Bild (1080 × 1920) für Story, Status oder Kurzvideo.
// Das Bild entsteht nur auf dem Gerät. Geteilt wird es erst, wenn man es im Teilen-Menü selbst abschickt.

/** Adresse, die auf dem Bild steht (ohne https://, damit sie kurz bleibt). */
export const SHARE_URL = "emilderfalsche.github.io/formcoach";

const W = 1080, H = 1920, PAD = 72;
const C = { bg: "#141311", surface: "#1d1b18", border: "#33302b", text: "#efe9dd", muted: "#9c968a", accent: "#6f8fe8", good: "#8fbf7f", mid: "#d9a55b", bad: "#e07a5f" };
const SERIF = 'Fraunces, Georgia, "Times New Roman", serif';
const SANS = '"Work Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const loadImage = (src) => new Promise((res) => {
  if (!src) return res(null);
  const img = new Image();
  img.onload = () => res(img);
  img.onerror = () => res(null);
  img.src = src;
});

/** Schriften der App laden (höchstens 1,2 s warten – offline nimmt der Browser Ersatzschriften). */
async function fontsReady() {
  if (!document.fonts?.load) return;
  const all = Promise.all(["700 60px Fraunces", "500 60px Fraunces", "italic 500 60px Fraunces", '400 40px "Work Sans"', '500 40px "Work Sans"', '600 40px "Work Sans"']
    .map((f) => document.fonts.load(f).catch(() => {})));
  await Promise.race([all, new Promise((r) => setTimeout(r, 1200))]);
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** Text in Zeilen umbrechen, die höchstens maxW breit sind (höchstens maxLines Zeilen, sonst "…"). */
function wrapLines(g, text, maxW, maxLines) {
  const lines = [];
  let line = "";
  for (const word of String(text).split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > maxW) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (last.length > 1 && g.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

/** Punktzahl im Ring. */
function drawRing(g, cx, cy, r, lw, score, color, numberPx) {
  g.lineWidth = lw;
  g.lineCap = "round";
  g.strokeStyle = C.border;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
  const p = Math.max(0, Math.min(100, score)) / 100;
  if (p > 0) {
    g.strokeStyle = color;
    g.beginPath(); g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2); g.stroke();
  }
  g.fillStyle = C.text;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = `700 ${numberPx}px ${SERIF}`;
  g.fillText(String(score), cx, cy + numberPx * 0.04);
  g.textBaseline = "alphabetic";
  g.textAlign = "left";
}

/**
 * Zeichnet das Teilen-Bild.
 * @param {object} d
 * @param {string} d.exercise      z. B. "Kniebeuge"
 * @param {string} d.sub           z. B. "5 Wiederholungen · seitlich"
 * @param {number} d.score         Punkte im Schnitt (0–100)
 * @param {"good"|"mid"|"bad"} d.scoreClass
 * @param {string} d.headline      z. B. "Saubere Technik" oder "Noch zu verbessern: Fersen heben ab"
 * @param {string|null} d.photo    Standbild als Data-URL (darf fehlen)
 * @param {string} d.photoCaption  z. B. "Wdh. 3 · 94 Punkte"
 * @param {Date} d.date
 * @returns {Promise<Blob>} JPEG
 */
export async function buildShareImage(d) {
  const [img] = await Promise.all([loadImage(d.photo), fontsReady()]);
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext("2d");
  const color = C[d.scoreClass] ?? C.text;

  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);

  // Kopf: Schriftzug links, Datum rechts
  g.textBaseline = "alphabetic";
  g.font = `700 64px ${SERIF}`;
  g.fillStyle = C.text;
  g.fillText("Form", PAD, 150);
  const formW = g.measureText("Form").width;
  g.font = `italic 500 64px ${SERIF}`;
  g.fillStyle = C.accent;
  g.fillText("coach", PAD + formW, 150);
  g.font = `400 34px ${SANS}`;
  g.fillStyle = C.muted;
  g.textAlign = "right";
  g.fillText((d.date ?? new Date()).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }), W - PAD, 150);
  g.textAlign = "left";

  // Titel
  g.font = `500 92px ${SERIF}`;
  g.fillStyle = C.text;
  g.fillText(wrapLines(g, d.exercise, W - 2 * PAD, 1)[0], PAD, 300);
  g.font = `400 40px ${SANS}`;
  g.fillStyle = C.muted;
  g.fillText(wrapLines(g, d.sub, W - 2 * PAD, 1)[0] ?? "", PAD, 366);

  // Bildfläche
  const ax = PAD, ay = 420, aw = W - 2 * PAD, ah = 900;
  g.save();
  roundRect(g, ax, ay, aw, ah, 28);
  g.clip();
  g.fillStyle = C.surface;
  g.fillRect(ax, ay, aw, ah);
  if (img) {
    // Hintergrund: dasselbe Bild stark verkleinert und wieder vergrößert (weich gezeichnet), abgedunkelt
    const tiny = document.createElement("canvas");
    tiny.width = 24; tiny.height = Math.max(1, Math.round((24 * img.height) / img.width));
    tiny.getContext("2d").drawImage(img, 0, 0, tiny.width, tiny.height);
    const cover = Math.max(aw / tiny.width, ah / tiny.height);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(tiny, ax + (aw - tiny.width * cover) / 2, ay + (ah - tiny.height * cover) / 2, tiny.width * cover, tiny.height * cover);
    g.fillStyle = "rgba(20, 19, 17, 0.6)";
    g.fillRect(ax, ay, aw, ah);
    // Standbild vollständig einpassen (nicht beschneiden – der Körper soll ganz zu sehen sein)
    const s = Math.min(aw / img.width, ah / img.height, 2.6);
    const iw = img.width * s, ih = img.height * s;
    g.drawImage(img, ax + (aw - iw) / 2, ay + (ah - ih) / 2, iw, ih);
    if (d.photoCaption) {
      g.font = `600 32px ${SANS}`;
      const tw = g.measureText(d.photoCaption).width;
      const px = ax + 28, py = ay + ah - 28 - 60;
      g.fillStyle = "rgba(20, 19, 17, 0.82)";
      roundRect(g, px, py, tw + 48, 60, 30);
      g.fill();
      g.fillStyle = C.text;
      g.fillText(d.photoCaption, px + 24, py + 41);
    }
  } else {
    // Ohne Standbild: großer Punktering in der Mitte
    drawRing(g, ax + aw / 2, ay + ah / 2 - 20, 250, 30, d.score, color, 230);
    g.font = `400 40px ${SANS}`;
    g.fillStyle = C.muted;
    g.textAlign = "center";
    g.fillText("Punkte im Schnitt", ax + aw / 2, ay + ah / 2 + 330);
    g.textAlign = "left";
  }
  g.restore();
  g.lineWidth = 2;
  g.strokeStyle = C.border;
  roundRect(g, ax, ay, aw, ah, 28);
  g.stroke();

  // Punktzahl und Kernaussage
  const rowY = 1500;
  let tx = PAD, tw = W - 2 * PAD;
  if (img) {
    drawRing(g, PAD + 130, rowY, 118, 20, d.score, color, 104);
    g.font = `400 30px ${SANS}`;
    g.fillStyle = C.muted;
    g.textAlign = "center";
    g.fillText("Punkte im Schnitt", PAD + 130, rowY + 118 + 54);
    g.textAlign = "left";
    tx = PAD + 260 + 44; tw = W - PAD - tx;
  }
  g.font = `500 58px ${SERIF}`;
  g.fillStyle = C.text;
  const lines = wrapLines(g, d.headline, tw, 3);
  const lh = 72;
  let y = rowY - ((lines.length - 1) * lh) / 2 + 20;
  for (const line of lines) { g.fillText(line, tx, y); y += lh; }

  // Fuß (Linienstärke zurücksetzen – der Ring hat sie verändert)
  g.lineWidth = 2;
  g.lineCap = "butt";
  g.strokeStyle = C.border;
  g.beginPath(); g.moveTo(PAD, 1730); g.lineTo(W - PAD, 1730); g.stroke();
  g.font = `500 56px ${SERIF}`;
  g.fillStyle = C.text;
  g.fillText("Schaffst du mehr?", PAD, 1812);
  g.font = `500 34px ${SANS}`;
  g.fillStyle = C.accent;
  g.fillText(SHARE_URL, PAD, 1866);

  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("Bild konnte nicht erzeugt werden"))), "image/jpeg", 0.92));
}

/**
 * Bild über das Teilen-Menü des Handys weitergeben; wo das nicht geht (z. B. am PC), wird es heruntergeladen.
 * @returns {Promise<"shared"|"cancelled"|"downloaded">}
 */
export async function shareImage(blob, filename, text) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], text }); return "shared"; }
    catch (e) { if (e.name === "AbortError") return "cancelled"; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return "downloaded";
}

import { initPose, warmUpPose, startPoseClock, detect, drawPose, initObjects, detectObjects, drawObjects } from "./pose.js";
import { THRESHOLDS } from "./squatAnalyzer.js";
import { PUSHUP_T } from "./pushupAnalyzer.js";
import { TENNIS_T } from "./tennisAnalyzer.js";
import { SquatClassifier } from "./classifier.js";
import { ML_LABEL_TEXT, Voice, repCue, summarize } from "./feedback.js";
import { Cloud, uuid } from "./cloud.js";
import { EXERCISES, exerciseOf, photoUrl, HOME_EXERCISES, groupOf, TENNIS_ENABLED, isEnabledEx } from "./exercises.js";
import { FrameRing, saveSnaps, loadSnaps } from "./snapshots.js";
import { computeStreak } from "./streak.js";
import { buildShareImage, shareImage, SHARE_URL } from "./share.js";

const ring = new FrameRing(); // letzte Sekunden in kleiner Auflösung -> Standbilder im Schlüsselmoment

const cloud = new Cloud();

const $ = (id) => document.getElementById(id);
const video = $("video"), canvas = $("overlay"), ctx = canvas.getContext("2d");
const voice = new Voice();
const VIEW_TEXT = { front: "frontal", side: "seitlich", diagonal: "diagonal", unbekannt: "–" };

let classifier;
let analyzer = null;
let mode = null;          // "live" | "video"
let running = false;
let session = 0;                  // wird bei jedem Start/Abbruch erhöht: veraltete Abläufe erkennen das und hören auf
let stream = null;
let wakeLock = null;
let highlight = { joints: [], until: 0, good: false };
let lastStatus = "";
let lastExport = null;
let activeEx = EXERCISES.squat;   // Übung des laufenden / angezeigten Satzes
let videoInfo = null;             // Diagnose der Video-Analyse (für Export und Hinweise)
let lastChart = null;             // zuletzt gezeichnetes Ergebnis-Diagramm (zum Neuzeichnen)
let lastShare = null;             // angezeigte Auswertung (fürs Teilen-Bild)

// ---------- Übungsauswahl ----------
const sel = { exercise: "squat", stroke: "serve", hand: "R" };
let focusId = null; // angepinnte Übung (steht auf der Startseite immer vorne)
const selectedEx = () => exerciseOf(sel.exercise === "tennis" ? `tennis_${sel.stroke}` : sel.exercise);

// ausgeblendete Übungen (Tennis) aus der Auswahl entfernen
if (!TENNIS_ENABLED) document.querySelectorAll('#ex-chips .chip[data-ex="tennis"]').forEach((c) => c.remove());

function renderPicker() {
  document.querySelectorAll("#ex-chips .chip").forEach((c) => {
    const on = c.dataset.ex === sel.exercise;
    c.classList.toggle("active", on);
    c.setAttribute("aria-checked", on);
  });
  $("tennis-opts").hidden = sel.exercise !== "tennis";
  document.querySelectorAll("#stroke-seg .seg").forEach((b) => b.classList.toggle("active", b.dataset.stroke === sel.stroke));
  document.querySelectorAll("#hand-seg .seg").forEach((b) => b.classList.toggle("active", b.dataset.hand === sel.hand));
  const ex = selectedEx();
  $("howto-steps").innerHTML = ex.howto.map(([icon, title, text]) =>
    `<div class="step"><span class="step-icon"><svg><use href="#${icon}" /></svg></span><div><b>${title}</b><p>${text}</p></div></div>`).join("");
}
document.querySelectorAll("#ex-chips .chip").forEach((c) => c.addEventListener("click", () => { sel.exercise = c.dataset.ex; renderPicker(); saveSettings(); }));
document.querySelectorAll("#stroke-seg .seg").forEach((b) => b.addEventListener("click", () => { sel.stroke = b.dataset.stroke; renderPicker(); saveSettings(); }));
document.querySelectorAll("#hand-seg .seg").forEach((b) => b.addEventListener("click", () => { sel.hand = b.dataset.hand; renderPicker(); saveSettings(); }));

// ---------- Navigation ----------
function show(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  document.body.classList.toggle("on-home", id === "screen-home");
  window.scrollTo(0, 0);
  syncHistory();
  // Diagramme erst zeichnen, wenn die Seite sichtbar ist (vorher ist ihre Breite 0)
  if (id === "screen-result" && lastChart) requestAnimationFrame(() => drawChart(...lastChart));
}

// ---------- Zurück-Taste / Zurück-Wischen ----------
// Außerhalb der Startseite (oder bei offenem Fenster) liegt genau EIN zusätzlicher Verlaufseintrag auf dem Stapel.
// "Zurück" verbraucht ihn und führt zur Startseite, statt die App zu schließen.
let ownBack = false; // true: wir gehen selbst zurück (z. B. nach Tippen auf "Übersicht")
let syncTimer = 0;
const isActive = (id) => $(id).classList.contains("active");
const sheetOpen = () => [...document.querySelectorAll(".sheet-backdrop")].some((s) => !s.hidden);

/** Verlauf an die Anzeige anpassen. Verzögert, damit "Fenster zu + Bildschirm wechseln" als ein Schritt zählt. */
function syncHistory() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    if (ownBack) return; // läuft noch, popstate gleicht danach erneut ab
    const away = !isActive("screen-home") || sheetOpen();
    const marked = !!history.state?.fcAway;
    if (away && !marked) history.pushState({ fcAway: true }, "");
    else if (!away && marked) { ownBack = true; history.back(); }
  }, 0);
}

/** Zur Startseite. Ein laufender Live-Satz mit Wiederholungen wird vorher gespeichert, alles andere abgebrochen. */
function leaveToHome() {
  if (isActive("screen-analyze")) {
    const keep = mode === "live" && running && analyzer?.reps.length > 0;
    if (keep) finish(); else stopMedia();
    window.speechSynthesis?.cancel();
    if (keep) toast("Satz beendet und gespeichert.");
  }
  show("screen-home");
}

window.addEventListener("popstate", () => {
  if (ownBack) { ownBack = false; syncHistory(); return; }
  if (history.state?.fcAway) { syncHistory(); return; } // "Vorwärts" im Browser: nichts zu öffnen
  const hadSheet = sheetOpen();
  closeSheets();
  if (!(hadSheet && isActive("screen-home"))) leaveToHome();
});

// ---------- Einstellungen (pro Gerät gemerkt) ----------
const SETTINGS_KEY = "formcoach.settings";
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    if ("voice" in s) $("opt-voice").checked = s.voice;
    if ("front" in s) $("opt-front").checked = s.front;
    if ("gesture" in s) $("opt-gesture").checked = s.gesture;
    if ("ml2" in s) $("opt-ml").checked = s.ml2; // alter Schlüssel "ml" bewusst ignoriert (jetzt standardmäßig aus)
    if (s.model) $("opt-model").value = s.model;
    if (["squat", "pushup", "tennis"].includes(s.exercise) && isEnabledEx(s.exercise)) sel.exercise = s.exercise;
    if (["squat", "pushup", "tennis"].includes(s.focus) && isEnabledEx(s.focus)) focusId = s.focus;
    if (["serve", "forehand", "backhand"].includes(s.stroke)) sel.stroke = s.stroke;
    if (s.hand === "L" || s.hand === "R") sel.hand = s.hand;
    if (s.slowmo) $("opt-slowmo").value = s.slowmo;
    if (s.speed) $("opt-speed").value = s.speed;
    if ("objects" in s) $("opt-objects").checked = s.objects;
  } catch {}
}
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      voice: $("opt-voice").checked, front: $("opt-front").checked,
      gesture: $("opt-gesture").checked, ml2: $("opt-ml").checked, model: $("opt-model").value,
      exercise: sel.exercise, stroke: sel.stroke, hand: sel.hand, focus: focusId,
      slowmo: $("opt-slowmo").value, objects: $("opt-objects").checked, speed: $("opt-speed").value,
    }));
  } catch {}
}
["opt-voice", "opt-front", "opt-gesture", "opt-ml", "opt-model", "opt-slowmo", "opt-objects", "opt-speed"].forEach((id) => $(id).addEventListener("change", saveSettings));

// ---------- Setup ----------
async function prepare(my) {
  ring.reset();
  $("loading").hidden = false;
  $("loading").classList.remove("error");
  $("btn-retry").hidden = true;
  $("btn-stop-text").textContent = "Satz beenden";
  $("loading-text").textContent = "Lade KI-Modell …";
  voice.enabled = $("opt-voice").checked;
  await initPose($("opt-model").value);
  if (my !== session) return;
  activeEx = selectedEx();
  if (activeEx.usesClassifier && classifier === undefined) classifier = await SquatClassifier.load();
  if (my !== session) return;
  const gestures = mode === "live" && $("opt-gesture").checked;
  analyzer = activeEx.create({
    classifier: activeEx.usesClassifier ? classifier : null, // läuft immer mit, Anzeige nur mit Einstellung
    hand: sel.hand,
    onRep,
    onEvent,
    onFinish: () => setTimeout(finish, 0),
    requireStartGesture: gestures,
    stopGesture: gestures,
    video: mode === "video", // Video: Bewegungen vor der Kalibrierung nachträglich werten
  });
  $("stage").classList.toggle("gestures", gestures);
  // Anzeigen an die Übung anpassen
  $("hud-unit").textContent = activeEx.unit.short;
  $("meter-label").textContent = activeEx.meter.label;
  $("meter-target").style.top = `${100 / activeEx.meter.max}%`;
  $("start-hint-text").textContent = activeEx.startHint;
  $("stop-hint-text").textContent = activeEx.stopHint;
  $("stage").classList.add("pre");
  $("depth-fill").style.height = "0%";
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $("hud-reps").textContent = "0";
  $("hud-feedback").innerHTML = "";
  $("hud-feedback").className = "feedback";
  lastStatus = "";
}

function sizeCanvas() {
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
}

// ---------- Live ----------
async function startLive() {
  const my = ++session;
  mode = "live";
  videoInfo = null;
  show("screen-analyze");
  const front = $("opt-front").checked;
  $("stage").classList.toggle("mirror", front);
  $("btn-flip").hidden = true;
  try {
    await prepare(my);
    if (my !== session) return;
    $("loading-text").textContent = "Starte Kamera …";
    const s = await openCamera(front);
    if (my !== session) { s.getTracks().forEach((t) => t.stop()); return; } // inzwischen zurückgegangen
    stream = s;
    video.srcObject = stream;
    video.removeAttribute("src");
    await video.play();
    if (my !== session) return;
    sizeCanvas();
    $("btn-flip").hidden = false;
    let lock = null;
    try { lock = await navigator.wakeLock?.request("screen"); } catch {}
    if (my !== session) { lock?.release().catch(() => {}); return; }
    wakeLock = lock;
    $("loading").hidden = true;
    startPoseClock(performance.now());
    running = true;
    voice.say(analyzer.requireStartGesture
      ? activeEx.voice.intro
      : "Stell dich so hin, dass du möglichst ganz im Bild bist. Dann geht's los.", { force: true });
    scheduleLive(my);
  } catch (e) {
    if (my !== session) return;
    console.error(e);
    showStartError(startErrorText(e), startLive);
  }
}

/** Verständlicher Text für Fehler beim Start (Modell, Kamera, Video). */
function startErrorText(e) {
  switch (e?.name) {
    case "ModelLoadError": return e.message;
    case "NotAllowedError": case "SecurityError":
      return "Kamerazugriff verweigert. Bitte in den Browser-Einstellungen die Kamera für diese Seite erlauben.";
    case "NotFoundError": case "OverconstrainedError":
      return "Keine passende Kamera gefunden. Probier in den Einstellungen die andere Kamera (Front/Rück).";
    case "NotReadableError": case "AbortError":
      return "Die Kamera wird gerade von einer anderen App benutzt. Schließ die andere App und versuch es noch einmal.";
    default:
      return `Start fehlgeschlagen: ${e?.message ?? e}`;
  }
}

/** Fehler im Ladebildschirm anzeigen, mit „Nochmal versuchen“ (wenn sinnvoll). */
function showStartError(text, retry) {
  $("loading").hidden = false;
  $("loading").classList.add("error");
  $("loading-text").textContent = text;
  $("hud-status").textContent = "";
  $("btn-stop-text").textContent = "Zurück";
  const b = $("btn-retry");
  b.hidden = !retry;
  b.onclick = retry ? () => retry() : null;
}

const openCamera = (front) => navigator.mediaDevices.getUserMedia({
  video: { facingMode: front ? "user" : "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
  audio: false,
});

// Kamera während des Satzes umdrehen (vorne ↔ hinten). Der Satz läuft weiter, die Analyse kalibriert kurz neu.
let flipping = false;
async function flipCamera() {
  if (flipping || !running || mode !== "live") return;
  flipping = true;
  const my = session;
  const btn = $("btn-flip");
  btn.classList.add("busy");
  const front = !$("opt-front").checked;
  const old = stream;
  try {
    old?.getTracks().forEach((t) => t.stop()); // manche Handys erlauben nur eine Kamera gleichzeitig
    const s = await openCamera(front);
    if (my !== session) { s.getTracks().forEach((t) => t.stop()); return; }
    stream = s;
    video.srcObject = s;
    await video.play();
    if (my !== session) return;
    sizeCanvas();
    $("stage").classList.toggle("mirror", front);
    $("opt-front").checked = front;
    saveSettings();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    analyzer?.cameraChanged?.();
    toast(front ? "Frontkamera" : "Rückkamera");
  } catch (e) {
    if (my !== session) return;
    console.error(e);
    // zurück zur bisherigen Kamera
    try {
      const s = await openCamera(!front);
      if (my !== session) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      video.srcObject = stream;
      await video.play();
      sizeCanvas();
    } catch (e2) { console.error(e2); }
    toast("Kamera konnte nicht gewechselt werden");
  } finally {
    flipping = false;
    btn.classList.remove("busy");
  }
}
$("btn-flip").addEventListener("click", flipCamera);

// Jedes Kamerabild genau einmal auswerten: requestVideoFrameCallback meldet sich nur bei einem neuen Bild.
// requestAnimationFrame (Rückfall für ältere Browser) läuft oft schneller als die Kamera (60–120 Hz statt 30 Hz)
// und würde dasselbe Bild mehrmals durch das Modell schicken – das kostet Akku und macht das Handy warm.
const hasVFC = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
let lastVideoTime = -1;
function scheduleLive(my) {
  if (hasVFC) video.requestVideoFrameCallback(() => liveLoop(my));
  else requestAnimationFrame(() => liveLoop(my));
}
function liveLoop(my) {
  if (my !== session || !running) return;
  const fresh = hasVFC || video.currentTime !== lastVideoTime;
  if (!flipping && fresh && video.readyState >= 2) {
    lastVideoTime = video.currentTime;
    processFrame(performance.now());
  }
  scheduleLive(my);
}

// Zurück in die App (z. B. nach einem Anruf): Bildschirmsperre wieder anfordern und die Kamera neu starten,
// falls das System sie im Hintergrund beendet hat.
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || mode !== "live" || !running) return;
  const my = session;
  if (!wakeLock || wakeLock.released) {
    try { const l = await navigator.wakeLock?.request("screen"); if (my === session) wakeLock = l; else l?.release(); } catch {}
  }
  const track = stream?.getVideoTracks()[0];
  if (track && track.readyState === "ended" && !flipping) {
    try {
      const s = await openCamera($("opt-front").checked);
      if (my !== session) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      video.srcObject = s;
      await video.play();
      sizeCanvas();
      analyzer?.cameraChanged?.();
      scheduleLive(my);
    } catch (e) { console.error(e); toast("Kamera konnte nicht wieder gestartet werden."); }
  } else if (video.paused) video.play().catch(() => {});
});

// ---------- Video-Upload ----------
// ---------- Video-Analyse: Tempo-Stufen ----------
// fineFps: Bilder pro Sekunde (echte Zeit) rund um einen Schlag
// objPre/objPost: Zeitfenster um die Schlagspitze, in dem Schläger & Ball gesucht werden (Sekunden)
const VIDEO_PRESETS = {
  fast:     { fineFps: 30,  objPre: 0.5, objPost: 0.3, linearFps: 15 },
  balanced: { fineFps: 60,  objPre: 0.8, objPost: 0.5, linearFps: 30 },
  precise:  { fineFps: 120, objPre: 1.6, objPost: 1.0, linearFps: 30 },
};
const SCAN_FPS = 10;          // Suchlauf: so viele Bilder pro Sekunde (echte Zeit)
const SCAN_TRIGGER = 3.5;     // Handgelenk-Tempo (Rumpflängen/s) im Suchlauf, ab dem ein Schlag vermutet wird
const WIN_BEFORE = 2.6;       // Sekunden vor der Schlagspitze (für Ausholen + Schulterdrehung)
const WIN_AFTER = 1.2;        // Sekunden danach (Ausschwung)

const yieldUI = () => new Promise((r) => setTimeout(r));
const fmtSec = (sec) => (sec >= 90 ? `${Math.round(sec / 60)} min` : `${Math.max(1, Math.round(sec))} s`);

function setVideoStatus(text) {
  $("hud-status").textContent = text;
  $("hud-status").dataset.state = "down";
  lastStatus = "video";
}

/** Kniebeuge/Liegestütz: gleichmäßig durch das ganze Video. */
async function analyzeVideoLinear(total, preset) {
  const my = session;
  const step = 1 / preset.linearFps;
  let n = 0;
  const t0 = performance.now();
  for (let tv = 0; tv <= total && my === session; tv += step, n++) {
    await seekTo(tv);
    if (my !== session) return;
    processFrame(tv * 1000);
    const done = tv / total, el = (performance.now() - t0) / 1000;
    setVideoStatus(`Analyse ${Math.round(done * 100)} %${done > 0.05 ? ` · noch ca. ${fmtSec((el / done) * (1 - done))}` : ""}`);
    if (n % 4 === 0) await yieldUI();
  }
}

/**
 * Tennis: zweistufig.
 *  1. Suchlauf mit wenigen Bildern/s, nur Pose → Zeitpunkte der Schläge finden
 *  2. Feinanalyse nur rund um jeden Schlag (Pausen dazwischen werden übersprungen),
 *     Schläger & Ball nur im engen Fenster um den Treffpunkt
 */
async function analyzeTennisVideo(total, slow, useObjects, preset) {
  const my = session;
  const totalReal = total / slow;
  const aspect = video.videoWidth / video.videoHeight;

  // ---- 1. Suchlauf ----
  const samples = [];
  let prev = null, n = 0;
  const tScan = performance.now();
  for (let tr = 0; tr <= totalReal && my === session; tr += 1 / SCAN_FPS, n++) {
    await seekTo(tr * slow);
    if (my !== session) return;
    const lm = detect(video, tr * 1000);
    drawPose(ctx, lm, {});
    if (lm) {
      const P = (i) => ({ x: lm[i].x * aspect, y: lm[i].y });
      const sh = { x: (P(11).x + P(12).x) / 2, y: (P(11).y + P(12).y) / 2 }, hp = { x: (P(23).x + P(24).x) / 2, y: (P(23).y + P(24).y) / 2 };
      const torso = Math.hypot(sh.x - hp.x, sh.y - hp.y) || 1e-3;
      const cur = { tr, l: P(15), r: P(16) };
      if (prev) {
        const dt = tr - prev.tr;
        const v = Math.max(Math.hypot(cur.l.x - prev.l.x, cur.l.y - prev.l.y), Math.hypot(cur.r.x - prev.r.x, cur.r.y - prev.r.y)) / torso / dt;
        samples.push({ t: tr, v });
      }
      prev = cur;
    } else prev = null;
    setVideoStatus(`Suche Schläge … ${Math.round((tr / totalReal) * 100)} %`);
    if (n % 4 === 0) await yieldUI();
  }
  const msPerPose = (performance.now() - tScan) / Math.max(1, n);

  // Schlagspitzen: lokale Maxima über der Schwelle, mind. 1,2 s Abstand
  const peaks = [];
  for (const s of samples) {
    if (s.v < SCAN_TRIGGER) continue;
    const last = peaks.at(-1);
    if (last && s.t - last.t < 1.2) { if (s.v > last.v) Object.assign(last, s); }
    else peaks.push({ ...s });
  }
  if (!peaks.length || my !== session) return;

  // Zeitfenster zusammenführen
  const windows = [];
  for (const pk of peaks) {
    const a = Math.max(0, pk.t - WIN_BEFORE), b = Math.min(totalReal, pk.t + WIN_AFTER);
    const last = windows.at(-1);
    if (last && a <= last.b) last.b = b; else windows.push({ a, b });
  }
  // Schläger-/Ballerkennung: nur im Fenster um den Treffpunkt – und automatisch aus, wenn in den
  // ersten Schlägen kein Schläger gefunden wird (z. B. Schattenschläge ohne Schläger)
  let objectsActive = useObjects;
  const AUTO_OFF_FRAMES = 40;
  const objFor = (tr) => objectsActive && peaks.some((pk) => tr >= pk.t - preset.objPre && tr <= pk.t + preset.objPost);

  // Feinanalyse: höchstens so viele Bilder, wie das Video hergibt (Annahme: Datei mit 30 Bildern/s)
  const fineStep = Math.max(1 / preset.fineFps, 1 / (30 * slow));
  // Volle Bildrate nur in der letzten Sekunde vor dem Treffpunkt + Ausschwung; davor (Ausholen) reichen 15 Bilder/s
  const stepFor = (tr) => (peaks.some((pk) => tr >= pk.t - 1.0 && tr <= pk.t + WIN_AFTER) ? fineStep : Math.max(fineStep, 1 / 15));
  let todo = 0, objTodo = 0;
  for (const w of windows) for (let tr = w.a; tr <= w.b; tr += stepFor(tr)) { todo++; if (objFor(tr)) objTodo++; }
  let done = 0;
  startPoseClock(0); // Feinanalyse springt im Video zurück → neue Zeitbasis
  const tFine = performance.now();
  for (const w of windows) {
    for (let tr = w.a; tr <= w.b && my === session; tr += stepFor(tr), done++) {
      await seekTo(tr * slow);
      if (my !== session) return;
      processFrame(tr * 1000, { objects: objFor(tr) });
      const vo = videoInfo?.objects;
      if (objectsActive && vo && vo.framesRun >= AUTO_OFF_FRAMES && vo.racketFrames === 0) {
        objectsActive = false;
        vo.autoDisabled = true;
      }
      const el = (performance.now() - tFine) / 1000;
      const est = done > 10 ? (el / done) * (todo - done) : ((todo - done) * msPerPose + objTodo * msPerPose * 3) / 1000;
      setVideoStatus(`${peaks.length} Schläge gefunden · Analyse ${Math.round((done / todo) * 100)} % · noch ca. ${fmtSec(est)}`);
      if (done % 4 === 0) await yieldUI();
    }
  }
}

/** Springt im Video an Zeitpunkt t (Sekunden) und wartet, bis das Bild da ist. */
function seekTo(t) {
  return new Promise((res) => {
    const done = () => { clearTimeout(timer); video.removeEventListener("seeked", done); res(); };
    const timer = setTimeout(done, 1500);
    video.addEventListener("seeked", done);
    video.currentTime = t;
  });
}

async function startVideo(file) {
  const my = ++session;
  mode = "video";
  show("screen-analyze");
  $("stage").classList.remove("mirror");
  try {
    await prepare(my);
    if (my !== session) return;
    // Zeitlupe: Zeit im Video / Faktor = echte Zeit (sonst wirkt jeder Schlag 4–8× zu langsam)
    const slow = activeEx.tennis ? Number($("opt-slowmo").value) || 1 : 1;
    const useObjects = activeEx.tennis && $("opt-objects").checked;
    videoInfo = { slow, speed: $("opt-speed").value, objects: { enabled: useObjects, loaded: false, error: null, framesRun: 0, racketFrames: 0, ballFrames: 0 } };
    if (useObjects) {
      $("loading-text").textContent = "Lade Schläger- und Ballerkennung …";
      try { await initObjects(); videoInfo.objects.loaded = true; }
      catch (e) { console.warn("Objekterkennung nicht verfügbar", e); videoInfo.objects.error = String(e?.message ?? e); }
      if (my !== session) return;
    }
    video.srcObject = null;
    video.src = URL.createObjectURL(file);
    video.muted = true;
    await new Promise((res, rej) => { video.onloadedmetadata = res; video.onerror = () => rej(new Error("Dieses Dateiformat kann der Browser nicht lesen. Bitte ein normales Handy-Video (MP4 oder MOV) wählen.")); });
    if (my !== session) return;
    sizeCanvas();
    $("loading").hidden = true;
    running = true;
    voice.enabled = false; // beim Upload keine Sprachausgabe pro Wdh.
    video.pause();

    // Bild für Bild statt Abspielen: jedes Bild wird analysiert, auch wenn das Handy langsam rechnet
    const total = video.duration;
    if (!Number.isFinite(total) || total <= 0) throw new Error("Videolänge unbekannt – bitte als MP4 aufnehmen");
    const preset = VIDEO_PRESETS[$("opt-speed").value] ?? VIDEO_PRESETS.balanced;
    startPoseClock(0);
    if (activeEx.tennis) await analyzeTennisVideo(total, slow, useObjects, preset);
    else await analyzeVideoLinear(total, preset);
    if (my !== session || !running) return;
    analyzer.finalize?.(); // Wiederholung, die das Videoende abschneidet
    videoInfo.unfinished = !!analyzer.unfinishedRep;
    if (!activeEx.tennis) await backfillSnapshots(my); // Zeiten = Videozeit (bei Tennis-Zeitlupe nicht)
    if (my === session && running) finish();
  } catch (e) {
    if (my !== session) return; // abgebrochen, kein echter Fehler
    console.error(e);
    running = false;
    showStartError(e?.name === "ModelLoadError" ? e.message : `Das Video konnte nicht analysiert werden. ${e.message}`,
      e?.name === "ModelLoadError" ? () => startVideo(file) : null);
  }
}

// ---------- Gemeinsame Frame-Verarbeitung ----------
function processFrame(t, { objects = false, progress = null } = {}) {
  const aspect = video.videoWidth / video.videoHeight;
  const lm = detect(video, t);
  try { ring.push(t, video, lm, $("stage").classList.contains("mirror")); } catch (e) { /* Standbild ist optional */ }
  const objs = objects ? detectObjects(video) : null;
  if (objects && videoInfo) {
    videoInfo.objects.framesRun++;
    if (objs?.racket) videoInfo.objects.racketFrames++;
    if (objs?.ball) videoInfo.objects.ballFrames++;
  }
  const res = analyzer.update(lm, t, aspect, objs);
  const now = performance.now();
  const hl = now < highlight.until ? highlight : { joints: [], good: false };
  drawPose(ctx, lm, { highlight: hl.joints, good: hl.good });
  drawObjects(ctx, objs, aspect);


  $("hud-view").textContent = `Ansicht: ${VIEW_TEXT[analyzer.view]}`;
  $("stage").classList.toggle("pre", !analyzer.base); // Zähler etc. erst nach Kalibrierung
  $("stage").classList.toggle("waiting", res.status === "waiting");
  $("gesture-fill").style.width = `${Math.round((res.gesture ?? 0) * 100)}%`;
  if (mode !== "video" && (res.status !== lastStatus || res.message !== $("hud-status").textContent)) {
    $("hud-status").textContent = res.message;
    $("hud-status").dataset.state = res.status;
    lastStatus = res.status;
  }
  const d = res.depth ?? 0, max = activeEx.meter.max;
  $("depth-fill").style.height = `${Math.max(0, Math.min(max, d)) / max * 100}%`;
}

function onEvent(type, info) {
  if (type === "start") {
    voice.say(activeEx.voice.afterStart, { force: true });
    if (navigator.vibrate) navigator.vibrate(80);
  } else if (type === "calibrated") {
    voice.say(analyzer.stopGesture ? activeEx.voice.ready : "Los geht's!", { force: true });
  } else if (type === "recalibrate") {
    voice.say(`${info}. Kurz ruhig stehen.`, { force: true });
  } else if (type === "discarded") {
    console.info("Bewegung nicht gewertet:", info);
    if (activeEx.tennis) {
      const fb = $("hud-feedback");
      fb.className = "feedback info show";
      fb.innerHTML = `<b>${info}</b><small>wird beim ${activeEx.name.split("· ")[1]}-Training nicht gewertet</small>`;
    }
  }
}

/** Standbild im Schlüsselmoment (tiefster Punkt / Treffpunkt), fehlerhafte Gelenke rot markiert. */
function snapshotFor(rep, ex = activeEx) {
  try {
    const joints = rep.issues.flatMap((i) => ex.joints[i.key] ?? []);
    return ring.snapshotAt(rep.keyT ?? rep.end, joints, !rep.issues.length) ?? undefined;
  } catch (e) { console.warn("Standbild fehlgeschlagen", e); return undefined; }
}

/**
 * Video: Wiederholungen, die erst nachträglich gewertet wurden (vor der Kalibrierung), haben kein
 * Standbild im Puffer. Dafür an den Schlüsselmoment zurückspringen und das Bild dort aufnehmen.
 */
async function backfillSnapshots(my) {
  const missing = analyzer.reps.filter((r) => !r.snapshot && Number.isFinite(r.keyT ?? r.end));
  for (const [i, r] of missing.entries()) {
    setVideoStatus(`Standbilder ${i + 1} von ${missing.length} …`);
    const t = r.keyT ?? r.end;
    await seekTo(t / 1000);
    if (my !== session) return;
    const lm = detect(video);
    ring.push(t, video, lm, false);
    r.snapshot = snapshotFor(r);
  }
}

function onRep(rep) {
  const ex = activeEx;
  rep.snapshot = snapshotFor(rep, ex);
  $("hud-reps").textContent = rep.index;
  const fb = $("hud-feedback");
  if (rep.issues.length) {
    fb.className = "feedback bad show";
    fb.innerHTML = `<b>${ex.issues[rep.issues[0].key].cue}</b>` +
      (rep.issues.length > 1 ? `<small>+ ${rep.issues.slice(1).map((i) => ex.issues[i.key].title).join(", ")}</small>` : "");
    highlight = { joints: rep.issues.flatMap((i) => ex.joints[i.key] ?? []), until: performance.now() + 1800, good: false };
  } else {
    fb.className = "feedback good show";
    fb.innerHTML = `<b>${ex.tennis ? "Guter Schlag" : "Saubere Wiederholung"}</b>`;
    highlight = { joints: [], until: performance.now() + 1200, good: true };
  }
  if (navigator.vibrate) navigator.vibrate(rep.issues.length ? [60, 60, 60] : 40);
  voice.say(repCue(rep, ex.issues, ex.praise), { force: true });
}

// ---------- Abschluss ----------
function stopMedia() {
  session++;
  running = false;
  $("btn-flip").hidden = true;
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  if (video.src) { video.pause(); URL.revokeObjectURL(video.src); video.removeAttribute("src"); video.load(); }
  try { wakeLock?.release(); } catch {}
  wakeLock = null;
}

function finish() {
  if (!analyzer || !running) { stopMedia(); show("screen-home"); return; }
  const ex = activeEx;
  const reps = analyzer.reps;
  const trace = analyzer.trace;
  const view = analyzer.view;
  stopMedia();
  const sum = summarize(reps, ex.issues, ex.unit);
  const thresholds = ex.id === "squat" ? THRESHOLDS : ex.id === "pushup" ? PUSHUP_T : TENNIS_T;
  lastExport = {
    app: "FormCoach", version: 3, exercise: ex.id, hand: ex.tennis ? sel.hand : undefined,
    date: new Date().toISOString(), mode, view,
    baseline: analyzer.base, setup: analyzer.setupLog, thresholds, discarded: analyzer.discarded, discardedReasons: analyzer.discardLog, discardedSwings: analyzer.discardedSwings,
    video: mode === "video" ? videoInfo : undefined,
    reps: reps.map(({ snapshot, ...r }) => r),
    trace: trace.map((p) => ({ t: Math.round(p.t), d: Math.round(p.d * 1000) / 1000 })),
  };
  renderResult(reps, sum, trace, view, ex);
  $("btn-export").hidden = false;
  $("res-saved").hidden = true;
  if (reps.length) {
    const row = buildWorkout(reps, sum, trace, view, ex);
    // Standbilder nur lokal speichern (nie hochladen). Titelbild: die Wiederholung mit dem deutlichsten Fehler,
    // bei fehlerfreien Sätzen die mittlere.
    const withSnap = reps.filter((r) => r.snapshot);
    if (withSnap.length) {
      const worst = [...withSnap].sort((a, b) => a.score - b.score)[0];
      const cover = worst.issues.length ? worst.snapshot : withSnap[Math.floor(withSnap.length / 2)].snapshot;
      saveSnaps(row.client_id, { cover, reps: Object.fromEntries(withSnap.map((r) => [r.index, r.snapshot])) });
    }
    saveWorkout(row);
  }
  if ($("opt-voice").checked && reps.length) {
    voice.enabled = true;
    voice.say(`${reps.length} ${reps.length === 1 ? ex.unit.one : ex.unit.many}. Durchschnitt ${sum.avgScore} Punkte. ${sum.ranked[0] ? "Fokus: " + sum.ranked[0].title : "Sehr sauber!"}`, { force: true });
  }
  show("screen-result");
}

/** Neutrale Namen für die Punktabzüge (auch kleine Abzüge unterhalb einer Fehlermeldung). */
const POINT_LABEL = {
  shallow: "Tiefe", forward_lean: "Oberkörper", hips_first: "Hüfte beim Hochkommen", heels_up: "Fersen",
  knees_in: "Kniestellung", asymmetric: "Symmetrie", too_fast: "Tempo",
  hip_sag: "Hüfte (durchhängen)", hip_pike: "Hüfte (zu hoch)", no_lockout: "Arme oben", head_drop: "Kopf",
};
const scoreClass = (s) => (s >= 85 ? "good" : s >= 60 ? "mid" : "bad");

/** Angaben fürs Teilen-Bild der gerade angezeigten Auswertung. */
function shareCardData() {
  if (!lastShare) return null;
  const { ex, reps, sum, view, date } = lastShare;
  // Foto: die beste Wiederholung, von der es ein Standbild gibt
  const best = reps.filter((r) => r.snapshot).sort((a, b) => b.score - a.score)[0];
  const viewText = ex.tennis ? "" : VIEW_TEXT[view];
  return {
    exercise: ex.name,
    sub: `${reps.length} ${reps.length === 1 ? ex.unit.one : ex.unit.many}${viewText && viewText !== "–" ? ` · ${viewText}` : ""}`,
    score: sum.avgScore,
    scoreClass: scoreClass(sum.avgScore),
    headline: sum.ranked.length ? `Noch zu verbessern: ${sum.ranked[0].title}` : "Saubere Technik – kein Fehler erkannt",
    photo: best?.snapshot ?? null,
    photoCaption: best ? `${ex.tennis ? "Schlag" : "Wdh."} ${best.index} · ${best.score} Punkte` : "",
    date,
  };
}

function renderResult(reps, sum, trace, view, ex = activeEx) {
  activeEx = ex;
  lastShare = reps.length ? { ex, reps, sum, view, date: new Date() } : null;
  $("btn-share").hidden = !reps.length;
  $("res-score").textContent = reps.length ? sum.avgScore : "–";
  $("score-ring").style.setProperty("--p", reps.length ? sum.avgScore : 0);
  $("score-ring").className = `score-ring ${reps.length ? scoreClass(sum.avgScore) : ""}`;
  const viewText = ex.tennis || !reps.length ? "" : ` · ${VIEW_TEXT[view] ?? ""}`;
  $("res-title").textContent = `${ex.name} · ${reps.length} ${reps.length === 1 ? ex.unit.one : ex.unit.many}${viewText}`;
  $("res-headline").textContent = sum.headline;

  const tips = $("res-tips");
  tips.innerHTML = "";
  if (!reps.length) {
    // Nichts erkannt → kein Lob, sondern Hilfe, woran es gelegen haben kann
    const checks = ex.tennis
      ? ["Ganzer Körper inkl. Schlagarm im Bild – auch beim Ausholen und Durchschwingen", "Richtigen Schlag gewählt (Aufschlag, Vorhand oder Rückhand) und die richtige Schlaghand", "Gutes Licht, Kamera ruhig aufgestellt, Abstand ca. 3–5 m"]
      : ex.id === "pushup"
      ? ["Von der Seite: Schultern, Arme, Hüfte und Knie im Bild. Von vorn: beide Arme und beide Hände im Bild", "Am Anfang kurz mit gestreckten Armen in der Startposition bleiben", "Gutes Licht, Kamera ruhig aufgestellt, Abstand ca. 1,5–2,5 m"]
      : ["Körper mindestens von den Schultern bis zu den Knien im Bild, am besten ganz", "Volle Wiederholungen gemacht (ganz runter und wieder ganz hoch)", "Gutes Licht, Kamera ruhig aufgestellt, Abstand ca. 2–3 m"];
    tips.innerHTML = `<div class="tip"><div class="tip-head"><b>Woran es liegen kann</b></div>
      <div class="tip-sec how"><span class="tip-label">Prüfe beim nächsten Mal</span><ol>${checks.map((c) => `<li>${c}</li>`).join("")}</ol></div></div>`;
  } else if (!sum.ranked.length) tips.innerHTML = `<p class="ok">Keine Fehler erkannt – stark!</p>`;
  sum.ranked.forEach((r, i) => {
    // Beispiel-Wiederholung für "Gesehen": die deutlichste mit diesem Fehler
    const ex1 = reps.find((x) => x.issues.some((k) => k.key === r.key && k.severity === "major")) ?? reps.find((x) => x.issues.some((k) => k.key === r.key));
    let seen = r.detail;
    try { if (r.seen && ex1) seen = r.seen(ex1.metrics); } catch (e) { console.warn(e); }
    const fix = Array.isArray(r.fix) ? `<ol>${r.fix.map((f) => `<li>${f}</li>`).join("")}</ol>` : `<p>${r.tip}</p>`;
    const el = document.createElement("div");
    el.className = "tip";
    el.innerHTML = `<div class="tip-head"><span class="badge">${i + 1}</span><b>${r.title}</b><span class="count">${r.reps} von ${reps.length}</span></div>
      <div class="tip-sec seen"><span class="tip-label">Das haben wir gesehen</span>${ex1?.snapshot ? `<img class="tip-snap" src="${ex1.snapshot}" alt="Standbild ${activeEx.tennis ? "Schlag" : "Wdh."} ${ex1.index}" />` : ""}<p>${seen}${ex1 ? ` <small>(${activeEx.tennis ? "Schlag" : "Wdh."} ${ex1.index})</small>` : ""}</p></div>
      ${r.why ? `<div class="tip-sec why"><span class="tip-label">Warum das wichtig ist</span><p>${r.why}</p></div>` : ""}
      <div class="tip-sec how"><span class="tip-label">So korrigierst du es</span>${fix}</div>
      ${r.drill ? `<div class="tip-sec drill"><span class="tip-label">Übung</span><p>${r.drill}</p></div>` : ""}`;
    tips.appendChild(el);
  });
  if (sum.polish?.length) {
    const avg = (v) => v.toFixed(1).replace(".", ",").replace(",0", "");
    tips.insertAdjacentHTML("beforeend", `<div class="tip"><div class="tip-head"><b>Feinschliff bis 100 Punkte</b></div>${sum.polish.map((p) =>
      `<div class="tip-sec"><span class="tip-label">${POINT_LABEL[p.key] ?? ex.issues[p.key].title} · im Schnitt −${avg(p.minus)}</span><p>${p.text}</p></div>`).join("")}</div>`);
  }
  const note = ex.viewNote(view, reps);
  if (note) tips.insertAdjacentHTML("beforeend", `<p class="hint">${note}</p>`);
  if (mode === "video" && videoInfo?.unfinished) {
    tips.insertAdjacentHTML("beforeend", `<p class="hint">Die letzte Bewegung wurde nicht gezählt: Das Video endet, bevor du wieder hochgekommen bist. Lass die Aufnahme nach der letzten ${ex.unit.dat ?? ex.unit.one} noch kurz weiterlaufen.</p>`);
  }
  const vo = videoInfo?.objects;
  if (ex.tennis && mode === "video" && vo?.enabled && lastExport) {
    let msg = "";
    if (!vo.loaded) msg = `Die Schläger- und Ballerkennung konnte nicht geladen werden${vo.error ? ` (${vo.error})` : ""}. Der Treffpunkt wurde über die Handbewegung geschätzt.`;
    else if (vo.autoDisabled) msg = "Kein Schläger erkannt (z. B. Schattenschläge) – die Schläger- und Ballerkennung wurde automatisch abgeschaltet, um Zeit zu sparen. Der Treffpunkt wurde über die Handbewegung geschätzt.";
    else if (vo.framesRun && !vo.racketFrames) msg = "Der Schläger wurde in keinem Bild erkannt. Tipps: Schläger gut sichtbar halten, nicht gegen einen unruhigen Hintergrund filmen, Abstand max. 4–5 m. Der Treffpunkt wurde über die Handbewegung geschätzt.";
    else if (vo.framesRun) msg = `Schläger in ${Math.round((vo.racketFrames / vo.framesRun) * 100)} % der untersuchten Bilder erkannt, Ball in ${Math.round((vo.ballFrames / vo.framesRun) * 100)} %.`;
    if (msg) tips.insertAdjacentHTML("beforeend", `<p class="hint">${msg}</p>`);
  }

  const list = $("res-reps");
  list.innerHTML = "";
  list.closest(".panel").hidden = !reps.length;
  const label = ex.tennis ? "Schlag" : "Wdh.";
  reps.forEach((r) => {
    const el = document.createElement("details");
    el.className = "rep";
    const cls = scoreClass(r.score);
    const issueText = r.issues.length ? r.issues.map((i) => `${ex.issues[i.key]?.title ?? i.key}${i.severity === "major" ? " (deutlich)" : ""}`).join(", ") : "Keine Fehler";
    const ml = r.ml && $("opt-ml").checked ? `<li>KI-Einschätzung: <b>${ML_LABEL_TEXT[r.ml.label]}</b> (${Math.round(r.ml.confidence * 100)} %)</li>` : "";
    const lines = ex.metricLines(r, view).filter(Boolean).map((l) => `<li>${l}</li>`).join("");
    // Wofür wie viele Punkte abgezogen wurden (stufenlose Punktzahl)
    const pts = Array.isArray(r.points) && r.points.length
      ? `<li class="pts">Punktabzug: ${r.points.map((p) => `${POINT_LABEL[p.key] ?? ex.issues[p.key]?.title ?? p.key} −${p.minus}`).join(", ")}</li>` : "";
    el.innerHTML = `<summary>${r.snapshot ? `<img class="rep-thumb" src="${r.snapshot}" alt="" />` : ""}<span class="rep-score ${cls}">${r.score}</span><span>${label} ${r.index}</span><small>${issueText}</small></summary>
      ${r.snapshot ? `<img class="rep-snap" src="${r.snapshot}" alt="Standbild ${label} ${r.index}" />` : ""}
      <ul class="metrics">${pts}${r.partialStart ? "<li>Absenken nicht im Bild erkannt – Tempo nicht bewertet</li>" : ""}${lines}${ml}</ul>`;
    list.appendChild(el);
  });
  $("lg-line-label").textContent = ex.chart.line;
  $("lg-ref-label").textContent = ex.chart.refLabel;
  $("chart-panel").hidden = trace.length < 2;
  drawChart(trace, reps, ex.chart);
}

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (lastChart && isActive("screen-result")) drawChart(...lastChart);
    if (!$("home-progress").hidden && isActive("screen-home")) drawScoreChart($("home-chart"), homeItems.filter((i) => typeof i.avg_score === "number").slice(0, 30).reverse());
  }, 150);
});

function drawChart(trace, reps, cfg = activeEx.chart) {
  lastChart = [trace, reps, cfg];
  const c = $("res-chart");
  const w = (c.width = c.clientWidth * devicePixelRatio || 600);
  const h = (c.height = 160 * devicePixelRatio);
  const g = c.getContext("2d");
  g.clearRect(0, 0, w, h);
  if (trace.length < 2) return;
  const t0 = trace[0].t, t1 = trace[trace.length - 1].t;
  const maxD = cfg.max;
  const X = (t) => ((t - t0) / (t1 - t0 || 1)) * w;
  const Y = (d) => h - 8 * devicePixelRatio - (Math.max(-0.1, Math.min(maxD, d)) / maxD) * (h - 16 * devicePixelRatio);
  // Wiederholungs-/Schlag-Bereiche einfärben
  reps.forEach((r) => {
    g.fillStyle = r.issues.length ? "rgba(240,82,82,0.2)" : "rgba(59,130,246,0.18)";
    const x0 = X(r.start), x1 = X(r.end), rad = 6 * devicePixelRatio;
    g.beginPath();
    if (g.roundRect) g.roundRect(x0, 0, x1 - x0, h, rad); else g.rect(x0, 0, x1 - x0, h);
    g.fill();
  });
  g.setLineDash([6 * devicePixelRatio, 6 * devicePixelRatio]); g.strokeStyle = "rgba(148,163,184,0.6)"; g.lineWidth = devicePixelRatio;
  g.beginPath(); g.moveTo(0, Y(cfg.ref)); g.lineTo(w, Y(cfg.ref)); g.stroke(); g.setLineDash([]);
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, "#3b82f6"); grad.addColorStop(1, "#3b82f6");
  g.strokeStyle = grad; g.lineWidth = 2.5 * devicePixelRatio; g.lineJoin = "round";
  g.beginPath();
  trace.forEach((p, i) => (i ? g.lineTo(X(p.t), Y(p.d)) : g.moveTo(X(p.t), Y(p.d))));
  g.stroke();
}

// ---------- Speichern & Verlauf ----------
const r2 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : v ?? null);
const roundObj = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, r2(v)]));

/** Kompakte Darstellung eines Satzes für Verlauf / Datenbank (ohne Rohdaten pro Frame). */
function buildWorkout(reps, sum, trace, view, ex = activeEx) {
  const step = Math.max(1, Math.ceil(trace.length / 300));
  return {
    client_id: uuid(),
    performed_at: new Date().toISOString(),
    exercise: ex.id,
    mode, view,
    rep_count: reps.length,
    avg_score: sum.avgScore,
    top_issue: sum.ranked[0]?.key ?? null,
    reps: reps.map((r) => ({
      index: r.index, score: r.score, view: r.view, points: r.points, partialStart: r.partialStart || undefined,
      ml: r.ml ? { label: r.ml.label, confidence: Math.round(r.ml.confidence * 1000) / 1000, rules: r.ml.rules, agree: r.ml.agree, alsoInRules: r.ml.alsoInRules } : undefined,
      train: r.train ?? undefined,
      start: Math.round(r.start), end: Math.round(r.end),
      issues: r.issues.map(({ key, severity }) => ({ key, severity })),
      metrics: roundObj(r.metrics), depthParts: r.depthParts,
    })),
    trace: trace.filter((_, i) => i % step === 0).map((p) => ({ t: Math.round(p.t), d: Math.round(p.d * 1000) / 1000 })),
  };
}

async function saveWorkout(row) {
  let status;
  try { status = await cloud.saveWorkout(row); } catch (e) { console.error(e); status = "queued"; }
  showSaveStatus(status);
  const before = computeStreak(homeItems);
  await renderHistory();
  const after = computeStreak(homeItems);
  // erster Satz des Tages → Streak wächst
  if (!before.today && after.today) {
    toast(after.current > 1 ? `Streak: ${after.current} Tage am Stück. Weiter so.` : "Streak gestartet. Komm morgen wieder.");
  }
}

function showSaveStatus(status) {
  const el = $("res-saved");
  el.className = "save-status";
  if (status === "saved") {
    el.classList.add("ok");
    el.innerHTML = `<svg><use href="#i-cloud" /></svg>In deinem Konto gespeichert`;
  } else if (status === "queued") {
    el.innerHTML = `<svg><use href="#i-cloud" /></svg>Wird hochgeladen, sobald du online bist`;
  } else if (cloud.enabled) {
    el.innerHTML = `Nur auf diesem Gerät gespeichert · <button id="res-login">Anmelden</button>, um deine Sätze zu sichern`;
    $("res-login").addEventListener("click", openAccount);
  } else {
    el.hidden = true;
    return;
  }
  el.hidden = false;
}

const fmtDate = (iso) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString("de-DE")} ${d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
};

// ---------- Startseite (Profil) ----------
let homeItems = [];
const bg = (el, url) => { if (url) el.style.backgroundImage = `url("${url}")`; };
/** Neuestes eigenes Standbild je Übung (für Highlights / Level-Karten) */
const ownCovers = {};

const WEEKDAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
function renderStreak(items) {
  const s = computeStreak(items);
  const box = $("streak");
  box.classList.toggle("on", s.today);
  box.classList.toggle("risk", s.atRisk);
  $("st-count").textContent = s.current;
  $("st-label").textContent = s.current === 1 ? "Tag in Folge" : "Tage in Folge";
  $("st-best").textContent = s.best > 1 ? `Rekord ${s.best} Tage` : "";
  $("st-hint").textContent = !items.length ? "Jeden Tag ein Satz, so wächst dein Streak."
    : s.today ? "Heute erledigt. Morgen geht's weiter."
    : s.atRisk ? "Heute fehlt noch ein Satz, sonst ist dein Streak morgen weg."
    : "Ein Satz heute startet einen neuen Streak.";
  const now = new Date();
  $("st-week").innerHTML = s.week.map((done, i) => {
    const d = new Date(now); d.setDate(now.getDate() + i - 6);
    return `<div class="${done ? "x" : ""} ${i === 6 ? "t" : ""}">${WEEKDAYS[d.getDay()]}</div>`;
  }).join("");
}

/** "heute", "gestern", "vorgestern" oder "am 24.11." */
function relDay(iso) {
  const d = new Date(iso), t = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(t) - day(d)) / 86400000);
  return diff === 0 ? "heute" : diff === 1 ? "gestern" : diff === 2 ? "vorgestern" : `am ${d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })}`;
}

async function renderHistory() {
  let res;
  try { res = await cloud.listWorkouts(); } catch (e) { console.warn(e); return; }
  const { source } = res;
  const items = res.items.filter((i) => isEnabledEx(i.exercise)); // ausgeblendete Übungen (Tennis) nicht anzeigen
  homeItems = items;
  const badge = $("history-source");
  badge.className = `sync-badge ${source === "cloud" ? "cloud" : ""}`;
  badge.textContent = source === "cloud" ? " · synchronisiert" : source === "cache" ? " · offline" : cloud.enabled && items.length ? " · nur auf diesem Gerät" : "";

  // Profilkopf
  const scored = items.filter((i) => typeof i.avg_score === "number");
  $("ps-sets").textContent = items.length;
  $("ps-reps").textContent = items.reduce((s, i) => s + (i.rep_count || 0), 0);
  const last10 = scored.slice(0, 10);
  $("ps-score").textContent = last10.length ? Math.round(last10.reduce((s, i) => s + i.avg_score, 0) / last10.length) : "–";
  $("ps-line").hidden = !items.length;
  renderStreak(items);

  // Raster
  const grid = $("home-grid");
  grid.innerHTML = "";
  $("home-empty").hidden = items.length > 0;
  for (const k of Object.keys(ownCovers)) delete ownCovers[k];
  items.slice(0, 60).forEach((it) => {
    const ex = exerciseOf(it.exercise);
    const hasDetail = Array.isArray(it.reps) && it.reps.length > 0;
    const t = document.createElement("button");
    t.className = "tile stock";
    bg(t, photoUrl(ex.id, 300));
    const d = new Date(it.performed_at);
    const when = d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
    t.innerHTML = `${it.pending ? '<span class="pending" title="Noch nicht hochgeladen"></span>' : ""}<span class="score ${scoreClass(it.avg_score ?? 0)}">${it.avg_score ?? "–"}</span>
      <span class="lbl"><b>${ex.name.replace("Tennis · ", "")}</b>${when} · ${it.rep_count} ${ex.unit.short}</span>`;
    if (hasDetail) t.addEventListener("click", () => openWorkout(it));
    grid.appendChild(t);
    // eigenes Standbild nachladen
    loadSnaps(it.client_id).then((sn) => {
      if (!sn?.cover) return;
      t.classList.remove("stock");
      bg(t, sn.cover);
      const g = groupOf(ex.id);
      if (!ownCovers[g]) { ownCovers[g] = sn.cover; renderHomeCards(); }
    });
  });
  renderHomeCards();
  if (!$("home-progress").hidden) drawScoreChart($("home-chart"), scored.slice(0, 30).reverse());
}

/** Übungen in Anzeige-Reihenfolge: Fokus zuerst, dann zuletzt genutzt, dann ungenutzte. */
function orderedGroups() {
  const lastIdx = (g) => { const i = homeItems.findIndex((it) => g.ex.includes(it.exercise)); return i < 0 ? Infinity : i; };
  return [...HOME_EXERCISES].sort((a, b) =>
    (b.id === focusId) - (a.id === focusId) || lastIdx(a) - lastIdx(b) || HOME_EXERCISES.indexOf(a) - HOME_EXERCISES.indexOf(b));
}

/** Übungsliste (kleines Foto = eigenes Standbild, sonst Übungsfoto) */
function renderHomeCards() {
  const lv = $("level-row");
  lv.innerHTML = "";
  const order = orderedGroups();
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((s, i) => s + i.avg_score, 0) / arr.length) : null);
  for (const h of order) {
    const sets = homeItems.filter((i) => h.ex.includes(i.exercise) && typeof i.avg_score === "number");
    const now = avg(sets.slice(0, 10)), before = avg(sets.slice(10, 20));
    const last = homeItems.find((i) => h.ex.includes(i.exercise));
    const lastText = last ? `zuletzt ${relDay(last.performed_at)}, ${last.rep_count} ${exerciseOf(last.exercise).unit.short}` : "noch nicht ausprobiert";
    const sub = h.id === "tennis" && last ? `${exerciseOf(last.exercise).name.split("· ")[1]}, ${lastText}` : lastText;
    const focused = focusId === h.id;
    const c = document.createElement("button");
    c.className = `ex-row ${focused ? "focus" : ""}`;
    const trend = now != null && before != null && now !== before ? `<small class="trend ${now > before ? "up" : "down"}">${now > before ? "+" : ""}${now - before}</small>` : "";
    c.innerHTML = `<span class="thumb"></span>
      <span class="ex-txt"><b>${h.label}</b><small>${focused ? "Fokus · " : ""}${sub}</small></span>
      <span class="ex-score ${now == null ? "none" : ""}">${now ?? "·"}${trend}</span>
      <span class="pin ${focused ? "on" : ""}" role="button" aria-label="${focused ? "Fokus entfernen" : "Als Fokus anpinnen"}"><svg><use href="#i-pin" /></svg></span>`;
    bg(c.querySelector(".thumb"), ownCovers[h.id] ?? photoUrl(last?.exercise ?? h.ex[0], 200) ?? photoUrl(h.id, 200));
    c.querySelector(".pin").addEventListener("click", (e) => {
      e.stopPropagation();
      focusId = focused ? null : h.id;
      saveSettings();
      renderHomeCards();
      toast(focusId ? `${h.label} steht jetzt immer oben.` : "Fokus entfernt.");
    });
    // Tennis: mit der zuletzt genutzten Schlagart öffnen
    const pre = h.id === "tennis" && last ? { ...h.sel, stroke: last.exercise.replace("tennis_", "") } : h.sel;
    c.addEventListener("click", () => openTraining(pre, true));
    lv.appendChild(c);
  }
  // Auch die Auswahl im "+ Training"-Fenster in dieser Reihenfolge
  const chips = $("ex-chips");
  order.forEach((g) => { const b = chips.querySelector(`[data-ex="${g.id}"]`); if (b) chips.appendChild(b); });
}

function drawScoreChart(c, items) {
  const dpr = devicePixelRatio;
  const w = (c.width = (c.clientWidth || 320) * dpr), h = (c.height = 170 * dpr);
  const g = c.getContext("2d");
  g.clearRect(0, 0, w, h);
  if (items.length < 2) return;
  const pad = 10 * dpr;
  const X = (i) => pad + (i / (items.length - 1)) * (w - 2 * pad);
  const Y = (s) => h - pad - (s / 100) * (h - 2 * pad);
  g.strokeStyle = "rgba(139,139,147,0.3)"; g.lineWidth = dpr; g.setLineDash([4 * dpr, 4 * dpr]);
  [60, 85].forEach((s) => { g.beginPath(); g.moveTo(0, Y(s)); g.lineTo(w, Y(s)); g.stroke(); });
  g.setLineDash([]);
  g.strokeStyle = "#3b82f6"; g.lineWidth = 2.5 * dpr; g.lineJoin = "round";
  g.beginPath();
  items.forEach((it, i) => (i ? g.lineTo(X(i), Y(it.avg_score)) : g.moveTo(X(i), Y(it.avg_score))));
  g.stroke();
  items.forEach((it, i) => {
    g.fillStyle = it.avg_score >= 85 ? "#3fb950" : it.avg_score >= 60 ? "#d29922" : "#f05252";
    g.beginPath(); g.arc(X(i), Y(it.avg_score), 3.5 * dpr, 0, Math.PI * 2); g.fill();
  });
}

// Tabs Raster / Fortschritt
document.querySelectorAll(".ptabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".ptabs button").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", x === b); });
  const chart = b.dataset.tab === "chart";
  $("home-grid").hidden = chart;
  $("home-empty").hidden = chart || homeItems.length > 0;
  $("home-progress").hidden = !chart;
  if (chart) drawScoreChart($("home-chart"), homeItems.filter((i) => typeof i.avg_score === "number").slice(0, 30).reverse());
}));

// ---------- Sheets ----------
function openSheet(id) { $(id).hidden = false; syncHistory(); }
function closeSheets() { document.querySelectorAll(".sheet-backdrop").forEach((s) => (s.hidden = true)); syncHistory(); }
document.querySelectorAll(".sheet-backdrop").forEach((bd) => bd.addEventListener("click", (e) => { if (e.target === bd) closeSheets(); }));
document.querySelectorAll(".sheet-close").forEach((b) => b.addEventListener("click", closeSheets));
/**
 * Training-Sheet öffnen.
 * @param {object} [pre] vorausgewählte Übung
 * @param {boolean} [locked] nur diese Übung zeigen (von einer Karte aus) – keine zweite Übungsauswahl
 */
function openTraining(pre, locked = false) {
  if (pre) { Object.assign(sel, pre); renderPicker(); saveSettings(); }
  $("ex-chips").hidden = locked;
  const g = HOME_EXERCISES.find((x) => x.id === sel.exercise);
  $("train-title").textContent = locked && g ? g.label : "Training starten";
  openSheet("train-sheet");
  warmUpPose($("opt-model").value); // Modell lädt, während man die Anleitung liest
}
$("btn-train").addEventListener("click", () => {
  // "+ Training": zuletzt genutzte bzw. angepinnte Übung vorauswählen, Auswahl bleibt möglich
  const first = orderedGroups()[0];
  openTraining(homeItems.length || focusId ? first.sel : null, false);
});
$("btn-settings").addEventListener("click", () => { openSheet("settings-sheet"); renderMlStat(); });

// ---------- KI-Daten (läuft nebenbei mit, für späteres Nachtrainieren) ----------
/** Alle gespeicherten Kniebeugen-Wiederholungen mit KI-Urteil und Messwerten. */
async function collectMlRows() {
  let items = [];
  try { items = (await cloud.listWorkouts()).items; } catch {}
  const rows = [];
  for (const w of items) {
    if (w.exercise !== "squat" || !Array.isArray(w.reps)) continue;
    for (const r of w.reps) {
      if (!r.ml || !r.train) continue;
      rows.push({
        performed_at: w.performed_at, client_id: w.client_id, mode: w.mode, view: r.view ?? w.view, rep: r.index, score: r.score,
        rule_issues: (r.issues ?? []).map((i) => `${i.key}:${i.severity}`), rules: r.ml.rules,
        ml: r.ml.label, ml_confidence: r.ml.confidence, agree: r.ml.agree, ml_in_rules: r.ml.alsoInRules,
        feats: r.train.feats,
      });
    }
  }
  return rows;
}
async function renderMlStat() {
  const rows = await collectMlRows();
  const agree = rows.filter((r) => r.agree).length;
  $("ml-stat").textContent = rows.length
    ? `${rows.length} Wiederholungen gesammelt · KI und Regeln einig bei ${agree} (${Math.round((agree / rows.length) * 100)} %)`
    : "Noch keine KI-Daten. Sie werden ab jetzt bei jeder Kniebeuge gesammelt.";
  $("btn-ml-export").hidden = !rows.length;
}
$("btn-ml-export").addEventListener("click", async () => {
  const rows = await collectMlRows();
  if (!rows.length) return;
  const data = {
    app: "FormCoach", kind: "ml-training-data", date: new Date().toISOString(),
    features: ["left_knee_angle", "right_knee_angle", "left_hip_angle", "right_hip_angle", "left_ankle_angle", "right_ankle_angle", "spine_angle", "torso_lean", "left_knee_lateral", "right_knee_lateral", "symmetry_score", "hip_depth"],
    labels: classifier?.labels ?? null, count: rows.length, agree: rows.filter((r) => r.agree).length, rows,
  };
  const name = `formcoach-ki-daten-${data.date.slice(0, 10)}.json`;
  const file = new File([JSON.stringify(data, null, 1)], name, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: "FormCoach KI-Daten" }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$("btn-live").addEventListener("click", closeSheets);
$("file-input").addEventListener("change", closeSheets);

/** Gespeicherten Satz in der Ergebnisansicht öffnen. */
async function openWorkout(w) {
  videoInfo = null; // Diagnose gilt nur für die gerade analysierte Aufnahme
  const snaps = await loadSnaps(w.client_id);
  const reps = w.reps.map((r) => ({ ...r, issues: r.issues ?? [], metrics: r.metrics ?? {}, snapshot: snaps?.reps?.[r.index] }));
  const ex = exerciseOf(w.exercise);
  renderResult(reps, summarize(reps, ex.issues, ex.unit), w.trace ?? [], w.view, ex);
  if (lastShare) lastShare.date = new Date(w.performed_at);
  $("res-title").textContent = `${ex.name} · ${fmtDate(w.performed_at)} · ${w.rep_count} ${ex.unit.short}`;
  $("btn-export").hidden = true;
  $("res-saved").hidden = true;
  mode = w.mode;
  show("screen-result");
}

// ---------- Konto ----------
let authMode = "login";
const toast = (msg) => {
  document.querySelectorAll(".toast").forEach((t) => t.remove());
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3200);
};
const setMsg = (id, text, kind = "") => { const el = $(id); el.textContent = text || ""; el.className = `form-msg ${kind}`; };

function updateAccountButton() {
  $("btn-account").hidden = !cloud.enabled;
  const email = cloud.user?.email;
  $("acc-label").textContent = email ? email.split("@")[0] : "Anmelden";

}

function setAuthMode(m) {
  authMode = m;
  document.querySelectorAll("#acc-auth .seg").forEach((b) => b.classList.toggle("active", b.dataset.mode === m));
  $("acc-password2-row").hidden = m !== "register";
  $("acc-forgot").hidden = m !== "login";
  $("acc-submit").textContent = m === "login" ? "Anmelden" : "Konto erstellen";
  $("acc-password").autocomplete = m === "login" ? "current-password" : "new-password";
  setMsg("acc-msg", m === "register" ? "Mindestens 8 Zeichen. Du bekommst eine E-Mail zur Bestätigung." : "");
}

async function renderAccount() {
  const on = (id, v) => ($(id).hidden = !v);
  on("acc-disabled", !cloud.enabled);
  on("acc-recovery", cloud.enabled && cloud.recovery);
  on("acc-auth", cloud.enabled && !cloud.recovery && !cloud.loggedIn);
  on("acc-profile", cloud.enabled && !cloud.recovery && cloud.loggedIn);
  if (!cloud.loggedIn || cloud.recovery) return;

  const email = cloud.user.email;
  $("acc-name").textContent = email;
  $("acc-avatar-big").textContent = email[0].toUpperCase();
  const pending = cloud.pendingCount();
  $("acc-sync").textContent = pending ? `${pending} Satz/Sätze warten auf Upload` : navigator.onLine ? "Alles synchronisiert" : "Offline";

  const items = (await cloud.listWorkouts()).items.filter((i) => isEnabledEx(i.exercise));
  const scored = items.filter((i) => typeof i.avg_score === "number");
  $("st-sets").textContent = items.length;
  $("st-reps").textContent = items.reduce((s, i) => s + (i.rep_count || 0), 0);
  const last10 = scored.slice(0, 10);
  $("st-score").textContent = last10.length ? Math.round(last10.reduce((s, i) => s + i.avg_score, 0) / last10.length) : "–";
  drawProgress(scored.slice(0, 30).reverse());
}

function drawProgress(items) {
  const c = $("acc-chart");
  const dpr = devicePixelRatio;
  const w = (c.width = (c.clientWidth || 300) * dpr), h = (c.height = 140 * dpr);
  const g = c.getContext("2d");
  g.clearRect(0, 0, w, h);
  $("acc-chart-hint").textContent = items.length < 2 ? "Nach ein paar Sätzen siehst du hier deinen Fortschritt." : "Ø Score pro Satz – je höher, desto sauberer.";
  if (items.length < 2) return;
  const pad = 10 * dpr;
  const X = (i) => pad + (i / (items.length - 1)) * (w - 2 * pad);
  const Y = (s) => h - pad - (s / 100) * (h - 2 * pad);
  g.strokeStyle = "rgba(148,163,184,0.25)"; g.lineWidth = dpr; g.setLineDash([4 * dpr, 4 * dpr]);
  [50, 85].forEach((s) => { g.beginPath(); g.moveTo(0, Y(s)); g.lineTo(w, Y(s)); g.stroke(); });
  g.setLineDash([]);
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, "#3b82f6"); grad.addColorStop(1, "#3b82f6");
  g.strokeStyle = grad; g.lineWidth = 2.5 * dpr; g.lineJoin = "round";
  g.beginPath();
  items.forEach((it, i) => (i ? g.lineTo(X(i), Y(it.avg_score)) : g.moveTo(X(i), Y(it.avg_score))));
  g.stroke();
  items.forEach((it, i) => {
    g.fillStyle = it.avg_score >= 85 ? "#34d399" : it.avg_score >= 60 ? "#fbbf24" : "#fb7185";
    g.beginPath(); g.arc(X(i), Y(it.avg_score), 3.5 * dpr, 0, Math.PI * 2); g.fill();
  });
}

function openAccount() {
  setAuthMode(authMode);
  show("screen-account");
  renderAccount();
}

async function withBusy(btn, fn) {
  btn.disabled = true;
  try { return await fn(); } finally { btn.disabled = false; }
}

$("btn-account").addEventListener("click", openAccount);
$("acc-back").addEventListener("click", () => show("screen-home"));
document.querySelectorAll("#acc-auth .seg").forEach((b) => b.addEventListener("click", () => setAuthMode(b.dataset.mode)));

$("acc-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const email = $("acc-email").value.trim();
  const pw = $("acc-password").value;
  if (!/^\S+@\S+\.\S+$/.test(email)) return setMsg("acc-msg", "Bitte gib eine gültige E-Mail-Adresse ein.", "error");
  if (pw.length < 8) return setMsg("acc-msg", "Das Passwort muss mindestens 8 Zeichen haben.", "error");
  if (authMode === "register" && pw !== $("acc-password2").value) return setMsg("acc-msg", "Die Passwörter stimmen nicht überein.", "error");
  withBusy($("acc-submit"), async () => {
    setMsg("acc-msg", authMode === "login" ? "Melde an …" : "Erstelle Konto …");
    if (authMode === "login") {
      const { error } = await cloud.signIn(email, pw);
      if (error) return setMsg("acc-msg", error, "error");
      $("acc-password").value = "";
      toast("Angemeldet.");
      updateAccountButton();
      renderAccount();
      renderHistory();
    } else {
      const { error, needsConfirmation } = await cloud.signUp(email, pw);
      if (error) return setMsg("acc-msg", error, "error");
      $("acc-password").value = ""; $("acc-password2").value = "";
      if (needsConfirmation) {
        setMsg("acc-msg", "Fast geschafft! Wir haben dir eine E-Mail geschickt. Tippe auf den Link darin, um dein Konto zu bestätigen – danach kannst du dich hier anmelden.", "ok");
        setAuthMode("login");
        setMsg("acc-msg", "Bestätigungs-E-Mail verschickt. Nach dem Bestätigen kannst du dich hier anmelden.", "ok");
      } else {
        toast("Konto erstellt.");
        renderAccount();
      }
    }
  });
});

$("acc-forgot").addEventListener("click", () => {
  const email = $("acc-email").value.trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) return setMsg("acc-msg", "Gib oben deine E-Mail-Adresse ein, dann schicken wir dir einen Link.", "error");
  withBusy($("acc-forgot"), async () => {
    const { error } = await cloud.resetPassword(email);
    setMsg("acc-msg", error || "Falls ein Konto existiert, ist eine E-Mail zum Zurücksetzen unterwegs.", error ? "error" : "ok");
  });
});

$("acc-recovery").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const pw = $("acc-newpass").value;
  if (pw.length < 8) return setMsg("acc-recovery-msg", "Mindestens 8 Zeichen.", "error");
  withBusy(ev.submitter || $("acc-recovery").querySelector("button"), async () => {
    const { error } = await cloud.updatePassword(pw);
    if (error) return setMsg("acc-recovery-msg", error, "error");
    $("acc-newpass").value = "";
    toast("Passwort geändert.");
    renderAccount();
  });
});

$("acc-logout").addEventListener("click", async () => {
  await cloud.signOut();
  toast("Abgemeldet");
  updateAccountButton();
  renderAccount();
  renderHistory();
});

$("acc-delete").addEventListener("click", async () => {
  if (!confirm("Konto wirklich löschen?\n\nAlle gespeicherten Sätze werden endgültig gelöscht. Das kann nicht rückgängig gemacht werden.")) return;
  const { error } = await cloud.deleteAccount();
  if (error) return toast(`Löschen fehlgeschlagen: ${error}`);
  toast("Konto gelöscht");
  updateAccountButton();
  renderAccount();
  renderHistory();
});

cloud.onChange((type, info) => {
  if (type === "auth" || type === "ready") {
    updateAccountButton();
    renderHistory();
    if (cloud.recovery) openAccount();
    else if (document.getElementById("screen-account").classList.contains("active")) renderAccount();
  }
  if (type === "migrated") toast(`${info} Satz/Sätze von diesem Gerät ins Konto übernommen`);
  if (type === "synced") { renderHistory(); if ($("screen-account").classList.contains("active")) renderAccount(); }
});

// ---------- Events ----------
$("btn-live").addEventListener("click", startLive);
$("file-input").addEventListener("change", (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (f) startVideo(f);
});
$("btn-stop").addEventListener("click", finish);
// Ergebnis als Bild teilen (Story, Status, Kurzvideo). Das Bild verlässt das Handy erst über das Teilen-Menü.
$("btn-share").addEventListener("click", async () => {
  const d = shareCardData();
  if (!d) return;
  const btn = $("btn-share");
  btn.disabled = true;
  try {
    const blob = await buildShareImage(d);
    const slug = d.exercise.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    await shareImage(blob, `formcoach-${slug}-${d.score}.jpg`, `${d.exercise}: ${d.score} von 100 Punkten bei Formcoach. Schaffst du mehr? https://${SHARE_URL}/`);
  } catch (e) { console.warn("Teilen fehlgeschlagen", e); }
  finally { btn.disabled = false; }
});
$("btn-export").addEventListener("click", async () => {
  if (!lastExport) return;
  const name = `formcoach-${lastExport.date.slice(0, 19).replace(/[:T]/g, "-")}.json`;
  const file = new File([JSON.stringify(lastExport, null, 1)], name, { type: "application/json" });
  // Am Handy: Teilen-Menü (z. B. an dich selbst senden), sonst normaler Download
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: "FormCoach Messdaten" }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$("btn-again").addEventListener("click", () => (mode === "video" ? $("file-input").click() : startLive()));
$("btn-home").addEventListener("click", () => show("screen-home"));

document.body.classList.add("on-home");
syncHistory();
loadSettings();
renderPicker();
updateAccountButton();
renderHistory();
cloud.init();
// KI-Modell schon beim App-Start im Hintergrund laden und vorwärmen, damit die erste Analyse nicht so lange
// wartet (nicht im Datensparmodus; danach liegt es ohnehin im Zwischenspeicher des Handys)
if (!navigator.connection?.saveData) {
  const warm = () => warmUpPose($("opt-model").value);
  if ("requestIdleCallback" in window) requestIdleCallback(warm, { timeout: 3000 }); else setTimeout(warm, 1500);
}
// Debug-Hook für Tests ohne Kamera: index.html?debug
if (new URLSearchParams(location.search).has("debug")) {
  window.__formcoach = { renderResult, summarize, show, cloud, buildWorkout, saveWorkout, renderHistory, openAccount, exerciseOf, shareCardData, buildShareImage };
}
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((r) => {
    r.update();
    // Handy holt die App oft nur aus dem Hintergrund zurück → auch dann nach Updates schauen
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") r.update().catch(() => {}); });
  }).catch(() => {});
  // Neue Version übernommen → einmal neu laden, damit alle Dateien zusammenpassen (nicht mitten im Satz)
  if (navigator.serviceWorker.controller) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloaded) return;
      const doReload = () => { if (!reloaded) { reloaded = true; location.reload(); } };
      if (!running) doReload();
      else { const id = setInterval(() => { if (!running) { clearInterval(id); doReload(); } }, 1000); }
    });
  }
}

// Wiederholungserkennung + regelbasierte Technikbewertung für Kniebeugen.
import { computeFrame, datasetFeatures, dist } from "./features.js";
import { penalty, scoreFrom, MINOR_PTS } from "./scoring.js";

const median = (arr) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const percentile = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const PRIORITY = ["knees_in", "too_narrow", "shallow", "forward_lean", "heels_up", "hips_first", "asymmetric", "too_fast"];

// Schwellwerte an einer Stelle – leicht anpassbar.
export const THRESHOLDS = {
  minVisibility: 0.55,
  startDepth: 0.25,      // Anteil der Oberschenkellänge, ab dem eine Wdh. beginnt
  endDepth: 0.12,        // darunter gilt man wieder als stehend
  minRepDepth: 0.35,     // flachere Bewegungen werden ignoriert (Wackeln)
  shallow: { minor: -0.15, major: -0.35 },          // Tiefe relativ zur Oberschenkellänge (0 = parallel)
  parallelKneeAngle: 60,                            // Kniewinkel (Grad) bei paralleler Hocke, seitlich
  parallelHipDrop: 1.1,                            // Hüftabsenkung (in Oberschenkellängen) bei paralleler Hocke
  minVisibilityInRep: 0.3,                          // in der Hocke sind Gelenke oft verdeckt -> toleranter
  minJointVisibility: 0.2,                          // Schulter, Hüfte und Knie müssen im Stand jeweils mindestens so gut sichtbar sein
  forwardLean: { minor: 48, major: 58 },            // Grad Oberkörper vs. Senkrechte
  hipsFirst: 12,                                    // Grad zusätzliche Vorlage beim Hochkommen
  kneesIn: { minor: 0.88, major: 0.75 },            // Kniebreite/Fußbreite relativ zum Stand
  // Von vorn: Abstand der Knie bzw. Füße in der Wdh., in Hüftbreiten (Abstand der Hüftgelenke im Stand). Anders als
  // kneesIn unabhängig vom Fußabstand beim Kalibrieren, denn danach stellen sich viele noch einmal anders hin.
  narrow: { minor: 1.0, major: 0.7 },
  wideStance: 2.8,                                  // Füße weiter auseinander -> Hinweis "breite Kniebeuge" (kein Fehler)
  // Fersenhub relativ zur Schienbeinlänge. Schon im Stand schwankt der Messwert um etwa 0,05 (Live-Test vom 16.12.)
  heelsUp: { minor: 0.09, major: 0.14 },
  veryDeep: 0.3,                                    // Hüfte so weit unter dem Knie -> Hinweis "sehr tief" (kein Fehler)
  asymTilt: { minor: 0.18, major: 0.28 },           // Beckenschiefstand (Höhendifferenz / Hüftbreite)
  asymShift: 0.25,                                  // seitliche Verschiebung relativ zur Fußbreite
  tooFastSec: 0.5,
  // Idealwerte für die stufenlose Punktzahl (0 Abzug). Bis zur Fehlergrenze steigt der Abzug auf 12, bis "schwer" auf 25.
  ideal: { depth: 0.15, trunk: 35, hipsFirst: 4, hipsFirstMajor: 20, kneeRatio: 0.97, narrow: 1.25, hipTilt: 0.08, heelLift: 0.05, descentSec: 1.0, descentMajor: 0.3 },
  // Start/Stopp-Geste und Plausibilität
  gestureHoldMs: 800,     // Hand so lange über dem Kopf halten
  calibFrames: 25,        // ~1 s ruhig stehen
  videoCalibMs: 400,      // Video: so lange ruhig stehen reicht (zwischen zwei Wdh. steht man oft nur kurz)
  videoCalibMinFrames: 8,
  backlogMax: 4000,       // Video: so viele Bilder vor der Kalibrierung merken (~2 min bei 30 Bildern/s)
  cutRepRise: 0.6,
  missedStart: 0.7,
  firstFrameMs: 120,      // so nah am ersten Bild gilt eine Bewegung als "vor der Aufnahme begonnen"
  valleyRise: 0.15,
  minRepSec: 0.4,         // kürzer kann eine Kniebeuge nicht sein -> Messfehler
  // Seitlich mit Füßen im Bild ist der Kniewinkel ein zweites, vom Stand unabhängiges Signal:
  kneeGlitch: 150,        // Knie fast gestreckt, Hüfte aber deutlich tiefer -> unmöglich, Bild ignorieren
  glitchDepth: 0.35,
  kneeStart: 130,         // Knie so weit gebeugt -> Wdh. beginnt schon bei kleinerer Hüftbewegung …
  startDepthKnee: 0.15,
  kneeRep: 120,           // … und zählt, wenn das Knie mindestens so stark gebeugt war
  minRepDepthKnee: 0.2,       // nach einem Tiefpunkt so weit wieder abgesunken -> neue Wdh. beginnt (ohne ganz aufzustehen)       // erstes Bild einer Wdh. schon so tief (über dem Stand): Absenken nicht gesehen -> nicht werten        // Video endet beim Hochkommen: zählt, wenn die Hüfte schon wieder so weit oben ist (Anteil der Tiefe)
  calibStillness: 0.15,   // erlaubte Fuß-/Hüftbewegung während Kalibrierung (rel. Schienbein)
  feetMoved: 0.4,         // Füße weiter bewegt (rel. Schienbein) -> Wdh. ungültig / neu kalibrieren
  feetMovedInRep: 1.0,    // während der Wdh. darf der Fuß kurz weiter wandern (Fersen hoch, Messrauschen), danach muss er zurück sein
  kneeMoved: 0.9,         // ohne Füße im Bild: Knie weiter bewegt (rel. Oberschenkel) -> wie feetMoved
  maxPlausibleDepth: 2.0, // Hüfte tiefer als 2 Oberschenkellängen -> keine Kniebeuge
  maxPlausibleTrunk: 95,  // Schultern unter Hüfthöhe -> z. B. bücken, keine Kniebeuge
  maxRepSec: 8,
};

const VIEW_OF = (swr) => (swr > 0.45 ? "front" : swr < 0.28 ? "side" : "diagonal");

export class SquatAnalyzer {
  /**
   * @param {object} o
   * @param {boolean} o.requireStartGesture  Satz erst nach Handzeichen starten (live)
   * @param {boolean} o.stopGesture          Handzeichen im Stand beendet den Satz
   * @param {Function} o.onRep               Callback pro gültiger Wiederholung
   * @param {Function} o.onFinish            Callback, wenn per Geste beendet
   * @param {Function} o.onEvent             Callback für Ereignisse (start, calibrated, recalibrate, discarded)
   * @param {boolean} o.video                Aufgenommenes Video: Bilder vor der Kalibrierung werden nachträglich ausgewertet
   */
  constructor({ classifier = null, onRep = () => {}, onFinish = () => {}, onEvent = () => {}, requireStartGesture = false, stopGesture = false, video = false } = {}) {
    this.video = video;
    this.classifier = classifier;
    this.onRep = onRep;
    this.onFinish = onFinish;
    this.onEvent = onEvent;
    this.requireStartGesture = requireStartGesture;
    this.stopGesture = stopGesture;
    this.reset();
  }

  reset() {
    this.state = this.requireStartGesture ? "waiting" : "calibrating"; // waiting | calibrating | standing | down | finished
    this.base = null;
    this.calib = [];
    this.rep = null;
    this.reps = [];
    this.discarded = 0;
    this.discardLog = []; // {t, reason} – für den Export (Fehlersuche)
    this.trace = []; // {t, d} für das Diagramm
    this.lastStatus = "";
    this.gestureSince = null;
    this.gestureCooldownUntil = 0;
    this.swrWindow = [];
    this.feetMovedFrames = 0;
    this.backlog = [];      // Video: Bilder vor der Kalibrierung
    this.replaying = false;
    this.standLow = 0;      // tiefster Wert von d im Stand seit der letzten Wdh. ("oben" muss nicht ganz gestreckt sein)
  }

  get view() {
    return this.base?.view ?? "unbekannt";
  }

  /**
   * Verarbeitet einen Frame.
   * @returns {{status:string, message:string, frame?:object, depth?:number, gesture?:number}}
   */
  update(landmarks, tMs, aspect = 1) {
    if (this.firstT == null) this.firstT = tMs; // erstes Bild des Videos / Satzes (auch ohne erkannte Person)
    if (this.state === "finished") return this._status("finished", "Satz beendet");
    if (!landmarks) { this.gestureSince = null; return this._status("no_person", "Keine Person erkannt"); }
    const f = computeFrame(landmarks, aspect);
    const gesture = this._gesture(landmarks, f, tMs);

    if (this.state === "waiting") {
      if (gesture >= 1) {
        this.state = "calibrating";
        this.calib = [];
        this.onEvent("start");
        return this._status("calibrating", "Hand runter und ruhig hinstellen …", f);
      }
      return { ...this._status("waiting", gesture > 0 ? `Hand oben halten … ${Math.round(gesture * 100)} %` : "Hand über den Kopf heben zum Starten", f), gesture };
    }

    // Video: man legt oft sofort los, ohne erst ruhig zu stehen. Diese Bilder merken und nach der
    // Kalibrierung auswerten, sonst gehen die ersten Wiederholungen verloren. Auch schlechter sichtbare
    // Bilder merken (tiefster Punkt) – ob sie zählen, entscheidet beim Nachlauf dieselbe Regel wie sonst.
    if (this.state === "calibrating" && this.video && f.coreVis >= THRESHOLDS.minVisibilityInRep
      && this.backlog.length < THRESHOLDS.backlogMax) this.backlog.push({ f, t: tMs });

    if (!this._visible(f)) return this._status("low_vis", "Schultern, Hüfte und Knie müssen im Bild sein", f);

    if (this.state === "calibrating") {
      const res = this._calibrate(f, tMs);
      if (this.state === "standing" && this.backlog.length) this._replayBacklog();
      return res;
    }
    return this._track(f, tMs, gesture);
  }

  /**
   * Genug vom Körper sichtbar? Während einer Wiederholung toleranter: gerade der tiefste
   * Punkt hat oft geringere Sichtbarkeit und darf für die Tiefenmessung nicht fehlen.
   */
  _visible(f) {
    const minVis = this.state === "down" ? THRESHOLDS.minVisibilityInRep : THRESHOLDS.minVisibility;
    return !(f.coreVis < minVis || (this.state !== "down" && f.coreMin < THRESHOLDS.minJointVisibility));
  }

  /** Gemerkte Bilder (Video) mit der neuen Kalibrierung auswerten. */
  _replayBacklog() {
    const items = this.backlog;
    this.backlog = [];
    this.replaying = true;
    try { for (const { f, t } of items) if (this._visible(f)) this._track(f, t, 0); }
    finally { this.replaying = false; }
    // Nachlauf endet im ruhigen Stand (dort wurde kalibriert)
    if (this.state === "down") { this.state = "standing"; this.rep = null; }
    this.standLow = 0;
  }

  /**
   * Video zu Ende: eine Wiederholung, die beim Hochkommen abgeschnitten wurde, trotzdem werten.
   * (Live wird nur im Stand beendet, dort ist nichts offen.)
   */
  finalize() {
    if (this.state !== "down" || !this.rep) return;
    const done = this.rep, fr = done.frames;
    this.rep = null;
    this.state = "standing";
    if (fr.length < 5) return;
    const maxD = Math.max(...fr.map((x) => x.d));
    const last = fr[fr.length - 1];
    if (maxD - done.low < THRESHOLDS.minRepDepth) return;
    // Video endet in der Hocke (nicht wieder hochgekommen): nicht zählen, aber in der Auswertung erwähnen
    if (last.d > maxD * THRESHOLDS.cutRepRise) { this.unfinishedRep = true; return; }
    const endT = last.t;
    const reason = this._implausible(done, endT);
    if (reason) { this._discard(reason, endT); return; }
    const rep = this._evaluate(done, endT);
    rep.cutOff = true;
    this.reps.push(rep);
    this.onRep(rep);
  }

  /** Stand/Hocke verfolgen und Wiederholungen erkennen (nach der Kalibrierung). */
  _track(f, tMs, gesture) {
    const b = this.base;
    const y = this._ys(f);
    const d = (y.hipY - b.hipY) / b.thigh; // 0 = stehend, ~1 = Hüfte auf Kniehöhe
    // Kniewinkel nur seitlich mit Füßen im Bild verlässlich (sonst null)
    const knee = b.view === "side" && b.feet && Number.isFinite(y.knee) ? y.knee : null;
    // Messfehler: Hüfte viel tiefer als "oben", Knie aber fast gestreckt (z. B. wenn das Modell die Person
    // kurz verliert, weil der Kopf aus dem Bild ragt, und sie an falscher Stelle wiederfindet)
    const lowNow = Math.max(0, this.state === "down" && this.rep ? this.rep.low : this.standLow);
    if (knee != null && knee > THRESHOLDS.kneeGlitch && d > lowNow + THRESHOLDS.glitchDepth) {
      return this._status("low_vis", "Messung unsicher – ganz ins Bild, auch der Kopf", f);
    }
    const feetMove = this._feetMove(f);
    if (this.trace.length === 0 || tMs - this.trace[this.trace.length - 1].t > 50) this.trace.push({ t: tMs, d });

    if (this.state === "standing" && !this.replaying) {
      // Stopp per Handzeichen
      if (this.stopGesture && gesture >= 1) {
        this.state = "finished";
        this.onFinish();
        return this._status("finished", "Satz beendet");
      }
      // Perspektive gewechselt (z. B. nach dem Kalibrieren umgedreht) -> neu kalibrieren
      this.swrWindow.push(f.shoulderWidthRatio);
      if (this.swrWindow.length > 20) this.swrWindow.shift();
      const nowView = this.swrWindow.length >= 20 ? VIEW_OF(median(this.swrWindow)) : b.view;
      const viewChanged = nowView !== b.view && (nowView !== "diagonal" || this._clearlyOther(median(this.swrWindow), b.view));
      // Füße deutlich versetzt (umgestellt / weggegangen) -> neu kalibrieren
      this.feetMovedFrames = feetMove > THRESHOLDS.feetMoved ? this.feetMovedFrames + 1 : 0;
      if (viewChanged || this.feetMovedFrames > 10) {
        this._recalibrate(viewChanged ? "Perspektive geändert" : "Position geändert");
        return this._status("calibrating", `${viewChanged ? "Perspektive" : "Position"} geändert – kurz ruhig stehen …`, f);
      }
    }
    if (this.state === "standing") {
      // "Oben" ist der tiefste Wert seit der letzten Wiederholung, nicht unbedingt der Stand beim Kalibrieren:
      // Bei schnellen Sätzen richtet man sich zwischen den Wiederholungen oft nicht ganz auf.
      this.standLow = Math.min(this.standLow, d);
      const low = Math.max(0, this.standLow);
      const kneeBent = knee != null && knee <= THRESHOLDS.kneeStart && d > low + THRESHOLDS.startDepthKnee;
      if (d > low + THRESHOLDS.startDepth || kneeBent) {
        this.state = "down";
        this.rep = { start: tMs, frames: [], low };
      } else if (d < 0.08) {
        this._updateBaseline(f); // Baseline langsam nachführen
      }
    }

    if (this.state === "down") {
      const rep = this.rep;
      rep.frames.push({ ...this._frameMetrics(f, d, tMs), feetMove, foot: this._footPts(f), swr: f.shoulderWidthRatio });
      rep.maxD = Math.max(rep.maxD ?? -Infinity, d);
      // Tiefster Punkt nach dem Hochkommen (Kandidat für das Ende der Wiederholung)
      if (d < rep.maxD - 0.2 && (!rep.valley || d < rep.valley.d)) rep.valley = { d, t: tMs, i: rep.frames.length - 1 };
      const v = rep.valley;
      if (d < rep.low + THRESHOLDS.endDepth) {
        this.rep = null;
        this.state = "standing";
        this.standLow = d;
        this._finishRep(rep, tMs);
      } else if (v && v.d < rep.low + 0.6 * (rep.maxD - rep.low) && d > v.d + THRESHOLDS.valleyRise
        && this._deepEnough(rep.frames.slice(0, v.i + 1), Math.max(rep.low, v.d))) {
        // Nicht ganz aufgerichtet und schon wieder auf dem Weg nach unten: am Tiefpunkt dazwischen trennen
        const done = { ...rep, frames: rep.frames.slice(0, v.i + 1) };
        this.rep = { start: v.t, frames: rep.frames.slice(v.i), low: Math.max(0, v.d), maxD: Math.max(...rep.frames.slice(v.i).map((x) => x.d)) };
        this._finishRep(done, v.t);
      }
    }
    let msg = this.state === "down" ? "Runter … und hoch" : "Bereit – los geht's";
    if (this.state === "standing" && gesture > 0 && this.stopGesture) msg = `Hand oben halten zum Beenden … ${Math.round(gesture * 100)} %`;
    return { ...this._status(this.state, msg, f), depth: d, gesture };
  }

  _status(status, message, frame) {
    this.lastStatus = status;
    return { status, message, frame };
  }

  /** Hand über dem Kopf: liefert Fortschritt 0..1 (1 = lange genug gehalten). */
  _gesture(lm, f, tMs) {
    if (tMs < this.gestureCooldownUntil) return 0;
    const nose = lm[0], wl = lm[15], wr = lm[16];
    const margin = 0.25 * f.torsoLen; // deutlich über dem Kopf
    const up = [wl, wr].some((w) => (w.visibility ?? 1) > 0.5 && w.y < nose.y - margin);
    if (!up) { this.gestureSince = null; return 0; }
    if (this.gestureSince == null) this.gestureSince = tMs;
    const p = Math.min(1, (tMs - this.gestureSince) / THRESHOLDS.gestureHoldMs);
    if (p >= 1) { this.gestureSince = null; this.gestureCooldownUntil = tMs + 2000; }
    return p;
  }

  _clearlyOther(swr, baseView) {
    return baseView === "front" ? swr < 0.35 : baseView === "side" ? swr > 0.38 : swr > 0.5 || swr < 0.22;
  }

  _ankle(f) {
    const b = this.base;
    if (b?.view === "side" || b?.feetBoth === false) return b.side === "L" ? f.la : f.ra;
    return { x: (f.la.x + f.ra.x) / 2, y: (f.la.y + f.ra.y) / 2 };
  }

  _knee(f) {
    if (this.base?.view === "side") return this.base.side === "L" ? f.lk : f.rk;
    return { x: (f.lk.x + f.rk.x) / 2, y: (f.lk.y + f.rk.y) / 2 };
  }

  /** Fester Bezugspunkt: die Füße. Sind sie nicht im Bild, die Knie (bewegen sich etwas, daher größere Toleranz). */
  _anchor(f) { return this.base.feet ? this._ankle(f) : this._knee(f); }

  /** Zehenspitze(n): bleiben am Boden, auch wenn die Fersen abheben. */
  _toe(f) {
    const b = this.base;
    if (b?.view === "side" || b?.feetBoth === false) return b.side === "L" ? f.lf : f.rf;
    return { x: (f.lf.x + f.rf.x) / 2, y: (f.lf.y + f.rf.y) / 2, visibility: Math.min(f.lf.visibility, f.rf.visibility) };
  }

  /**
   * Wie weit haben sich die Füße seit dem Kalibrieren bewegt (in Schienbeinlängen)?
   * Hebt man die Fersen, wandert der Knöchel mit nach oben – die Zehen aber nicht. Darum zählt der
   * kleinere Wert aus Knöchel und Zehen: Nur wenn beide wandern, ist man wirklich umhergegangen.
   */
  _feetMove(f) {
    const a = this._anchor(f), b = this.base;
    const scale = b.feet ? 1 : THRESHOLDS.feetMoved / THRESHOLDS.kneeMoved;
    let move = Math.hypot(a.x - b.ankleX, a.y - b.ankleY);
    if (b.feet && Number.isFinite(b.toeX)) {
      const t = this._toe(f);
      if ((t.visibility ?? 1) >= 0.3 && t.y <= 1) move = Math.min(move, Math.hypot(t.x - b.toeX, t.y - b.toeY));
    }
    return (move / b.shin) * scale;
  }

  /**
   * Tief genug für eine Wiederholung? Die Hüfte ist weit genug abgesunken – oder (seitlich mit Füßen im Bild)
   * etwas weniger weit, aber das Knie war dabei deutlich gebeugt.
   */
  _deepEnough(frames, low) {
    const amp = Math.max(...frames.map((x) => x.d)) - low;
    if (amp >= THRESHOLDS.minRepDepth) return true;
    if (!(this.base.view === "side" && this.base.feet)) return false;
    const knees = frames.map((x) => x.knee).filter((v) => Number.isFinite(v));
    return knees.length > 0 && Math.min(...knees) <= THRESHOLDS.kneeRep && amp >= THRESHOLDS.minRepDepthKnee;
  }

  /** Abgeschlossene Bewegung prüfen und als Wiederholung werten (oder verwerfen). */
  _finishRep(done, endT) {
    const maxD = Math.max(...done.frames.map((x) => x.d));
    if (done.frames.length < 5 || !this._deepEnough(done.frames, done.low)) return;
    const reason = this._implausible(done, endT);
    if (reason) { this._discard(reason, endT); return; }
    const rep = this._evaluate(done, endT);
    if (done.partialStart) rep.partialStart = true;
    this.reps.push(rep);
    this.onRep(rep);
  }

  /** Bezugspunkte der Füße in diesem Bild (Knöchel bzw. Knie, dazu Zehen falls sichtbar). */
  _footPts(f) {
    const a = this._anchor(f);
    let tx = NaN, ty = NaN;
    if (this.base.feet) { const t = this._toe(f); if ((t.visibility ?? 1) >= 0.3 && t.y <= 1) { tx = t.x; ty = t.y; } }
    return { ax: a.x, ay: a.y, tx, ty };
  }

  /** Bewegung der Füße zwischen zwei Bildern in Schienbeinlängen (kleinerer Wert aus Knöchel und Zehen). */
  _moveSince(p0, p) {
    if (!p0 || !p) return 0;
    const b = this.base, scale = b.feet ? 1 : THRESHOLDS.feetMoved / THRESHOLDS.kneeMoved;
    let move = Math.hypot(p.ax - p0.ax, p.ay - p0.ay);
    if (Number.isFinite(p.tx) && Number.isFinite(p0.tx)) move = Math.min(move, Math.hypot(p.tx - p0.tx, p.ty - p0.ty));
    return (move / b.shin) * scale;
  }

  _discard(reason, t) {
    this.discarded++;
    this.discardLog.push({ t: Math.round(t), reason });
    this.onEvent("discarded", reason);
  }

  /** Kamera wurde gewechselt: laufende Wdh. verwerfen und neu kalibrieren (Satz läuft weiter). */
  cameraChanged() {
    if (this.state === "standing" || this.state === "down") this._recalibrate("Kamera gewechselt");
  }

  _recalibrate(reason) {
    this.state = "calibrating";
    this.base = null;
    this.calib = [];
    this.rep = null;
    this.swrWindow = [];
    this.feetMovedFrames = 0;
    this.backlog = [];
    this.onEvent("recalibrate", reason);
  }

  /** Bewegungen, die keine Kniebeuge sein können (hinstellen, bücken, zum Handy laufen). */
  _implausible(rep, endT) {
    const T = THRESHOLDS, fr = rep.frames;
    // Erstes Bild schon tief: Das Absenken wurde nicht gesehen. Beginnt die Bewegung mit dem allerersten Bild,
    // startete sie vor der Aufnahme -> nicht werten. Kommt sie erst nach Bildern ohne erkannte Person (z. B. Kopf
    // oben aus dem Bild), fand sie im Video statt -> werten, nur das Tempo ist dann unbekannt.
    if (fr[0].d > (rep.low ?? 0) + T.missedStart) {
      if (rep.start - (this.firstT ?? rep.start) < T.firstFrameMs) return "Video beginnt mitten in der Bewegung";
      rep.partialStart = true;
    }
    if ((endT - rep.start) / 1000 < T.minRepSec) return "zu kurz (Messfehler)";
    if (Math.max(...fr.map((x) => x.d)) > T.maxPlausibleDepth) return "zu tief für eine Kniebeuge";
    if (Math.max(...fr.map((x) => x.trunk)) > T.maxPlausibleTrunk) return "Oberkörper unter Hüfthöhe";
    // Füße während der Bewegung versetzt (gemessen ab Beginn der Wdh., nicht ab dem Kalibrieren:
    // ein kleiner Schritt vorher darf nicht dazu führen, dass alle folgenden Wdh. verworfen werden)
    // Entscheidend ist, wo die Füße am Ende stehen: Wer weggeht, steht danach woanders. Hebt man nur die Fersen
    // (Test vom 12.12., Video 3), wandert der Knöchel kurz nach oben und kommt zurück – das ist kein Versetzen.
    const k = Math.min(3, fr.length);
    const avgFoot = (xs) => {
      const m = (key) => { const v = xs.map((x) => x.foot?.[key]).filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
      return { ax: m("ax"), ay: m("ay"), tx: m("tx"), ty: m("ty") };
    };
    const startFoot = avgFoot(fr.slice(0, k)), endFoot = avgFoot(fr.slice(-k));
    if (this._moveSince(startFoot, endFoot) > T.feetMoved) return "Füße bewegt";
    // Ohne Füße im Bild dienen die Knie als Bezug; die heben keine Ferse, darum dort die strengere Grenze
    const inRep = this.base.feet ? T.feetMovedInRep : T.feetMoved;
    if (Math.max(...fr.map((x) => this._moveSince(startFoot, x.foot))) > inRep) return "Füße bewegt";
    if ((endT - rep.start) / 1000 > T.maxRepSec) return "zu lang";
    return null;
  }

  _calibrate(f, tMs = 0) {
    // Beine gestreckt? Ohne Füße im Bild ist der Kniewinkel nicht messbar, dann zählt der senkrechte Oberschenkel.
    const legsStraight = f.feetBoth ? f.kneeAngle > 150 : f.feetBest ? f.S.knee_angle > 150 : f.thighFromVertical < 20;
    const upright = f.trunkFromVertical < 25 && legsStraight;
    if (!upright) {
      this.calib = [];
      return this._status("calibrating", "Stell dich aufrecht hin – ich kalibriere …", f);
    }
    // Nur kalibrieren, wenn man wirklich still steht (nicht beim Umdrehen/Hinlaufen)
    const first = this.calib[0];
    if (first) {
      // Bezugspunkt fürs Stillstehen: beide Füße, sonst der sichtbare Fuß, sonst die Hüfte
      const pt = (x) => (first.feetBoth && f.feetBoth ? { x: (x.la.x + x.ra.x) / 2, y: (x.la.y + x.ra.y) / 2 } : first.feetBest && f.feetBest ? x.S.ankle : x.hipMid);
      const s = (first.feetBest && f.feetBest ? dist(first.S.knee, first.S.ankle) : dist(first.S.hip, first.S.knee)) || 1e-3;
      const a = pt(f), a0 = pt(first);
      const ankleMove = Math.hypot(a.x - a0.x, a.y - a0.y) / s;
      const swrMove = Math.abs(f.shoulderWidthRatio - first.shoulderWidthRatio);
      if (ankleMove > THRESHOLDS.calibStillness || swrMove > 0.15 || f.feetBest !== first.feetBest) this.calib = [];
    }
    f._t = tMs;
    this.calib.push(f);
    const N = THRESHOLDS.calibFrames;
    const quickVideo = this.video && this.calib.length >= THRESHOLDS.videoCalibMinFrames
      && tMs - this.calib[0]._t >= THRESHOLDS.videoCalibMs;
    if (this.calib.length < N && !quickVideo) {
      return this._status("calibrating", `Ruhig stehen … ${Math.round((this.calib.length / N) * 100)} %`, f);
    }
    const c = this.calib;
    const m = (fn) => median(c.map(fn));
    const view = VIEW_OF(m((x) => x.shoulderWidthRatio));
    // In Seitenansicht durchgehend die kamerazugewandte Seite verwenden
    const side = m((x) => x.leftVis) >= m((x) => x.rightVis) ? "L" : "R";
    // Füße im Bild? Seitlich/diagonal reicht der kamerazugewandte Fuß, frontal braucht es beide.
    const most = (fn) => c.filter(fn).length > c.length / 2;
    const feetBoth = most((x) => x.feetBoth);
    const feet = view === "front" ? feetBoth : most((x) => x.feetBest);
    this.base = { view, side, feet, feetBoth };
    const ys = c.map((x) => this._ys(x));
    const ank = c.map((x) => this._anchor(x));
    const toes = feet ? c.map((x) => this._toe(x)) : [];
    Object.assign(this.base, {
      hipY: median(ys.map((v) => v.hipY)),
      kneeY: median(ys.map((v) => v.kneeY)),
      thigh: Math.max(1e-3, median(ys.map((v) => v.kneeY - v.hipY))),
      // ohne Füße: Oberschenkellänge als Maßstab
      shin: Math.max(1e-3, feet ? m((x) => dist(x.S.knee, x.S.ankle)) : m((x) => dist(x.S.hip, x.S.knee))),
      ankleX: median(ank.map((a) => a.x)), ankleY: median(ank.map((a) => a.y)),
      toeX: feet ? median(toes.map((a) => a.x)) : NaN, toeY: feet ? median(toes.map((a) => a.y)) : NaN,
      kneeRatio: feetBoth ? m((x) => x.kneeDist / Math.max(1e-3, x.ankleDist)) : 1,
      kneeDist: m((x) => x.kneeDist),
      ankleDist: feetBoth ? m((x) => x.ankleDist) : 0,
      hipWidth: Math.max(1e-3, m((x) => Math.abs(x.lh.x - x.rh.x))),
      heelToeL: m((x) => x.heelToeL), heelToeR: m((x) => x.heelToeR),
      heelToeS: m((x) => (side === "L" ? x.heelToeL : x.heelToeR)),
      hipShift: m((x) => x.hipShift),
    });
    this.calib = [];
    this.swrWindow = [];
    this.standLow = 0;
    this.state = "standing";
    this.onEvent("calibrated", view);
    return this._status("standing", feet ? "Kalibriert – los geht's!" : "Kalibriert. Füße nicht im Bild: Fersen werden nicht geprüft.", f);
  }

  /** Hüft-/Knie-Höhe und Kniewinkel: seitlich nur die sichtbare Seite, sonst Mittelwerte. */
  _ys(f) {
    if (this.base?.view === "side") {
      const L = this.base.side === "L";
      return { hipY: (L ? f.lh : f.rh).y, kneeY: (L ? f.lk : f.rk).y, knee: L ? f.kneeL : f.kneeR };
    }
    return { hipY: f.hipY, kneeY: f.kneeY, knee: f.kneeAngle };
  }

  _updateBaseline(f) {
    const a = 0.03, b = this.base, y = this._ys(f);
    b.hipY += a * (y.hipY - b.hipY);
    b.kneeY += a * (y.kneeY - b.kneeY);
    b.thigh += a * (Math.max(1e-3, y.kneeY - y.hipY) - b.thigh);
    // Fußposition ebenfalls nachführen (kleiner Schritt nach dem Kalibrieren)
    const p = this._footPts(f);
    b.ankleX += a * (p.ax - b.ankleX); b.ankleY += a * (p.ay - b.ankleY);
    if (Number.isFinite(p.tx) && Number.isFinite(b.toeX)) { b.toeX += a * (p.tx - b.toeX); b.toeY += a * (p.ty - b.toeY); }
  }

  _frameMetrics(f, d, t) {
    const b = this.base;
    // Immer derselbe Fuß wie beim Kalibrieren: f.S wechselt mit der Sichtbarkeit das Bein, und beide Füße
    // sehen schräg gefilmt verschieden aus – das sah sonst wie eine angehobene Ferse aus.
    const heelLiftS = (b.heelToeS - (b.side === "L" ? f.heelToeL : f.heelToeR)) / b.shin;
    const heelFar = (b.side === "L" ? b.heelToeR - f.heelToeR : b.heelToeL - f.heelToeL) / b.shin;
    const heelLiftLR = ((b.heelToeL - f.heelToeL) + (b.heelToeR - f.heelToeR)) / 2 / b.shin;
    const y = this._ys(f);
    // Breiten nur von vorn und nur, wenn man nicht gerade weggedreht ist
    const facing = b.view === "front" && Math.abs(f.lh.x - f.rh.x) > 0.6 * b.hipWidth;
    return {
      t, d,
      stance: facing && b.feetBoth && f.feetBoth ? f.ankleDist / b.hipWidth : null,
      kneeWidth: facing ? f.kneeDist / b.hipWidth : null,
      depthRel: (y.hipY - y.kneeY) / b.thigh, // 0 = parallel, >0 = tiefer
      trunk: f.trunkFromVertical,
      knee: b.feet ? y.knee : null, // Kniewinkel braucht den Knöchel
      // Nur werten, wenn die Füße im Bild sichtbar auseinanderstehen; sonst null (wird ignoriert).
      // Ohne Füße im Bild: Knieabstand im Vergleich zum Stand (die Füße bleiben ja stehen).
      kneeRatio: b.feetBoth
        ? (f.ankleDist > 0.5 * b.ankleDist && b.ankleDist > 0.02 ? f.kneeDist / f.ankleDist / Math.max(1e-3, b.kneeRatio) : null)
        : (b.kneeDist > 0.02 ? f.kneeDist / b.kneeDist : null),
      heelLift: !b.feet ? null : this.view === "front" ? heelLiftLR : heelLiftS,
      heelFar: !b.feet || this.view === "front" ? null : heelFar, // hinterer Fuß, nur fürs Protokoll
      // Beckenschiefstand relativ zur Hüftbreite im Stand (nicht zur aktuellen, die bei Drehung gegen 0 geht)
      hipTilt: Math.abs(f.lh.y - f.rh.y) / b.hipWidth,
      // nur sinnvoll, wenn die Füße sichtbar auseinanderstehen (nicht in Seitenansicht)
      hipShift: b.feetBoth && b.ankleDist > 0.02 ? (f.hipShift - b.hipShift) / b.ankleDist : 0,
      feats: datasetFeatures(f),
    };
  }

  _evaluate(rep, endT) {
    const T = THRESHOLDS, fr = rep.frames, view = this.view;
    const maxD = Math.max(...fr.map((x) => x.d));
    const bottomIdx = fr.findIndex((x) => x.d === maxD);
    const bottom = fr.filter((x) => x.d >= maxD - 0.08);
    const deep = fr.filter((x) => x.d >= 0.4 * maxD);
    const ascent = fr.slice(bottomIdx).filter((x) => x.d >= 0.5 * maxD);

    // Tiefe: 0 = Hüfte auf Kniehöhe (parallel), > 0 = tiefer, < 0 = höher.
    // Seitlich: direkter Vergleich Hüfte vs. Knie im Bild (zuverlässig).
    // Frontal: Knie sind in der Hocke näher an der Kamera und wirken durch die
    // Perspektive tiefer -> stattdessen Absenkung der Hüfte relativ zur Oberschenkellänge.
    // Zusätzlich seitlich: Kniewinkel (parallel ≈ 60°). Die Hüft-Landmarke sitzt bei
    // MediaPipe in tiefer Hocke oft zu hoch, der Kniewinkel ist dort robuster.
    const kneeVsHip = Math.max(...fr.map((x) => x.depthRel));
    const hipDrop = maxD - T.parallelHipDrop;
    const knees = fr.map((x) => x.knee).filter((v) => v != null);
    const kneeMin = knees.length ? Math.min(...knees) : NaN;
    const byKnee = knees.length ? (T.parallelKneeAngle - kneeMin) / T.parallelKneeAngle : -Infinity;
    const depth = view === "side" ? Math.max(kneeVsHip, byKnee)
      : view === "front" ? hipDrop
      : Math.max(kneeVsHip, hipDrop, byKnee);

    const m = {
      depth,
      trunk: median(bottom.map((x) => x.trunk)),
      kneeMin,
      // 20. Perzentil statt Minimum: einzelne Ausreißer-Frames von MediaPipe ignorieren
      kneeRatio: percentile(deep.map((x) => x.kneeRatio).filter((v) => v != null), 0.2),
      stance: median(deep.map((x) => x.stance).filter((v) => v != null)),       // Fußabstand in Hüftbreiten
      kneeWidth: median(deep.map((x) => x.kneeWidth).filter((v) => v != null)), // Knieabstand in Hüftbreiten
      heelLift: median(bottom.map((x) => x.heelLift).filter((v) => v != null)), // NaN, wenn die Füße nicht im Bild waren
      hipTilt: median(bottom.map((x) => x.hipTilt)),
      hipShift: median(bottom.map((x) => x.hipShift)),
      // Referenz: Oberkörperwinkel am tiefsten Punkt aus der Absenkphase
      hipsFirst: ascent.length
        ? Math.max(...ascent.map((x) => x.trunk)) - median(fr.slice(0, bottomIdx + 1).filter((x) => x.d >= maxD - 0.08).map((x) => x.trunk))
        : 0,
      descentSec: (fr[bottomIdx].t - rep.start) / 1000,
      durationSec: (endT - rep.start) / 1000,
    };

    const issues = [];
    const add = (key, severity, value) => issues.push({ key, severity, value });
    const sideLike = view !== "front";
    const frontLike = view !== "side";

    if (m.depth < T.shallow.major) add("shallow", "major", m.depth);
    else if (m.depth < T.shallow.minor) add("shallow", "minor", m.depth);

    if (sideLike) {
      if (m.trunk > T.forwardLean.major) add("forward_lean", "major", m.trunk);
      else if (m.trunk > T.forwardLean.minor) add("forward_lean", "minor", m.trunk);
      if (m.hipsFirst > T.hipsFirst) add("hips_first", "minor", m.hipsFirst);
    }
    if (frontLike && !Number.isNaN(m.kneeRatio)) {
      if (m.kneeRatio < T.kneesIn.major) add("knees_in", "major", m.kneeRatio);
      else if (m.kneeRatio < T.kneesIn.minor) add("knees_in", "minor", m.kneeRatio);
    }
    // Knie oder Füße zu eng zusammen. Fallen die Knie schon nach innen, wird das nicht doppelt gemeldet.
    const widths = [m.stance, m.kneeWidth].filter(Number.isFinite);
    const width = widths.length && !issues.some((i) => i.key === "knees_in") ? Math.min(...widths) : NaN;
    if (width < T.narrow.major) add("too_narrow", "major", width);
    else if (width < T.narrow.minor) add("too_narrow", "minor", width);
    // Asymmetrie nur, wenn beide Hüften im Stand sichtbar nebeneinander lagen
    // (Hüftbreite mind. 40 % der Fußbreite) – sonst ist der Wert reines Rauschen.
    const hipsVisibleApart = this.base.hipWidth > 0.4 * Math.max(this.base.feetBoth ? this.base.ankleDist : this.base.kneeDist, 0.05);
    if (frontLike && hipsVisibleApart) {
      if (m.hipTilt > T.asymTilt.major) add("asymmetric", "major", m.hipTilt);
      else if (m.hipTilt > T.asymTilt.minor || Math.abs(m.hipShift) > T.asymShift) add("asymmetric", "minor", m.hipTilt);
    }
    // Fersen nur seitlich/schräg: von vorn sieht die Kamera den Fuß fast nur von der Spitze, das Abheben
    // der Ferse ist dort kaum messbar (Fehlalarm im Test vom 10.12. bei einer sehr tiefen Kniebeuge).
    if (sideLike) {
      if (m.heelLift > T.heelsUp.major) add("heels_up", "major", m.heelLift);
      else if (m.heelLift > T.heelsUp.minor) add("heels_up", "minor", m.heelLift);
    }
    if (m.descentSec < T.tooFastSec && !rep.partialStart) add("too_fast", "minor", m.descentSec); // Absenken nicht gesehen -> Tempo unbekannt

    issues.sort((a, b) => (a.severity === b.severity ? PRIORITY.indexOf(a.key) - PRIORITY.indexOf(b.key) : a.severity === "major" ? -1 : 1));
    // Stufenlose Punktzahl: dieselben Merkmale und Ansichten wie bei den Fehlern, aber mit Abzug schon vor der Grenze
    const I = T.ideal, parts = [];
    const part = (key, v, s) => parts.push({ key, minus: penalty(v, s) });
    part("shallow", m.depth, { ideal: I.depth, minor: T.shallow.minor, major: T.shallow.major });
    if (sideLike) {
      part("forward_lean", m.trunk, { ideal: I.trunk, minor: T.forwardLean.minor, major: T.forwardLean.major });
      part("hips_first", m.hipsFirst, { ideal: I.hipsFirst, minor: T.hipsFirst, major: I.hipsFirstMajor });
      part("heels_up", m.heelLift, { ideal: I.heelLift, minor: T.heelsUp.minor, major: T.heelsUp.major });
    }
    if (frontLike && !Number.isNaN(m.kneeRatio)) part("knees_in", m.kneeRatio, { ideal: I.kneeRatio, minor: T.kneesIn.minor, major: T.kneesIn.major });
    part("too_narrow", width, { ideal: I.narrow, minor: T.narrow.minor, major: T.narrow.major });
    if (frontLike && hipsVisibleApart) {
      const p = penalty(m.hipTilt, { ideal: I.hipTilt, minor: T.asymTilt.minor, major: T.asymTilt.major });
      parts.push({ key: "asymmetric", minus: Math.abs(m.hipShift) > T.asymShift ? Math.max(p, MINOR_PTS) : p });
    }
    if (!rep.partialStart) part("too_fast", m.descentSec, { ideal: I.descentSec, minor: T.tooFastSec, major: I.descentMajor });
    const { score, points } = scoreFrom(parts);

    // KI läuft nebenbei mit (beeinflusst die Punkte nicht). Gespeichert wird, was sie sieht, was die Regeln sagen
    // und die 12 Messwerte am tiefsten Punkt – damit kann man sie später mit echten Aufnahmen nachtrainieren.
    const feats = bottom.map((x) => x.feats).filter((v) => v && v.every(Number.isFinite));
    const pred = this.classifier && feats.length ? this.classifier.predictMany(feats) : null;
    let ml = null;
    if (pred) {
      const labels = this.classifier.labels;
      const rules = issues.find((i) => labels.includes(i.key))?.key ?? "correct"; // wichtigster Regel-Fehler, den die KI kennt
      ml = {
        label: pred.label, confidence: pred.confidence,
        probs: Object.fromEntries(labels.map((l, i) => [l, Math.round(pred.probs[i] * 1000) / 1000])),
        rules, agree: pred.label === rules,
        alsoInRules: pred.label === "correct" ? issues.length === 0 : issues.some((i) => i.key === pred.label),
      };
    }
    const train = feats.length ? { feats: feats[0].map((_, k) => Math.round(median(feats.map((v) => v[k])) * 1e4) / 1e4), frames: feats.length } : null;

    const r3 = (v) => Math.round(v * 1000) / 1000;
    const frames = fr.map((x) => ({
      t: Math.round(x.t), d: r3(x.d), depthRel: r3(x.depthRel), knee: x.knee == null ? null : r3(x.knee), trunk: r3(x.trunk),
      kneeRatio: x.kneeRatio == null ? null : r3(x.kneeRatio), heelLift: x.heelLift == null ? null : r3(x.heelLift), heelFar: x.heelFar == null ? null : r3(x.heelFar), hipTilt: r3(x.hipTilt),
      stance: x.stance == null ? null : r3(x.stance), kneeWidth: x.kneeWidth == null ? null : r3(x.kneeWidth),
      feetMove: x.feetMove == null ? null : r3(x.feetMove), swr: x.swr == null ? null : r3(x.swr),
    }));
    const depthParts = { kneeVsHip: r3(kneeVsHip), hipDrop: r3(hipDrop), byKnee: knees.length ? r3(byKnee) : null };
    return { index: this.reps.length + 1, view, noFeet: !this.base.feet, metrics: m, depthParts, issues, score, points, ml, train, start: rep.start, end: endT, keyT: fr[bottomIdx].t, frames };
  }
}

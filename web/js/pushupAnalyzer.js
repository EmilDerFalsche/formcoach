// Liegestütz-Analyse.
// Von der Seite: Wiederholungen über den Ellbogenwinkel, Körperlinie über die Abweichung der Hüfte
// von der Linie Schulter → Knöchel. Sind die Füße nicht im Bild, wird die Linie
// Schulter → Knie verwendet (Ergebnis fast gleich, siehe KNEE_ALONG).
// Von vorn: Der Körper zeigt auf die Kamera zu, Beine und Körperlinie sind nicht messbar. Gezählt wird über
// den Abstand Schulter → Hand: gestreckt am größten, bei 90° im Ellbogen noch rund 71 % davon (Kosinussatz
// mit gleich langem Ober- und Unterarm). Das klappt auch, wenn die Ellbogen nach hinten zeigen und der
// Ellbogenwinkel im Bild deshalb nicht stimmt. Bewertet werden von vorn nur Tiefe, Strecken der Arme
// und Tempo.
import { angle, dist, inFrame, effVis, EDGE } from "./features.js";
import { HandRaise } from "./gesture.js";
import { penalty, scoreFrom } from "./scoring.js";

const median = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Schlechtester Wert, der etwa 0,2 s lang anhält (gleitender Median): findet auch kurze Fehler, einzelne Ausreißer zählen nicht. */
const worst = (v, n) => {
  if (v.length <= n) return median(v);
  let w = -Infinity;
  for (let i = 0; i + n <= v.length; i++) w = Math.max(w, median(v.slice(i, i + n)));
  return w;
};

export const PUSHUP_T = {
  minVisibility: 0.5,
  minJointVisibility: 0.2,       // jedes benötigte Gelenk muss außerhalb einer Wdh. mindestens so gut sichtbar sein
  plankMaxTilt: 35,              // Körperlinie max. Grad gegen die Horizontale
  plankMinElbow: 145,            // Arme gestreckt in der Startposition
  setupFrames: 12,
  leftPlankTilt: 55,             // darüber: aufgestanden / Pause
  downElbow: 135,                // darunter beginnt eine Wiederholung
  upElbow: 155,                  // darüber ist sie beendet
  targetElbow: 90,               // Ziel-Tiefe (Meter = 1)
  depth: { minor: 100, major: 115 },   // min. Ellbogenwinkel
  sag: { minor: 0.045, major: 0.08 },  // Hüfte unter der Linie (rel. Körperlänge)
  pike: { minor: 0.06, major: 0.1 },   // Hüfte über der Linie
  lockout: 158,                  // Ellbogen oben mindestens
  headDrop: 0.06,
  tooFastSec: 0.4,
  // Idealwerte für die stufenlose Punktzahl (0 Abzug)
  ideal: { minElbow: 85, sag: 0.02, pike: 0.03, topElbow: 168, lockoutMajor: 148, earDev: 0.03, headDropMajor: 0.1, descentSec: 0.8, descentMajor: 0.25 },
  maxRepSec: 8,
  // Arme oben nicht gestreckt: Die nächste Wdh. zählt trotzdem, wenn man seit dem tiefsten Punkt so weit hoch- und wieder so weit runtergegangen ist
  rearm: { rise: 38, drop: 25 },
  setupMs: 360,                  // Video: so lange die Startposition halten (bei 30 Bildern/s = 12 Bilder)
  gapMs: 300,                    // oben so lange nicht messbar: Strecken und Beginn des Absenkens sind unbekannt
  backlogMax: 2400,              // Video: höchstens so viele Bilder vor dem Start merken
  // Aufnahme von vorn. Grenzen an Fotos mit dem echten Modell bestimmt: Schulterbreite/Armlänge 0,68–0,86 von vorn,
  // 0,02–0,28 von der Seite; Schulterbreite/Rumpf 1,3–4,0 von vorn, unter 0,6 von der Seite.
  front: {
    minShoulderArm: 0.4,         // Schulterbreite / Armlänge im Bild
    minShoulderTorso: 0.9,       // Schulterbreite / Rumpflänge im Bild (Rumpf ist von vorn stark verkürzt)
    minReach: 0.7,               // Hände deutlich unter den Schultern (rel. Armlänge)
    maxHipDrop: 0.65,            // Hüfte höchstens so weit unter den Schultern, sonst steht die Person
    standHipDrop: 0.8,           // darüber: aufgestanden
    minElbow: 140,               // Arme in der Startposition gestreckt (Ellbogenwinkel im Bild, Mittel beider Arme)
    handStill: 0.15,             // Hände bleiben beim Start am Boden (rel. Armlänge)
    reachStill: 0.06,            // so viel darf sich der Abstand Schulter–Hand beim Start ändern
    handsMoved: 0.45,            // darüber: Hände weggenommen / umgesetzt
    downElbow: 130, armElbow: 140, upElbow: 148,
    topElbow: 170,               // gestreckter Arm entspricht diesem Winkel
    // Strecken der Arme oben. Nahe der Streckung ändert sich der Abstand Schulter-Hand kaum (5 % weniger = schon 143°),
    // und so viel macht auch ein kleines Vor- oder Zurücklehnen aus. Deshalb deutlich gröber als von der Seite.
    lockout: { ideal: 152, minor: 140, major: 125 },
    // Tiefe: Unten zeigt der Oberarm nach hinten, sichtbar bleibt fast nur der Unterarm. 90° im Ellbogen entsprechen
    // deshalb etwa 57° hier (gute Videos: 18–46°).
    depth: { ideal: 57, minor: 65, major: 85 },
    lostMs: 200,                 // Person am tiefsten Punkt länger verloren: Tiefe nicht bewerten
  },
};
const PRIORITY = ["hip_sag", "shallow", "hip_pike", "no_lockout", "head_drop", "too_fast"];
const KNEE_ALONG = 0.68; // Das Knie liegt bei etwa 68 % der Strecke Schulter → Knöchel

const RAD = Math.PI / 180;
const midPt = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

export class PushupAnalyzer {
  constructor({ onRep = () => {}, onFinish = () => {}, onEvent = () => {}, requireStartGesture = false, stopGesture = false, video = false } = {}) {
    Object.assign(this, { onRep, onFinish, onEvent, requireStartGesture, stopGesture, video });
    this.gesture = new HandRaise();
    this.reset();
  }

  reset() {
    this.state = this.requireStartGesture ? "waiting" : "setup"; // waiting | setup | up | down | paused | finished
    this.base = null;
    this.setupCount = 0;
    this.setupEnd = null;
    this.setupT = null;
    this.frontRun = null;     // laufende Startposition von vorn {t, n, hands, wl, wr, reach}
    this.backlog = [];        // Video: Bilder vor dem Start
    this.setupLog = [];       // Messwerte vor dem Start – für den Export (Fehlersuche, wenn nichts erkannt wird)
    this.reachWin = [];
    this.between = [];        // Bilder seit der letzten Wdh. – für den Export
    this.rep = null;
    this.reps = [];
    this.trace = [];
    this.discarded = 0;
    this.discardLog = [];
    this.unfinishedRep = false;
    this.lastLow = null;      // tiefster Ellbogenwinkel der letzten Wdh.
    this.topElbow = 0;        // höchster Ellbogenwinkel in der oberen Position vor der nächsten Wdh.
    this.offPlank = 0;
    this.trackT = null;       // Zeit des letzten ausgewerteten Bildes
    this.gapT = null;         // oben: erstes Bild nach einer Messlücke
    this.startGap = false;
    this.hidden = {};         // welcher Körperpunkt wie oft fehlte – für den Export
  }

  get view() { return this.base?.view ?? "unbekannt"; }

  /** Kamera wurde gewechselt: laufende Wdh. verwerfen, Position neu erfassen (Satz läuft weiter). */
  cameraChanged() {
    if (["up", "down", "paused"].includes(this.state)) {
      Object.assign(this, { state: "setup", base: null, setupCount: 0, setupEnd: null, setupT: null, frontRun: null, reachWin: [], rep: null, topElbow: 0, offPlank: 0 });
    }
  }

  /** @param base Messung bezogen auf diesen Start (null = ohne, z. B. um nach einer Pause neu auszumessen) */
  _frame(lm, aspect, base = this.base) {
    const P = (i) => ({ x: lm[i].x * aspect, y: lm[i].y, v: lm[i].visibility ?? 1 });
    // Sichtbarkeit je Körperseite. Ende der Körperlinie: Knöchel, oder das Knie, wenn die Füße nicht im Bild sind.
    const fixedEnd = base?.end;
    const endVis = (ank, knee) => (fixedEnd === "ankle" ? effVis(lm[ank]) : fixedEnd === "knee" ? effVis(lm[knee]) : Math.max(effVis(lm[ank]), effVis(lm[knee])));
    const sideVis = (ids, ank, knee) => (ids.reduce((s, i) => s + effVis(lm[i]), 0) + endVis(ank, knee)) / (ids.length + 1);
    const sideMin = (ids, ank, knee) => Math.min(...ids.map((i) => effVis(lm[i])), endVis(ank, knee));
    const lv = sideVis([11, 13, 15, 23], 27, 25), rv = sideVis([12, 14, 16, 24], 28, 26);
    const L = (base?.side ?? (lv >= rv ? "L" : "R")) === "L";
    const visMin = L ? sideMin([11, 13, 15, 23], 27, 25) : sideMin([12, 14, 16, 24], 28, 26);
    const joints = { Schulter: L ? 11 : 12, Ellbogen: L ? 13 : 14, Hand: L ? 15 : 16, Hüfte: L ? 23 : 24, Fuß: L ? 27 : 28 };
    const end = fixedEnd ?? (inFrame(lm[L ? 27 : 28], EDGE) ? "ankle" : "knee");
    const sh = P(L ? 11 : 12), el = P(L ? 13 : 14), wr = P(L ? 15 : 16), hip = P(L ? 23 : 24), ear = P(L ? 7 : 8);
    const far = end === "ankle" ? P(L ? 27 : 28) : P(L ? 25 : 26);
    const bodyLen = dist(sh, far) || 1e-3;
    const u = { x: (far.x - sh.x) / bodyLen, y: (far.y - sh.y) / bodyLen };
    const sgn = u.x >= 0 ? 1 : -1;
    const dev = (p) => ((u.x * (p.y - sh.y) - u.y * (p.x - sh.x)) * sgn) / bodyLen; // + = unter der Linie
    const arms = this._arms(lm, P, base);
    const front = base?.view === "front";
    const elbow = front ? arms.reachElbow : angle(sh, el, wr);
    return {
      arms,
      hand: wr,
      side: L ? "L" : "R",
      end,
      visibility: Math.max(lv, rv),
      weakest: Object.keys(joints).reduce((a, b) => (effVis(lm[joints[b]]) < effVis(lm[joints[a]]) ? b : a)),
      visMin, // schwächstes benötigtes Gelenk: fehlt eines ganz, lässt sich nichts messen
      elbow,
      tilt: (Math.atan2(Math.abs(far.y - sh.y), Math.abs(far.x - sh.x)) * 180) / Math.PI,
      hipDev: dev(hip),
      // Kopf nicht im Bild -> nicht prüfen. Mit der kürzeren Linie (bis zum Knie) auf die volle Körperlänge umrechnen.
      earDev: inFrame(lm[L ? 7 : 8], EDGE) ? dev(ear) * (end === "knee" ? KNEE_ALONG : 1) : null,
      torsoLen: dist(sh, hip) || 1e-3,
      meter: (170 - elbow) / (170 - (front ? PUSHUP_T.front.depth.ideal : PUSHUP_T.targetElbow)),
    };
  }

  /** Beide Arme von vorn. Längen sind auf die Armlänge im Bild bezogen. */
  _arms(lm, P, base) {
    const F = PUSHUP_T.front, b = base?.view === "front" ? base : null;
    const sl = P(11), sr = P(12), el = P(13), er = P(14), hip = midPt(P(23), P(24)), sh = midPt(sl, sr);
    // Hände bleiben beim Liegestütz am Boden: kurz verdeckt -> gemerkte Stelle nehmen
    const seenL = effVis(lm[15]) >= 0.3, seenR = effVis(lm[16]) >= 0.3;
    const wl = b && !seenL ? b.wl : P(15), wr = b && !seenR ? b.wr : P(16);
    const len = b?.len ?? (((dist(sl, el) + dist(el, wl) + dist(sr, er) + dist(er, wr)) / 2) || 1e-3);
    const reach = (dist(sl, wl) + dist(sr, wr)) / 2;
    const top = Math.sin((F.topElbow / 2) * RAD);
    const moved = b ? [seenL && dist(wl, b.wl), seenR && dist(wr, b.wr)].filter((v) => v !== false) : [];
    const knees = [25, 26].filter((i) => effVis(lm[i]) >= 0.5).map((i) => P(i).y);
    return {
      wl, wr, len, reach,
      hands: midPt(wl, wr),
      vis: Math.min(...[11, 12, 13, 14, 15, 16].map((i) => effVis(lm[i]))),
      shoulderVis: Math.min(effVis(lm[11]), effVis(lm[12])),
      elbow2d: (angle(sl, el, wl) + angle(sr, er, wr)) / 2,
      reachElbow: b ? (2 * Math.asin(Math.min(1, (reach / b.reach) * top))) / RAD : null,
      shoulderArm: Math.abs(sl.x - sr.x) / len,
      shoulderTorso: Math.abs(sl.x - sr.x) / (dist(sh, hip) || 1e-3),
      handDrop: (midPt(wl, wr).y - sh.y) / len,
      hipDrop: (hip.y - sh.y) / len,
      kneeBelowHands: knees.length ? (Math.max(...knees) - midPt(wl, wr).y) / len : null,
      // nur für den Export: Unterschied links/rechts, Schiefstand, Griffbreite, Ellbogenbreite, Kopf
      log: {
        reachL: dist(sl, wl) / len, reachR: dist(sr, wr) / len, shTilt: (sl.y - sr.y) / len, shWidth: Math.abs(sl.x - sr.x) / len,
        hipX: (hip.x - sh.x) / len, hipTilt: (lm[23].y - lm[24].y) / len, handWidth: Math.abs(wl.x - wr.x) / len, elbowWidth: Math.abs(el.x - er.x) / len, nose: (lm[0].y - sh.y) / len,
      },
      handMove: moved.length ? moved.reduce((x, y) => x + y, 0) / moved.length / len : 0,
    };
  }

  /** Von vorn gefilmt? Breite Schultern, aber im Bild stark verkürzter Rumpf (oder Körper nicht waagerecht im Bild). */
  _frontShape(f) {
    const F = PUSHUP_T.front, a = f.arms;
    return a.vis >= 0.5 && a.shoulderArm >= F.minShoulderArm && (a.shoulderTorso >= F.minShoulderTorso || f.tilt >= PUSHUP_T.plankMaxTilt);
  }

  /** Startposition von vorn: Arme gestreckt nach unten, Hüfte etwa auf Schulterhöhe. Wer steht, hat Hüfte und Knie viel tiefer. */
  _frontStart(f) {
    const F = PUSHUP_T.front, a = f.arms;
    return this._frontShape(f) && a.elbow2d >= F.minElbow && a.handDrop >= F.minReach && a.hipDrop <= F.maxHipDrop
      && (a.kneeBelowHands == null || a.kneeBelowHands <= 0.15);
  }

  _visible(f, base = this.base) {
    const T = PUSHUP_T;
    if (base?.view === "front") return f.arms.shoulderVis >= T.minVisibility;
    return !(f.visibility < T.minVisibility || ((!base || this.state === "up") && f.visMin < T.minJointVisibility));
  }

  /** Startposition lange genug gehalten? Im Video zählt die Zeit (unabhängig von der Bildrate). */
  _held(n, ms) { return this.video ? n >= 5 && ms >= PUSHUP_T.setupMs - 1 : n >= PUSHUP_T.setupFrames; }

  update(lm, tMs, aspect = 1) {
    if (this.state === "finished") return { status: "finished", message: "Satz beendet" };
    if (!lm) {
      if (this.state === "down" && this.rep) this.rep.lostFrom ??= tMs;
      return { status: "no_person", message: "Keine Person erkannt" };
    }
    const f = this._frame(lm, aspect);
    const g = (this.state === "waiting" || this.state === "paused") ? this.gesture.update(lm, f.torsoLen, tMs) : 0;

    if (this.state === "waiting") {
      if (g >= 1) { this.state = "setup"; this.onEvent("start"); return { status: "setup", message: "In die Liegestütz-Position, seitlich oder von vorn" }; }
      return { status: "waiting", message: g > 0 ? `Hand oben halten … ${Math.round(g * 100)} %` : "Hand über den Kopf heben zum Starten", gesture: g };
    }
    if (this.state === "setup") {
      this._logSetup(f, tMs);
      // Video: man legt oft sofort los. Bilder merken und nach dem Start auswerten.
      if (this.video && this.backlog.length < PUSHUP_T.backlogMax) this.backlog.push({ lm, t: tMs, aspect });
      const res = this._setup(f, tMs);
      if (this.state === "up" && this.backlog.length) this._replayBacklog();
      return res;
    }
    if (this.state === "paused") return this._paused(f, this._frame(lm, aspect, null), tMs, g);
    if (!this._visible(f)) {
      if (this.state === "down" && this.rep) this.rep.lostFrom ??= tMs;
      this.hidden[f.weakest] = (this.hidden[f.weakest] ?? 0) + 1;
      return this._lowVis();
    }
    return this._track(f, tMs, g);
  }

  _lowVis() {
    return { status: "low_vis", message: this.base?.view === "front" ? "Schultern und Arme müssen im Bild sein" : "Schultern, Arme, Hüfte und Knie müssen im Bild sein (von vorn: beide Arme)" };
  }

  _logSetup(f, tMs) {
    const last = this.setupLog.at(-1);
    if (this.setupLog.length >= 300 || (last && tMs - last.t < 200)) return;
    const a = f.arms;
    this.setupLog.push({
      t: Math.round(tMs), tilt: Math.round(f.tilt), elbow: Math.round(f.elbow), vis: r2(f.visibility), visMin: r2(f.visMin),
      front: { vis: r2(a.vis), elbow: Math.round(a.elbow2d), shArm: r2(a.shoulderArm), shTorso: r2(a.shoulderTorso), hand: r2(a.handDrop), hip: r2(a.hipDrop), knee: r2(a.kneeBelowHands) },
    });
  }

  /** Startposition suchen: von vorn oder von der Seite. */
  _setup(f, tMs) {
    const T = PUSHUP_T, a = f.arms;
    if (this._frontStart(f)) {
      this.setupCount = 0;
      const r = this.frontRun;
      // Hände still und Abstand Schulter–Hand gleich bleibend: sonst geht die Person gerade erst in Position
      if (!r || dist(r.hands, a.hands) > T.front.handStill * a.len || Math.abs(a.reach / r.list[0].reach - 1) > T.front.reachStill) this.frontRun = { t: tMs, hands: a.hands, list: [a] };
      else r.list.push(a);
      if (this._held(this.frontRun.list.length, tMs - this.frontRun.t)) return this._startFront(this.frontRun.list);
      return { status: "calibrating", message: "Von vorn erkannt – Arme kurz gestreckt halten …" };
    }
    this.frontRun = null;
    if (!this._visible(f, null)) return this._lowVis();
    // Füße während des Einrichtens ins Bild gekommen oder verschwunden -> neu zählen
    const ok = f.tilt < T.plankMaxTilt && f.elbow > T.plankMinElbow && !this._frontShape(f);
    if (!ok || (this.setupEnd ?? f.end) !== f.end) this.setupCount = 0;
    else if (++this.setupCount === 1) this.setupT = tMs;
    this.setupEnd = f.end;
    if (this.setupCount && this._held(this.setupCount, tMs - this.setupT)) return this._startSide(f);
    return { status: "calibrating", message: f.tilt > 60 ? "In die Liegestütz-Position gehen, seitlich oder von vorn" : "Arme strecken, Körper gerade halten …" };
  }

  _startSide(f) {
    this.base = { side: f.side, view: "side", end: f.end, hand: f.hand, len: f.arms.len };
    Object.assign(this, { state: "up", topElbow: f.elbow, armed: true, offPlank: 0 });
    this.onEvent("calibrated", "side");
    return { status: "up", message: f.end === "knee" ? "Bereit. Füße nicht im Bild: Körperlinie wird bis zum Knie gemessen." : "Bereit – los geht's!", depth: 0 };
  }

  /** @param {object[]} list Armwerte in der Startposition */
  _startFront(list) {
    const med = (pick) => median(list.map(pick));
    const pt = (k) => ({ x: med((a) => a[k].x), y: med((a) => a[k].y) });
    this.base = { view: "front", reach: med((a) => a.reach), len: med((a) => a.len), wl: pt("wl"), wr: pt("wr") };
    Object.assign(this, { state: "up", topElbow: PUSHUP_T.front.topElbow, armed: true, offPlank: 0, reachWin: [], frontRun: null });
    this.onEvent("calibrated", "front");
    return { status: "up", message: "Bereit, von vorn erkannt – los geht's!", depth: 0 };
  }

  /** Waren die Hände in diesem Bild schon dort, wo sie beim Start sind? Davor geht die Person erst in Position. */
  _inPosition(f) {
    if (this.base.view === "front") return f.arms.handMove < PUSHUP_T.front.handsMoved && f.arms.hipDrop < PUSHUP_T.front.standHipDrop;
    return f.tilt < PUSHUP_T.leftPlankTilt && dist(f.hand, this.base.hand) < PUSHUP_T.front.handsMoved * this.base.len;
  }

  /** Video: gemerkte Bilder nachträglich auswerten, ab dem Moment, in dem die Hände ihren Platz erreicht haben. */
  _replayBacklog({ all = false } = {}) {
    const items = this.backlog.map(({ lm, t, aspect }) => ({ f: this._frame(lm, aspect), t }));
    this.backlog = [];
    let from = all ? 0 : items.length;
    for (let i = items.length - 1, off = 0; !all && i >= 0 && off <= 5; i--) {
      if (this._inPosition(items[i].f)) { from = i; off = 0; } else off++;
    }
    // Erst zählen, wenn die Arme einmal gestreckt waren (das Video kann mitten in der Bewegung anfangen)
    Object.assign(this, { armed: false, topElbow: 0 });
    // Armlänge dabei nicht nachführen: Beim In-Position-Gehen ist man oft näher an der Kamera, die Arme wirken dann länger.
    this.replaying = true;
    for (const { f, t } of items.slice(from)) if (this._visible(f) && this._inPosition(f)) this._track(f, t, 0);
    this.replaying = false;
    if (!all && this.state !== "up") { this.state = "up"; this.rep = null; }
    // Der Nachlauf endet in der Startposition
    if (!all) { this.armed = true; this.lastLow = null; this.topElbow = this.base.view === "side" ? items.at(-1).f.elbow : PUSHUP_T.front.topElbow; }
  }

  /** Video zu Ende. */
  finalize() {
    if (this.state === "setup" && this.backlog.length) this._lateStart();
    if (this.state !== "down" || !this.rep) return;
    const done = this.rep, last = done.frames.at(-1);
    this.rep = null;
    this.state = "up";
    if (done.frames.length < 4) return;
    // Beim Hochkommen abgeschnitten: zählen. Unten abgeschnitten: nicht zählen, aber erwähnen.
    // Nur erwähnen, wenn es wirklich eine Wiederholung war: Beim Aufstehen beugt man die Arme auch ein Stück.
    if (last.elbow < done.minElbow + 20) {
      const usual = this.reps.map((r) => r.metrics.minElbow).filter(Number.isFinite);
      this.unfinishedRep = done.minElbow < Math.max((this.base.view === "front" ? PUSHUP_T.front : PUSHUP_T).depth.minor, usual.length ? median(usual) + 15 : 0);
      return;
    }
    this._finishRep(done, last.t);
  }

  /** Die Startposition wurde nie lange genug gehalten (Wiederholungen ohne Pause): aus den einzelnen Bildern mit gestreckten Armen bestimmen. */
  _lateStart() {
    const T = PUSHUP_T;
    const fr = this.backlog.map(({ lm, t, aspect }) => ({ f: this._frame(lm, aspect), t }));
    const front = fr.filter(({ f }) => this._frontStart(f)).map(({ f }) => f);
    const side = fr.filter(({ f }) => this._visible(f) && f.tilt < T.plankMaxTilt && f.elbow > T.plankMinElbow && !this._frontShape(f)).map(({ f }) => f);
    const list = front.length >= side.length ? front : side;
    if (list.length < 5) return;
    const hand = (f) => (list === front ? f.arms.hands : f.hand);
    const c = { x: median(list.map((f) => hand(f).x)), y: median(list.map((f) => hand(f).y)) };
    const near = list.filter((f) => dist(hand(f), c) < T.front.handStill * f.arms.len);
    if (near.length < 5) return;
    if (list === front) {
      // Gestreckt = die obere Hälfte der Werte
      const top = [...near].sort((x, y) => y.arms.reach - x.arms.reach).slice(0, Math.max(3, near.length >> 1));
      this._startFront(top.map((f) => f.arms));
    } else this._startSide(near[0]);
    this._replayBacklog({ all: true });
  }

  /** Von vorn: gestreckte Armlänge nachführen (z. B. wenn man die Hände leicht versetzt oder beim Start nicht ganz gestreckt war). */
  _followReach(a) {
    const b = this.base, w = this.reachWin;
    w.push(a.reach);
    if (w.length > 20) w.shift();
    const now = median(w.slice(-5));
    if (w.length >= 5 && now > b.reach) { b.reach = now; return; }
    if (w.length >= 20 && Math.max(...w) - Math.min(...w) < 0.04 * b.reach && a.elbow2d >= PUSHUP_T.front.minElbow && now > 0.95 * b.reach) b.reach = median(w);
  }

  /** Bewegung verfolgen und Wiederholungen erkennen (nach dem Start). */
  _track(f, tMs, g) {
    const T = PUSHUP_T, F = T.front;
    if (this.trace.length === 0 || tMs - this.trace[this.trace.length - 1].t > 50) this.trace.push({ t: tMs, d: f.meter });

    const front = this.base.view === "front";
    const off = front ? f.arms.handMove > F.handsMoved || f.arms.hipDrop > F.standHipDrop : f.tilt > T.leftPlankTilt;
    this.offPlank = off ? this.offPlank + 1 : 0;
    if (this.offPlank > 15) {
      Object.assign(this, { state: "paused", rep: null, trackT: null, offPlank: 0, frontRun: null, setupCount: 0, setupEnd: null });
      return { status: "paused", message: "Pause erkannt" };
    }

    const gap = this.trackT != null && tMs - this.trackT > T.gapMs;
    this.trackT = tMs;

    if (this.state === "up") {
      // Oben eine Zeit lang nicht messbar: Die Arme können dabei gestreckt gewesen sein, die nächste Wdh. also zählen
      if (gap) { this.gapT = tMs; if (this.lastLow != null) this.armed = true; }
      if (front && !off && !this.replaying) this._followReach(f.arms);
      this.topElbow = Math.max(this.topElbow, f.elbow);
      this.between.push({ t: tMs, ...f });
      if (this.between.length > 45) this.between.shift();
      // Absenken beginnt, wenn die obere Position verlassen wird
      if (f.elbow >= (front ? Math.min(this.topElbow, F.topElbow) - 12 : this.topElbow - 5)) { this.lastTopT = tMs; if (f.elbow >= (front ? F.armElbow : T.plankMinElbow)) this.startGap = false; }
      // Nach einer Lücke mitten im Absenken ist der Beginn unbekannt, bis die Arme wieder gestreckt zu sehen sind
      if (gap && f.elbow < (front ? F.armElbow : T.plankMinElbow)) this.startGap = true;
      // erst wieder "scharf", wenn die Arme oben (fast) gestreckt sind oder man deutlich hochgekommen ist – verhindert Doppelzählung
      if (f.elbow > (front ? F.armElbow : T.downElbow + 10)) this.armed = true;
      if (this.lastLow != null && this.topElbow > this.lastLow + T.rearm.rise) this.armed = true;
      if (this.armed && !(front && off) && f.elbow < Math.min(front ? F.downElbow : T.downElbow, this.topElbow - T.rearm.drop)) {
        this.armed = false; this.state = "down"; this.rep = { start: this.startGap ? this.gapT : Math.min(tMs, this.lastTopT ?? tMs), startUnseen: !!this.startGap, topUnseen: this.gapT != null, top: this.topElbow, before: this.between, frames: [], minElbow: 180, lostMs: 0 }; }
    }
    if (this.state === "down") {
      const rep = this.rep;
      if (rep.lostFrom != null) { rep.lostMs = Math.max(rep.lostMs, tMs - rep.lostFrom); rep.lostFrom = null; }
      rep.frames.push({ t: tMs, ...f });
      rep.minElbow = Math.min(rep.minElbow, f.elbow);
      // Ende: wieder oben – auch wenn die Arme nicht ganz gestreckt werden (wird dann als Fehler gewertet)
      if (f.elbow > Math.min(front ? F.upElbow : T.upElbow, rep.minElbow + 35)) {
        this.rep = null; this.state = "up"; this.reachWin = [];
        Object.assign(this, { topElbow: f.elbow, lastTopT: tMs, lastLow: rep.minElbow, between: [], gapT: null, startGap: false });
        this._finishRep(rep, tMs);
      }
    }
    return { status: this.state, message: this.state === "down" ? "Runter … und hoch" : "Bereit", depth: f.meter };
  }

  /**
   * Pause (aufgestanden / abgelegt). Seitlich geht es sofort weiter, sobald der Körper wieder gerade liegt. Sonst die
   * Startposition neu ausmessen – die Hände liegen oft an anderer Stelle oder man filmt jetzt aus der anderen Richtung.
   * @param fresh dasselbe Bild, ohne den bisherigen Start gemessen
   */
  _paused(f, fresh, tMs, g) {
    const T = PUSHUP_T;
    if (this.stopGesture && g >= 1) { this.state = "finished"; this.onFinish(); return { status: "finished", message: "Satz beendet" }; }
    if (this.base.view === "side" && this._visible(f) && f.tilt < T.plankMaxTilt && f.elbow > T.plankMinElbow && !this._frontShape(fresh)) {
      Object.assign(this, { state: "up", topElbow: f.elbow, armed: true });
      return { status: "up", message: "Bereit", depth: 0 };
    }
    const res = this._setup(fresh, tMs);
    if (this.state === "up") return res;
    return { status: "paused", message: this.stopGesture ? "Pause – Hand heben zum Beenden oder weitermachen" : "Pause – zurück in die Position", gesture: g };
  }

  _finishRep(done, endT) {
    const reason = this._implausible(done, endT);
    if (reason) { this.discarded++; this.discardLog.push({ t: Math.round(done.start), reason }); this.onEvent("discarded", reason); }
    else { const rep = this._evaluate(done, endT); this.reps.push(rep); this.onRep(rep); }
  }

  _implausible(rep, endT) {
    const T = PUSHUP_T;
    if (rep.frames.length < (rep.startUnseen ? 2 : 4)) return "zu kurz"; // nach einer Messlücke ist oft nur der tiefste Punkt zu sehen
    if ((endT - rep.start) / 1000 > T.maxRepSec) return "zu lang";
    if (this.base.view === "front") return median(rep.frames.map((x) => x.arms.handMove)) > T.front.handsMoved / 2 ? "Hände bewegt" : null;
    if (Math.max(...rep.frames.map((x) => x.tilt)) > T.leftPlankTilt) return "Körper nicht waagerecht";
    return null;
  }

  /** Von vorn sieht man nur die Arme: Tiefe, Strecken und Tempo. */
  _evaluateFront(rep, endT) {
    const T = PUSHUP_T, I = T.ideal, D = T.front.depth, fr = rep.frames;
    const lowest = fr.reduce((k, x, i) => (x.elbow < fr[k].elbow ? i : k), 0);
    const near = fr.slice(Math.max(0, lowest - 2), lowest + 3);
    const m = {
      // Person am tiefsten Punkt kurz nicht erkannt: zählen, aber die Tiefe nicht bewerten
      minElbow: rep.lostMs > T.front.lostMs ? null : median(near.map((x) => x.elbow)),
      topElbow: rep.topUnseen && rep.top < T.front.lockout.minor ? NaN : Math.min(rep.top, T.front.topElbow),
      descentSec: rep.startUnseen ? NaN : (fr[lowest].t - rep.start) / 1000,
      durationSec: rep.startUnseen ? NaN : (endT - rep.start) / 1000,
    };
    const issues = [];
    if (m.minElbow != null && m.minElbow > D.minor) issues.push({ key: "shallow", severity: m.minElbow > D.major ? "major" : "minor", value: m.minElbow });
    const lock = T.front.lockout;
    if (m.topElbow < lock.minor) issues.push({ key: "no_lockout", severity: m.topElbow < lock.major ? "major" : "minor", value: m.topElbow });
    if (m.descentSec < T.tooFastSec) issues.push({ key: "too_fast", severity: "minor", value: m.descentSec });
    const { score, points } = scoreFrom([
      { key: "shallow", minus: penalty(m.minElbow, D) },
      { key: "no_lockout", minus: penalty(m.topElbow, lock) },
      { key: "too_fast", minus: penalty(m.descentSec, { ideal: I.descentSec, minor: T.tooFastSec, major: I.descentMajor }) },
    ]);
    return { index: this.reps.length + 1, view: "front", metrics: m, issues, score, points, start: rep.start, end: endT, keyT: fr[lowest].t, frames: this._frameLog(fr), before: this._frameLog(rep.before ?? []) };
  }

  /** Verlauf innerhalb der Wiederholung – nur für den Export (Fehlersuche). */
  _frameLog(fr) {
    const front = this.base.view === "front", r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
    return fr.map((x) => (front
      ? { t: Math.round(x.t), elbow: Math.round(x.elbow), elbow2d: Math.round(x.arms.elbow2d), reach: r3(x.arms.reach / this.base.reach), handMove: r3(x.arms.handMove), hip: r3(x.arms.hipDrop), ...Object.fromEntries(Object.entries(x.arms.log).map(([k, v]) => [k, r3(v)])) }
      : { t: Math.round(x.t), elbow: Math.round(x.elbow), vis: r2(x.visMin), hipDev: r3(x.hipDev), earDev: r3(x.earDev), tilt: Math.round(x.tilt) }));
  }

  _evaluate(rep, endT) {
    if (this.base.view === "front") return this._evaluateFront(rep, endT);
    const T = PUSHUP_T, fr = rep.frames;
    const minElbow = Math.min(...fr.map((x) => x.elbow));
    const bottomIdx = fr.findIndex((x) => x.elbow === minElbow);
    const n = Math.min(7, Math.max(3, Math.round(230 / ((fr.at(-1).t - fr[0].t) / (fr.length - 1) || 33))));
    const sag = worst(fr.map((x) => x.hipDev), n), pike = worst(fr.map((x) => -x.hipDev), n);
    const m = {
      minElbow,
      topElbow: rep.topUnseen && rep.top < T.lockout ? NaN : rep.top, // oben nicht durchgehend erkannt: Strecken nicht bewerten
      hipDev: pike / T.pike.minor > sag / T.sag.minor ? -pike : sag, // + = hängt durch, - = zu hoch; die größere Abweichung zählt
      earDev: worst(fr.map((x) => x.earDev).filter((v) => v != null), n), // NaN, wenn der Kopf nicht im Bild war
      descentSec: rep.startUnseen ? NaN : (fr[bottomIdx].t - rep.start) / 1000,
      durationSec: rep.startUnseen ? NaN : (endT - rep.start) / 1000,
    };
    const issues = [];
    const add = (key, severity, value) => issues.push({ key, severity, value });
    if (m.minElbow > T.depth.major) add("shallow", "major", m.minElbow);
    else if (m.minElbow > T.depth.minor) add("shallow", "minor", m.minElbow);
    if (m.hipDev > T.sag.major) add("hip_sag", "major", m.hipDev);
    else if (m.hipDev > T.sag.minor) add("hip_sag", "minor", m.hipDev);
    if (-m.hipDev > T.pike.major) add("hip_pike", "major", m.hipDev);
    else if (-m.hipDev > T.pike.minor) add("hip_pike", "minor", m.hipDev);
    if (m.topElbow < T.lockout) add("no_lockout", "minor", m.topElbow);
    if (m.earDev > T.headDrop) add("head_drop", "minor", m.earDev);
    if (m.descentSec < T.tooFastSec) add("too_fast", "minor", m.descentSec);
    issues.sort((a, b) => (a.severity === b.severity ? PRIORITY.indexOf(a.key) - PRIORITY.indexOf(b.key) : a.severity === "major" ? -1 : 1));
    // Stufenlose Punktzahl (siehe scoring.js)
    const I = T.ideal;
    const { score, points } = scoreFrom([
      { key: "shallow", minus: penalty(m.minElbow, { ideal: I.minElbow, minor: T.depth.minor, major: T.depth.major }) },
      { key: "hip_sag", minus: penalty(m.hipDev, { ideal: I.sag, minor: T.sag.minor, major: T.sag.major }) },
      { key: "hip_pike", minus: penalty(-m.hipDev, { ideal: I.pike, minor: T.pike.minor, major: T.pike.major }) },
      { key: "no_lockout", minus: penalty(m.topElbow, { ideal: I.topElbow, minor: T.lockout, major: I.lockoutMajor }) },
      { key: "head_drop", minus: penalty(m.earDev, { ideal: I.earDev, minor: T.headDrop, major: I.headDropMajor }) },
      { key: "too_fast", minus: penalty(m.descentSec, { ideal: I.descentSec, minor: T.tooFastSec, major: I.descentMajor }) },
    ]);
    return { index: this.reps.length + 1, view: "side", noFeet: this.base.end === "knee", metrics: m, issues, score, points, start: rep.start, end: endT, keyT: fr[bottomIdx].t, frames: this._frameLog(fr), before: this._frameLog(rep.before ?? []) };
  }
}

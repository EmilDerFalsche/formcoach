// Synthetischer Selbsttest der Analyse-Logik ohne Kamera.
// Erzeugt Landmark-Sequenzen (Seiten- und Frontansicht) mit gezielten Fehlern
// und prüft, ob die Regeln die richtigen Fehler erkennen.
// Aufruf im Browser: tests/test.html
import { SquatAnalyzer } from "../js/squatAnalyzer.js";
import { penalty } from "../js/scoring.js";
import { isWideSquat, isDeepSquat } from "../js/exercises.js";

const blank = () => Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.99 }));

/** Seitenansicht: Person schaut nach rechts. depth 0..1 (1 = Hüfte auf Kniehöhe+). */
function sidePose(s, err) {
  const lm = blank();
  const thigh = 0.2, shin = 0.2, torso = 0.25;
  // Auf die Zehenspitzen: Ferse und Knöchel heben sich deutlich, die Zehen bleiben am Boden
  const ankle = { x: 0.5, y: 0.85 - (err.tiptoe ? 0.1 * s : 0) };
  // Schienbeinwinkel und Oberkörperwinkel wachsen mit der Tiefe
  const shinA = (35 * s * Math.PI) / 180;
  const knee = { x: ankle.x + shin * Math.sin(shinA), y: ankle.y - shin * Math.cos(shinA) };
  const depthTarget = s * (err.shallow ? 0.6 : err.deep ? 1.5 : 1.15); // Hüfthöhe relativ
  // Hüfte: vertikal so, dass Hüfttiefe stimmt; horizontal hinter dem Knie
  const hipY = 0.85 - shin - thigh + depthTarget * thigh;
  const dy = Math.min(thigh, Math.max(-thigh, knee.y - hipY));
  const hip = { x: knee.x - Math.sqrt(Math.max(0, thigh * thigh - dy * dy)), y: hipY };
  const trunkDeg = (err.lean ? 62 : 35) * s + (err.hipsFirst && s > 0.5 && err._ascent ? 20 : 0);
  const tA = (trunkDeg * Math.PI) / 180;
  const sh = { x: hip.x + torso * Math.sin(tA), y: hip.y - torso * Math.cos(tA) };
  const heelLift = err.heels ? 0.03 * s : err.heelNoise ? 0.015 * s : err.tiptoe ? 0.1 * s : 0;
  const heel = { x: ankle.x - 0.04, y: 0.87 - heelLift }, foot = { x: ankle.x + 0.08, y: 0.87 };
  // Realistische MediaPipe-Fehler: Hüft-Landmarke in tiefer Hocke zu hoch
  const hipShown = err.hipHigh ? { x: hip.x, y: hip.y - 0.35 * thigh * s * s } : hip;
  for (const [i, p] of [[11, sh], [12, sh], [23, hipShown], [24, hipShown], [25, knee], [26, knee], [27, ankle], [28, ankle], [29, heel], [30, heel], [31, foot], [32, foot]]) {
    lm[i] = { x: p.x + (i % 2 ? 0 : 0.005), y: p.y, visibility: i % 2 ? 0.99 : 0.6 };
  }
  // ... und verdecktes (rechtes) Bein geschätzt: Knie deutlich zu tief
  if (err.farWrong) lm[26] = { ...lm[26], y: lm[26].y + 0.08 * s, visibility: 0.7 };
  // Leicht schräg gefilmt: Der hintere Fuß sieht im Bild anders aus, und beide Beine sind fast gleich gut sichtbar,
  // sodass mal das eine, mal das andere als „besser sichtbar“ gilt
  if (err.flip) {
    lm[30] = { ...lm[30], y: lm[30].y - 0.04 };
    if (s > 0.1 && Math.round(s * 45) % 3) for (const i of [11, 23, 25, 27]) lm[i] = { ...lm[i], visibility: 0.55 };
  }
  return lm;
}

/** Frontansicht. */
function frontPose(s, err) {
  const lm = blank();
  const thigh = 0.2, shin = 0.2, torso = 0.25, hw = 0.06;
  const aw = err.aw ?? 0.08; // halber Fußabstand
  const hipDrop = s * thigh * (err.shallow ? 0.65 : err.deep ? 1.6 : 1.15);
  // Perspektive: Knie kommen in der Hocke näher zur Kamera und wirken tiefer
  const kneeDrop = s * (err.deep ? 0.18 : 0.03);
  const tilt = err.asym ? 0.05 * s : 0;
  const kneeIn = err.knees ? 0.06 * s : -0.01 * s;
  const cx = 0.5;
  const set = (i, x, y) => (lm[i] = { x, y, visibility: 0.99 });
  set(27, cx - aw, 0.85); set(28, cx + aw, 0.85);
  const heelUp = err.heels ? 0.03 * s : 0;
  set(29, cx - aw, 0.87 - heelUp); set(30, cx + aw, 0.87 - heelUp);
  set(31, cx - aw - 0.02, 0.88); set(32, cx + aw + 0.02, 0.88);
  set(25, cx - aw + kneeIn, 0.85 - shin + kneeDrop); set(26, cx + aw - kneeIn, 0.85 - shin + kneeDrop);
  const hy = 0.85 - shin - thigh + hipDrop;
  set(23, cx - hw, hy - tilt / 2); set(24, cx + hw, hy + tilt / 2);
  set(11, cx - 0.1, hy - torso); set(12, cx + 0.1, hy - torso);
  return lm;
}

export { sidePose, frontPose };
/** Kamera zu nah: nur die oberen 80 % sind im Bild, die Füße sind abgeschnitten.
 *  MediaPipe schätzt solche Punkte außerhalb des Bildes (y > 1) mit geringer Sichtbarkeit. */
export const cropFeet = (lm) => lm.map((p) => { const y = p.y * 1.25; return y > 1 ? { ...p, y, visibility: 0.2 } : { ...p, y }; });
const noFeet = (fn) => (s, err) => cropFeet(fn(s, err));
export function runSet(poseFn, err, reps = 3, fps = 30) {
  const a = new SquatAnalyzer();
  let t = 0;
  const push = (s, ascent = false) => { a.update(poseFn(s, { ...err, _ascent: ascent }), t, 1); t += 1000 / fps; };
  for (let i = 0; i < 30; i++) push(0); // Kalibrierung
  for (let r = 0; r < reps; r++) {
    const n = 45; // 1.5 s runter, 1.5 s hoch
    for (let i = 0; i <= n; i++) push(i / n);
    for (let i = n; i >= 0; i--) push(i / n, true);
    for (let i = 0; i < 15; i++) push(0);
  }
  return a;
}

/** Hand über den Kopf (Nase + Handgelenk ergänzen). */
const withHandUp = (lm) => {
  const c = lm.map((p) => ({ ...p }));
  const sh = c[11];
  c[0] = { x: sh.x, y: sh.y - 0.08, visibility: 0.99 };   // Nase
  c[16] = { x: sh.x + 0.03, y: sh.y - 0.3, visibility: 0.99 }; // rechtes Handgelenk weit oben
  return c;
};
/** Gebückt (Schultern unter Hüfte), z. B. Handy aufheben. */
const bentOver = (s) => {
  const lm = sidePose(s * 0.8, {});
  const hip = lm[23];
  for (const i of [11, 12]) lm[i] = { x: hip.x + 0.25, y: hip.y + 0.06 * s, visibility: 0.99 };
  return lm;
};
/** Seitenansicht, aber Person geht seitlich weg (Füße wandern). */
const walking = (s) => sidePose(s, {}).map((p, i) => ({ ...p, x: p.x + 0.25 * s }));

function extraTests() {
  const out = [];
  const fps = 30, dt = 1000 / fps;

  // 1) Start/Stopp per Handzeichen: vorher keine Wdh., nach Stopp-Geste beendet
  {
    let finished = false;
    const a = new SquatAnalyzer({ requireStartGesture: true, stopGesture: true, onFinish: () => (finished = true) });
    let t = 0; const push = (lm) => { a.update(lm, t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(sidePose(0, {}));
    for (let r = 0; r < 2; r++) { for (let i = 0; i <= 40; i++) push(sidePose(i / 40, {})); for (let i = 40; i >= 0; i--) push(sidePose(i / 40, {})); }
    const before = a.reps.length, stateBefore = a.state;
    for (let i = 0; i < 30; i++) push(withHandUp(sidePose(0, {})));   // Start-Geste (1 s)
    for (let i = 0; i < 40; i++) push(sidePose(0, {}));                // ruhig stehen -> kalibrieren
    for (let r = 0; r < 3; r++) { for (let i = 0; i <= 40; i++) push(sidePose(i / 40, {})); for (let i = 40; i >= 0; i--) push(sidePose(i / 40, {})); for (let i = 0; i < 10; i++) push(sidePose(0, {})); }
    for (let i = 0; i < 30; i++) push(withHandUp(sidePose(0, {})));   // Stopp-Geste
    for (let i = 0; i < 20; i++) push(walking(i / 20));                  // zum Handy gehen
    const ok = before === 0 && stateBefore === "waiting" && a.reps.length === 3 && finished && a.state === "finished";
    out.push({ name: "Handzeichen: Start, 3 Wdh., Stopp", ok, reps: a.reps.length, view: a.view, found: [`vorher=${before}`, `state=${a.state}`, `finished=${finished}`] });
  }

  // 2) Frontal kalibriert, dann seitlich gedreht -> neu kalibriert, keine Knie/Asymmetrie-Fehler
  {
    const a = new SquatAnalyzer();
    let t = 0; const push = (lm) => { a.update(lm, t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(frontPose(0, {}));
    const v1 = a.view;
    for (let i = 0; i < 50; i++) push(sidePose(0, {}));   // umdrehen + stehen
    for (let r = 0; r < 3; r++) { for (let i = 0; i <= 40; i++) push(sidePose(i / 40, {})); for (let i = 40; i >= 0; i--) push(sidePose(i / 40, {})); for (let i = 0; i < 10; i++) push(sidePose(0, {})); }
    const found = [...new Set(a.reps.flatMap((r) => r.issues.map((i) => i.key)))];
    const ok = v1 === "front" && a.view === "side" && a.reps.length === 3 && found.length === 0;
    out.push({ name: "Nach Kalibrierung umgedreht", ok, reps: a.reps.length, view: `${v1}→${a.view}`, found });
  }

  // 3) Geister-Bewegungen: bücken und weggehen zählen nicht
  {
    const a = new SquatAnalyzer();
    let t = 0; const push = (lm) => { a.update(lm, t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(sidePose(0, {}));
    for (let i = 0; i <= 30; i++) push(bentOver(i / 30)); for (let i = 30; i >= 0; i--) push(bentOver(i / 30));
    for (let i = 0; i < 10; i++) push(sidePose(0, {}));
    for (let i = 0; i <= 30; i++) { const lm = sidePose(i / 30, {}).map((p) => ({ ...p, x: p.x + 0.2 * (i / 30) })); push(lm); }
    for (let i = 30; i >= 0; i--) { const lm = sidePose(i / 30, {}).map((p) => ({ ...p, x: p.x + 0.2 })); push(lm); }
    const ok = a.reps.length === 0 && a.discarded >= 1;
    out.push({ name: "Bücken / Weggehen wird ignoriert", ok, reps: a.reps.length, view: a.view, found: [`verworfen=${a.discarded}`] });
  }
  // 4) Füße nicht im Bild: weggehen zählt trotzdem nicht
  {
    const a = new SquatAnalyzer();
    let t = 0; const push = (lm) => { a.update(cropFeet(lm), t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(sidePose(0, {}));
    for (let i = 0; i <= 30; i++) push(sidePose(i / 30, {}).map((p) => ({ ...p, x: p.x + 0.3 * (i / 30) })));
    for (let i = 30; i >= 0; i--) push(sidePose(i / 30, {}).map((p) => ({ ...p, x: p.x + 0.3 })));
    const ok = a.reps.length === 0 && a.base?.feet !== true;
    out.push({ name: "Ohne Füße im Bild: Weggehen wird ignoriert", ok, reps: a.reps.length, view: a.view, found: [`verworfen=${a.discarded}`] });
  }
  // 5) Nur Oberkörper im Bild (Knie abgeschnitten): nichts zählen, klarer Hinweis
  {
    const a = new SquatAnalyzer();
    let t = 0, last = null; const push = (lm) => { last = a.update(lm.map((p) => { const y = p.y * 1.7; return y > 1 ? { ...p, y, visibility: 0.2 } : { ...p, y }; }), t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(sidePose(0, {}));
    for (let i = 0; i <= 40; i++) push(sidePose(i / 40, {})); for (let i = 40; i >= 0; i--) push(sidePose(i / 40, {}));
    const ok = a.reps.length === 0 && last.status === "low_vis";
    out.push({ name: "Nur Oberkörper im Bild: Hinweis statt Zählen", ok, reps: a.reps.length, view: a.view, found: [last.status] });
  }
  // 6) Video wie aus dem echten Test (10.12.): sofort losgelegt, kaum Pausen, Video endet beim Hochkommen.
  //    Erwartet: alle 6 Wiederholungen, auch die vor der ersten ruhigen Pause und die abgeschnittene letzte.
  for (const feetCut of [false, true]) {
    const a = new SquatAnalyzer({ video: true });
    let t = 0; const push = (s) => { const lm = sidePose(s, {}); a.update(feetCut ? cropFeet(lm) : lm, t, 1); t += dt; };
    const rep = () => { for (let i = 0; i <= 24; i++) push(i / 24); for (let i = 24; i >= 0; i--) push(i / 24); };
    for (let i = 0; i < 4; i++) push(0);                         // kurz stehen, dann sofort los
    for (let r = 0; r < 4; r++) { rep(); for (let i = 0; i < 6; i++) push(0); } // 0,2 s zwischen den Wdh.
    for (let i = 0; i < 18; i++) push(0);                        // kurze Pause (0,6 s)
    rep(); for (let i = 0; i < 6; i++) push(0);
    for (let i = 0; i <= 24; i++) push(i / 24); for (let i = 24; i >= 10; i--) push(i / 24); // Video endet beim Hochkommen
    a.finalize?.();
    const ok = a.reps.length === 6 && a.view === "side";
    out.push({ name: `Video ohne Pause am Anfang, Ende abgeschnitten${feetCut ? " (ohne Füße)" : ""}`, ok, reps: a.reps.length, view: a.view, found: [...new Set(a.reps.flatMap((r) => r.issues.map((i) => i.key)))] });
  }
  // 6b) Video endet in der Hocke (wie Test vom 10.12., 2. Video): nicht zählen, aber merken
  {
    const a = new SquatAnalyzer({ video: true });
    let t = 0; const push = (s) => { a.update(sidePose(s, {}), t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(0);
    for (let r = 0; r < 2; r++) { for (let i = 0; i <= 24; i++) push(i / 24); for (let i = 24; i >= 0; i--) push(i / 24); for (let i = 0; i < 10; i++) push(0); }
    for (let i = 0; i <= 24; i++) push(i / 24); for (let i = 0; i < 40; i++) push(0.95 + 0.05 * Math.sin(i / 5)); // unten geblieben
    a.finalize();
    out.push({ name: "Video endet in der Hocke: nicht zählen, Hinweis", ok: a.reps.length === 2 && a.unfinishedRep === true, reps: a.reps.length, view: a.view, found: [`unfertig=${a.unfinishedRep}`] });
  }
  // 6c) Test vom 10.12. (4. Video, von vorn): Video beginnt beim Hochkommen, zwischen den Wdh. nie ganz
  //     aufgerichtet, ruhiger Stand erst am Ende. Erwartet: 5 Wdh., Anfangsbewegung nicht gewertet, kein "zu schnell".
  for (const [poseFn, label] of [[frontPose, "von vorn"], [sidePose, "seitlich"]]) {
    const a = new SquatAnalyzer({ video: true });
    let t = 0; const push = (s) => { a.update(poseFn(s, {}), t, 1); t += dt; };
    const low = 0.17;
    for (let i = 0; i <= 12; i++) push(1 - (1 - low) * (i / 12));        // Video beginnt beim Hochkommen
    for (let r = 0; r < 5; r++) {
      for (let i = 0; i < 5; i++) push(low);                              // kurz, nicht ganz aufgerichtet
      for (let i = 0; i <= 24; i++) push(low + (1 - low) * (i / 24));
      for (let i = 24; i >= 0; i--) push(low + (1 - low) * (i / 24));
    }
    for (let i = 0; i <= 6; i++) push(low * (1 - i / 6));
    for (let i = 0; i < 20; i++) push(0);                                 // erst am Ende ruhig gestanden
    for (let i = 0; i <= 12; i++) push(0.8 * (i / 12));                   // nächste beginnt, Video endet
    a.finalize();
    const found = [...new Set(a.reps.flatMap((r) => r.issues.map((i) => i.key)))];
    out.push({ name: `Video: nie ganz aufgerichtet, Anfang beim Hochkommen (${label})`, ok: a.reps.length === 5 && !found.includes("too_fast"), reps: a.reps.length, view: a.view, found: [...found, ...a.discardLog.map((x) => x.reason)] });
  }
  // 6d) Test vom 10.12. (5. Video): nach dem Kalibrieren ein kleiner Schritt (knapp unter der Grenze fürs
  //     Neukalibrieren), in der Hocke etwas Messrauschen an den Füßen -> trotzdem alle 5 zählen
  for (const video of [true, false]) {
    const a = new SquatAnalyzer({ video });
    let t = 0, k = 0;
    const shift = (lm, dx, noise) => lm.map((p, i) => ({ ...p, x: p.x + dx + (i >= 27 ? noise : 0) }));
    const push = (s, dx) => { k++; a.update(shift(sidePose(s, {}), dx, 0.012 * Math.sin(k) * s), t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(0, 0);
    for (let i = 0; i < 10; i++) push(0, 0.072 * (i / 9));                 // Schritt: 0,36 Schienbeinlängen
    for (let i = 0; i < 20; i++) push(0, 0.072);
    for (let r = 0; r < 5; r++) { for (let i = 0; i <= 30; i++) push(i / 30, 0.072); for (let i = 30; i >= 0; i--) push(i / 30, 0.072); for (let i = 0; i < 10; i++) push(0, 0.072); }
    a.finalize?.();
    out.push({ name: `Kleiner Schritt nach dem Kalibrieren (${video ? "Video" : "live"})`, ok: a.reps.length === 5, reps: a.reps.length, view: a.view, found: a.discardLog.map((x) => x.reason) });
  }
  // 8) Stufenlose Punktzahl: 0 am Ideal, bis 5 ohne Fehler, ab "leicht" 12, an "schwer" 25, höchstens 35, nie kleiner werdend
  {
    const sp = { ideal: 0.15, minor: -0.15, major: -0.35 };          // Tiefe: größer ist besser
    const vals = [0.3, 0.15, 0, -0.15, -0.25, -0.35, -0.6, -2].map((v) => penalty(v, sp));
    const mono = vals.every((v, i) => i === 0 || v >= vals[i - 1]);
    const lean = [35, 48, 58, 90].map((v) => penalty(v, { ideal: 35, minor: 48, major: 58 })); // kleiner ist besser
    const ok = vals[0] === 0 && vals[1] === 0 && Math.abs(vals[3] - 5) < 1e-9 && Math.abs(penalty(-0.1501, sp) - 12) < 0.1 && Math.abs(vals[5] - 25) < 1e-9 && vals[7] === 35 && mono
      && lean[0] === 0 && Math.abs(lean[1] - 5) < 1e-9 && Math.abs(lean[2] - 25) < 1e-9 && lean[3] === 35;
    out.push({ name: "Punkte: stufenloser Abzug (ohne Fehler bis 5, leicht 12, schwer 25, max. 35)", ok, reps: 0, view: "-", found: vals.map((v) => v.toFixed(1)) });
  }
  // 9) Saubere Wdh. bekommt keine 100, aber eine gute Punktzahl; jede fehlerhafte weniger als die saubere
  {
    const clean = runSet(sidePose, {}).reps.map((r) => r.score);
    const errs = [{ shallow: true }, { lean: true }, { heels: true }].map((e) => Math.max(...runSet(sidePose, e).reps.map((r) => r.score)));
    const ok = clean.every((x) => x < 100 && x >= 90) && errs.every((x) => x < Math.min(...clean));
    out.push({ name: "Punkte: sauber 90–99, mit Fehler darunter", ok, reps: clean.length, view: "side", found: [`sauber ${clean.join("/")}`, `Fehler ${errs.join("/")}`] });
  }
  // 6e) Test vom 10.12. (7. Video, seitlich): Kopf im Stand außerhalb des Bildes. Oben verliert das Modell die
  //     Person (Lücken) und findet sie kurz an falscher Stelle wieder (Sprünge, Knie gestreckt). Dazwischen
  //     halbtiefe Kniebeugen ohne ganz aufzustehen. Erwartet: genau 5 Wdh., keine Mini-Wdh. aus Messfehlern.
  {
    const a = new SquatAnalyzer({ video: true });
    let t = 0; const push = (lm) => { a.update(lm, t, 1); t += dt; };
    const glitch = () => sidePose(0, {}).map((p) => ({ ...p, y: p.y + 0.13 }));
    for (let i = 0; i < 30; i++) push(sidePose(0, {}));
    for (let r = 0; r < 5; r++) {
      for (let i = 0; i < 6; i++) push(sidePose(0.2, {}));
      for (let i = 0; i < 3; i++) push(glitch());                       // falsch wiedergefunden
      for (let i = 0; i < 4; i++) push(null);                           // Person verloren
      for (let i = 0; i < 6; i++) push(sidePose(0.2, {}));
      for (let i = 0; i <= 12; i++) push(sidePose(0.2 + 0.25 * (i / 12), {}));
      for (let i = 12; i >= 0; i--) push(sidePose(0.2 + 0.25 * (i / 12), {}));
    }
    for (let i = 0; i < 10; i++) push(sidePose(0.2, {}));
    a.finalize();
    out.push({ name: "Video: Kopf oben aus dem Bild, Messfehler, halbtiefe Kniebeugen", ok: a.reps.length === 5, reps: a.reps.length, view: a.view, found: a.discardLog.map((x) => x.reason) });
  }
  // 6f) Test vom 10.12. (7. Video): Die erste Kniebeuge beginnt im Video, die Person wird aber erst in der Hocke
  //     erkannt (Kopf oben aus dem Bild). Erwartet: zählen, aber ohne "zu schnell"; danach 3 normale Wdh.
  {
    const a = new SquatAnalyzer({ video: true });
    let t = 0; const push = (lm) => { a.update(lm, t, 1); t += dt; };
    for (let i = 0; i < 8; i++) push(null);                               // Person noch nicht erkannt
    for (let i = 24; i >= 0; i--) push(sidePose(i / 24, {}));              // erst unten erkannt, dann hoch
    for (let i = 0; i < 20; i++) push(sidePose(0, {}));
    for (let r = 0; r < 3; r++) { for (let i = 0; i <= 30; i++) push(sidePose(i / 30, {})); for (let i = 30; i >= 0; i--) push(sidePose(i / 30, {})); for (let i = 0; i < 10; i++) push(sidePose(0, {})); }
    a.finalize();
    const first = a.reps[0];
    out.push({ name: "Video: erste Wdh. erst in der Hocke erkannt -> zählen, Tempo nicht bewerten", ok: a.reps.length === 4 && !!first?.partialStart && !first.issues.some((i) => i.key === "too_fast"), reps: a.reps.length, view: a.view, found: [...(first?.issues ?? []).map((i) => i.key), ...a.discardLog.map((x) => x.reason)] });
  }
  // 6g) Test vom 12.12. (Video 3 erneut, seitlich): Fersen stark hoch, die Zehen sind in der Hocke verdeckt
  //     (nur der Knöchel ist messbar und wandert weit nach oben). Die Füße stehen danach wieder am selben Ort -> zählen.
  {
    const a = new SquatAnalyzer({ video: true });
    let t = 0;
    const lift = (s) => sidePose(s, { deep: true }).map((p, i) => {
      if (i === 27 || i === 28) return { ...p, y: p.y - 0.15 * s, x: p.x + 0.03 * s };   // Knöchel: 0,75 Schienbeinlängen hoch
      if (i === 29 || i === 30) return { ...p, y: p.y - 0.15 * s };                       // Ferse hoch
      if (i === 31 || i === 32) return { ...p, visibility: s > 0.3 ? 0.1 : p.visibility }; // Zehen in der Hocke verdeckt
      return p;
    });
    const push = (s) => { a.update(lift(s), t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(0);
    for (let r = 0; r < 5; r++) { for (let i = 0; i <= 30; i++) push(i / 30); for (let i = 30; i >= 0; i--) push(i / 30); for (let i = 0; i < 15; i++) push(0); }
    a.finalize();
    out.push({ name: "Fersen stark hoch, Zehen verdeckt: trotzdem zählen", ok: a.reps.length === 5, reps: a.reps.length, view: a.view, found: a.discardLog.map((x) => x.reason) });
  }
  // Tests vom 16.12.: normal kalibriert, danach die Füße breiter bzw. enger gestellt
  for (const [name, aw, wide, expect] of [["breit (Hinweis, kein Fehler)", 0.2, true, ""], ["zu eng", 0.03, false, "too_narrow"], ["schulterbreit", 0.1, false, ""]]) {
    const a = new SquatAnalyzer({ video: true });
    let t = 0; const push = (s, w) => { a.update(frontPose(s, { aw: w }), t, 1); t += dt; };
    for (let i = 0; i < 30; i++) push(0, 0.08);
    for (let i = 0; i <= 15; i++) push(0, 0.08 + (aw - 0.08) * i / 15);
    for (let r = 0; r < 3; r++) { for (let i = 0; i <= 40; i++) push(i / 40, aw); for (let i = 40; i >= 0; i--) push(i / 40, aw); for (let i = 0; i < 10; i++) push(0, aw); }
    a.finalize?.();
    const found = [...new Set(a.reps.flatMap((r) => r.issues.map((i) => i.key)))];
    const same = found.join() === expect && a.reps.every((r) => (r.issues.length > 0) === (expect !== ""));
    out.push({ name: `Front – Füße nach dem Kalibrieren ${name}`, ok: a.reps.length === 3 && same && isWideSquat(a.reps) === wide, reps: a.reps.length, view: a.view, found, metrics: a.reps[0]?.metrics });
  }
  // Sehr tief: nur ein Hinweis, kein Fehler und kein Punktabzug für die Tiefe
  {
    const deep = runSet(sidePose, { deep: true }).reps, normal = runSet(sidePose, {}).reps;
    const ok = isDeepSquat(deep) && !isDeepSquat(normal) && deep.every((r) => !r.issues.length && !r.points.some((p) => p.key === "shallow"));
    out.push({ name: "Seite – sehr tief gibt nur einen Hinweis", ok, reps: deep.length, view: "side", found: [], metrics: deep[0]?.metrics });
  }
  // 7) Live (ohne Video-Modus) bleibt wie bisher: Bewegung vor der Kalibrierung zählt nicht
  {
    const a = new SquatAnalyzer();
    let t = 0; const push = (s) => { a.update(sidePose(s, {}), t, 1); t += dt; };
    for (let r = 0; r < 2; r++) { for (let i = 0; i <= 24; i++) push(i / 24); for (let i = 24; i >= 0; i--) push(i / 24); for (let i = 0; i < 6; i++) push(0); }
    for (let i = 0; i < 30; i++) push(0);
    for (let i = 0; i <= 24; i++) push(i / 24); for (let i = 24; i >= 0; i--) push(i / 24); for (let i = 0; i < 6; i++) push(0);
    out.push({ name: "Live: nur nach der Kalibrierung zählen", ok: a.reps.length === 1, reps: a.reps.length, view: a.view, found: [] });
  }
  return out;
}

export function runTests() {
  const cases = [
    { name: "Seite – sauber", fn: sidePose, err: {}, expect: [], view: "side" },
    { name: "Seite – sehr tief, Hüfte zu hoch erkannt", fn: sidePose, err: { deep: true, hipHigh: true }, expect: [], view: "side" },
    { name: "Seite – sehr tief, verdecktes Bein falsch", fn: sidePose, err: { deep: true, farWrong: true }, expect: [], view: "side" },
    { name: "Seite – zu flach", fn: sidePose, err: { shallow: true }, expect: ["shallow"], view: "side" },
    { name: "Seite – Vorlage", fn: sidePose, err: { lean: true }, expect: ["forward_lean"], view: "side" },
    { name: "Seite – Fersen", fn: sidePose, err: { heels: true }, expect: ["heels_up"], view: "side" },
    // Live-Test vom 16.12.: Fersen am Boden, aber der Wert sprang zwischen beiden Füßen hin und her
    { name: "Seite – besser sichtbares Bein wechselt, Fersen am Boden", fn: sidePose, err: { flip: true }, expect: [], view: "side" },
    { name: "Seite – besser sichtbares Bein wechselt, Fersen hoch", fn: sidePose, err: { flip: true, heels: true }, expect: ["heels_up"], view: "side" },
    { name: "Seite – Fersenwert schwankt leicht, Fersen am Boden", fn: sidePose, err: { heelNoise: true }, expect: [], view: "side" },
    { name: "Seite – Hüfte zuerst", fn: sidePose, err: { hipsFirst: true }, expect: ["hips_first"], view: "side" },
    // Test vom 10.12. (3. Video): Fersen deutlich hoch, Knöchel wandert mit – trotzdem zählen
    { name: "Seite – tief auf Zehenspitzen (Knöchel wandert)", fn: sidePose, err: { tiptoe: true, deep: true }, expect: ["heels_up"], view: "side" },
    { name: "Front – sauber", fn: frontPose, err: {}, expect: [], view: "front" },
    { name: "Front – sehr tief (Perspektive)", fn: frontPose, err: { deep: true }, expect: [], view: "front" },
    { name: "Front – zu flach", fn: frontPose, err: { shallow: true }, expect: ["shallow"], view: "front" },
    { name: "Front – Knie innen", fn: frontPose, err: { knees: true }, expect: ["knees_in"], view: "front" },
    { name: "Front – asymmetrisch", fn: frontPose, err: { asym: true }, expect: ["asymmetric"], view: "front" },
    { name: "Front – Fersen von vorn nicht geprüft", fn: frontPose, err: { heels: true }, expect: [], view: "front" },
    // Kamera zu nah: Füße abgeschnitten (etwa 80 % des Körpers im Bild)
    { name: "Seite ohne Füße – sauber", fn: noFeet(sidePose), err: {}, expect: [], view: "side", noFeet: true },
    { name: "Seite ohne Füße – zu flach", fn: noFeet(sidePose), err: { shallow: true }, expect: ["shallow"], view: "side", noFeet: true },
    { name: "Seite ohne Füße – Vorlage", fn: noFeet(sidePose), err: { lean: true }, expect: ["forward_lean"], view: "side", noFeet: true },
    { name: "Seite ohne Füße – Hüfte zuerst", fn: noFeet(sidePose), err: { hipsFirst: true }, expect: ["hips_first"], view: "side", noFeet: true },
    { name: "Seite ohne Füße – Fersen nicht prüfbar", fn: noFeet(sidePose), err: { heels: true }, expect: [], view: "side", noFeet: true },
    { name: "Seite ohne Füße – sehr tief", fn: noFeet(sidePose), err: { deep: true }, expect: [], view: "side", noFeet: true },
    { name: "Front ohne Füße – sauber", fn: noFeet(frontPose), err: {}, expect: [], view: "front", noFeet: true },
    { name: "Front ohne Füße – zu flach", fn: noFeet(frontPose), err: { shallow: true }, expect: ["shallow"], view: "front", noFeet: true },
    { name: "Front ohne Füße – Knie innen", fn: noFeet(frontPose), err: { knees: true }, expect: ["knees_in"], view: "front", noFeet: true },
    { name: "Front ohne Füße – asymmetrisch", fn: noFeet(frontPose), err: { asym: true }, expect: ["asymmetric"], view: "front", noFeet: true },
  ];
  return cases.map((c) => {
    const a = runSet(c.fn, c.err);
    const found = [...new Set(a.reps.flatMap((r) => r.issues.map((i) => i.key)))].sort();
    const ok = a.reps.length === 3 && a.view === c.view && JSON.stringify(found) === JSON.stringify([...c.expect].sort())
      && a.reps.every((r) => r.noFeet === !!c.noFeet);
    return { name: c.name, ok, reps: a.reps.length, view: a.view, found, metrics: a.reps[0]?.metrics };
  }).concat(extraTests());
}

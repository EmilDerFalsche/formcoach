// Stufenlose Punktzahl: Jedes Merkmal hat einen Idealwert. Je weiter der Messwert davon entfernt ist,
// desto mehr Punkte werden abgezogen.
// Unterhalb der Fehlergrenze sind das nur kleine Abzüge (höchstens SOFT_PTS je Merkmal). Wird kein Fehler gemeldet,
// sind es zusammen höchstens CLEAN_MAX: Eine fehlerfreie Wiederholung hat also immer mindestens 90 Punkte.
// Ab der Grenze für einen leichten Fehler sind es MINOR_PTS, an der Grenze für einen schweren MAJOR_PTS,
// darüber hinaus steigt der Abzug weiter bis höchstens CAP_PTS. Dazwischen linear.
// So bekommt man 100 Punkte nur, wenn wirklich alles ideal ist.

export const SOFT_PTS = 5;
export const CLEAN_MAX = 10;
export const MINOR_PTS = 12;
export const MAJOR_PTS = 25;
export const CAP_PTS = 35;

/**
 * Punktabzug für einen Messwert.
 * @param {number} v       Messwert
 * @param {object} s       { ideal, minor, major } – ideal = 0 Abzug; minor/major = Fehlergrenzen
 *                         (major darf fehlen, dann wird die Steigung bis minor weitergeführt).
 *                         Ob kleiner oder größer besser ist, ergibt sich aus der Reihenfolge.
 * @returns {number} Abzug 0 … cap
 */
export function penalty(v, { ideal, minor, major, cap = CAP_PTS }) {
  if (!Number.isFinite(v)) return 0;
  const dir = minor >= ideal ? 1 : -1;          // +1: größer ist schlechter, -1: kleiner ist schlechter
  const x = (v - ideal) * dir;                  // Abstand vom Ideal in Richtung "schlechter"
  if (x <= 0) return 0;
  const m1 = (minor - ideal) * dir;
  if (x <= m1) return (x / m1) * SOFT_PTS;      // kein Fehler, nur Feinschliff
  const m2 = Number.isFinite(major) ? (major - ideal) * dir : 2 * m1;
  const p2 = Number.isFinite(major) ? MAJOR_PTS : 2 * MINOR_PTS;
  const p = MINOR_PTS + ((x - m1) / (m2 - m1)) * (p2 - MINOR_PTS);
  return Math.min(cap, p);
}

/**
 * Punktzahl aus einzelnen Abzügen.
 * @param {{key:string, minus:number}[]} parts
 * @returns {{score:number, points:{key:string, minus:number}[]}} points: gerundete Abzüge ≥ 1, größte zuerst
 */
export function scoreFrom(parts) {
  const sum = parts.reduce((s, p) => s + p.minus, 0);
  // Kein Merkmal über der Fehlergrenze: Abzüge gemeinsam verkleinern, falls sie zusammen zu groß wären
  if (sum > CLEAN_MAX && parts.every((p) => p.minus < MINOR_PTS)) parts = parts.map((p) => ({ ...p, minus: (p.minus / sum) * CLEAN_MAX }));
  const total = parts.reduce((s, p) => s + p.minus, 0);
  const points = parts.map((p) => ({ key: p.key, minus: Math.round(p.minus) })).filter((p) => p.minus >= 1).sort((a, b) => b.minus - a.minus);
  return { score: Math.max(0, Math.round(100 - total)), points };
}

import { cellAt, gateBarrierFlood } from "./scene.js";
import { clearance } from "./geometry.js";

const HALF_TURN = Math.PI;
const wrap = (a) => ((a % HALF_TURN) + HALF_TURN) % HALF_TURN;
const arcLength = (from, to) => wrap(to - from);

export function separates(scene, gate, start, goal) {
  if (!gate.free) return null;
  const from = cellAt(scene, start.x, start.y);
  const to = cellAt(scene, goal.x, goal.y);
  if (from < 0 || to < 0) return null;
  const reached = gateBarrierFlood(scene, from, gate);
  return reached[to] ? null : reached;
}

export function chordCertificate(scene, box, start, goal) {
  for (const gate of scene.gates) {
    if (gate.kind !== "chord" || !gate.free || box.width < gate.open) continue;
    if (!separates(scene, gate, start, goal)) continue;
    return {
      kind: "opening",
      gate: gate.label,
      element: gate.element,
      open: gate.open,
      narrowest: box.width,
      reason: `${gate.label} gives ${Math.round(gate.open)} mm of clear width; the package's narrowest side is ${Math.round(box.width)} mm. Any way through has to cross that line, and every line through the middle of a box is at least its narrowest side long.`,
    };
  }
  return null;
}

export function allowedAtGate(box, gate) {
  if (gate.kind === "chord") {
    if (box.width >= gate.open) return { kind: "none" };
    if (box.length <= gate.open) return null;
    const alpha = Math.asin(Math.min(1, box.width / gate.open));
    return { from: wrap(gate.angle + alpha - 1e-9), to: wrap(gate.angle + HALF_TURN - alpha + 1e-9) };
  }
  if (box.length <= gate.width || box.width >= gate.width) return box.width >= gate.width ? { kind: "none" } : null;
  const across = (beta) => box.length * Math.sin(beta) + box.width * Math.cos(beta);
  let lo = 0;
  let hi = Math.atan2(box.length, box.width);
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (across(mid) <= gate.width) lo = mid;
    else hi = mid;
  }
  return { from: wrap(gate.passage - hi - 1e-9), to: wrap(gate.passage + hi + 1e-9) };
}

export function sliceCertificate(scene, box, start, goal, { hints = [], tries = 7, budget = 60000 } = {}) {
  const tally = { evaluations: 0, budget };
  for (const gate of scene.gates) {
    if (!gate.free) continue;
    if (gate.kind === "strip" && gate.length / 2 < box.r + scene.tolerance) continue;
    const allowed = allowedAtGate(box, gate);
    if (!allowed || allowed.kind === "none") continue;
    const reached = separates(scene, gate, start, goal);
    if (!reached) continue;
    const ts = wrap(start.th);
    const inside = arcLength(allowed.from, ts) <= arcLength(allowed.from, allowed.to);
    if (inside) continue;
    const before = [allowed.to, ts];
    const after = [ts, allowed.from + (allowed.from < ts ? HALF_TURN : 0)];
    const pick = (arc) => candidates(arc, hints, tries);
    const first = pick(before).find((angle) => sliceEmpty(scene, box, reached, angle, tally));
    if (first === undefined) continue;
    const second = pick(after).find((angle) => sliceEmpty(scene, box, reached, angle, tally));
    if (second === undefined) continue;
    const deg = (a) => Math.round((wrap(a) * 180) / Math.PI);
    return {
      kind: "turn",
      gate: gate.label,
      element: gate.element,
      angles: [wrap(first), wrap(second)],
      allowed: [allowed.from, allowed.to],
      evaluations: tally.evaluations,
      reason: `To pass ${gate.label} the package has to point between ${deg(allowed.from)}° and ${deg(allowed.to)}°; it starts at ${deg(ts)}°, so it must turn through ${deg(first)}° or ${deg(second)}° before getting there, and at both angles every position before ${gate.label} overlaps a wall.`,
    };
  }
  return null;
}

function candidates([from, to], hints, tries) {
  const span = arcLength(from, to);
  const inArc = (a) => arcLength(from, a) > 1e-6 && arcLength(from, a) < span - 1e-6;
  const out = hints.map(wrap).filter(inArc);
  for (let k = 1; k <= tries; k++) {
    const order = k % 2 ? (k + 1) / 2 : tries + 1 - k / 2;
    out.push(wrap(from + (span * order) / (tries + 1)));
  }
  return out;
}

export function sliceEmpty(scene, box, reached, angle, tally, { top = 240, floor = 6 } = {}) {
  const { xs, ys, ny } = scene;
  const stack = [];
  for (let cell = 0; cell < reached.length; cell++) {
    if (!reached[cell]) continue;
    const i = Math.floor(cell / ny);
    const j = cell % ny;
    const w = xs[i + 1] - xs[i];
    const h = ys[j + 1] - ys[j];
    const nx = Math.max(1, Math.ceil(w / top));
    const nyy = Math.max(1, Math.ceil(h / top));
    for (let a = 0; a < nx; a++) {
      for (let b = 0; b < nyy; b++) {
        stack.push([xs[i] + (w * a) / nx, ys[j] + (h * b) / nyy, w / nx, h / nyy]);
      }
    }
  }
  while (stack.length) {
    const [x, y, w, h] = stack.pop();
    tally.evaluations += 1;
    if (tally.evaluations > tally.budget) return false;
    const reach = Math.hypot(w, h) / 2;
    const c = clearance(scene, box, x + w / 2, y + h / 2, angle, 1);
    if (c < -reach) continue;
    if (Math.max(w, h) <= floor) return false;
    const hw = w / 2;
    const hh = h / 2;
    stack.push([x, y, hw, hh], [x + hw, y, hw, hh], [x, y + hh, hw, hh], [x + hw, y + hh, hw, hh]);
  }
  return true;
}

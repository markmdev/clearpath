import { expand, finiteTurnBound, footprintOf, keyframe, ladderBound, mm, parkedSolid, plan, sliceBlocked, witnessClears } from "./oracle.js";

const HALF = 180;
const wrap = (deg) => ((deg % HALF) + HALF) % HALF;
const between = (from, to, x) => wrap(x - from) < wrap(to - from);

export function deriveLabel(check) {
  const { input } = check;
  if (check.source === "input") return badData(input);
  const footprint = footprintOf(input.packages[0]);
  const scene = plan(input.route);
  if (check.source === "opening") return opening(scene, input, footprint);
  if (check.source === "ladder") return ladder(scene, check, footprint, input);
  if (check.source === "turn-bound") return turnBound(scene, check, footprint, input);
  if (check.source === "slice") return sliceProof(scene, check.proof, footprint, input.packages[0]);
  if (check.source === "witness") return witnessed(scene, check, input);
  throw new Error(`unknown label source ${check.source}`);
}

function badData(input) {
  for (const pkg of input.packages) {
    if (!footprintOf(pkg)) return { label: "unverified", evidence: `${pkg.label}: size “${pkg.size}” doesn't give three dimensions` };
    if (pkg.size_alt) {
      const a = footprintOf({ ...pkg, carry: "flat", size: pkg.size });
      const b = footprintOf({ ...pkg, carry: "flat", size: pkg.size_alt });
      const third = (size) => {
        const [, text, unit] = /^([\d.\s×x]+?)\s*(mm|cm|in)$/.exec(size.trim());
        return Number(text.split(/[×x]/)[2]) * { mm: 1, cm: 10, in: 25.4 }[unit];
      };
      const gaps = [Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(third(pkg.size) - third(pkg.size_alt))];
      if (gaps.some((g) => g > 10)) return { label: "unverified", evidence: `${pkg.label}: its two size labels differ by up to ${Math.round(Math.max(...gaps))} mm` };
    }
  }
  return { label: "unknown", evidence: "no bad data found" };
}

function opening(scene, input, footprint) {
  const narrowest = Math.min(...footprint);
  const openings = [];
  input.route.elements.forEach((element, index) => {
    if (element.kind === "door") openings.push({ where: element.label, open: scene.parts[index].open });
    for (const p of element.protrusions ?? []) openings.push({ where: p.label, open: mm(element.width) - mm(p.depth) });
  });
  const tightest = openings.reduce((a, b) => (b.open < a.open ? b : a));
  return narrowest >= tightest.open
    ? { label: "blocked", evidence: `narrowest side ${Math.round(narrowest)} mm ≥ ${tightest.where} opening ${Math.round(tightest.open)} mm` }
    : { label: "unknown", evidence: `narrowest side ${Math.round(narrowest)} mm < opening ${Math.round(tightest.open)} mm` };
}

function startPose(scene, footprint, pkg) {
  const start = pkg.start ?? { element: 0 };
  const part = scene.parts[start.element];
  return keyframe(scene, footprint, { at: start.element, along: start.along ?? `${part.length / 2} mm`, across: start.across ?? "0 mm", turn: start.turn ?? 0 });
}

function ladder(scene, check, footprint, input) {
  const turn = scene.parts[check.turn];
  const bound = ladderBound(turn.a, turn.b);
  if (footprint[0] <= bound) return { label: "unknown", evidence: `length ${Math.round(footprint[0])} mm ≤ ladder bound ${Math.round(bound)} mm` };
  return { label: "blocked", evidence: `long side ${Math.round(footprint[0])} mm > ideal ladder bound ${Math.round(bound)} mm for ${Math.round(turn.a)}/${Math.round(turn.b)} mm halls` };
}

function turnBound(scene, check, footprint, input) {
  const turn = scene.parts[check.proof.turn];
  const finite = finiteTurnBound(turn.a, turn.b, footprint[1]);
  if (footprint[0] <= finite.length) return { label: "unknown", evidence: `length ${Math.round(footprint[0])} mm ≤ finite-width bound ${Math.round(finite.length)} mm` };
  const proof = sliceProof(scene, check.proof, footprint, input.packages[0]);
  if (proof.label !== "blocked") return proof;
  return { label: "blocked", evidence: `long side ${Math.round(footprint[0])} mm > finite-width turn bound ${Math.round(finite.length)} mm at ${Math.round((finite.phi * 180) / Math.PI)}° (ladder bound ${Math.round(ladderBound(turn.a, turn.b))} mm); ${proof.evidence}` };
}

export function sliceProof(scene, proof, footprint, pkg) {
  const gate = scene.parts[proof.gate];
  const heading = gate.heading * 90;
  const [L, W] = footprint;
  let reach;
  let centers;
  const before = scene.parts.slice(0, proof.gate).map((p) => p.rect);
  if (gate.kind === "door") {
    if (W >= gate.open || L <= gate.open) return { label: "unknown", evidence: "door gate doesn't constrain the angle" };
    reach = (Math.acos(W / gate.open) * 180) / Math.PI;
    centers = [...before, gate.rect];
  } else {
    let lo = 0;
    let hi = Math.atan2(L, W);
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2;
      if (L * Math.sin(mid) + W * Math.cos(mid) <= gate.width) lo = mid;
      else hi = mid;
    }
    if (gate.length / 2 < Math.hypot(L, W) / 2 + scene.tolerance) return { label: "unknown", evidence: "second hall too short for a strip gate" };
    reach = (hi * 180) / Math.PI;
    const half = gate.to(gate.length / 2, 0);
    const r = gate.rect;
    const cut = gate.heading % 2 === 0
      ? (gate.heading === 0 ? [r[0], r[1], half[0], r[3]] : [half[0], r[1], r[2], r[3]])
      : (gate.heading === 1 ? [r[0], r[1], r[2], half[1]] : [r[0], half[1], r[2], r[3]]);
    centers = [...before, cut];
  }
  const allowedFrom = wrap(heading - reach - 1e-6);
  const allowedTo = wrap(heading + reach + 1e-6);
  const start = wrap((startPose(scene, footprint, pkg).th * 180) / Math.PI);
  if (between(allowedFrom, allowedTo, start)) return { label: "unknown", evidence: "start angle already passes the gate" };
  const [s1, s2] = proof.slices.map(wrap);
  const separated = between(allowedTo, start, s1) && between(start, allowedFrom, s2);
  const swapped = between(allowedTo, start, s2) && between(start, allowedFrom, s1);
  if (!separated && !swapped) return { label: "unknown", evidence: "slices don't separate the start from the gate's angles" };
  for (const slice of [s1, s2]) {
    const result = sliceBlocked(scene, footprint, (slice * Math.PI) / 180, centers, { grid: 24, sample: 10 });
    if (!result.blocked) return { label: "unknown", evidence: `slice at ${slice}° has a free spot near ${result.at.map(Math.round)}` };
  }
  return { label: "blocked", evidence: `gate allows ${Math.round(allowedFrom)}°–${Math.round(allowedTo)}°, start ${Math.round(start)}°, every position before the gate overlaps a wall at ${Math.round(s1 * 10) / 10}° and ${Math.round(s2 * 10) / 10}°` };
}

function witnessed(scene, check, input) {
  const notes = [];
  for (const [k, pkg] of input.packages.entries()) {
    const footprint = footprintOf(pkg);
    const poses = expand(scene, footprint, check.witness[k]);
    const result = witnessClears(scene, footprint, poses);
    if (!result.clear) return { label: "unknown", evidence: `${pkg.label} witness touches at segment ${result.segment}, t=${result.t.toFixed(3)}` };
    notes.push(`${pkg.label}: ${result.checked} poses clear by >${scene.tolerance + 2} mm`);
    scene.solids.push(parkedSolid(footprint, poses.at(-1)));
    scene.cornerCache = null;
  }
  return { label: "fits", evidence: notes.join("; ") };
}

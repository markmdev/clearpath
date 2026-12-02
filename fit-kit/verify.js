import { clearance, displacement, lerpPose, nearestWallPoint } from "./geometry.js";

const MAX_DEPTH = 22;

export function certifyPath(scene, box, path, { tolerance = scene.tolerance, budget = 200000, tighten = 0 } = {}) {
  const first = walk(scene, box, path, { tolerance, budget, target: -Infinity });
  if (!tighten || !first.certified) return first;
  const tight = walk(scene, box, path, { tolerance, budget, target: first.sampled - tighten });
  return { ...tight, evaluations: first.evaluations + tight.evaluations };
}

function walk(scene, box, path, { tolerance, budget, target }) {
  const state = { evaluations: 0, budget, lower: Infinity, limit: null, failure: null, target, sampled: Infinity };
  const sd = (pose) => {
    state.evaluations += 1;
    const value = clearance(scene, box, pose.x, pose.y, pose.th);
    if (value < state.sampled) state.sampled = value;
    return value;
  };
  if (path.length < 2) return { certified: false, reason: "The path has no motion.", evaluations: 0 };
  let c0 = sd(path[0]);
  for (let i = 0; i + 1 < path.length; i++) {
    const c1 = sd(path[i + 1]);
    if (!segment(scene, box, path[i], path[i + 1], c0, c1, 0, tolerance, sd, state, i, 0, 1)) break;
    c0 = c1;
  }
  if (state.failure) return { certified: false, ...state.failure, evaluations: state.evaluations };
  return { certified: true, clearance: state.lower, sampled: state.sampled, limit: state.limit, evaluations: state.evaluations };
}

function segment(scene, box, a, b, ca, cb, depth, tolerance, sd, state, index, t0, t1) {
  if (ca <= tolerance || cb <= tolerance) {
    const pose = ca <= tolerance ? a : b;
    state.failure = { reason: ca <= 0 || cb <= 0 ? "contact" : "inside tolerance", segment: index, t: ca <= tolerance ? t0 : t1, pose, clearance: Math.min(ca, cb) };
    return false;
  }
  const span = displacement(box, a, b);
  if (ca + cb - 2 * tolerance > span) {
    const bounded = segmentLowerBound(ca, cb, span);
    if (bounded < state.target && depth < MAX_DEPTH && state.evaluations < state.budget) return split();
    if (bounded < state.lower) {
      state.lower = bounded;
      state.limit = { segment: index, t: (t0 + t1) / 2, pose: lerpPose(a, b, 0.5) };
    }
    return true;
  }
  if (depth >= MAX_DEPTH || state.evaluations >= state.budget) {
    state.failure = { reason: "unresolved", segment: index, t: (t0 + t1) / 2, pose: lerpPose(a, b, 0.5), clearance: Math.min(ca, cb) };
    return false;
  }
  return split();

  function split() {
    const mid = lerpPose(a, b, 0.5);
    const cm = sd(mid);
    const tm = (t0 + t1) / 2;
    return segment(scene, box, a, mid, ca, cm, depth + 1, tolerance, sd, state, index, t0, tm)
      && segment(scene, box, mid, b, cm, cb, depth + 1, tolerance, sd, state, index, tm, t1);
  }
}

export function segmentLowerBound(ca, cb, span) {
  if (span <= 0) return Math.min(ca, cb);
  const t = Math.min(1, Math.max(0, (ca - cb + span) / (2 * span)));
  return Math.max(ca - t * span, cb - (1 - t) * span);
}

export function firstContact(scene, box, path, { gap = 0.5 } = {}) {
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i];
    const b = path[i + 1];
    const span = displacement(box, a, b);
    let t = 0;
    let steps = 0;
    while (t <= 1 && steps < 4000) {
      steps += 1;
      const pose = lerpPose(a, b, t);
      const c = clearance(scene, box, pose.x, pose.y, pose.th);
      if (c <= gap) {
        const wall = nearestWallPoint(scene, box, pose);
        return { segment: i, t, pose, clearance: c, point: wall?.point ?? null, wall: wall?.segment ?? null, along: i + t };
      }
      if (span === 0) break;
      t += Math.max(c - gap / 2, gap / 2) / span;
    }
  }
  return null;
}

import { clearance, displacement } from "./geometry.js";
import { certifyPath } from "./verify.js";

const add = (p, v, k) => [p[0] + v[0] * k, p[1] + v[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

export function turnClearance(a, b, length, width, phi) {
  const s = Math.sin(phi);
  const c = Math.cos(phi);
  return (a * c + b * s - width - length * s * c) / (1 + s + c);
}

export function turnLimit(a, b, width, steps = 720) {
  let best = { length: Infinity, phi: Math.PI / 4 };
  for (let k = 1; k < steps; k++) {
    const phi = (k / steps) * (Math.PI / 2);
    const s = Math.sin(phi);
    const c = Math.cos(phi);
    const length = (a * c + b * s - width) / (s * c);
    if (length < best.length) best = { length, phi };
  }
  return best;
}

export function maneuver(turn, box, steps = 30) {
  const { a, b, outerCorner, dir, out, sign } = turn;
  const base = Math.atan2(dir[1], dir[0]);
  const poses = [];
  for (let k = 0; k <= steps; k++) {
    const phi = (k / steps) * (Math.PI / 2);
    const s = Math.sin(phi);
    const c = Math.cos(phi);
    const m = turnClearance(a, b, box.length, box.width, phi);
    const along = box.hl * c + box.hw * s;
    const up = box.hl * s + box.hw * c;
    const center = add(add(outerCorner, dir, -m - along), out, m + up);
    poses.push({ x: center[0], y: center[1], th: base + sign * phi, margin: m });
  }
  return poses;
}

function progressOf(element, point) {
  return element.progress + dot([point[0] - element.origin[0], point[1] - element.origin[1]], element.dir);
}

export function routeWaypoints(scene, box, start, goal, { startElement, goalElement, approach }) {
  const marks = [{ pose: start, progress: progressOf(scene.elements[startElement], [start.x, start.y]), weight: 4 }];
  for (let i = startElement; i <= goalElement; i++) {
    const element = scene.elements[i];
    const heading = Math.atan2(element.dir[1], element.dir[0]);
    if (element.kind === "straight" || element.kind === "room") {
      const middle = add(element.origin, element.normal, element.offset);
      const ends = i === goalElement ? [box.hl + 40] : [box.hl + 40, element.length - box.hl - 40];
      for (const s of ends) {
        if (s < 0 || s > element.length) continue;
        const point = add(middle, element.dir, s);
        marks.push({ pose: { x: point[0], y: point[1], th: heading }, progress: element.progress + s, weight: 1 });
      }
    }
    if (element.kind === "door") {
      const middle = add(element.origin, element.normal, doorMiddle(scene, element));
      const past = element.wall + (element.leaf && !element.leaf.removed ? element.leaf.depth : 0) + box.hl + 40;
      for (const s of [-box.hl - 40, 0, element.wall, past]) {
        const point = add(middle, element.dir, s);
        marks.push({ pose: { x: point[0], y: point[1], th: heading }, progress: element.progress + s, weight: 2 });
      }
    }
    if (element.kind === "turn") {
      const poses = maneuver(element, box);
      const first = element.progress + dot([poses[0].x - element.origin[0], poses[0].y - element.origin[1]], element.dir);
      const leg = add(element.origin, element.dir, element.b / 2);
      const last = element.endProgress + dot([poses.at(-1).x - leg[0], poses.at(-1).y - leg[1]], element.out) - element.a / 2;
      poses.forEach((pose, k) => marks.push({ pose: { x: pose.x, y: pose.y, th: pose.th }, progress: first + ((last - first) * k) / (poses.length - 1), weight: 3 }));
    }
  }
  const goalElementRecord = scene.elements[goalElement];
  const goalProgress = progressOf(goalElementRecord, [goal.x, goal.y]);
  if (approach) marks.push({ pose: approach, progress: goalProgress - 1, weight: 4 });
  marks.push({ pose: goal, progress: goalProgress, weight: 4 });
  const kept = [];
  for (const mark of marks) {
    while (kept.length && kept.at(-1).progress >= mark.progress && kept.at(-1).weight <= mark.weight) kept.pop();
    if (!kept.length || kept.at(-1).progress < mark.progress) kept.push(mark);
  }
  return unwrap(kept.map((mark) => mark.pose));
}

function doorMiddle(scene, door) {
  let lo = -Infinity;
  let hi = Infinity;
  for (const gate of scene.gates) {
    if (gate.element !== door.index || !gate.free) continue;
    const point = (v) => (gate.axis === "x" ? [gate.at, v] : [v, gate.at]);
    const across = (v) => dot([point(v)[0] - door.origin[0], point(v)[1] - door.origin[1]], door.normal);
    const ends = [across(gate.free[0]), across(gate.free[1])];
    lo = Math.max(lo, Math.min(...ends));
    hi = Math.min(hi, Math.max(...ends));
  }
  return Number.isFinite(lo) && Number.isFinite(hi) ? (lo + hi) / 2 : door.offset;
}

export function unwrap(poses) {
  const out = [];
  for (const pose of poses) {
    if (!out.length) {
      out.push({ ...pose });
      continue;
    }
    const prev = out.at(-1).th;
    let th = pose.th;
    while (th - prev > Math.PI / 2) th -= Math.PI;
    while (prev - th > Math.PI / 2) th += Math.PI;
    out.push({ x: pose.x, y: pose.y, th });
  }
  return out;
}

export function latticeSearch(scene, box, start, goal, { step, turns = 36, weight = 1.6, budget = 12000 } = {}) {
  const tol = scene.tolerance;
  const dth = Math.PI / turns;
  const cache = new Map();
  let evaluations = 0;
  const poseOf = (i, j, k) => ({ x: start.x + i * step, y: start.y + j * step, th: start.th + k * dth });
  const keyOf = (i, j, k) => `${i},${j},${((k % turns) + turns) % turns}`;
  const sd = (i, j, k) => {
    const key = keyOf(i, j, k);
    let value = cache.get(key);
    if (value === undefined) {
      const pose = poseOf(i, j, k);
      value = clearance(scene, box, pose.x, pose.y, pose.th);
      evaluations += 1;
      cache.set(key, value);
    }
    return value;
  };
  const nearestGoal = (th) => {
    let g = goal.th;
    while (g - th > Math.PI / 2) g -= Math.PI;
    while (th - g > Math.PI / 2) g += Math.PI;
    return { x: goal.x, y: goal.y, th: g };
  };
  const h = (pose) => displacement(box, pose, nearestGoal(pose.th));
  const open = new MinHeap();
  const came = new Map();
  const cost = new Map();
  const startKey = keyOf(0, 0, 0);
  cost.set(startKey, 0);
  open.push(h(start) * weight, [0, 0, 0]);
  const moves = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [1, 1, 0], [1, -1, 0], [-1, 1, 0], [-1, -1, 0], [0, 0, 1], [0, 0, -1]];
  while (open.size && evaluations < budget) {
    const [i, j, k] = open.pop();
    const key = keyOf(i, j, k);
    const pose = poseOf(i, j, k);
    const here = cost.get(key);
    const target = nearestGoal(pose.th);
    const reachable = displacement(box, pose, target) <= 3 * step ? certifyPath(scene, box, [pose, target], { budget: 400 }) : null;
    if (reachable) evaluations += reachable.evaluations;
    if (reachable?.certified) {
      const path = [target];
      let at = key;
      let node = [i, j, k];
      while (at !== startKey) {
        path.push(poseOf(...node));
        node = came.get(at);
        at = keyOf(...node);
      }
      path.push(start);
      return { path: path.reverse(), evaluations };
    }
    const c0 = sd(i, j, k);
    for (const [di, dj, dk] of moves) {
      const ni = i + di;
      const nj = j + dj;
      const nk = k + dk;
      const c1 = sd(ni, nj, nk);
      if (c1 <= tol) continue;
      const next = poseOf(ni, nj, nk);
      const span = displacement(box, pose, next);
      if (c0 + c1 - 2 * tol <= span) {
        const edge = certifyPath(scene, box, [pose, next], { budget: 60 });
        evaluations += edge.evaluations;
        if (!edge.certified) continue;
      }
      const nkey = keyOf(ni, nj, nk);
      const total = here + span + 40 / Math.max(c1, 1);
      if (total >= (cost.get(nkey) ?? Infinity)) continue;
      cost.set(nkey, total);
      came.set(nkey, [i, j, k]);
      open.push(total + weight * h(next), [ni, nj, nk]);
    }
  }
  return { path: null, evaluations };
}

export function shortcut(scene, box, path, lookahead = 10) {
  const out = [path[0]];
  let i = 0;
  while (i < path.length - 1) {
    let next = i + 1;
    for (let j = Math.min(path.length - 1, i + lookahead); j > i + 1; j--) {
      if (certifyPath(scene, box, [path[i], path[j]], { budget: 300 }).certified) {
        next = j;
        break;
      }
    }
    out.push(path[next]);
    i = next;
  }
  return out;
}

class MinHeap {
  constructor() {
    this.keys = [];
    this.values = [];
  }

  get size() {
    return this.keys.length;
  }

  push(key, value) {
    const { keys, values } = this;
    let i = keys.length;
    keys.push(key);
    values.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= keys[i]) break;
      [keys[parent], keys[i]] = [keys[i], keys[parent]];
      [values[parent], values[i]] = [values[i], values[parent]];
      i = parent;
    }
  }

  pop() {
    const { keys, values } = this;
    const top = values[0];
    const lastKey = keys.pop();
    const lastValue = values.pop();
    if (keys.length) {
      keys[0] = lastKey;
      values[0] = lastValue;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < keys.length && keys[l] < keys[m]) m = l;
        if (r < keys.length && keys[r] < keys[m]) m = r;
        if (m === i) break;
        [keys[m], keys[i]] = [keys[i], keys[m]];
        [values[m], values[i]] = [values[i], values[m]];
        i = m;
      }
    }
    return top;
  }
}

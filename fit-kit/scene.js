import { InputProblem, parseLength, parseOptionalLength } from "./units.js";

const OUT_OF_PLANE = new Set(["stairs", "stair", "landing-turn", "winder", "ramp", "lift", "elevator", "tilt"]);
const DEFAULT_TOLERANCE = 10;
const EPS = 0.5;

const add = (p, v, k) => [p[0] + v[0] * k, p[1] + v[1] * k];
const leftOf = (d) => [-d[1], d[0]];

function rectAlong(p, d, n, s0, s1, t0, t1) {
  const xs = [];
  const ys = [];
  for (const s of [s0, s1]) {
    for (const t of [t0, t1]) {
      xs.push(p[0] + d[0] * s + n[0] * t);
      ys.push(p[1] + d[1] * s + n[1] * t);
    }
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function lineAlong(p, d, n, s, t0, t1) {
  const a = add(add(p, d, s), n, t0);
  const b = add(add(p, d, s), n, t1);
  const vertical = d[0] !== 0;
  return vertical
    ? { axis: "x", at: a[0], from: Math.min(a[1], b[1]), to: Math.max(a[1], b[1]), angle: Math.PI / 2 }
    : { axis: "y", at: a[1], from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]), angle: 0 };
}

export function readRoute(route) {
  if (!route || !Array.isArray(route.elements) || !route.elements.length) throw new InputProblem("The route has no measured parts.");
  const unsupported = route.elements.find((element) => OUT_OF_PLANE.has(String(element.kind).toLowerCase()));
  if (unsupported) {
    throw new InputProblem(`${unsupported.label ?? unsupported.kind} needs a 3D check. This flat check covers level floors only.`, "unsupported");
  }
  return {
    name: route.name ?? "Measured route",
    tolerance: parseOptionalLength(route.tolerance, "Measuring tolerance", DEFAULT_TOLERANCE),
    elements: route.elements.map(readElement),
    transform: { deg: Number(route.transform?.deg ?? 0), x: parseOptionalLength(route.transform?.x, "Plan x offset", 0), y: parseOptionalLength(route.transform?.y, "Plan y offset", 0) },
  };
}

function readElement(element, index) {
  const label = element.label ?? `${element.kind} ${index + 1}`;
  const len = (key, what = key) => parseLength(element[key], `${label}: ${what}`);
  const opt = (key, fallback, what = key) => parseOptionalLength(element[key], `${label}: ${what}`, fallback);
  switch (element.kind) {
    case "straight":
    case "room":
      return {
        kind: element.kind, label, width: len("width"), length: len("length"), offset: opt("offset", 0),
        protrusions: (element.protrusions ?? []).map((item, i) => ({
          label: item.label ?? `${label} fixture ${i + 1}`,
          side: item.side === "right" ? "right" : "left",
          at: parseLength(item.at, `${label}: fixture position`),
          depth: parseLength(item.depth, `${label}: fixture depth`),
          thickness: parseLength(item.thickness, `${label}: fixture thickness`),
        })),
      };
    case "door":
      return {
        kind: "door", label, clear: len("clear", "clear opening"), wall: len("wall", "wall thickness"),
        offset: opt("offset", 0), height: opt("height", null, "clear height"),
        leaf: element.leaf ? {
          side: element.leaf.side === "right" ? "right" : "left",
          intrusion: parseLength(element.leaf.intrusion, `${label}: open leaf intrusion`),
          depth: parseLength(element.leaf.depth, `${label}: leaf width`),
          removed: element.leaf.removed === true,
        } : null,
      };
    case "turn":
      if (element.dir !== "left" && element.dir !== "right") throw new InputProblem(`${label}: a turn goes left or right.`);
      return { kind: "turn", label, dir: element.dir, width: len("width", "width after the turn"), overrun: opt("overrun", 0) };
    default:
      throw new InputProblem(`${label}: “${element.kind}” isn't a route part this check knows.`);
  }
}

export function buildScene(route, extraHoles = []) {
  const rects = [];
  const holes = [...extraHoles];
  const gates = [];
  const elements = [];
  const cuts = { x: [], y: [] };
  let p = [0, 0];
  let d = [1, 0];
  let width = route.elements[0].width ?? route.elements[0].clear;
  let progress = 0;

  route.elements.forEach((element, index) => {
    const n = leftOf(d);
    const record = { index, kind: element.kind, label: element.label, origin: p, dir: d, normal: n, progress };
    if (element.kind === "straight" || element.kind === "room") {
      const rect = rectAlong(p, d, n, 0, element.length, element.offset - element.width / 2, element.offset + element.width / 2);
      rects.push({ ...rect, element: index });
      for (const item of element.protrusions) {
        const wall = item.side === "left" ? element.offset + element.width / 2 : element.offset - element.width / 2;
        const inward = item.side === "left" ? -item.depth : item.depth;
        holes.push({ ...rectAlong(p, d, n, item.at - item.thickness / 2, item.at + item.thickness / 2, wall, wall + inward), element: index, label: item.label });
        const gate = lineAlong(p, d, n, item.at, element.offset - element.width / 2, element.offset + element.width / 2);
        gates.push({ ...gate, kind: "chord", element: index, label: item.label });
        cuts[gate.axis].push(gate.at);
      }
      Object.assign(record, { width: element.width, length: element.length, offset: element.offset });
      if (element.kind === "straight") {
        const mid = lineAlong(p, d, n, element.length / 2, element.offset - element.width / 2, element.offset + element.width / 2);
        gates.push({ ...mid, kind: "strip", element: index, label: element.label, width: element.width, length: element.length, passage: Math.atan2(d[1], d[0]) });
        cuts[mid.axis].push(mid.at);
      }
      p = add(p, d, element.length);
      progress += element.length;
      width = element.width;
    } else if (element.kind === "door") {
      const t0 = element.offset - element.clear / 2;
      const t1 = element.offset + element.clear / 2;
      rects.push({ ...rectAlong(p, d, n, 0, element.wall, t0, t1), element: index });
      for (const s of [0, element.wall]) {
        gates.push({ ...lineAlong(p, d, n, s, t0, t1), kind: "chord", element: index, label: element.label, face: s === 0 ? "near" : "far" });
      }
      if (element.leaf && !element.leaf.removed) {
        const hinge = element.leaf.side === "left" ? t1 : t0;
        const inner = element.leaf.side === "left" ? t1 - element.leaf.intrusion : t0 + element.leaf.intrusion;
        holes.push({ ...rectAlong(p, d, n, element.wall, element.wall + element.leaf.depth, Math.min(hinge, inner), Math.max(hinge, inner)), element: index, label: `${element.label} leaf` });
      }
      Object.assign(record, { clear: element.clear, wall: element.wall, offset: element.offset, height: element.height, leaf: element.leaf });
      p = add(p, d, element.wall);
      progress += element.wall;
    } else if (element.kind === "turn") {
      const a = width;
      const b = element.width;
      const sign = element.dir === "left" ? 1 : -1;
      const e = [n[0] * sign, n[1] * sign];
      rects.push({ ...rectAlong(p, d, n, 0, b + element.overrun, -a / 2, a / 2), element: index });
      Object.assign(record, {
        a, b, sign, out: e, overrun: element.overrun,
        outerCorner: add(add(p, d, b), e, -a / 2),
        innerCorner: add(p, e, a / 2),
      });
      p = add(add(p, d, b / 2), e, a / 2);
      progress += b / 2 + a / 2;
      d = e;
      width = b;
    }
    record.end = p;
    record.endProgress = progress;
    elements.push(record);
  });

  return finishScene({ rects, holes, gates, elements, cuts, route });
}

function finishScene({ rects, holes, gates, elements, cuts, route }) {
  const xs = uniqueSorted([...rects.flatMap((r) => [r.x0, r.x1]), ...holes.flatMap((h) => [h.x0, h.x1]), ...cuts.x]);
  const ys = uniqueSorted([...rects.flatMap((r) => [r.y0, r.y1]), ...holes.flatMap((h) => [h.y0, h.y1]), ...cuts.y]);
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  const cells = new Uint8Array(nx * ny);
  for (let i = 0; i < nx; i++) {
    const cx = (xs[i] + xs[i + 1]) / 2;
    for (let j = 0; j < ny; j++) {
      const cy = (ys[j] + ys[j + 1]) / 2;
      const within = (r) => cx > r.x0 && cx < r.x1 && cy > r.y0 && cy < r.y1;
      cells[i * ny + j] = rects.some(within) && !holes.some(within) ? 1 : 0;
    }
  }
  const scene = { rects, holes, gates, elements, xs, ys, nx, ny, cells, route, tolerance: route.tolerance };
  scene.segments = boundarySegments(scene);
  scene.segmentBoxes = segmentBoxes(scene.segments);
  const radians = (route.transform.deg * Math.PI) / 180;
  scene.frame = { cos: Math.cos(radians), sin: Math.sin(radians), x: route.transform.x, y: route.transform.y, rad: radians };
  for (const gate of scene.gates) Object.assign(gate, freeSpan(scene, gate));
  return scene;
}

function uniqueSorted(values) {
  const sorted = values.map((v) => Math.round(v * 1000) / 1000).sort((a, b) => a - b);
  return sorted.filter((v, i) => i === 0 || v - sorted[i - 1] > 1e-6);
}

export function cellAt(scene, x, y) {
  const i = upperIndex(scene.xs, x);
  const j = upperIndex(scene.ys, y);
  if (i < 0 || j < 0 || i >= scene.nx || j >= scene.ny) return -1;
  return i * scene.ny + j;
}

function upperIndex(values, v) {
  if (v < values[0] || v > values[values.length - 1]) return -1;
  let lo = 0;
  let hi = values.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (values[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function insideRegion(scene, x, y) {
  const cell = cellAt(scene, x, y);
  return cell >= 0 && scene.cells[cell] === 1;
}

function boundarySegments({ xs, ys, nx, ny, cells }) {
  const out = [];
  const at = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny ? 0 : cells[i * ny + j]);
  for (let i = 0; i <= nx; i++) {
    let start = -1;
    for (let j = 0; j <= ny; j++) {
      const edge = j < ny && at(i - 1, j) !== at(i, j);
      if (edge && start < 0) start = j;
      if (!edge && start >= 0) {
        out.push(xs[i], ys[start], xs[i], ys[j]);
        start = -1;
      }
    }
  }
  for (let j = 0; j <= ny; j++) {
    let start = -1;
    for (let i = 0; i <= nx; i++) {
      const edge = i < nx && at(i, j - 1) !== at(i, j);
      if (edge && start < 0) start = i;
      if (!edge && start >= 0) {
        out.push(xs[start], ys[j], xs[i], ys[j]);
        start = -1;
      }
    }
  }
  return Float64Array.from(out);
}

function segmentBoxes(segments) {
  const boxes = new Float64Array(segments.length);
  for (let k = 0; k < segments.length; k += 4) {
    boxes[k] = Math.min(segments[k], segments[k + 2]);
    boxes[k + 1] = Math.min(segments[k + 1], segments[k + 3]);
    boxes[k + 2] = Math.max(segments[k], segments[k + 2]);
    boxes[k + 3] = Math.max(segments[k + 1], segments[k + 3]);
  }
  return boxes;
}

function freeSpan(scene, gate) {
  const mid = (gate.from + gate.to) / 2;
  const probe = (offset) => {
    const point = (u) => (gate.axis === "x" ? [gate.at + offset, u] : [u, gate.at + offset]);
    const coords = gate.axis === "x" ? scene.ys : scene.xs;
    if (!insideRegion(scene, ...point(mid))) return null;
    let lo = upperIndex(coords, mid);
    let hi = lo;
    while (lo > 0 && insideRegion(scene, ...point((coords[lo - 1] + coords[lo]) / 2))) lo -= 1;
    while (hi < coords.length - 2 && insideRegion(scene, ...point((coords[hi + 1] + coords[hi + 2]) / 2))) hi += 1;
    return [coords[lo], coords[hi + 1]];
  };
  const before = probe(-EPS);
  const after = probe(EPS);
  if (!before || !after) return { free: null, open: 0 };
  const free = [Math.max(before[0], after[0]), Math.min(before[1], after[1])];
  return { free, open: Math.max(0, free[1] - free[0]) };
}

export function poseIn(scene, spec) {
  const element = scene.elements[spec.element];
  if (!element) throw new InputProblem(`There's no route part ${spec.element + 1} to place a package in.`);
  const along = parseOptionalLength(spec.along, "Package position along the route", (element.length ?? element.wall ?? 0) / 2);
  const across = parseOptionalLength(spec.across, "Package position across the route", 0);
  const [x, y] = add(add(element.origin, element.dir, along), element.normal, across);
  const th = Math.atan2(element.dir[1], element.dir[0]) + ((Number(spec.turn ?? 0) * Math.PI) / 180);
  return { x, y, th };
}

export function toWorld(scene, pose) {
  const { cos, sin, x, y, rad } = scene.frame;
  return { x: x + pose.x * cos - pose.y * sin, y: y + pose.x * sin + pose.y * cos, th: pose.th + rad };
}

export function pointToWorld(scene, [px, py]) {
  const { cos, sin, x, y } = scene.frame;
  return [x + px * cos - py * sin, y + px * sin + py * cos];
}

export function elementAt(scene, x, y) {
  const cell = cellAt(scene, x, y);
  if (cell < 0) return null;
  const hit = scene.rects.find((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
  return hit ? scene.elements[hit.element] : null;
}

export function gateBarrierFlood(scene, startCell, gate) {
  const { nx, ny, cells, xs, ys } = scene;
  const seen = new Uint8Array(nx * ny);
  const stack = [startCell];
  seen[startCell] = 1;
  const blocked = (i0, j0, i1, j1) => {
    if (!gate || !gate.free) return false;
    if (i0 !== i1) {
      const line = xs[Math.max(i0, i1)];
      return gate.axis === "x" && Math.abs(line - gate.at) < 1e-6 && ys[j0] >= gate.free[0] - 1e-6 && ys[j0 + 1] <= gate.free[1] + 1e-6;
    }
    const line = ys[Math.max(j0, j1)];
    return gate.axis === "y" && Math.abs(line - gate.at) < 1e-6 && xs[i0] >= gate.free[0] - 1e-6 && xs[i0 + 1] <= gate.free[1] + 1e-6;
  };
  while (stack.length) {
    const cell = stack.pop();
    const i = Math.floor(cell / ny);
    const j = cell % ny;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di;
      const b = j + dj;
      if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
      const next = a * ny + b;
      if (seen[next] || !cells[next] || blocked(i, j, a, b)) continue;
      seen[next] = 1;
      stack.push(next);
    }
  }
  return seen;
}

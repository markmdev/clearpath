import { insideRegion } from "./scene.js";

export const CLEARANCE_CAP = 600;

export function makeBox(length, width) {
  const long = Math.max(length, width);
  const short = Math.min(length, width);
  return { length: long, width: short, hl: long / 2, hw: short / 2, r: Math.hypot(long, short) / 2 };
}

export function displacement(box, a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y) + box.r * Math.abs(b.th - a.th);
}

export function lerpPose(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, th: a.th + (b.th - a.th) * t };
}

export function boxCorners(box, pose) {
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  return [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([u, v]) => [
    pose.x + c * box.hl * u - s * box.hw * v,
    pose.y + s * box.hl * u + c * box.hw * v,
  ]);
}

function pointBoxDistance(px, py, hl, hw) {
  const dx = Math.max(Math.abs(px) - hl, 0);
  const dy = Math.max(Math.abs(py) - hw, 0);
  return Math.hypot(dx, dy);
}

function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * vx + (py - ay) * vy) / len2)) : 0;
  return Math.hypot(ax + vx * t - px, ay + vy * t - py);
}

function clipToBox(x0, y0, x1, y1, hl, hw) {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const edges = [[-dx, x0 + hl], [dx, hl - x0], [-dy, y0 + hw], [dy, hw - y0]];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [t0, t1];
}

function depthAlong(x0, y0, x1, y1, t0, t1, hl, hw) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const at = (t) => Math.min(hl - Math.abs(x0 + dx * t), hw - Math.abs(y0 + dy * t));
  let best = Math.max(at(t0), at(t1), at((t0 + t1) / 2));
  if (dx !== 0) {
    const t = -x0 / dx;
    if (t > t0 && t < t1) best = Math.max(best, at(t));
  }
  if (dy !== 0) {
    const t = -y0 / dy;
    if (t > t0 && t < t1) best = Math.max(best, at(t));
  }
  return Math.max(best, 0);
}

export function clearance(scene, box, x, y, th, cap = CLEARANCE_CAP, witness = null) {
  const { hl, hw, r } = box;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const reach = r + cap;
  const segs = scene.segments;
  const boxes = scene.segmentBoxes;
  let clear = cap;
  let depth = insideRegion(scene, x, y) ? 0 : hw;
  for (let k = 0; k < segs.length; k += 4) {
    if (boxes[k] > x + reach || boxes[k + 2] < x - reach || boxes[k + 1] > y + reach || boxes[k + 3] < y - reach) continue;
    const ax = segs[k] - x;
    const ay = segs[k + 1] - y;
    const bx = segs[k + 2] - x;
    const by = segs[k + 3] - y;
    const x0 = ax * c + ay * s;
    const y0 = -ax * s + ay * c;
    const x1 = bx * c + by * s;
    const y1 = -bx * s + by * c;
    const clipped = clipToBox(x0, y0, x1, y1, hl, hw);
    if (clipped) {
      const d = depthAlong(x0, y0, x1, y1, clipped[0], clipped[1], hl, hw);
      if (d >= depth) {
        depth = d;
        if (witness) witness.segment = k;
      }
      if (depth === 0 && witness) witness.segment = k;
      clear = 0;
      continue;
    }
    if (depth > 0 || clear === 0) continue;
    let dist = Math.min(pointBoxDistance(x0, y0, hl, hw), pointBoxDistance(x1, y1, hl, hw));
    for (const [u, v] of [[hl, hw], [-hl, hw], [-hl, -hw], [hl, -hw]]) {
      dist = Math.min(dist, pointSegmentDistance(u, v, x0, y0, x1, y1));
    }
    if (dist < clear) {
      clear = dist;
      if (witness) witness.segment = k;
    }
  }
  return depth > 0 ? -depth : clear;
}

export function nearestWallPoint(scene, box, pose) {
  const witness = {};
  clearance(scene, box, pose.x, pose.y, pose.th, CLEARANCE_CAP, witness);
  if (witness.segment === undefined) return null;
  const k = witness.segment;
  const [ax, ay, bx, by] = scene.segments.subarray(k, k + 4);
  const corners = boxCorners(box, pose);
  let best = null;
  const consider = (point, d) => {
    if (!best || d < best.d) best = { point, d };
  };
  for (const [px, py] of corners) {
    const vx = bx - ax;
    const vy = by - ay;
    const len2 = vx * vx + vy * vy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * vx + (py - ay) * vy) / len2)) : 0;
    const q = [ax + vx * t, ay + vy * t];
    consider(q, Math.hypot(q[0] - px, q[1] - py));
  }
  for (const end of [[ax, ay], [bx, by]]) {
    const c = Math.cos(pose.th);
    const s = Math.sin(pose.th);
    const lx = (end[0] - pose.x) * c + (end[1] - pose.y) * s;
    const ly = -(end[0] - pose.x) * s + (end[1] - pose.y) * c;
    consider(end, pointBoxDistance(lx, ly, box.hl, box.hw));
  }
  return { point: best.point, segment: [ax, ay, bx, by] };
}

const PER_MM = { mm: 1, cm: 10, m: 1000, in: 25.4 };
const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

export function mm(text) {
  const [, number, unit] = /^(-?[\d.]+)\s*(mm|cm|m|in)$/.exec(String(text).trim());
  return Number(number) * PER_MM[unit];
}

export function plan(route) {
  const parts = [];
  const solids = [];
  const turns = [];
  let x = 0;
  let y = 0;
  let h = 0;
  let width = mm(route.elements[0].width);
  const frame = (ox, oy, heading) => (s, t) => {
    const [dx, dy] = HEADINGS[heading];
    return [ox + dx * s - dy * t, oy + dy * s + dx * t];
  };
  const box = (to, s0, s1, t0, t1) => {
    const a = to(s0, t0);
    const b = to(s1, t1);
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  };
  route.elements.forEach((element, index) => {
    const to = frame(x, y, h);
    const entry = { index, kind: element.kind, x, y, heading: h, to };
    if (element.kind === "straight" || element.kind === "room") {
      const w = mm(element.width);
      const len = mm(element.length);
      const off = element.offset ? mm(element.offset) : 0;
      entry.rect = box(to, 0, len, off - w / 2, off + w / 2);
      for (const p of element.protrusions ?? []) {
        const wall = p.side === "right" ? off - w / 2 : off + w / 2;
        const inward = p.side === "right" ? mm(p.depth) : -mm(p.depth);
        solids.push(box(to, mm(p.at) - mm(p.thickness) / 2, mm(p.at) + mm(p.thickness) / 2, wall, wall + inward));
      }
      [x, y] = to(len, 0);
      width = w;
      Object.assign(entry, { width: w, length: len });
    } else if (element.kind === "door") {
      const clear = mm(element.clear);
      const wall = mm(element.wall);
      const off = element.offset ? mm(element.offset) : 0;
      entry.rect = box(to, 0, wall, off - clear / 2, off + clear / 2);
      let open = clear;
      if (element.leaf && !element.leaf.removed) {
        const cut = mm(element.leaf.intrusion);
        open -= cut;
        const hinge = element.leaf.side === "right" ? off - clear / 2 : off + clear / 2;
        const face = element.leaf.side === "right" ? hinge + cut : hinge - cut;
        solids.push(box(to, wall, wall + mm(element.leaf.depth), face, hinge));
      }
      [x, y] = to(wall, 0);
      Object.assign(entry, { open, wall });
    } else if (element.kind === "turn") {
      const a = width;
      const b = mm(element.width);
      const over = element.overrun ? mm(element.overrun) : 0;
      const side = element.dir === "left" ? 1 : -1;
      entry.rect = box(to, 0, b + over, -a / 2, a / 2);
      Object.assign(entry, { a, b, side, outer: to(b, -side * a / 2), inner: to(0, side * a / 2) });
      turns.push(entry);
      [x, y] = to(b / 2, side * a / 2);
      h = (h + (side === 1 ? 1 : 3)) % 4;
      width = b;
    }
    parts.push(entry);
  });
  return { parts, solids, turns, tolerance: route.tolerance ? mm(route.tolerance) : 10, rotation: ((route.transform?.deg ?? 0) * Math.PI) / 180 };
}

export function inRegion(scene, px, py) {
  let inside = false;
  for (const part of scene.parts) {
    const r = part.rect;
    if (r && px >= r[0] && px <= r[2] && py >= r[1] && py <= r[3]) {
      inside = true;
      break;
    }
  }
  if (!inside) return false;
  for (const s of scene.solids) if (px > s[0] && px < s[2] && py > s[1] && py < s[3]) return false;
  return true;
}

export function corners(scene) {
  if (scene.cornerCache) return scene.cornerCache;
  const all = [];
  for (const r of [...scene.parts.map((p) => p.rect).filter(Boolean), ...scene.solids]) {
    all.push([r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]);
  }
  scene.cornerCache = all.filter(([px, py]) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([u, v]) => !inRegion(scene, px + u * 0.5, py + v * 0.5)));
  return scene.cornerCache;
}

export function clearBy(scene, footprint, pose, margin, spacing = 10) {
  const hl = footprint[0] / 2 + margin;
  const hw = footprint[1] / 2 + margin;
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  const at = (u, v) => [pose.x + u * c - v * s, pose.y + u * s + v * c];
  const edges = [[[-hl, -hw], [hl, -hw]], [[hl, -hw], [hl, hw]], [[hl, hw], [-hl, hw]], [[-hl, hw], [-hl, -hw]]];
  for (const [[u0, v0], [u1, v1]] of edges) {
    const n = Math.max(1, Math.ceil(Math.hypot(u1 - u0, v1 - v0) / spacing));
    for (let k = 0; k <= n; k++) {
      const [px, py] = at(u0 + ((u1 - u0) * k) / n, v0 + ((v1 - v0) * k) / n);
      if (!inRegion(scene, px, py)) return false;
    }
  }
  for (const [px, py] of corners(scene)) {
    const u = (px - pose.x) * c + (py - pose.y) * s;
    const v = -(px - pose.x) * s + (py - pose.y) * c;
    if (Math.abs(u) < hl && Math.abs(v) < hw) return false;
  }
  return true;
}

export function turnMargin(a, b, length, width, phi) {
  const s = Math.sin(phi);
  const c = Math.cos(phi);
  return (a * c + b * s - width - length * s * c) / (1 + s + c);
}

export function ladderBound(a, b) {
  return (a ** (2 / 3) + b ** (2 / 3)) ** 1.5;
}

export function finiteTurnBound(a, b, width) {
  let best = { length: Infinity, phi: 0 };
  for (let k = 1; k < 9000; k++) {
    const phi = (k / 9000) * (Math.PI / 2);
    const length = (a * Math.cos(phi) + b * Math.sin(phi) - width) / (Math.sin(phi) * Math.cos(phi));
    if (length < best.length) best = { length, phi };
  }
  return best;
}

function headingAngle(heading) {
  return (heading * Math.PI) / 2;
}

export function keyframe(scene, footprint, frame) {
  if (frame.corner !== undefined) {
    const turn = scene.parts[frame.corner];
    const phi = (frame.phi * Math.PI) / 180;
    const [L, W] = footprint;
    const m = turnMargin(turn.a, turn.b, L, W, phi);
    const along = (L / 2) * Math.cos(phi) + (W / 2) * Math.sin(phi);
    const up = (L / 2) * Math.sin(phi) + (W / 2) * Math.cos(phi);
    const [dx, dy] = HEADINGS[turn.heading];
    const ex = -dy * turn.side;
    const ey = dx * turn.side;
    return { x: turn.outer[0] - dx * (m + along) + ex * (m + up), y: turn.outer[1] - dy * (m + along) + ey * (m + up), th: headingAngle(turn.heading) + turn.side * phi };
  }
  const part = scene.parts[frame.at];
  const [px, py] = part.to(mm(frame.along), mm(frame.across ?? "0 mm"));
  return { x: px, y: py, th: headingAngle(part.heading) + ((frame.turn ?? 0) * Math.PI) / 180 };
}

export function expand(scene, footprint, frames) {
  const poses = [];
  for (const frame of frames) {
    if (frame.sweep !== undefined) {
      for (let k = 0; k <= frame.steps; k++) poses.push(keyframe(scene, footprint, { corner: frame.sweep, phi: (90 * k) / frame.steps }));
    } else {
      poses.push(keyframe(scene, footprint, frame));
    }
  }
  for (let i = 1; i < poses.length; i++) {
    while (poses[i].th - poses[i - 1].th > Math.PI / 2) poses[i].th -= Math.PI;
    while (poses[i - 1].th - poses[i].th > Math.PI / 2) poses[i].th += Math.PI;
  }
  return poses;
}

export function witnessClears(scene, footprint, poses, { step = 4 } = {}) {
  const r = Math.hypot(footprint[0], footprint[1]) / 2;
  const margin = scene.tolerance + step / 2 + 0.01;
  let checked = 0;
  for (let i = 0; i + 1 < poses.length; i++) {
    const a = poses[i];
    const b = poses[i + 1];
    const span = Math.hypot(b.x - a.x, b.y - a.y) + r * Math.abs(b.th - a.th);
    const n = Math.max(1, Math.ceil(span / step));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const pose = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, th: a.th + (b.th - a.th) * t };
      checked += 1;
      if (!clearBy(scene, footprint, pose, margin)) return { clear: false, segment: i, t, checked };
    }
  }
  return { clear: true, checked };
}

export function sliceBlocked(scene, footprint, theta, centers, { grid = 20, sample = 10 } = {}) {
  const reach = (grid * Math.SQRT2) / 2;
  const [L, W] = footprint;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const xs = centers.map((r) => r[0]);
  const ys = centers.map((r) => r[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...centers.map((r) => r[1]));
  const x1 = Math.max(...centers.map((r) => r[2]));
  const y1 = Math.max(...centers.map((r) => r[3]));
  const nearCenters = (px, py) => centers.some((r) => Math.hypot(Math.max(r[0] - px, 0, px - r[2]), Math.max(r[1] - py, 0, py - r[3])) <= reach);
  let cells = 0;
  for (let cx = x0 + grid / 2; cx < x1 + grid; cx += grid) {
    for (let cy = y0 + grid / 2; cy < y1 + grid; cy += grid) {
      if (!nearCenters(cx, cy)) continue;
      cells += 1;
      let found = false;
      for (let u = -L / 2 + sample / 2; u < L / 2 && !found; u += sample) {
        for (let v = -W / 2 + sample / 2; v < W / 2 && !found; v += sample) {
          const depth = Math.min(L / 2 - Math.abs(u), W / 2 - Math.abs(v));
          if (depth <= reach) continue;
          if (!inRegion(scene, cx + u * c - v * s, cy + u * s + v * c)) found = true;
        }
      }
      if (!found) return { blocked: false, at: [cx, cy], cells };
    }
  }
  return { blocked: true, cells };
}

export function minorSide(footprint) {
  return Math.min(...footprint);
}

export function footprintOf(pkg) {
  const [, text, unit] = /^([\d.\s×x]+?)\s*(mm|cm|in)$/.exec(pkg.size.trim());
  const dims = text.split(/[×x]/).map((v) => Number(v.trim()) * PER_MM[unit]);
  if (dims.length !== 3 || dims.some((v) => !Number.isFinite(v))) return null;
  const pick = { flat: [0, 1], "on-side": [0, 2], "on-end": [1, 2] }[pkg.carry ?? "flat"];
  const footprint = pick.map((k) => dims[k]);
  return [Math.max(...footprint), Math.min(...footprint)];
}

export function parkedSolid(footprint, pose) {
  const c = Math.abs(Math.cos(pose.th));
  const s = Math.abs(Math.sin(pose.th));
  const hx = (footprint[0] / 2) * c + (footprint[1] / 2) * s;
  const hy = (footprint[0] / 2) * s + (footprint[1] / 2) * c;
  return [pose.x - hx, pose.y - hy, pose.x + hx, pose.y + hy];
}

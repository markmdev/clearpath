export function track(path, reach) {
  const poses = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const prev = poses[i - 1];
    let th = path[i].th;
    while (th - prev.th > Math.PI / 2) th -= Math.PI;
    while (prev.th - th > Math.PI / 2) th += Math.PI;
    poses.push({ x: path[i].x, y: path[i].y, th });
  }
  const at = [0];
  for (let i = 1; i < poses.length; i++) {
    const a = poses[i - 1];
    const b = poses[i];
    at.push(at[i - 1] + Math.hypot(b.x - a.x, b.y - a.y) + reach * Math.abs(b.th - a.th));
  }
  return { poses, at, length: at[at.length - 1], reach };
}

export function poseAt(line, s) {
  const { poses, at } = line;
  if (s <= 0) return { ...poses[0], segment: 0, t: 0 };
  if (s >= line.length) return { ...poses[poses.length - 1], segment: poses.length - 2, t: 1 };
  let lo = 0;
  let hi = at.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (at[mid] <= s) lo = mid;
    else hi = mid;
  }
  const span = at[hi] - at[lo];
  const t = span > 0 ? (s - at[lo]) / span : 0;
  const a = poses[lo];
  const b = poses[hi];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, th: a.th + (b.th - a.th) * t, segment: lo, t };
}

export function distanceAt(line, segment, t) {
  return line.at[segment] + (line.at[segment + 1] - line.at[segment]) * t;
}

export function firstVisible(line, bounds, margin) {
  for (let i = 0; i < line.poses.length; i++) {
    const p = line.poses[i];
    if (p.x > bounds.x0 - margin && p.x < bounds.x1 + margin && p.y > bounds.y0 - margin && p.y < bounds.y1 + margin) {
      if (i === 0) return 0;
      const a = line.poses[i - 1];
      const inside = (q) => q.x > bounds.x0 - margin && q.x < bounds.x1 + margin && q.y > bounds.y0 - margin && q.y < bounds.y1 + margin;
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        if (inside({ x: a.x + (p.x - a.x) * mid, y: a.y + (p.y - a.y) * mid })) hi = mid;
        else lo = mid;
      }
      return distanceAt(line, i - 1, hi);
    }
  }
  return 0;
}

export function corners(pose, length, width) {
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  const hl = length / 2;
  const hw = width / 2;
  return [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]].map(([u, v]) => [pose.x + u * c - v * s, pose.y + u * s + v * c]);
}

export function overlaps(a, b) {
  for (const poly of [a, b]) {
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % 4];
      const nx = y0 - y1;
      const ny = x1 - x0;
      const project = (q) => q.map(([x, y]) => x * nx + y * ny);
      const pa = project(a);
      const pb = project(b);
      if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
    }
  }
  return true;
}

export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const clamp01 = (t) => Math.max(0, Math.min(1, t));

export function travel(line, from, speed, settle) {
  const span = Math.max(0, line.length - from);
  const ease = Math.min(settle, span);
  const cruise = span - ease;
  return {
    duration: ((cruise + 2 * ease) / speed) * 1000,
    at(ms) {
      const run = (Math.max(0, ms) / 1000) * speed;
      if (run <= cruise) return from + run;
      const u = ease > 0 ? clamp01((run - cruise) / (2 * ease)) : 1;
      return from + cruise + ease * (1 - (1 - u) ** 2);
    },
  };
}

export function schedule(lines, sizes, starts, speed, settle, { gap = 100, step = 20 } = {}) {
  const motions = lines.map((line, i) => travel(line, starts[i], speed, settle));
  const offsets = [0];
  for (let k = 1; k < lines.length; k++) {
    let offset = offsets[k - 1] + gap;
    while (clashes(k, offset)) offset += gap;
    offsets.push(offset);
  }
  return { motions, offsets };

  function clashes(k, offset) {
    const end = offset + motions[k].duration;
    for (let ms = offset; ms <= end; ms += step) {
      const mine = corners(poseAt(lines[k], motions[k].at(ms - offset)), ...sizes[k]);
      for (let j = 0; j < k; j++) {
        const local = ms - offsets[j];
        const theirs = corners(poseAt(lines[j], motions[j].at(Math.max(0, local))), ...sizes[j]);
        if (local >= 0 && overlaps(mine, theirs)) return true;
      }
    }
    return false;
  }
}

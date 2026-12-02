import { corners } from "./motion.js";

const INK = "#22282c";
const PAPER = "#fbf8f1";
const POCHE = "#e6dfcf";
const HATCH = "rgba(120, 108, 86, 0.38)";
const GRID = "rgba(96, 124, 138, 0.13)";
const KRAFT = "#dcc196";
const KRAFT_EDGE = "#6d4c25";
const JAM = "#8c3a14";
const FIT = "#2d6a4f";
const FABRIC = "#e2d8c3";

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
  }

  resize() {
    const box = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = box.width;
    this.height = box.height;
    this.canvas.width = Math.round(box.width * this.dpr);
    this.canvas.height = Math.round(box.height * this.dpr);
  }

  frame(view, pad) {
    const w = view.x1 - view.x0;
    const h = view.y1 - view.y0;
    const k = Math.min((this.width - pad.left - pad.right) / w, (this.height - pad.top - pad.bottom) / h);
    const cx = (view.x0 + view.x1) / 2;
    const cy = (view.y0 + view.y1) / 2;
    const ox = pad.left + (this.width - pad.left - pad.right) / 2;
    const oy = pad.top + (this.height - pad.top - pad.bottom) / 2;
    return { k, toScreen: (x, y) => [ox + (x - cx) * k, oy - (y - cy) * k], cx, cy, ox, oy };
  }

  draw(scene, camera, layers) {
    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = POCHE;
    ctx.fillRect(0, 0, this.width, this.height);
    this.hatch(14, HATCH, 1);
    const world = () => ctx.setTransform(dpr * camera.k, 0, 0, -dpr * camera.k, dpr * (camera.ox - camera.cx * camera.k), dpr * (camera.oy + camera.cy * camera.k));
    world();
    ctx.beginPath();
    for (const rect of scene.rects) rectPath(ctx, rect);
    ctx.fillStyle = PAPER;
    ctx.fill();
    ctx.save();
    ctx.clip();
    this.grid(camera, 500);
    ctx.restore();

    world();
    ctx.lineCap = "square";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.2 / camera.k;
    ctx.beginPath();
    for (const [[x0, y0], [x1, y1]] of scene.segments) {
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    }
    ctx.stroke();
    this.door(scene, camera, layers.leafRemoved);
    const covers = (layers.boxes ?? []).map((item) => {
      const points = corners(item.pose, item.length, item.width).map(([x, y]) => camera.toScreen(x, y));
      const xs = points.map((p) => p[0]);
      const ys = points.map((p) => p[1]);
      return { alpha: item.alpha, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    });
    this.roomLabels(scene, camera, covers);

    for (const trace of layers.traces ?? []) this.trace(camera, trace);
    for (const item of layers.boxes ?? []) this.box(camera, item);
    if (layers.contact) this.contact(camera, layers.contact);
    for (const item of layers.boxes ?? []) if (item.tag && item.alpha > 0.4) this.tag(camera, item);
  }

  hatch(spacing, color, width) {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let d = -this.height; d < this.width; d += spacing) {
      ctx.moveTo(d, this.height);
      ctx.lineTo(d + this.height, 0);
    }
    ctx.stroke();
    ctx.restore();
  }

  grid(camera, every) {
    const { ctx } = this;
    const [wx0, wy1] = inverse(camera, 0, 0);
    const [wx1, wy0] = inverse(camera, this.width, this.height);
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1 / camera.k;
    ctx.beginPath();
    for (let x = Math.floor(wx0 / every) * every; x <= wx1; x += every) {
      ctx.moveTo(x, wy0);
      ctx.lineTo(x, wy1);
    }
    for (let y = Math.floor(wy0 / every) * every; y <= wy1; y += every) {
      ctx.moveTo(wx0, y);
      ctx.lineTo(wx1, y);
    }
    ctx.stroke();
  }

  door(scene, camera, removed) {
    const { ctx } = this;
    const leaf = scene.holes.find((h) => /leaf/i.test(h.label));
    const door = scene.elements.find((e) => e.kind === "door");
    if (!door) return;
    if (leaf && !removed) {
      ctx.beginPath();
      rectPath(ctx, leaf.corners);
      ctx.fillStyle = "#b99868";
      ctx.fill();
      ctx.lineWidth = 1.4 / camera.k;
      ctx.strokeStyle = INK;
      ctx.stroke();
      const xs = leaf.corners.map((p) => p[0]);
      const ys = leaf.corners.map((p) => p[1]);
      const hinge = [Math.min(...xs), Math.max(...ys)];
      const reach = Math.max(...xs) - Math.min(...xs);
      ctx.beginPath();
      ctx.setLineDash([6 / camera.k, 5 / camera.k]);
      ctx.arc(hinge[0], hinge[1], reach, -Math.PI / 2, 0);
      ctx.lineWidth = 1 / camera.k;
      ctx.strokeStyle = "rgba(34, 40, 44, 0.5)";
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  roomLabels(scene, camera, boxes = []) {
    const { ctx, dpr } = this;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `600 ${camera.k > 0.1 ? 11 : 10}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = "rgba(34, 40, 44, 0.46)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const element of scene.elements) {
      const name = { room: element.label, straight: element.label }[element.kind];
      if (!name || !["Living room", "Inner hall", "Entry hall"].includes(name)) continue;
      const [x, y] = camera.toScreen((element.origin[0] + element.end[0]) / 2, (element.origin[1] + element.end[1]) / 2);
      const [ex, ey] = camera.toScreen(element.end[0], element.end[1]);
      const [ox, oy] = camera.toScreen(element.origin[0], element.origin[1]);
      const upright = element.kind !== "room" && Math.abs(ey - oy) > Math.abs(ex - ox);
      ctx.letterSpacing = "0.12em";
      const width = ctx.measureText(name.toUpperCase()).width;
      if (width > Math.hypot(ex - ox, ey - oy) - 24) continue;
      const half = upright ? [8, width / 2 + 6] : [width / 2 + 6, 8];
      if (boxes.some((box) => box.alpha > 0 && box.x0 < x + half[0] && box.x1 > x - half[0] && box.y0 < y + half[1] && box.y1 > y - half[1])) continue;
      ctx.save();
      ctx.translate(x, y);
      if (upright) ctx.rotate(-Math.PI / 2);
      ctx.fillText(name.toUpperCase(), 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  trace(camera, { points, alpha }) {
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.setLineDash([2 / camera.k, 7 / camera.k]);
    ctx.lineCap = "round";
    ctx.lineWidth = 2 / camera.k;
    ctx.strokeStyle = FIT;
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    ctx.restore();
  }

  box(camera, item) {
    const { ctx } = this;
    if (item.alpha <= 0) return;
    const { pose, length, width } = item;
    ctx.save();
    ctx.globalAlpha = item.alpha;
    ctx.translate(pose.x, pose.y);
    ctx.rotate(pose.th);
    const hl = length / 2;
    const hw = width / 2;
    const carton = 1 - (item.assembled ?? 0);
    if (carton > 0) {
      ctx.globalAlpha = item.alpha * carton;
      ctx.fillStyle = KRAFT;
      ctx.fillRect(-hl, -hw, length, width);
      ctx.fillStyle = "rgba(255, 248, 230, 0.55)";
      ctx.fillRect(-hl, -width * 0.06, length, width * 0.12);
    }
    ctx.globalAlpha = item.alpha;
    sofa(ctx, hl, hw, item.piece, camera, item.assembled ?? 0);
    if (carton > 0) {
      ctx.globalAlpha = item.alpha * carton;
      ctx.lineWidth = 2 / camera.k;
      ctx.strokeStyle = item.jam > 0 ? JAM : item.fit ? FIT : KRAFT_EDGE;
      ctx.strokeRect(-hl, -hw, length, width);
    }
    if (item.jam > 0) {
      ctx.globalAlpha = item.alpha * item.jam;
      ctx.beginPath();
      ctx.rect(-hl, -hw, length, width);
      ctx.clip();
      ctx.strokeStyle = JAM;
      ctx.lineWidth = 2.2 / camera.k;
      ctx.beginPath();
      const step = 11 / camera.k;
      for (let d = -hl - width; d < hl + width; d += step) {
        ctx.moveTo(d, -hw);
        ctx.lineTo(d + width, hw);
      }
      ctx.stroke();
    }
    ctx.restore();
    if (item.number) {
      const [sx, sy] = camera.toScreen(pose.x, pose.y);
      const c = this.ctx;
      c.save();
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      c.globalAlpha = item.alpha * (1 - (item.assembled ?? 0));
      c.beginPath();
      c.arc(sx, sy, 10, 0, Math.PI * 2);
      c.fillStyle = PAPER;
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = item.fit ? FIT : KRAFT_EDGE;
      c.stroke();
      c.fillStyle = INK;
      c.font = "700 12px ui-sans-serif, system-ui, -apple-system, sans-serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(String(item.number), sx, sy + 0.5);
      c.restore();
    }
  }

  tag(camera, item) {
    const { ctx, dpr } = this;
    const points = corners(item.pose, item.length, item.width).map(([x, y]) => camera.toScreen(x, y));
    const top = Math.min(...points.map((p) => p[1]));
    const cx = points.reduce((s, p) => s + p[0], 0) / 4;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = Math.min(1, item.alpha);
    ctx.font = "650 13px ui-sans-serif, system-ui, -apple-system, sans-serif";
    const text = item.tag;
    const w = ctx.measureText(text).width + 18;
    const x = Math.max(6, Math.min(this.width - w - 6, cx - w / 2));
    const y = Math.max(6, top - 34);
    ctx.fillStyle = INK;
    ctx.beginPath();
    roundRect(ctx, x, y, w, 24, 12);
    ctx.fill();
    ctx.fillStyle = PAPER;
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + 9, y + 12.5);
    ctx.restore();
  }

  contact(camera, { point, strength }) {
    const { ctx, dpr } = this;
    const [x, y] = camera.toScreen(point[0], point[1]);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = strength;
    const r = 7 + 7 * strength;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    for (const a of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
      ctx.moveTo(x + Math.cos(a) * (r + 3), y + Math.sin(a) * (r + 3));
      ctx.lineTo(x + Math.cos(a) * (r + 10), y + Math.sin(a) * (r + 10));
    }
    ctx.stroke();
    ctx.fillStyle = JAM;
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function sofa(ctx, hl, hw, piece = "whole", camera, assembled) {
  const inset = assembled > 0 ? Math.min(hl, hw) * 0.08 * (1 - assembled) : Math.min(hl, hw) * 0.12;
  const x0 = -hl + inset;
  const x1 = hl - inset;
  const y0 = -hw + inset;
  const y1 = hw - inset;
  const depth = y1 - y0;
  const back = depth * 0.26;
  const arm = Math.min((x1 - x0) * 0.12, depth * 0.3);
  const leftArm = piece === "whole" || piece === "left";
  const rightArm = piece === "whole" || piece === "right";
  ctx.lineWidth = 1.6 / camera.k;
  ctx.strokeStyle = `rgba(34, 40, 44, ${0.55 + 0.35 * assembled})`;
  ctx.fillStyle = assembled > 0 ? FABRIC : "rgba(255, 252, 244, 0.5)";
  const r = Math.min(depth * 0.1, 40);
  ctx.beginPath();
  roundRect(ctx, x0, y0, x1 - x0, back, r);
  ctx.fill();
  ctx.stroke();
  if (leftArm) {
    ctx.beginPath();
    roundRect(ctx, x0, y0, arm, depth, r);
    ctx.fill();
    ctx.stroke();
  }
  if (rightArm) {
    ctx.beginPath();
    roundRect(ctx, x1 - arm, y0, arm, depth, r);
    ctx.fill();
    ctx.stroke();
  }
  const s0 = leftArm ? x0 + arm : x0;
  const s1 = rightArm ? x1 - arm : x1;
  const seats = piece === "whole" ? 3 : 1;
  const seat = (s1 - s0) / seats;
  for (let i = 0; i < seats; i++) {
    ctx.beginPath();
    roundRect(ctx, s0 + i * seat + inset * 0.15, y0 + back + inset * 0.1, seat - inset * 0.3, depth - back - inset * 0.2, r * 0.8);
    ctx.fill();
    ctx.stroke();
  }
}

function rectPath(ctx, points) {
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  ctx.closePath();
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.roundRect(x, y, w, h, rr);
}

function inverse(camera, sx, sy) {
  return [camera.cx + (sx - camera.ox) / camera.k, camera.cy - (sy - camera.oy) / camera.k];
}

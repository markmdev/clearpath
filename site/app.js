import { Engine } from "../runtime/engine.js";
import { OtariConnect } from "../runtime/otari-connect.js";
import { loadTabByokSetup } from "../runtime/byok.js";
import { askForAnotherWay, briefFor, linkedPeer } from "./ask.js";
import { SAMPLE_ONE_BOX, SAMPLE_PRODUCT, SAMPLE_SWAP, sampleHome } from "./sample.js";
import { Stage } from "./stage.js";
import { clamp01, corners, distanceAt, easeInOut, firstVisible, poseAt, schedule, track } from "./motion.js";

const $ = (id) => document.getElementById(id);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const stage = new Stage($("stage"));
const worker = new Worker(new URL("./fit-worker.js", import.meta.url), { type: "module" });
const waiting = new Map();
let sequence = 0;
worker.onmessage = ({ data }) => {
  waiting.get(data.id)?.(data);
  waiting.delete(data.id);
};
const runFit = (home, packages) => new Promise((resolve) => {
  const id = ++sequence;
  waiting.set(id, resolve);
  worker.postMessage({ id, home, packages });
});

const APPROACH_MS = 2000;
const SWAP_SPEED = 4500;
const CONSENT_ITEM = "clearpath-consented-peer";

const state = {
  leafRemoved: false,
  home: sampleHome(),
  plan: null,
  one: null,
  swap: null,
  timeline: null,
  raf: 0,
  phase: "loading",
  askBusy: false,
};

function bounds(points, pad = 0) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { x0: Math.min(...xs) - pad, x1: Math.max(...xs) + pad, y0: Math.min(...ys) - pad, y1: Math.max(...ys) + pad };
}

function views(plan, contactPose, footprint) {
  const doorAt = plan.elements.findIndex((e) => e.kind === "door");
  const turnAt = plan.elements.findIndex((e) => e.kind === "turn");
  const after = plan.rects.slice(Math.max(0, doorAt)).flat();
  const full = bounds(after, 260);
  const near = plan.rects.slice(Math.max(0, doorAt), turnAt + 1).flat();
  const jamPoints = contactPose ? [...near, ...corners(contactPose, ...footprint)] : near;
  return { full, jam: bounds(jamPoints, 420) };
}

function mix(a, b, t) {
  return { x0: a.x0 + (b.x0 - a.x0) * t, x1: a.x1 + (b.x1 - a.x1) * t, y0: a.y0 + (b.y0 - a.y0) * t, y1: a.y1 + (b.y1 - a.y1) * t };
}

function padding() {
  return innerWidth < 760 ? { left: 14, right: 14, top: 46, bottom: 14 } : { left: 48, right: 48, top: 64, bottom: 40 };
}

function reach(footprint) {
  return Math.hypot(footprint[0], footprint[1]) / 2;
}

function pieces(results) {
  if (results.length === 1) return [{ piece: "whole", flip: false }];
  const room = state.plan.rects.at(-1);
  const box = bounds(room);
  const finals = results.map((r) => r.path.at(-1));
  const cx = finals.reduce((s, p) => s + p.x, 0) / finals.length;
  const cy = finals.reduce((s, p) => s + p.y, 0) / finals.length;
  const along = finals.map((p) => (p.x - cx) * Math.cos(p.th) + (p.y - cy) * Math.sin(p.th));
  const hi = Math.max(...along);
  const lo = Math.min(...along);
  return finals.map((p, i) => {
    const piece = Math.abs(along[i] - hi) < 1 && hi > 1 ? "right" : Math.abs(along[i] - lo) < 1 && lo < -1 ? "left" : "middle";
    const vx = -Math.sin(p.th);
    const vy = Math.cos(p.th);
    const room = (sign) => {
      let d = 0;
      while (d < 6000) {
        const x = p.x + sign * vx * d;
        const y = p.y + sign * vy * d;
        if (x < box.x0 || x > box.x1 || y < box.y0 || y > box.y1) break;
        d += 20;
      }
      return d;
    };
    return { piece, flip: room(1) < room(-1) };
  });
}

function jamTimeline(pkg, { tag, settled = () => setPhase("jam") }) {
  const footprint = pkg.footprint;
  const line = track(pkg.attempt, reach(footprint));
  const contact = pkg.contact;
  const hit = contact ? distanceAt(line, contact.segment, contact.t) : line.length;
  const from = Math.max(0, hit - 1900);
  const v = views(state.plan, contact ? poseAt(line, hit) : null, footprint);
  return {
    duration: APPROACH_MS + 420,
    events: [[APPROACH_MS, settled]],
    layers(t) {
      const moving = clamp01(t / APPROACH_MS);
      const after = t - APPROACH_MS;
      const recoil = after > 0 && after < 180 ? Math.sin((Math.PI * after) / 180) * 28 * (1 - after / 180) : 0;
      const pose = poseAt(line, from + (hit - from) * moving - recoil);
      const jam = contact ? clamp01(after / 220) : 0;
      return {
        view: v.jam,
        boxes: [{ pose, length: footprint[0], width: footprint[1], piece: "whole", alpha: 1, jam, tag }],
        contact: contact?.point && after >= 0 ? { point: contact.point, strength: clamp01(after / 160) } : null,
      };
    },
  };
}

function fitTimeline(fit, { from, labels, numbered = true, settled = () => setPhase("fit") }) {
  const results = fit.packages;
  const footprints = results.map((r) => r.footprint);
  const lines = results.map((r) => track(r.path, reach(r.footprint)));
  const v = views(state.plan, from?.pose ?? null, from?.footprint ?? [0, 0]);
  const starts = lines.map((line, i) => firstVisible(line, v.full, reach(footprints[i])));
  const plan = schedule(lines, footprints, starts, SWAP_SPEED, 700, { gap: 120 });
  const lead = from ? 280 : 0;
  const travelEnd = lead + Math.max(...plan.motions.map((m, i) => plan.offsets[i] + m.duration));
  const shape = pieces(results);
  const assemble = results.length > 1 ? 550 : 0;
  return {
    duration: travelEnd + assemble + 100,
    events: [[travelEnd + assemble, settled]],
    layers(t) {
      const camera = from ? easeInOut(clamp01(t / 1300)) : 1;
      const boxes = [];
      if (from && t < 420) {
        boxes.push({ pose: from.pose, length: from.footprint[0], width: from.footprint[1], piece: "whole", alpha: 1 - clamp01(t / 420), jam: 1 });
      }
      const built = clamp01((t - travelEnd) / Math.max(1, assemble));
      results.forEach((r, i) => {
        const local = t - lead - plan.offsets[i];
        if (local < 0) return;
        const pose = poseAt(lines[i], plan.motions[i].at(local));
        boxes.push({
          pose, length: footprints[i][0], width: footprints[i][1], alpha: clamp01(local / 160),
          piece: shape[i].piece, flip: shape[i].flip, number: numbered && results.length > 1 ? i + 1 : null,
          fit: true, assembled: built, tag: labels?.[i] && local < plan.motions[i].duration ? labels[i] : null,
        });
      });
      return {
        view: from ? mix(v.jam, v.full, camera) : v.full,
        boxes,
        contact: from && t < 420 && from.point ? { point: from.point, strength: 1 - clamp01(t / 420) } : null,
        traces: reduced.matches ? lines.map((line, i) => ({ points: line.poses.slice(Math.max(0, line.at.findIndex((a) => a >= starts[i]) - 1)), alpha: 0.7 })) : [],
      };
    },
  };
}

function play(timeline) {
  cancelAnimationFrame(state.raf);
  state.timeline = { ...timeline, start: performance.now(), fired: 0 };
  if (reduced.matches) {
    state.timeline.start -= timeline.duration;
    tick(performance.now());
    return;
  }
  state.raf = requestAnimationFrame(tick);
}

function tick(now) {
  const timeline = state.timeline;
  if (!timeline) return;
  const t = Math.min(now - timeline.start, timeline.duration);
  paint(t);
  while (timeline.fired < timeline.events.length && t >= timeline.events[timeline.fired][0]) {
    timeline.events[timeline.fired][1]();
    timeline.fired += 1;
  }
  if (t < timeline.duration) state.raf = requestAnimationFrame(tick);
  else state.raf = 0;
}

function paint(t = state.timeline ? Math.min(performance.now() - state.timeline.start, state.timeline.duration) : 0) {
  if (!state.plan || !state.timeline) return;
  const layers = state.timeline.layers(t);
  const camera = stage.frame(layers.view, padding());
  stage.draw(state.plan, camera, { ...layers, leafRemoved: state.leafRemoved });
}

const COPY = {
  loading: { headline: "Will one big box get round this corner?", detail: "Sample walk-up flat. The shopper's sofa arrives in one carton." },
  approach: { headline: "Will one big box get round this corner?", detail: "Sample walk-up flat. The sofa arrives in one carton, carried on its side." },
  jam: { headline: "This box jams", detail: "It hits the outer wall at the hall corner. No angle gets it round." },
  swap: { headline: "Three smaller boxes", detail: "The same sofa, packed as three sections, takes the same turn." },
  fit: { headline: "These boxes fit this turn", detail: "Each section clears the walls on its whole way in, then the sofa clips together in the room." },
};

function setPhase(phase) {
  state.phase = phase;
  document.body.dataset.phase = phase;
  const copy = COPY[phase];
  if (copy) {
    $("headline").textContent = copy.headline;
    $("detail").textContent = phase === "fit" && state.swap ? `${copy.detail.replace("clears the walls", `clears the walls by at least ${Math.min(...state.swap.packages.map((p) => p.clearance))} mm`)}` : copy.detail;
  }
  renderOptions();
  $("stage-tag").textContent = "Three smaller boxes";
  $("stage-tag").hidden = !(phase === "swap" || phase === "fit");
  $("stage").setAttribute("aria-label", canvasLabel());
}

function renderOptions() {
  const one = state.one;
  const jammed = state.phase !== "loading" && state.phase !== "approach";
  setStatus("one", !one || !jammed ? { tone: "pending", text: "Checking the route…" }
    : one.verdict === "blocked" ? { tone: "jam", text: "Jams at the hall corner" }
    : one.verdict === "fits" ? { tone: "fit", text: "Fits this measured route" }
    : { tone: "pending", text: "Fit not verified" });
  const swap = state.swap;
  setStatus("three", !swap ? { tone: "idle", text: "Not tried yet" }
    : state.phase === "swap" ? { tone: "pending", text: "Taking the same turn…" }
    : swap.verdict === "fits" ? { tone: "fit", text: `Fits this measured route · ${Math.min(...swap.packages.map((p) => p.clearance))} mm to spare` }
    : swap.verdict === "blocked" ? { tone: "jam", text: "Blocked" } : { tone: "pending", text: "Fit not verified" });
  $("swap").hidden = !(state.phase === "jam");
  $("replay").hidden = !(state.phase === "fit" || state.phase === "offer");
}

function setStatus(which, { tone, text }) {
  const row = $(`option-${which}`);
  row.dataset.tone = tone;
  $(`${which}-status`).textContent = text;
}

function canvasLabel() {
  if (state.phase === "jam") return "Floor plan: the one big sofa box is stuck against the outer wall at the hall corner.";
  if (state.phase === "fit") return "Floor plan: three smaller boxes went round the hall corner and the sofa is assembled in the living room.";
  if (state.phase === "swap") return "Floor plan: three smaller boxes are moving round the hall corner.";
  return "Floor plan: one big sofa box is moving along the hall toward a corner.";
}

function doorReadout(plan) {
  const door = plan.elements.find((e) => e.kind === "door");
  const open = Math.min(...plan.gates.filter((g) => g.label === door.label).map((g) => g.open));
  $("door-readout").textContent = `${door.label}: ${open} mm clear`;
}

async function checkOne() {
  const result = await runFit(state.home, SAMPLE_ONE_BOX);
  state.plan = result.plan;
  state.one = result.fit.packages[0];
  doorReadout(result.plan);
  return result;
}

async function start() {
  await checkOne();
  setPhase("approach");
  stage.resize();
  play(jamTimeline(state.one, { tag: "One big box" }));
}

async function trySwap() {
  $("swap").disabled = true;
  const result = await runFit(state.home, SAMPLE_SWAP);
  state.swap = result.fit;
  $("swap").disabled = false;
  setPhase("swap");
  const one = state.one;
  const line = track(one.attempt, reach(one.footprint));
  const pose = one.contact ? poseAt(line, distanceAt(line, one.contact.segment, one.contact.t)) : one.attempt.at(-1);
  if (result.fit.verdict !== "fits") {
    setPhase("fit");
    return;
  }
  play(fitTimeline(result.fit, { from: { pose, footprint: one.footprint, point: one.contact?.point }, }));
}

function replay() {
  setPhase("approach");
  play(jamTimeline(state.one, { tag: "One big box" }));
}

async function toggleLeaf() {
  state.leafRemoved = $("leaf").checked;
  state.home = sampleHome({ leafRemoved: state.leafRemoved });
  await checkOne();
  const phase = state.phase;
  if (phase === "fit" || phase === "swap") {
    const result = await runFit(state.home, SAMPLE_SWAP);
    state.swap = result.fit;
    const timeline = fitTimeline(result.fit, {});
    state.timeline = { ...timeline, start: performance.now() - timeline.duration, fired: timeline.events.length };
    cancelAnimationFrame(state.raf);
    setPhase("fit");
  } else {
    const timeline = jamTimeline(state.one, { tag: "One big box" });
    state.timeline = { ...timeline, start: performance.now() - timeline.duration, fired: timeline.events.length };
    cancelAnimationFrame(state.raf);
    setPhase("jam");
  }
  paint();
}

const ASK_STEPS = {
  contacting: "Fetching SplitBox's published agent…",
  asking: "SplitBox's agent is choosing a packing…",
  checking: "Checking every box on your route, here in this tab…",
};

function askStatus(html, tone = "") {
  const box = $("ask-result");
  box.hidden = false;
  box.dataset.tone = tone;
  box.replaceChildren(...html);
}

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

function consentCard({ host, brief }) {
  const dialog = $("consent");
  $("consent-host").textContent = host;
  $("consent-brief").textContent = brief;
  $("consent-choice").hidden = false;
  $("consent-key").hidden = true;
  dialog.showModal();
  return new Promise((resolve) => {
    const finish = (decision) => {
      dialog.removeEventListener("close", onClose);
      $("consent-allow").onclick = null;
      $("consent-deny").onclick = null;
      resolve(decision);
    };
    const onClose = () => finish("deny");
    dialog.addEventListener("close", onClose);
    $("consent-deny").onclick = () => {
      dialog.removeEventListener("close", onClose);
      dialog.close();
      finish("deny");
    };
    $("consent-allow").onclick = () => {
      dialog.removeEventListener("close", onClose);
      finish("allow");
    };
  });
}

function keyStep() {
  const dialog = $("consent");
  $("consent-choice").hidden = true;
  $("consent-key").hidden = false;
  $("key-note").textContent = "";
  return new Promise((resolve) => {
    const done = (setup) => {
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      resolve(setup);
    };
    const onClose = () => done(null);
    dialog.addEventListener("close", onClose);
    $("key-connect").onclick = () => OtariConnect.connect((text) => { $("key-note").textContent = text; });
    $("key-form").onsubmit = (event) => {
      event.preventDefault();
      const key = $("key-input").value.trim();
      if (!key) return;
      OtariConnect.saveKey(key);
      $("key-input").value = "";
      done(loadTabByokSetup());
    };
    $("key-cancel").onclick = () => done(null);
  });
}

async function askSplitBox() {
  if (state.askBusy) return;
  state.askBusy = true;
  $("ask").disabled = true;
  try {
    const scout = new Engine({ originUrl: location.origin });
    await scout.loadTop();
    const peer = linkedPeer(scout);
    if (!peer) {
      askStatus([el("p", { textContent: "No seller is linked to ClearPath." })], "warn");
      return;
    }
    const brief = briefFor(SAMPLE_PRODUCT);
    const host = new URL(peer.origin).host;
    const remembered = sessionStorage.getItem(CONSENT_ITEM) === peer.origin;
    const decision = remembered ? "allow" : await consentCard({ host, brief });
    if (decision !== "allow") {
      askStatus([el("p", { className: "ask-headline", textContent: "SplitBox wasn't contacted." }), el("p", { textContent: "Nothing left this tab." })], "quiet");
      return;
    }
    sessionStorage.setItem(CONSENT_ITEM, peer.origin);
    let setup = loadTabByokSetup();
    if (!setup.key) setup = await keyStep();
    else if ($("consent").open) $("consent").close();
    if (!setup?.key) {
      askStatus([el("p", { className: "ask-headline", textContent: "SplitBox wasn't contacted." }), el("p", { textContent: "Connect an Otari account to run SplitBox's agent." })], "quiet");
      return;
    }
    await runAsk({ peer, brief, setup });
  } finally {
    state.askBusy = false;
    $("ask").disabled = false;
  }
}

async function runAsk({ peer, brief, setup }) {
  const started = performance.now();
  askStatus([el("p", { className: "ask-step", textContent: ASK_STEPS.contacting })]);
  const engine = new Engine({ originUrl: location.origin, byokKey: setup.key, routerOverride: setup.router || OtariConnect.routerFor(setup.key), sandboxWorkerUrl: new URL("../runtime/sandbox-worker.js", import.meta.url).href });
  const result = await askForAnotherWay({
    engine,
    product: SAMPLE_PRODUCT,
    home: state.home,
    consent: async (info) => (info.origin === peer.origin && info.brief === brief ? "allow" : "deny"),
    check: async (home, packages) => (await runFit(home, packages)).fit,
    onStep: (step) => askStatus([el("p", { className: "ask-step", textContent: ASK_STEPS[step] })]),
  });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (result.status === "unavailable") {
    askStatus([el("p", { className: "ask-headline", textContent: "SplitBox's agent didn't answer." }), el("p", { textContent: result.reason })], "warn");
    return;
  }
  if (result.status === "refused") {
    askStatus([
      el("p", { className: "ask-headline", textContent: "ClearPath turned down SplitBox's answer." }),
      el("ul", {}, ...result.refusals.map((text) => el("li", { textContent: text }))),
    ], "jam");
    return;
  }
  showOffer(result, seconds);
}

function showOffer({ offer, fit }, seconds) {
  const fits = fit.verdict === "fits";
  const blocked = fit.packages.find((p) => p.verdict === "blocked");
  const delivery = { confirmed: "Home delivery is in SplitBox's records.", unconfirmed: "Home delivery comes from SplitBox's notes, not its records.", "not offered": "SplitBox doesn't deliver this packing to the home." }[offer.delivery];
  askStatus([
    el("p", { className: "ask-headline", textContent: `${offer.publisher} offers: ${offer.mode.label}` }),
    el("p", { className: `ask-verdict tone-${fits ? "fit" : "jam"}`, textContent: fits ? `✓ ${offer.packages.length === 1 ? "This box fits" : "These boxes fit"} your route` : `✕ ${blocked?.label ?? "A box"} is blocked on your route` }),
    ...offer.evidence.filter((e) => e.found).slice(0, 1).map((e) => el("blockquote", { textContent: `“${e.quote}”` }, el("cite", { textContent: ` ${offer.publisher} note ${e.note}` }))),
    el("p", { className: "ask-meta", textContent: `${delivery} Answered in ${seconds} s.` }),
  ], fits ? "fit" : "jam");
  state.phase = "offer";
  document.body.dataset.phase = "offer";
  $("headline").textContent = fits ? `${offer.publisher}'s ${offer.packages.length === 1 ? "box fits" : "boxes fit"} this turn` : `${offer.publisher}'s ${offer.packages.length === 1 ? "box jams" : "boxes jam"}`;
  $("detail").textContent = `${offer.mode.label}, checked on your route here in this tab.`;
  renderOptions();
  $("stage-tag").textContent = offer.mode.label;
  $("stage-tag").hidden = false;
  if (fits) play(fitTimeline(fit, { labels: [offer.mode.label], settled: () => {} }));
  else if (blocked) play(jamTimeline(blocked, { tag: blocked.label, settled: () => {} }));
}

async function boot() {
  $("swap").addEventListener("click", trySwap);
  $("replay").addEventListener("click", replay);
  $("leaf").addEventListener("change", toggleLeaf);
  $("ask").addEventListener("click", askSplitBox);
  new ResizeObserver(() => {
    stage.resize();
    paint();
  }).observe($("stage"));
  setPhase("loading");
  const connected = await OtariConnect.finish();
  if (connected) askStatus([el("p", { textContent: connected.message })], connected.status === "connected" ? "quiet" : "warn");
  await start();
}

boot();

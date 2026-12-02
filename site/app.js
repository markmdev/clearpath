import { Engine } from "../runtime/engine.js";
import { OtariConnect } from "../runtime/otari-connect.js";
import { askForAnotherWay, briefFor, linkSeller } from "./ask.js";
import { TabConsent, approveAsk } from "./consent.js";
import { finishConnect, forgetKey, keepKey, tabKey } from "./key.js";
import { DIMENSION_LIMITS, SAMPLE_DIMENSIONS, SAMPLE_ONE_BOX, SAMPLE_SWAP, dimensionProblem, sampleHome } from "./sample.js";
import { SELLERS, productFor, sellerFor } from "./sellers.js";
import { Stage } from "./stage.js";
import { present } from "./verdict.js";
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
const SELLER_ITEM = "clearpath-seller";
const FINISH_ITEM = "clearpath-finish";
const consents = new TabConsent();
const MM_PER_IN = 25.4;

const state = {
  leafRemoved: false,
  dimensions: { ...SAMPLE_DIMENSIONS },
  units: "mm",
  home: sampleHome(),
  plan: null,
  one: null,
  swap: null,
  offer: null,
  view: "one",
  timeline: null,
  raf: 0,
  phase: "loading",
  askBusy: false,
  checkSeq: 0,
  seller: sellerFor(new URLSearchParams(location.search).get("seller") ?? sessionStorage.getItem(SELLER_ITEM)),
  finish: new URLSearchParams(location.search).get("finish") ?? sessionStorage.getItem(FINISH_ITEM),
  invalid: null,
  ready: null,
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
  if (innerWidth < 760) return { left: 14, right: 14, top: 46, bottom: 14 };
  return { left: $("dims").hidden ? 48 : 420, right: 48, top: 64, bottom: 40 };
}

function reach(footprint) {
  return Math.hypot(footprint[0], footprint[1]) / 2;
}

function pieces(results) {
  if (results.length === 1) return [{ piece: "whole", flip: false }];
  const box = bounds(state.plan.rects.at(-1));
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

function jamTimeline(pkg, { tag, settled }) {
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

function fitTimeline(fit, { from, labels, numbered = true, settled }) {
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

function stillTimeline({ settled }) {
  return {
    duration: 0,
    events: [[0, settled]],
    layers: () => ({ view: views(state.plan, null, [0, 0]).full, boxes: [] }),
  };
}

function play(timeline, { animate = true } = {}) {
  cancelAnimationFrame(state.raf);
  state.raf = 0;
  state.timeline = { ...timeline, start: performance.now(), fired: 0 };
  if (!animate || reduced.matches) {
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

const asFit = (result) => (result.packages ? result : { verdict: result.verdict, packages: [result] });

const MOTION = {
  loading: { headline: "Will one big box get round this corner?", detail: "Sample flat. The shopper's sofa arrives in one carton.", aria: "Floor plan: one big sofa box is moving along the hall toward a corner." },
  approach: { headline: "Will one big box get round this corner?", detail: "Sample flat. The sofa arrives in one carton, carried on its side.", aria: "Floor plan: one big sofa box is moving along the hall toward a corner." },
  swap: { headline: "Three smaller boxes", detail: "The sample packing: the same sofa as three sections, on the same turn.", aria: "Floor plan: three smaller sample boxes are moving round the hall corner." },
};

function motionCopy(phase) {
  if (phase !== "offer-moving") return MOTION[phase] ?? null;
  const { offer } = state.offer;
  const boxes = offer.packages.length > 1 ? "boxes" : "box";
  return { headline: `Checking ${offer.publisher}'s ${boxes} on your route`, detail: `${offer.mode.label}, ${offer.variant.toLowerCase()}. ClearPath decides here in this tab.`, aria: `Floor plan: ${offer.publisher}'s ${boxes} moving along your route.` };
}

const moving = () => ["loading", "approach", "swap", "offer-moving"].includes(state.phase);

function settledCopy(view) {
  if (state.invalid) return present(null, { invalid: state.invalid });
  if (view === "offer") {
    const { offer, fit } = state.offer;
    const shown = present(fit, { who: offer.publisher });
    const detail = shown.tone === "fit" ? `${offer.mode.label}, ${offer.variant.toLowerCase()}, checked on your route in this tab.`
      : shown.tone === "jam" ? `For ${offer.variant.toLowerCase()}, ${offer.publisher}'s agent proposed: ${offer.mode.label.toLowerCase()}. ClearPath refused it: carried flat, no angle gets it round.`
      : `${offer.publisher}'s ${offer.mode.label.toLowerCase()}: ${shown.detail.charAt(0).toLowerCase()}${shown.detail.slice(1)}`;
    return { ...shown, detail };
  }
  const fit = asFit(view === "one" ? state.one : state.swap);
  const shown = present(fit);
  if (shown.tone === "jam") {
    const opening = fit.packages.find((p) => p.verdict === "blocked")?.certificate?.kind === "opening";
    return { ...shown, detail: opening ? "It's too wide for the flat door. Carried flat, no angle gets it through." : "It hits the outer wall at the hall corner. Carried flat, no angle gets it round." };
  }
  if (shown.tone === "fit") return { ...shown, detail: view === "one" ? "With these measurements the one big box clears every wall on its whole way in." : "Each sample section clears the walls on its whole way in, then the sofa clips together in the room." };
  return shown;
}

function setPhase(phase) {
  state.phase = phase;
  document.body.dataset.phase = phase;
  const motion = motionCopy(phase);
  const copy = motion ?? settledCopy(state.view);
  $("headline").textContent = copy.headline;
  $("detail").textContent = copy.detail ?? "";
  document.body.dataset.tone = motion ? "moving" : copy.tone;
  $("stage").setAttribute("aria-label", copy.aria);
  renderOptions();
  const tag = state.invalid ? null : state.view === "offer" ? state.offer.offer.mode.label : state.view === "three" && phase !== "approach" ? "Three smaller boxes · sample" : null;
  $("stage-tag").textContent = tag ?? "";
  $("stage-tag").hidden = !tag;
  $("ask").disabled = state.askBusy || !!state.invalid;
}

function statusOf(result) {
  const shown = present(asFit(result));
  return { tone: shown.tone === "unknown" ? "pending" : shown.tone, text: shown.status };
}

function icon(count) {
  const w = (44 - (count - 1) * 2.5) / count;
  const rects = Array.from({ length: count }, (_, i) => `<rect x="${2 + i * (w + 2.5)}" y="5" width="${w}" height="14" rx="1.5"/>`).join("");
  $("alt-icon").innerHTML = rects;
}

function renderOptions() {
  const settled = !["loading", "approach"].includes(state.phase);
  const waiting = { tone: "idle", text: "Waiting for a valid measurement" };
  setStatus("one", state.invalid ? waiting : settled || state.view !== "one" ? statusOf(state.one) : { tone: "pending", text: "Checking the route…" });
  const live = state.offer && state.view !== "three";
  if (live) {
    const { offer, fit } = state.offer;
    $("alt-title").textContent = `${offer.publisher}: ${offer.mode.label}`;
    $("alt-source").textContent = `Live · ${offer.variant}`;
    $("alt-source").dataset.kind = "live";
    icon(offer.packages.length);
    setStatus("alt", state.invalid ? waiting : state.phase === "offer-moving" ? { tone: "pending", text: "Checking on your route…" } : statusOf(fit));
  } else {
    $("alt-title").textContent = "Three smaller boxes";
    $("alt-source").textContent = "Sample";
    delete $("alt-source").dataset.kind;
    icon(3);
    setStatus("alt", state.invalid ? waiting : !state.swap ? { tone: "idle", text: "Not tried yet" } : state.phase === "swap" ? { tone: "pending", text: "Taking the same turn…" } : statusOf(state.swap));
  }
  $("swap").hidden = !(state.view === "one" && settled && !state.invalid);
  $("replay").hidden = !(["three", "offer"].includes(state.view) && !moving() && !state.invalid);
}

function setStatus(which, { tone, text }) {
  $(`option-${which}`).dataset.tone = tone;
  $(`${which}-status`).textContent = text;
}

const inUnits = (mm) => (state.units === "mm" ? `${Math.round(mm)} mm` : `${(Math.round((mm / MM_PER_IN) * 8) / 8).toFixed(2).replace(/\.?0+$/, "")} in`);

function doorReadout(plan) {
  const door = plan.elements.find((e) => e.kind === "door");
  const open = Math.min(...plan.gates.filter((g) => g.label === door.label).map((g) => g.open));
  $("door-readout").textContent = `${door.label}: ${inUnits(open)} clear`;
}

function sceneTimeline(view, { from } = {}) {
  if (view === "offer") return offerTimeline();
  const result = view === "one" ? state.one : state.swap;
  const label = view === "one" ? "One big box" : null;
  if (result.verdict === "fits") {
    return fitTimeline(view === "one" ? { packages: [result] } : result, { from, labels: label ? [label] : null, settled: () => setPhase("settled") });
  }
  const blocked = view === "one" ? result : result.packages.find((p) => p.verdict === "blocked");
  if (blocked?.attempt) return jamTimeline(blocked, { tag: label ?? blocked.label, settled: () => setPhase("settled") });
  return stillTimeline({ settled: () => setPhase("settled") });
}

async function checkAll() {
  const ticket = ++state.checkSeq;
  const home = sampleHome({ leafRemoved: state.leafRemoved, dimensions: state.dimensions });
  const jobs = [runFit(home, SAMPLE_ONE_BOX)];
  if (state.swap) jobs.push(runFit(home, SAMPLE_SWAP));
  if (state.offer) jobs.push(runFit(home, state.offer.offer.packages));
  const results = await Promise.all(jobs);
  if (ticket !== state.checkSeq) return null;
  const [one, swap, offer] = results;
  state.home = home;
  state.plan = one.plan;
  state.one = one.fit.packages[0] ?? { verdict: one.fit.verdict, reasons: one.fit.reasons };
  if (swap) state.swap = swap.fit;
  if (offer) state.offer = { ...state.offer, fit: offer.fit };
  doorReadout(one.plan);
  return results.reduce((sum, r) => sum + r.ms, 0);
}

async function start() {
  await checkAll();
  state.view = "one";
  setPhase("approach");
  stage.resize();
  play(sceneTimeline("one"));
}

async function trySwap() {
  $("swap").disabled = true;
  const home = state.home;
  const result = await runFit(home, SAMPLE_SWAP);
  state.swap = result.fit;
  $("swap").disabled = false;
  const one = state.one;
  const from = one.verdict === "blocked" && one.attempt ? (() => {
    const line = track(one.attempt, reach(one.footprint));
    const pose = one.contact ? poseAt(line, distanceAt(line, one.contact.segment, one.contact.t)) : one.attempt.at(-1);
    return { pose, footprint: one.footprint, point: one.contact?.point };
  })() : null;
  state.view = "three";
  setPhase("swap");
  play(sceneTimeline("three", { from: result.fit.verdict === "fits" ? from : null }));
}

function replay() {
  state.view = "one";
  setPhase("approach");
  play(sceneTimeline("one"));
}

async function recheck({ animate }) {
  const ms = await checkAll();
  if (ms === null) return;
  state.invalid = null;
  showTiming(ms);
  if (state.view === "offer") return replayOffer({ animate });
  if (animate) setPhase(state.view === "one" ? "approach" : "swap");
  play(sceneTimeline(state.view), { animate });
}

function toggleLeaf() {
  state.leafRemoved = $("leaf").checked;
  return recheck({ animate: false });
}

const ASK_STEPS = {
  contacting: (name) => `Fetching ${name}'s published agent…`,
  asking: (name) => `${name}'s agent is choosing a packing…`,
  checking: () => "Checking every box on your route, here in this tab…",
};

function askStatus(nodes, tone = "") {
  const box = $("ask-result");
  box.hidden = false;
  box.dataset.tone = tone;
  box.replaceChildren(...nodes);
}

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

function consentCard({ origin, brief, name }) {
  const dialog = $("consent");
  $("consent-host").textContent = origin;
  $("consent-mark").textContent = name.slice(0, 1);
  $("consent-title").textContent = `Ask ${name} for another way to deliver?`;
  $("consent-what").textContent = `${name}'s own agent suggests a different packing for this sofa. ClearPath then checks every box on your route, here in this tab.`;
  $("consent-sent").textContent = `${name} gets only this:`;
  $("consent-brief").textContent = brief;
  $("consent-remember").checked = false;
  $("consent-allow").textContent = "Allow once";
  $("consent-remember").onchange = () => { $("consent-allow").textContent = $("consent-remember").checked ? "Allow for this tab" : "Allow once"; };
  $("consent-choice").hidden = false;
  $("consent-key").hidden = true;
  dialog.showModal();
  $("consent-allow").focus();
  return new Promise((resolve) => {
    const finish = (choice) => {
      dialog.removeEventListener("close", onClose);
      $("consent-allow").onclick = null;
      $("consent-deny").onclick = null;
      resolve(choice);
    };
    const onClose = () => finish({ allow: false });
    dialog.addEventListener("close", onClose);
    $("consent-deny").onclick = () => {
      dialog.removeEventListener("close", onClose);
      dialog.close();
      finish({ allow: false });
    };
    $("consent-allow").onclick = () => finish({ allow: true, remember: $("consent-remember").checked });
  });
}

function keyStep(seller) {
  const dialog = $("consent");
  if (!dialog.open) dialog.showModal();
  $("consent-choice").hidden = true;
  $("consent-key").hidden = false;
  $("key-what").textContent = `${seller.name}'s agent runs in this tab on your own Otari account, under $0.001 an ask. Your key stays in this tab only: closing the tab forgets it.`;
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
      $("key-input").value = "";
      done(keepKey(key));
    };
    $("key-forget").onclick = () => {
      forget();
      $("key-note").textContent = "Forgotten. No Otari key is kept in this browser for ClearPath.";
    };
    $("key-cancel").onclick = () => done(null);
  });
}

function forget() {
  forgetKey();
  consents.forget();
  state.ready = null;
  $("key-input").value = "";
  renderKey();
}

function renderKey() {
  $("forget-home").hidden = !tabKey().key;
  $("byok-text").textContent = `Runs ${state.seller.name}'s own agent on your Otari key, under $0.001 an ask.`;
}

function prepare(setup) {
  const engine = new Engine({ originUrl: location.origin, byokKey: setup.key, routerOverride: setup.router || OtariConnect.routerFor(setup.key), sandboxWorkerUrl: new URL("../runtime/sandbox-worker.js", import.meta.url).href });
  const loaded = engine.loadTop().then(() => engine);
  loaded.catch((error) => console.warn("ClearPath's own network didn't load yet:", error.message));
  return { key: setup.key, loaded };
}

async function readyEngine(setup) {
  const ready = state.ready?.key === setup.key ? state.ready : prepare(setup);
  state.ready = null;
  return ready.loaded;
}

const product = () => productFor(state.seller, state.finish);

async function askSeller() {
  if (state.askBusy || state.invalid) return;
  state.askBusy = true;
  $("ask").disabled = true;
  const seller = state.seller;
  const chosen = product();
  try {
    const origin = new URL(seller.link).origin;
    const brief = briefFor(chosen);
    const approval = await approveAsk({
      origin,
      consents,
      card: () => consentCard({ origin, brief, name: seller.name }),
      keySheet: () => keyStep(seller),
      currentKey: tabKey,
    });
    if ($("consent").open) $("consent").close();
    if (!approval.go) {
      const why = approval.why === "declined" ? "Nothing left this tab." : `Connect an Otari account to run ${seller.name}'s agent. Nothing left this tab.`;
      askStatus([el("p", { className: "ask-headline", textContent: `${seller.name} wasn't contacted.` }), el("p", { textContent: why })], "quiet");
      return;
    }
    await runAsk({ seller, product: chosen, brief, setup: approval.setup });
  } finally {
    state.askBusy = false;
    $("ask").disabled = !!state.invalid;
    renderKey();
    const setup = tabKey();
    if (setup.key) state.ready = prepare(setup);
  }
}

async function runAsk({ seller, product: chosen, brief, setup }) {
  askStatus([el("p", { className: "ask-step", textContent: ASK_STEPS.contacting(seller.name) })]);
  const started = performance.now();
  let engine;
  try {
    engine = await readyEngine(setup);
  } catch (error) {
    askStatus([el("p", { className: "ask-headline", textContent: "ClearPath's own agent didn't load." }), el("p", { textContent: `${error.message} Nothing was sent to ${seller.name}.` })], "warn");
    return;
  }
  linkSeller(engine, seller.link);
  const home = state.home;
  const result = await askForAnotherWay({
    engine,
    product: chosen,
    home,
    consent: async (info) => (info.origin === new URL(seller.link).origin && info.brief === brief ? "allow" : "deny"),
    check: async (packages) => (await runFit(home, packages)).fit,
    onStep: (step) => askStatus([el("p", { className: "ask-step", textContent: ASK_STEPS[step](seller.name) })]),
  });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (result.status === "unavailable") {
    askStatus([el("p", { className: "ask-headline", textContent: `${seller.name}'s agent is unavailable.` }), el("p", { textContent: `${result.reason} Nothing was decided about your route.` })], "warn");
    return;
  }
  if (result.status === "refused") {
    askStatus([
      el("p", { className: "ask-headline", textContent: `ClearPath turned down ${seller.name}'s answer.` }),
      el("ul", {}, ...result.refusals.map((text) => el("li", { textContent: text }))),
    ], "jam");
    return;
  }
  state.offer = { offer: result.offer, fit: result.fit, seconds };
  state.view = "offer";
  replayOffer({ animate: true });
}

function offerTimeline() {
  const { offer, fit } = state.offer;
  const blocked = fit.packages.find((p) => p.verdict === "blocked");
  const settled = () => setPhase("settled");
  if (fit.verdict === "fits") return fitTimeline(fit, { labels: [offer.mode.label], settled });
  if (blocked?.attempt) return jamTimeline(blocked, { tag: blocked.label, settled });
  return stillTimeline({ settled });
}

function deliveryLine(offer) {
  const reach = offer.deliveryReach ? ` ${offer.deliveryReach}` : "";
  const asked = offer.deliveryReach && offer.deliveryReach !== "inside the home" ? " You asked for into the home." : "";
  if (offer.delivery === "confirmed") return `Home delivery${reach}, in ${offer.publisher}'s records.${asked}`;
  if (offer.delivery === "unconfirmed") return `Home delivery${reach}, per ${offer.publisher}'s note ${offer.deliveryNote}, not its records.${asked}`;
  return `${offer.publisher} doesn't deliver this packing to the home.`;
}

function replayOffer({ animate }) {
  const { offer, fit, seconds } = state.offer;
  const shown = present(fit, { who: offer.publisher });
  const verdict = shown.tone === "fit" ? `✓ ${shown.status}` : shown.tone === "jam" ? `✕ ClearPath refused it: ${shown.status.toLowerCase()}` : `${shown.status} on this route`;
  const quotes = offer.evidence.filter((e) => e.found);
  const quote = quotes.find((e) => e.note === offer.deliveryNote && shown.tone === "fit") ?? quotes[0];
  askStatus([
    el("p", { className: "ask-headline", textContent: `${offer.publisher}'s agent offered: ${offer.mode.label}` }),
    el("p", { className: `ask-verdict tone-${shown.tone}`, textContent: verdict }),
    el("p", { className: "ask-delivery", textContent: deliveryLine(offer) }),
    ...(quote ? [el("blockquote", { textContent: `“${quote.quote}”` }, el("cite", { textContent: ` ${offer.publisher} note ${quote.note}` }))] : []),
    el("p", { className: "ask-meta", textContent: `${offer.variant} · answered in ${seconds} s · flat-route check from the landing.` }),
  ], shown.tone);
  state.view = "offer";
  setPhase("offer-moving");
  play(offerTimeline(), { animate });
}

function pickFinish(variant) {
  const finish = state.seller.finishes.find((f) => f.variant === variant) ?? state.seller.finishes[0];
  state.finish = finish.variant;
  sessionStorage.setItem(FINISH_ITEM, finish.variant);
  const url = new URL(location.href);
  if (finish === state.seller.finishes[0]) url.searchParams.delete("finish");
  else url.searchParams.set("finish", finish.variant);
  history.replaceState(null, "", url);
  for (const button of $("finish").children) {
    const on = button.dataset.variant === finish.variant;
    button.setAttribute("aria-checked", String(on));
    button.tabIndex = on ? 0 : -1;
  }
}

function renderFinishes() {
  $("finish").replaceChildren(...state.seller.finishes.map((f) => {
    const button = el("button", { type: "button", textContent: f.label });
    button.dataset.variant = f.variant;
    button.setAttribute("role", "radio");
    button.addEventListener("click", () => pickFinish(f.variant));
    return button;
  }));
  pickFinish(state.finish);
}

function pickSeller(id) {
  state.seller = sellerFor(id);
  sessionStorage.setItem(SELLER_ITEM, state.seller.id);
  const url = new URL(location.href);
  if (state.seller.id === SELLERS[0].id) url.searchParams.delete("seller");
  else url.searchParams.set("seller", state.seller.id);
  history.replaceState(null, "", url);
  $("ask-label").textContent = `Ask ${state.seller.name}`;
  $("seller").value = state.seller.id;
  renderFinishes();
  renderKey();
}

function showTiming(ms) {
  $("dims-timing").textContent = `Re-checked in ${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms, in this tab.`;
  $("dims-timing").dataset.tone = "ok";
}

function fieldValue(name) {
  const value = Number($(`dim-${name}`).value);
  return state.units === "mm" ? value : value * MM_PER_IN;
}

function writeFields() {
  for (const name of Object.keys(DIMENSION_LIMITS)) {
    const input = $(`dim-${name}`);
    const mm = state.dimensions[name];
    input.value = state.units === "mm" ? String(Math.round(mm)) : String(Math.round((mm / MM_PER_IN) * 100) / 100);
    input.step = state.units === "mm" ? "5" : "0.25";
    input.min = String(state.units === "mm" ? DIMENSION_LIMITS[name].min : Math.ceil((DIMENSION_LIMITS[name].min / MM_PER_IN) * 4) / 4);
    input.max = String(state.units === "mm" ? DIMENSION_LIMITS[name].max : Math.floor((DIMENSION_LIMITS[name].max / MM_PER_IN) * 4) / 4);
    input.removeAttribute("aria-invalid");
  }
  for (const unit of document.querySelectorAll(".dims-unit")) unit.textContent = state.units;
  for (const button of document.querySelectorAll("[data-units]")) button.setAttribute("aria-pressed", String(button.dataset.units === state.units));
}

function readFields() {
  const next = Object.fromEntries(Object.keys(DIMENSION_LIMITS).map((name) => [name, fieldValue(name)]));
  const problem = dimensionProblem(next);
  for (const name of Object.keys(DIMENSION_LIMITS)) $(`dim-${name}`).toggleAttribute("aria-invalid", problem?.name === name);
  if (problem) {
    const message = state.units === "mm" ? problem.message : problem.message.replace(/between (\d+) and (\d+) mm/, (_, a, b) => `between ${inUnits(Number(a))} and ${inUnits(Number(b))}`);
    $("dims-timing").textContent = message;
    $("dims-timing").dataset.tone = "warn";
    state.checkSeq += 1;
    state.invalid = { message };
    play(stillTimeline({ settled: () => setPhase("invalid") }), { animate: false });
    return;
  }
  state.dimensions = next;
  markCustom();
  return recheck({ animate: true });
}

function markCustom() {
  const custom = Object.keys(SAMPLE_DIMENSIONS).some((name) => Math.abs(state.dimensions[name] - SAMPLE_DIMENSIONS[name]) > 0.5);
  $("sample-badge").textContent = custom ? "Your measurements" : "Sample flat";
  $("stage-note").textContent = custom ? "Your measurements · flat-route check from the landing" : "Sample data · flat-route check from the landing";
}

function openDims(open) {
  $("dims").hidden = !open;
  $("dims-toggle").setAttribute("aria-expanded", String(open));
  paint();
  if (open) $("dim-door").focus();
}

function bindDims() {
  $("dims-toggle").addEventListener("click", () => openDims($("dims").hidden));
  $("dims-close").addEventListener("click", () => openDims(false));
  $("dims").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      openDims(false);
      $("dims-toggle").focus();
    }
  });
  $("dims-form").addEventListener("input", readFields);
  $("dims-form").addEventListener("submit", (event) => event.preventDefault());
  for (const button of document.querySelectorAll("[data-units]")) {
    button.addEventListener("click", () => {
      state.units = button.dataset.units;
      writeFields();
      doorReadout(state.plan);
    });
  }
  $("dims-reset").addEventListener("click", () => {
    state.dimensions = { ...SAMPLE_DIMENSIONS };
    writeFields();
    markCustom();
    recheck({ animate: true });
  });
  writeFields();
}

async function boot() {
  $("swap").addEventListener("click", trySwap);
  $("replay").addEventListener("click", replay);
  $("leaf").addEventListener("change", toggleLeaf);
  $("ask").addEventListener("click", askSeller);
  $("seller").replaceChildren(...SELLERS.map((s) => el("option", { value: s.id, textContent: s.name })));
  $("seller").addEventListener("change", () => pickSeller($("seller").value));
  pickSeller(state.seller.id);
  bindDims();
  new ResizeObserver(() => {
    stage.resize();
    paint();
  }).observe($("stage"));
  $("forget-home").addEventListener("click", () => {
    forget();
    askStatus([el("p", { className: "ask-headline", textContent: "Otari key forgotten." }), el("p", { textContent: "Nothing about it is kept in this browser for ClearPath." })], "quiet");
  });
  setPhase("loading");
  const connected = await finishConnect();
  if (connected) askStatus([el("p", { textContent: connected.message })], connected.status === "connected" ? "quiet" : "warn");
  renderKey();
  const setup = tabKey();
  if (setup.key) state.ready = prepare(setup);
  await start();
}

boot();

import { Engine } from "../runtime/engine.js";
import { OtariConnect } from "../runtime/otari-connect.js";
import { loadTabByokSetup } from "../runtime/byok.js";
import { askForAnotherWay, briefFor, linkSeller } from "./ask.js";
import { DIMENSION_LIMITS, SAMPLE_DIMENSIONS, SAMPLE_ONE_BOX, SAMPLE_SWAP, dimensionProblem, sampleHome } from "./sample.js";
import { SELLERS, sellerFor } from "./sellers.js";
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
const CONSENT_ITEM = "clearpath-consented-peers";
const SELLER_ITEM = "clearpath-seller";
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
  return innerWidth < 760 ? { left: 14, right: 14, top: 46, bottom: 14 } : { left: 48, right: 48, top: 64, bottom: 40 };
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

const spare = (fit) => Math.min(...fit.packages.map((p) => p.clearance));

function blockedAt(pkg) {
  const where = pkg.certificate?.gate ?? pkg.contact?.part ?? "the route";
  if (pkg.certificate?.kind === "opening") return `Too wide for the ${where.toLowerCase()}`;
  if (pkg.certificate?.kind === "headroom") return `Too tall for the ${where.toLowerCase()}`;
  return "Jams at the hall corner";
}

const COPY = {
  loading: () => ({ headline: "Will one big box get round this corner?", detail: "Sample walk-up flat. The shopper's sofa arrives in one carton." }),
  approach: () => ({ headline: "Will one big box get round this corner?", detail: "Sample walk-up flat. The sofa arrives in one carton, carried on its side." }),
  jam: () => state.one.certificate?.kind === "opening"
    ? { headline: "This box jams", detail: `It's too wide for the ${(state.one.certificate.gate ?? "door").toLowerCase()}. No angle gets it through.` }
    : { headline: "This box jams", detail: "It hits the outer wall at the hall corner. No angle gets it round." },
  "one-fit": () => ({ headline: "This box fits", detail: `With these measurements the one big box clears every wall, by at least ${spare({ packages: [state.one] })} mm.` }),
  unverified: () => ({ headline: "Fit not verified", detail: (state.view === "one" ? state.one : state.swap)?.reasons?.[0] ?? "No checked path was found, and no proof that none exists." }),
  swap: () => ({ headline: "Three smaller boxes", detail: "The same sofa, packed as three sections, takes the same turn." }),
  fit: () => ({ headline: "These boxes fit this turn", detail: `Each section clears the walls by at least ${spare(state.swap)} mm on its whole way in, then the sofa clips together in the room.` }),
  "three-jam": () => ({ headline: "These boxes jam too", detail: `With these measurements a section can't get through: ${blockedAt(state.swap.packages.find((p) => p.verdict === "blocked")).toLowerCase()}.` }),
};

function setPhase(phase) {
  state.phase = phase;
  document.body.dataset.phase = phase;
  const copy = COPY[phase]?.();
  if (copy) {
    $("headline").textContent = copy.headline;
    $("detail").textContent = copy.detail;
  }
  renderOptions();
  const tagged = state.view === "three" && phase !== "approach";
  $("stage-tag").textContent = "Three smaller boxes";
  $("stage-tag").hidden = !tagged;
  $("stage").setAttribute("aria-label", canvasLabel());
}

function statusOf(result, { busy }) {
  if (!result || busy) return null;
  if (result.verdict === "blocked") return { tone: "jam", text: blockedAt(result.packages?.find((p) => p.verdict === "blocked") ?? result) };
  if (result.verdict === "fits") return { tone: "fit", text: `Fits this measured route · ${spare(result.packages ? result : { packages: [result] })} mm to spare` };
  return { tone: "pending", text: "Fit not verified" };
}

function renderOptions() {
  const settled = !["loading", "approach"].includes(state.phase);
  setStatus("one", statusOf(state.one, { busy: !settled && state.view === "one" }) ?? { tone: "pending", text: "Checking the route…" });
  setStatus("three", !state.swap ? { tone: "idle", text: "Not tried yet" }
    : statusOf(state.swap, { busy: state.phase === "swap" }) ?? { tone: "pending", text: "Taking the same turn…" });
  $("swap").hidden = !(state.view === "one" && ["jam", "one-fit", "unverified"].includes(state.phase));
  $("replay").hidden = !(["fit", "three-jam", "offer"].includes(state.phase));
}

function setStatus(which, { tone, text }) {
  $(`option-${which}`).dataset.tone = tone;
  $(`${which}-status`).textContent = text;
}

function canvasLabel() {
  if (state.phase === "jam") return "Floor plan: the one big sofa box is stuck on the way in.";
  if (state.phase === "one-fit") return "Floor plan: the one big sofa box went round the hall corner into the living room.";
  if (state.phase === "fit") return "Floor plan: three smaller boxes went round the hall corner and the sofa is assembled in the living room.";
  if (state.phase === "three-jam") return "Floor plan: a smaller box is stuck on the way in.";
  if (state.phase === "swap") return "Floor plan: three smaller boxes are moving round the hall corner.";
  return "Floor plan: one big sofa box is moving along the hall toward a corner.";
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
    return fitTimeline(view === "one" ? { packages: [result] } : result, { from, labels: label ? [label] : null, settled: () => setPhase(view === "one" ? "one-fit" : "fit") });
  }
  const blocked = view === "one" ? result : result.packages.find((p) => p.verdict === "blocked");
  if (blocked?.attempt) return jamTimeline(blocked, { tag: label ?? blocked.label, settled: () => setPhase(view === "one" ? "jam" : "three-jam") });
  return stillTimeline({ settled: () => setPhase("unverified") });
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

function consentCard({ host, brief, name }) {
  const dialog = $("consent");
  $("consent-host").textContent = host;
  $("consent-mark").textContent = name.slice(0, 1);
  $("consent-title").textContent = `Ask ${name} for another way to deliver?`;
  $("consent-what").textContent = `${name}'s own agent suggests a different packing for this sofa. ClearPath then checks every box on your route, here in this tab.`;
  $("consent-sent").textContent = `${name} gets only this:`;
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
  if (!dialog.open) dialog.showModal();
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

function consented() {
  return new Set(JSON.parse(sessionStorage.getItem(CONSENT_ITEM) ?? "[]"));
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

async function askSeller() {
  if (state.askBusy) return;
  state.askBusy = true;
  $("ask").disabled = true;
  const seller = state.seller;
  try {
    const origin = new URL(seller.link).origin;
    const brief = briefFor(seller.product);
    const decision = consented().has(origin) ? "allow" : await consentCard({ host: new URL(origin).host, brief, name: seller.name });
    if (decision !== "allow") {
      askStatus([el("p", { className: "ask-headline", textContent: `${seller.name} wasn't contacted.` }), el("p", { textContent: "Nothing left this tab." })], "quiet");
      return;
    }
    sessionStorage.setItem(CONSENT_ITEM, JSON.stringify([...consented(), origin]));
    let setup = loadTabByokSetup();
    if (!setup.key) setup = await keyStep();
    else if ($("consent").open) $("consent").close();
    if (!setup?.key) {
      askStatus([el("p", { className: "ask-headline", textContent: `${seller.name} wasn't contacted.` }), el("p", { textContent: `Connect an Otari account to run ${seller.name}'s agent.` })], "quiet");
      return;
    }
    await runAsk({ seller, brief, setup });
  } finally {
    state.askBusy = false;
    $("ask").disabled = false;
    const setup = loadTabByokSetup();
    if (setup.key) state.ready = prepare(setup);
  }
}

async function runAsk({ seller, brief, setup }) {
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
    product: seller.product,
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
  if (fit.verdict === "fits") return fitTimeline(fit, { labels: [offer.mode.label], settled: () => {} });
  if (blocked?.attempt) return jamTimeline(blocked, { tag: blocked.label, settled: () => {} });
  return stillTimeline({ settled: () => {} });
}

function replayOffer({ animate }) {
  const { offer, fit, seconds } = state.offer;
  const fits = fit.verdict === "fits";
  const blocked = fit.packages.find((p) => p.verdict === "blocked");
  const delivery = {
    confirmed: `Home delivery is in ${offer.publisher}'s records.`,
    unconfirmed: `Home delivery comes from ${offer.publisher}'s notes, not its records.`,
    "not offered": `${offer.publisher} doesn't deliver this packing to the home.`,
  }[offer.delivery];
  const verdict = fits ? `✓ ${offer.packages.length === 1 ? "This box fits" : "These boxes fit"} your route`
    : blocked ? `✕ ${blocked.label} is blocked on your route` : "Fit not verified on your route";
  askStatus([
    el("p", { className: "ask-headline", textContent: `${offer.publisher} offers: ${offer.mode.label}` }),
    el("p", { className: `ask-verdict tone-${fits ? "fit" : "jam"}`, textContent: verdict }),
    ...offer.evidence.filter((e) => e.found).slice(0, 1).map((e) => el("blockquote", { textContent: `“${e.quote}”` }, el("cite", { textContent: ` ${offer.publisher} note ${e.note}` }))),
    el("p", { className: "ask-meta", textContent: `${delivery} Answered in ${seconds} s.` }),
  ], fits ? "fit" : "jam");
  state.phase = "offer";
  document.body.dataset.phase = "offer";
  const many = offer.packages.length > 1;
  $("headline").textContent = fits ? `${offer.publisher}'s ${many ? "boxes fit" : "box fits"} this turn` : `${offer.publisher}'s ${many ? "boxes jam" : "box jams"}`;
  $("detail").textContent = `${offer.mode.label}, checked on your route here in this tab.`;
  renderOptions();
  $("stage-tag").textContent = offer.mode.label;
  $("stage-tag").hidden = false;
  play(offerTimeline(), { animate });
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
    $("dims-timing").textContent = state.units === "mm" ? problem.message : problem.message.replace(/between (\d+) and (\d+) mm/, (_, a, b) => `between ${inUnits(Number(a))} and ${inUnits(Number(b))}`);
    $("dims-timing").dataset.tone = "warn";
    return;
  }
  state.dimensions = next;
  markCustom();
  return recheck({ animate: true });
}

function markCustom() {
  const custom = Object.keys(SAMPLE_DIMENSIONS).some((name) => Math.abs(state.dimensions[name] - SAMPLE_DIMENSIONS[name]) > 0.5);
  $("sample-badge").textContent = custom ? "Your measurements" : "Sample flat";
  $("stage-note").textContent = custom ? "Your measurements · flat route check" : "Sample data · flat route check";
}

function openDims(open) {
  $("dims").hidden = !open;
  $("dims-toggle").setAttribute("aria-expanded", String(open));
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
  setPhase("loading");
  const connected = await OtariConnect.finish();
  if (connected) askStatus([el("p", { textContent: connected.message })], connected.status === "connected" ? "quiet" : "warn");
  const setup = loadTabByokSetup();
  if (setup.key) state.ready = prepare(setup);
  await start();
}

boot();

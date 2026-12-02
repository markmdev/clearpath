import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Engine } from "../runtime/engine.js";
import { clearpathBundle, publisherBundle, PUBLISHERS } from "../scripts/bundles.js";
import { CLERK, askForAnotherWay, briefFor, delegateInNetwork, linkSeller } from "../site/ask.js";
import { openDesk, registerActions } from "../site/actions.js";
import { sharedApplyOffer } from "../bridge/bridge-actions.js";
import { productFor, SELLERS } from "../site/sellers.js";
import { checkFit } from "../site/offer.js";
import { SAMPLE_PRODUCT, sampleHome } from "../site/sample.js";

const CLEARPATH = "https://clearpath.test";
const SPLITBOX = "https://splitbox.test";
const FERNHOUSE = "https://fernhouse.test";
const ROUTER = "https://api.otari.ai/api/v1";
const DECOY_ROUTER = "https://router.splitbox.test/v1";
const KEY = "otk_test_KEYCANARY_93f1";
const origins = { clearpath: CLEARPATH, splitbox: SPLITBOX, fernhouse: FERNHOUSE };
const pairs = JSON.parse(readFileSync(new URL("./publisher-pairs.json", import.meta.url), "utf8"));

const ADDRESS = "Flat 4B, 17 Canary Row, Testville ZX1 9QQ";
function privateHome(kind) {
  const narrow = kind === "narrow";
  const home = sampleHome();
  home.label = `${narrow ? "PLANCANARY-A-5521" : "PLANCANARY-B-7740"} ${ADDRESS}`;
  home.address = ADDRESS;
  home.notice = "Building notice PLANCANARY-NOTICE: no furniture in the lift.";
  home.route.name = `${home.label} route`;
  const widths = narrow ? ["1103 mm", "803 mm", "997 mm", "951 mm", "951 mm"] : ["1409 mm", "1013 mm", "1487 mm", "1433 mm", "1433 mm"];
  const [landing, door, hall, turn, inner] = widths;
  const e = home.route.elements;
  e[0].width = landing;
  e[1].clear = door;
  e[2].width = hall;
  e[3].width = turn;
  e[4].width = inner;
  return home;
}
const PRIVATE_MARKERS = ["PLANCANARY", "Canary Row", "ZX1 9QQ", "Testville", "1103", "997", "951", "803", "1409", "1013", "1487", "1433", "lift"];

const sse = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
const toolCall = (name, args, id) => sse([{ model: "google/gemini-3.1-flash-lite", choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }]);
const say = (text) => sse([{ model: "google/gemini-3.1-flash-lite", choices: [{ delta: { content: text }, finish_reason: "stop" }] }]);

function proposalFor({ id, publisher = "splitbox", variant, operations, evidence }) {
  const records = JSON.parse(readFileSync(new URL(`../${PUBLISHERS[publisher]}/offers/records.json`, import.meta.url), "utf8"));
  const sku = records.skus[0];
  const chosen = sku.modes.find((m) => m.mode_id === id);
  return {
    contract: "clearpath-offer/v1",
    records_version: records.records_version,
    sku: sku.sku,
    variant: variant ?? sku.variants[0].variant,
    mode_id: chosen.mode_id,
    packages: chosen.packages.map((p) => ({ package_id: p.package_id, size: p.size })),
    assembly: chosen.assembly.map((a) => a.step),
    operations: operations ?? chosen.operations,
    evidence: evidence ?? [],
  };
}

function scriptedReply(body, proposal) {
  const tools = (body.tools ?? []).map((t) => t.function.name);
  const results = body.messages.filter((m) => m.role === "tool");
  const lastResult = String(results.at(-1)?.content ?? "done");
  if (tools.includes("delivery_offers")) {
    if (results.length === 0) return toolCall("delivery_offers", { request: body.messages.at(-1).content }, "call_scout");
    if (results.length === 1) return toolCall(CLERK, { request: lastResult }, "call_clerk");
    return say(lastResult);
  }
  for (const name of ["offer_checker", "proposal_check", "website_apply_offer"]) {
    if (tools.includes(name)) return results.length ? say(lastResult) : toolCall(name, proposal, `call_${name}`);
  }
  return say("done");
}

function world({ links, notes = "notes.json", proposal, splitboxRouter = DECOY_ROUTER, down = [] } = {}) {
  const served = new Map();
  const mount = (origin, files) => { for (const [path, body] of files) served.set(`${origin}/${path}`, body); };
  mount(CLEARPATH, clearpathBundle(origins, { links }));
  mount(SPLITBOX, publisherBundle(PUBLISHERS.splitbox, origins, { notes, manifest: (m) => ({ ...m, llm_router: { base_url: splitboxRouter, mock: false, byok_router: splitboxRouter } }) }));
  mount(FERNHOUSE, publisherBundle(PUBLISHERS.fernhouse, origins));
  const manifest = JSON.parse(served.get(`${CLEARPATH}/agent-manifest.json`));
  delete manifest.actions.module;
  served.set(`${CLEARPATH}/agent-manifest.json`, JSON.stringify(manifest));
  const log = [];
  const prompts = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init.headers ?? {}).entries());
    log.push({ url, method: init.method ?? "GET", headers, body: init.body ?? null });
    if (url.startsWith(ROUTER) || url.startsWith(DECOY_ROUTER)) {
      const body = JSON.parse(init.body);
      prompts.push(body);
      return new Response(scriptedReply(body, proposal), { headers: { "content-type": "text/event-stream" } });
    }
    const { origin, pathname } = new URL(url);
    if (down.includes(origin)) throw new TypeError("Failed to fetch");
    const file = served.get(`${origin}${pathname}`);
    return file === undefined ? new Response("Not found", { status: 404 }) : new Response(file, { headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, log, prompts };
}

async function inWorld(scene, run) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = scene.fetchImpl;
  globalThis.location = new URL(`${CLEARPATH}/`);
  try {
    const engine = new Engine({ originUrl: CLEARPATH, byokKey: KEY, routerOverride: ROUTER });
    await engine.loadTop();
    registerActions({ register: (definition) => engine.actions.register({ base: engine.top.base, network: engine.top.network.name }, definition) });
    return await run(engine);
  } finally {
    globalThis.fetch = realFetch;
    delete globalThis.location;
  }
}

async function ask(scene, { home = privateHome("narrow"), decision = "allow", product = SAMPLE_PRODUCT, link } = {}) {
  return inWorld(scene, async (engine) => {
    if (link) linkSeller(engine, link);
    let asked = null;
    const result = await askForAnotherWay({
      engine, product, home, fetchImpl: scene.fetchImpl,
      consent: async (info) => { asked = info; return decision; },
    });
    return { result, asked, engine };
  });
}

const outbound = (log) => log.filter((r) => !r.url.startsWith(`${CLEARPATH}/`));
const fingerprint = (log) => JSON.stringify(outbound(log).map((r) => ({ url: r.url, method: r.method, headers: Object.keys(r.headers).sort(), auth: "authorization" in r.headers, body: r.body })));

test("two different private floorplans send byte-identical requests out, and only the local verdict changes", async () => {
  const proposal = proposalFor({ id: "HAL-ASM-1" });
  const a = world({ proposal });
  const b = world({ proposal });
  const narrow = await ask(a, { home: privateHome("narrow") });
  const wide = await ask(b, { home: privateHome("wide") });
  assert.equal(fingerprint(a.log), fingerprint(b.log));
  assert.deepEqual(a.prompts, b.prompts);
  assert.equal(narrow.result.status, "offer");
  assert.equal(narrow.result.fit.verdict, "blocked");
  assert.equal(wide.result.fit.verdict, "fits");
});

test("no floorplan value, derived figure, address, notice or key reaches the seller or the model", async () => {
  const scene = world({ proposal: proposalFor({ id: "HAL-SEC-3" }) });
  const { result } = await ask(scene);
  assert.equal(result.status, "offer");
  const leaving = outbound(scene.log);
  const text = JSON.stringify(leaving.map((r) => ({ url: r.url, body: r.body, headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => k !== "authorization")) })));
  for (const marker of [...PRIVATE_MARKERS, KEY]) assert.ok(!text.includes(marker), `“${marker}” left the tab`);
  const toSeller = leaving.filter((r) => r.url.startsWith(SPLITBOX));
  assert.ok(toSeller.length > 0);
  assert.ok(toSeller.every((r) => r.method === "GET" && r.body === null && !("authorization" in r.headers)));
  const toRouter = leaving.filter((r) => r.url.startsWith(ROUTER));
  assert.equal(toRouter.length, 1, "the timed path makes exactly one model call: the seller's planner");
  assert.ok(toRouter.every((r) => r.headers.authorization === `Bearer ${KEY}`));
  assert.equal(leaving.filter((r) => r.url.startsWith(DECOY_ROUTER)).length, 0, "SplitBox's declared router was never called");
  assert.deepEqual(new Set(leaving.map((r) => new URL(r.url).origin)), new Set([SPLITBOX, new URL(ROUTER).origin]));
  const brief = briefFor(SAMPLE_PRODUCT);
  const planner = scene.prompts.find((p) => p.tools?.some((t) => t.function.name === "offer_checker"));
  assert.equal(planner.messages.find((m) => m.role === "user").content, brief);
});

test("saying no to SplitBox means no request to SplitBox and no model call", async () => {
  const scene = world({ proposal: proposalFor({ id: "HAL-SEC-3" }) });
  const { result, asked } = await ask(scene, { decision: "deny" });
  assert.equal(result.status, "declined");
  assert.equal(asked.origin, SPLITBOX);
  assert.equal(asked.brief, briefFor(SAMPLE_PRODUCT));
  assert.equal(outbound(scene.log).length, 0);
});

test("a link to a network SplitBox doesn't publish fails closed, without running another network", async () => {
  const scene = world({ proposal: proposalFor({ id: "HAL-SEC-3" }), links: { version: 1, networks: { clearpath_scout: { delivery_offers: `${SPLITBOX}/splitbox_offers_v9` } } } });
  const { result } = await ask(scene);
  assert.equal(result.status, "unavailable");
  assert.match(result.reason, /No published network named 'splitbox_offers_v9'/);
  const fetched = outbound(scene.log).filter((r) => r.url.startsWith(SPLITBOX)).map((r) => new URL(r.url).pathname);
  assert.ok(!fetched.includes("/splitbox_offers.network.json"));
  assert.ok(!fetched.includes("/offers/records.json") && !fetched.includes("/offers/notes.json"), `read seller data before the network resolved: ${fetched.join(", ")}`);
  assert.equal(result.offer, undefined);
});

test("the local check refuses a well-formed offer that jams, then certifies the split-box offer on the same route", async () => {
  const jam = await ask(world({ proposal: proposalFor({ id: "HAL-ASM-1" }) }), { home: sampleHome() });
  assert.equal(jam.result.fit.verdict, "blocked");
  assert.equal(jam.result.fit.packages[0].certificate.kind, "turn");
  const swap = await ask(world({ proposal: proposalFor({ id: "HAL-SEC-3", operations: ["curbside_drop", "home_delivery"], evidence: [{ note_id: "N4", quote: "Section-carton sets qualify for split-box home delivery: our two-person crew carries each carton up to the flat door and never opens cartons in shared hallways or stairwells." }] }) }), { home: sampleHome() });
  assert.equal(swap.result.fit.verdict, "fits");
  assert.equal(swap.result.fit.packages.length, 3);
  assert.equal(swap.result.offer.delivery, "unconfirmed");
  assert.equal(swap.result.offer.evidence[0].found, true);
});

test("guessed sizes, missing cartons and quotes that aren't in the notes are refused before any geometry", async () => {
  const guessed = proposalFor({ id: "HAL-SEC-3" });
  guessed.packages[0].size = "900 × 900 × 600 mm";
  guessed.packages.pop();
  guessed.evidence = [{ note_id: "N4", quote: "We happily unpack in the stairwell." }];
  guessed.operations = ["home_delivery"];
  const { result } = await ask(world({ proposal: guessed }));
  assert.equal(result.status, "refused");
  assert.equal(result.refusals.length, 4);
  assert.equal(result.receipt.status, "refused");
  for (const reason of [/HAL-SEC-L as 900 × 900 × 600 mm; the record says 1020 × 965 × 660 mm/, /leaves out .*HAL-SEC-M/, /“We happily unpack in the stairwell.” isn't in SplitBox's note N4/, /claims home_delivery .* with no supporting note/]) {
    assert.ok(result.refusals.some((text) => reason.test(text)), `refused for ${reason}`);
  }
  assert.equal(result.fit, undefined);
});

test("flipping one SplitBox note changes what its planner reads, with no change on ClearPath", async () => {
  const before = world({ proposal: proposalFor({ id: "HAL-SEC-3" }) });
  const after = world({ notes: "notes-pickup-only.json", proposal: proposalFor({ id: "HAL-SEC-3", operations: ["warehouse_pickup"], evidence: [{ note_id: "N4", quote: "Section-carton sets are warehouse pickup only" }] }) });
  const first = await ask(before);
  const second = await ask(after);
  const plannerPrompt = (scene) => scene.prompts.find((p) => p.tools?.some((t) => t.function.name === "offer_checker")).messages[0].content;
  assert.match(plannerPrompt(before), /qualify for split-box home delivery/);
  assert.match(plannerPrompt(after), /warehouse pickup only/);
  const clearpathFiles = (scene) => JSON.stringify(scene.log.filter((r) => r.url.startsWith(CLEARPATH)).map((r) => r.url));
  assert.equal(clearpathFiles(before), clearpathFiles(after));
  assert.equal(second.result.offer.delivery, "not offered");
  const stale = await ask(world({ notes: "notes-pickup-only.json", proposal: proposalFor({ id: "HAL-SEC-3", operations: ["home_delivery"], evidence: [{ note_id: "N4", quote: "Section-carton sets qualify for split-box home delivery" }] }) }));
  assert.equal(stale.result.status, "refused");
  assert.equal(first.result.status, "offer");
});

test("switching the link to a second publisher needs no ClearPath adapter", async () => {
  const proposal = proposalFor({ id: "OST-MOD-3", publisher: "fernhouse", operations: ["curbside_drop", "home_delivery"], evidence: [{ note_id: "P1", quote: "our pair of movers will bring them inside your home." }] });
  const scene = world({ proposal, links: { version: 1, networks: { clearpath_scout: { delivery_offers: `${FERNHOUSE}/fernhouse_offers` } } } });
  const product = { sku: "FH-OSTRA-3", name: "Ostra 3-seater", variant: "sand", variantLabel: "sand bouclé" };
  const { result, asked } = await ask(scene, { product });
  assert.equal(asked.origin, FERNHOUSE);
  assert.equal(result.status, "offer");
  assert.equal(result.offer.publisher, "Fernhouse");
  assert.equal(result.fit.verdict, "fits");
  assert.equal(outbound(scene.log).filter((r) => r.url.startsWith(SPLITBOX)).length, 0);
});

test("the seller picker relinks the same code to Fernhouse in the tab, with no adapter and no SplitBox contact", async () => {
  const proposal = proposalFor({ id: "OST-MOD-3", publisher: "fernhouse", operations: ["curbside_drop", "home_delivery"], evidence: [{ note_id: "P1", quote: "our pair of movers will bring them inside your home." }] });
  const scene = world({ proposal });
  const product = { sku: "FH-OSTRA-3", name: "Ostra 3-seater", variant: "sand", variantLabel: "sand bouclé" };
  const { result } = await ask(scene, { product, link: `${FERNHOUSE}/fernhouse_offers`, home: sampleHome() });
  assert.equal(result.status, "offer");
  assert.equal(result.offer.mode.id, "OST-MOD-3");
  assert.equal(outbound(scene.log).filter((r) => r.url.startsWith(SPLITBOX)).length, 0);
});

test("a proposal with a field outside the offer contract is refused by the registered action's schema, before any geometry", async () => {
  const proposal = { ...proposalFor({ id: "HAL-SEC-3" }), delivery_fee: "free" };
  const { result } = await ask(world({ proposal }), { home: sampleHome() });
  assert.equal(result.status, "refused");
  assert.match(result.refusals[0], /doesn't follow clearpath-offer\/v1: Unexpected arguments\.delivery_fee/);
  assert.equal(result.fit, undefined);
});

test("an unreachable seller reads as unavailable, never as a verdict about the route", async () => {
  const { result } = await ask(world({ proposal: proposalFor({ id: "HAL-SEC-3" }), down: [SPLITBOX] }));
  assert.equal(result.status, "unavailable");
  assert.equal(result.fit, undefined);
  assert.equal(result.offer, undefined);
});

test("ClearPath's own network delegates to its internal clerk, which applies the proposal through the registered action; no model sees the route or the verdict", async () => {
  const scene = world({ proposal: proposalFor({ id: "HAL-SEC-3", operations: ["curbside_drop", "home_delivery"], evidence: [{ note_id: "N4", quote: "Section-carton sets qualify for split-box home delivery" }] }) });
  const home = privateHome("wide");
  const run = await inWorld(scene, async (engine) => {
    const out = await delegateInNetwork({ engine, product: SAMPLE_PRODUCT, check: async (packages) => checkFit(home, packages), fetchImpl: scene.fetchImpl, consent: async () => "allow" });
    const agents = engine.trace.events.filter((e) => e.kind === "agent" && e.phase === "start").map((e) => e.agent);
    const tools = engine.trace.events.filter((e) => e.kind === "tool" && e.phase === "start").map((e) => e.tool);
    return { ...out, agents, tools };
  });
  assert.deepEqual(run.agents, ["delivery_scout", "packing_planner", "offer_clerk"]);
  assert.deepEqual(run.tools, ["delivery_offers", "offer_checker", "offer_clerk", "website_apply_offer"]);
  assert.equal(run.shown.status, "offer");
  assert.equal(run.shown.fit.verdict, "fits");
  const sent = JSON.stringify(scene.prompts);
  for (const marker of [...PRIVATE_MARKERS, "fits", "clearance"]) assert.ok(!sent.includes(marker), `“${marker}” reached a model`);
  assert.match(run.answer, /checked on the shopper's route in this tab/);
});

function plainFilter(records, need) {
  return records.skus.flatMap((sku) => sku.modes.filter((m) => m.operations.includes(need)).map((m) => `${sku.sku}/${m.mode_id}`));
}

test("a plain catalogue filter can't tell the arms of any unseen pair apart; the notes can", () => {
  const read = (publisher, name) => JSON.parse(readFileSync(new URL(`../${PUBLISHERS[publisher]}/offers/${name}`, import.meta.url), "utf8"));
  for (const pair of pairs.pairs) {
    const records = read(pair.publisher, "records.json");
    const plain = pair.arms.map(() => JSON.stringify(plainFilter(records, "home_delivery")));
    assert.equal(new Set(plain).size, 1, `${pair.id}: the plain filter gives the same answer for both arms`);
    const outcomes = pair.arms.map((arm) => JSON.stringify(arm.expect));
    assert.equal(new Set(outcomes).size, 2, `${pair.id}: the arms need different outcomes`);
    for (const arm of pair.arms) {
      const notes = read(pair.publisher, arm.notes);
      const note = notes.notes.find((n) => n.id === arm.span.note_id);
      assert.ok(note.text.includes(arm.span.quote), `${pair.id}: “${arm.span.quote}” is in ${arm.span.note_id}`);
      assert.ok(records.skus[0].modes.some((m) => m.mode_id === arm.expect.mode_id));
    }
  }
});

test("both origins publish a valid manifest, a two-agent seller network, links and public CORS headers", () => {
  const cp = clearpathBundle(origins);
  const sb = publisherBundle(PUBLISHERS.splitbox, origins);
  const manifest = JSON.parse(cp.get("agent-manifest.json"));
  assert.equal(manifest.networks[0].name, "clearpath_scout");
  assert.ok(cp.has("clearpath_scout.network.json"));
  assert.equal(JSON.parse(cp.get("links.json")).networks.clearpath_scout.delivery_offers, `${SPLITBOX}/splitbox_offers`);
  const seller = JSON.parse(sb.get("splitbox_offers.network.json"));
  assert.deepEqual(seller.tools.map((t) => t.name), ["packing_planner", "offer_checker"]);
  assert.equal(JSON.parse(sb.get("agent-manifest.json")).offer_contract.version, "clearpath-offer/v1");
  for (const [bundle, files] of [[cp, ["agent-manifest.json", "clearpath_scout.network.json", "links.json"]], [sb, ["agent-manifest.json", "splitbox_offers.network.json", "links.json", "offers/*"]]]) {
    const headers = bundle.get("_headers");
    for (const file of files) assert.match(headers, new RegExp(`/${file.replace("*", "\\*")}\\n  Access-Control-Allow-Origin: \\*`));
  }
  const manifest2 = JSON.parse(cp.get("agent-manifest.json"));
  assert.deepEqual(manifest2.allowed_peers, [SPLITBOX, FERNHOUSE]);
  assert.deepEqual(manifest2.actions.agentTools, ["apply_offer"]);
  assert.deepEqual(JSON.parse(cp.get("clearpath_scout.network.json")).tools.map((t) => t.name), ["delivery_scout", "offer_clerk"]);
});

test("ClearPath's full network asks before it reads anything from the seller, and saying no reads nothing", async () => {
  const scene = world({ proposal: proposalFor({ id: "HAL-SEC-3" }) });
  let asked = null;
  const run = await inWorld(scene, (engine) => delegateInNetwork({ engine, product: SAMPLE_PRODUCT, check: async (packages) => checkFit(sampleHome(), packages), fetchImpl: scene.fetchImpl, consent: async (info) => { asked = info; return "deny"; } }));
  assert.equal(run.status, "declined");
  assert.equal(asked.origin, SPLITBOX);
  assert.equal(asked.brief, briefFor(SAMPLE_PRODUCT));
  assert.equal(outbound(scene.log).length, 0);
});

test("the finish picked on the page goes into the brief, and nothing else about the shopper does", () => {
  const splitbox = SELLERS.find((s) => s.id === "splitbox");
  assert.deepEqual(splitbox.finishes.map((f) => f.label), ["Oat linen", "Charcoal velvet"]);
  const velvet = productFor(splitbox, "charcoal-velvet");
  assert.equal(velvet.variant, "charcoal-velvet");
  assert.match(briefFor(velvet), /^Product: Halden three-seat sofa \(SBX-HALDEN-3S\), charcoal velvet\. Brief: deliver into the home/);
  assert.equal(productFor(splitbox, "no-such-finish").variant, "oat-linen");
});

test("SplitBox's one-carton answer for charcoal velvet is vetoed on the sample route by the local check", async () => {
  const proposal = proposalFor({ id: "HAL-ASM-1", variant: "charcoal-velvet", evidence: [{ note_id: "N2", quote: "Charcoal velvet is made to order and only ever ships fully assembled." }] });
  const product = productFor(SELLERS.find((s) => s.id === "splitbox"), "charcoal-velvet");
  const { result } = await ask(world({ proposal }), { home: sampleHome(), product });
  assert.equal(result.status, "offer");
  assert.equal(result.offer.variant, "Charcoal velvet");
  assert.equal(result.fit.verdict, "blocked");
  assert.equal(result.fit.packages[0].certificate.kind, "turn");
});

const sharedFor = (scene) => sharedApplyOffer({ sellers: [`${SPLITBOX}/splitbox_offers`, `${FERNHOUSE}/fernhouse_offers`], fetchImpl: scene.fetchImpl, home: CLEARPATH });

test("ClearPath's bridge shares a public apply_offer that checks a proposal against the seller's records and notes, and never sees a route", async () => {
  const scene = world({});
  const shared = sharedFor(scene);
  assert.equal(shared.name, "apply_offer");
  assert.equal(shared.effect, "read");
  assert.equal(shared.availability, "bridge");
  assert.deepEqual(shared.callerOrigins, ["*"]);
  let shown = 0;
  const close = openDesk({ records: {}, notes: {}, check: async () => { throw new Error("the bridge must not run the shopper's check"); }, show: () => { shown += 1; } });
  try {
    const good = await shared.execute(proposalFor({ id: "HAL-SEC-3", operations: ["curbside_drop", "home_delivery"], evidence: [{ note_id: "N4", quote: "Section-carton sets qualify for split-box home delivery" }] }));
    assert.equal(good.status, "checked");
    assert.match(good.message, /SplitBox's Three section cartons matches its published records and notes/);
    assert.match(good.message, /clearpath\.test/);
    assert.doesNotMatch(JSON.stringify(good), /fits|blocked|spare|clearance/);
    const bad = await shared.execute(proposalFor({ id: "HAL-FRAME-2", operations: ["home_delivery"], evidence: [{ note_id: "N4", quote: "Frame-and-bale orders go to the kerb only." }] }));
    assert.equal(bad.status, "refused");
    assert.ok(bad.problems.some((text) => /contradicts home_delivery/.test(text)));
    const fern = await shared.execute(proposalFor({ id: "OST-MOD-3", publisher: "fernhouse", operations: ["home_delivery"], evidence: [{ note_id: "P1", quote: "our pair of movers will bring them inside your home." }] }));
    assert.equal(fern.status, "checked");
  } finally {
    close();
  }
  assert.equal(shown, 0);
});

test("the buyer origin publishes an action bridge a stock caller can load", () => {
  const cp = clearpathBundle(origins);
  const manifest = JSON.parse(cp.get("agent-manifest.json"));
  assert.equal(manifest.actions.bridge, "./bridge/action-bridge.html");
  const page = String(cp.get("bridge/action-bridge.html"));
  assert.match(page, /<script type="module" src="\.\.\/runtime\/action-bridge\.js"><\/script>/);
  const bridge = JSON.parse(cp.get("bridge/agent-manifest.json"));
  assert.equal(bridge.networks[0].name, "clearpath_scout");
  assert.deepEqual(bridge.actions, { version: 1, module: "./bridge-actions.js" });
  assert.ok(cp.has("bridge/bridge-actions.js"));
  assert.doesNotMatch(String(cp.get("bridge/bridge-actions.js")), /SPLITBOX_ORIGIN|FERNHOUSE_ORIGIN|CLEARPATH_ORIGIN/);
  assert.doesNotMatch(String(cp.get("_headers")), /\/bridge\/[^\n]*\n\s+(X-Frame-Options|Content-Security-Policy)/);
});

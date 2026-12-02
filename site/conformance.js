import { Engine } from "../runtime/engine.js";
import { browserMockCompletion } from "../runtime/llm.js";
import { OtariConnect } from "../runtime/otari-connect.js";
import { askForAnotherWay, delegateInNetwork, linkSeller } from "./ask.js";
import { finishConnect, forgetKey, keepKey, tabKey } from "./key.js";
import { checkFit } from "./offer.js";
import { sampleHome } from "./sample.js";
import { SELLERS, productFor } from "./sellers.js";

const SITE = new URL("../", import.meta.url).href.replace(/\/$/, "");
const host = (url) => new URL(url).host;
const SPLITBOX = SELLERS.find((s) => s.id === "splitbox");
const FERNHOUSE = SELLERS.find((s) => s.id === "fernhouse");
const sellerOrigin = (seller) => new URL(seller.link).origin;
const TEST_KEY = "otk_conformance_test_7f3a";
const OVERRIDES = ["z-ai/glm-5.3-flash", "alibaba/qwen3.8-flash", "tencent/hy4-flash"];

async function fetchJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

function streamed(result) {
  const delta = result.toolCalls.length ? { tool_calls: result.toolCalls.map((tc, index) => ({ index, ...tc })) } : { content: result.content };
  const chunks = [{ model: "stand-in", choices: [{ index: 0, delta: { role: "assistant", ...delta } }] }, { choices: [{ index: 0, delta: {}, finish_reason: result.finishReason }] }];
  return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

async function watched(run, key = "") {
  const seen = [];
  const real = window.fetch;
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    const auth = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)).get("authorization");
    const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null;
    const request = { host: url.host, path: url.pathname, method: init.method ?? "GET", keyed: !auth ? null : key && auth === `Bearer ${key}` ? "yours" : "another", model: body?.model ?? null, thinking: body?.reasoning_effort ?? null, body: typeof init.body === "string" ? init.body : "", status: null };
    seen.push(request);
    if (url.host === "router.invalid") return streamed(browserMockCompletion(body.messages, body.tools));
    const response = await real(input, init);
    request.status = response.status;
    return response;
  };
  let value;
  try {
    value = await run();
  } finally {
    window.fetch = real;
  }
  return { seen, value };
}

function liveEngine(key, { modelOverride = "", originUrl = SITE } = {}) {
  return new Engine({ originUrl, byokKey: key, routerOverride: OtariConnect.routerFor(key), modelOverride, sandboxWorkerUrl: `${SITE}/runtime/sandbox-worker.js` });
}

const needKey = (key) => (key ? null : { ok: false, lines: ["Add your Otari key at the top of this page first. It stays in this tab, goes only to Otari, and closing the tab forgets it."] });

const KEYED = { yours: "your key in the Authorization header", another: "a different key", null: "no key" };
const modelLines = (seen) => seen.filter((r) => r.method === "POST" && r.model).map((r, n) => `Model call ${n + 1}: ${r.method} ${r.host}${r.path} · ${r.model} · thinking ${r.thinking ?? "not sent"} · ${KEYED[r.keyed]} · HTTP ${r.status}`);

const confirmWith = (ask, seller) => async (info) => ((await ask({ peerLabel: `${seller.name}'s ${info.network}`, peerOrigin: info.origin, brief: info.brief })) === "allow" ? "allow" : "deny");
const declined = (seller) => ({ ok: false, lines: [`You chose “Don’t allow”, so nothing was sent to ${seller.name} and this run didn't happen.`] });

function verdictLine(result) {
  if (result.status === "offer") {
    const verdict = result.fit.verdict === "fits" ? "fits the sample route" : result.fit.verdict === "blocked" ? `is blocked on the sample route (${result.fit.packages.find((p) => p.verdict === "blocked")?.label})` : "isn't verified on the sample route";
    return `${result.offer.publisher} proposed ${result.offer.mode.label} (${result.offer.mode.id}). This tab's check: it ${verdict}.`;
  }
  if (result.status === "refused") return `ClearPath refused the proposal: ${result.refusals.join(" ")}`;
  if (result.status === "declined") return "You said no, so nothing was sent.";
  return `Unavailable: ${result.reason.replace(/\.+$/, "")}. Nothing was decided about the route.`;
}

async function heroRun({ key, ask, seller = SPLITBOX, modelOverride = "", home = sampleHome(), link = seller.link, allow = confirmWith(ask, seller) }) {
  const engine = liveEngine(key, { modelOverride });
  const started = performance.now();
  const { seen, value } = await watched(async () => {
    await engine.loadTop();
    linkSeller(engine, link);
    return askForAnotherWay({ engine, product: productFor(seller), home, consent: allow, check: async (packages) => checkFit(home, packages) });
  }, key);
  return { engine, seen, result: value, seconds: ((performance.now() - started) / 1000).toFixed(1) };
}

async function publicFiles() {
  const lines = [`This page was served over ${location.protocol === "https:" ? "HTTPS" : location.protocol.replace(":", "").toUpperCase()} from ${location.host}.`];
  let ok = true;
  for (const file of ["agent-manifest.json", "clearpath_scout.network.json", "links.json", "agent-mcp.json", ".well-known/nsdeploy.json"]) {
    const response = await fetch(`${SITE}/${file}`, { cache: "no-store" });
    ok &&= response.ok && response.headers.get("access-control-allow-origin") === "*";
    lines.push(`${file}: ${response.status} · Access-Control-Allow-Origin: ${response.headers.get("access-control-allow-origin") ?? "not sent"}`);
  }
  const manifest = await fetchJson(`${SITE}/agent-manifest.json`);
  const network = await fetchJson(`${SITE}/clearpath_scout.network.json`);
  const links = await fetchJson(`${SITE}/links.json`);
  lines.push(`The manifest names network ${manifest.networks[0].name}, front agent ${manifest.networks[0].front_man}. Its ${network.tools.length} agents: ${network.tools.map((t) => t.name).join(", ")}. Router ${manifest.llm_router.base_url}, model ${network.llm_config.model_name}, thinking ${network.llm_config.reasoning_effort}.`);
  lines.push(`links.json links delivery_offers to ${links.networks.clearpath_scout.delivery_offers}. Peer policy: ${manifest.peer_policy.mode}, allowed ${manifest.allowed_peers.join(" and ")}.`);
  for (const seller of SELLERS) {
    const origin = sellerOrigin(seller);
    const theirs = await fetchJson(`${origin}/agent-manifest.json`);
    const net = await fetchJson(`${origin}/${theirs.networks[0].name}.network.json`);
    const records = await fetchJson(new URL(theirs.offer_contract.records, `${origin}/`).href);
    lines.push(`Read from ${host(origin)} across origins: manifest, network ${theirs.networks[0].name} (${net.tools.map((t) => t.name).join(" → ")}), records ${records.records_version}. Its CORS let this page read them.`);
  }
  return { ok, lines };
}

async function defaultPath({ key, ask }) {
  const missing = needKey(key);
  if (missing) return missing;
  const manifest = await fetchJson(`${SITE}/agent-manifest.json`);
  const network = await fetchJson(`${SITE}/clearpath_scout.network.json`);
  const { seen, result, seconds } = await heroRun({ key, ask });
  if (result.status === "declined") return declined(SPLITBOX);
  const calls = seen.filter((r) => r.method === "POST" && r.model);
  const ok = result.status === "offer" && calls.length === 1 && calls.every((r) => r.model === network.llm_config.model_name && r.thinking === network.llm_config.reasoning_effort && r.keyed === "yours" && r.status === 200);
  return {
    ok,
    lines: [
      `Manifest router ${manifest.llm_router.base_url}; network model ${network.llm_config.model_name}, thinking ${network.llm_config.reasoning_effort}. No model was picked in this tab, so the runtime used those${OtariConnect.routerFor(key) !== OtariConnect.ROUTER ? `, on Otari's EU address ${OtariConnect.routerFor(key)}` : ""}.`,
      ...modelLines(seen),
      `Other requests: ${seen.length - calls.length}, none with the key: ${seen.filter((r) => !calls.includes(r)).some((r) => r.keyed) ? "FAILED" : "checked"}.`,
      verdictLine(result),
      `${seconds} s from the first request to the checked verdict.`,
    ],
  };
}

async function overridePath({ key, ask, model }) {
  const missing = needKey(key);
  if (missing) return missing;
  const { seen, result, seconds } = await heroRun({ key, ask, modelOverride: model });
  if (result.status === "declined") return declined(SPLITBOX);
  const calls = seen.filter((r) => r.method === "POST" && r.model);
  return {
    ok: calls.length > 0 && calls.every((r) => r.model === model && r.keyed === "yours" && r.status === 200) && result.status !== "unavailable",
    lines: [
      `You picked ${model} in this tab. The runtime sends it in place of the site's model, and drops the site's thinking setting.`,
      ...modelLines(seen),
      verdictLine(result),
      `${seconds} s.`,
    ],
  };
}

async function delegation({ key, ask }) {
  const missing = needKey(key);
  if (missing) return missing;
  const engine = liveEngine(key);
  const home = sampleHome();
  const started = performance.now();
  const { seen, value } = await watched(async () => {
    await engine.loadTop();
    return delegateInNetwork({ engine, product: productFor(SPLITBOX), check: async (packages) => checkFit(home, packages), consent: confirmWith(ask, SPLITBOX) });
  }, key);
  if (value.status === "declined") return declined(SPLITBOX);
  const steps = engine.trace.events.filter((e) => e.phase === "start" && (e.kind === "agent" || e.kind === "tool")).map((e) => (e.kind === "agent" ? `agent ${e.agent} runs (${e.origin})` : `→ ${e.tool}`));
  const action = engine.trace.events.find((e) => e.kind === "tool" && e.phase === "end" && e.tool === "website_apply_offer");
  const shown = value.shown;
  return {
    ok: !!action && shown?.status === "offer",
    lines: [
      ...steps,
      action ? `The runtime checked website_apply_offer's arguments against apply_offer's JSON Schema, then ran it. The receipt the clerk saw says “${/"result":\{"status":"(\w+)"/.exec(action.resultPreview)?.[1] ?? "unknown"}”, with no route and no verdict in it.` : "website_apply_offer was never called.",
      shown?.status === "offer" ? `The page's own check, which no model saw: ${shown.offer.mode.label} ${shown.fit.verdict === "fits" ? "fits" : shown.fit.verdict} the sample route.` : `No offer was applied${shown?.refusals ? `: ${shown.refusals.join(" ")}` : "."}`,
      `${seen.filter((r) => r.method === "POST" && r.model).length} model calls, ${((performance.now() - started) / 1000).toFixed(1)} s.`,
    ],
  };
}

async function namedBorrow({ key, ask, seller }) {
  const origin = sellerOrigin(seller);
  let said = null;
  const confirm = confirmWith(ask, seller);
  const allow = async (info) => {
    said = await confirm(info);
    return said;
  };
  if (!key) {
    const { seen } = await watched(async () => {
      const engine = new Engine({ originUrl: SITE });
      await engine.loadTop();
      linkSeller(engine, seller.link);
      return askForAnotherWay({ engine, product: productFor(seller), home: sampleHome(), consent: async (info) => { await allow(info); return "deny"; } });
    });
    const quiet = seen.every((r) => r.host === location.host);
    if (said === "allow") return { ok: false, lines: [`You chose “Allow once”, but without an Otari key this page stops before ${seller.name}'s agent can run. Add your key at the top, then run it again.`, `Requests to ${host(origin)}: ${seen.filter((r) => r.host === host(origin)).length}. Model calls: 0.`] };
    return { ok: quiet, lines: ["You chose “Don’t allow”.", `Requests to ${host(origin)}: ${seen.filter((r) => r.host === host(origin)).length}. Model calls: 0.`] };
  }
  const { seen, result, engine, seconds } = await heroRun({ key, seller, allow });
  const toSeller = seen.filter((r) => r.host === host(origin));
  if (result.status === "declined") {
    return { ok: seen.every((r) => r.host === location.host), lines: ["You chose “Don’t allow”.", `Requests to ${host(origin)}: ${toSeller.length}. Model calls: ${seen.filter((r) => r.model).length}. No offer was shown.`] };
  }
  const fetched = engine.trace.events.find((e) => e.kind === "remote_fetch" && e.phase === "end" && e.status === "ok");
  const agents = engine.trace.events.filter((e) => e.kind === "agent" && e.phase === "start").map((e) => `${e.agent} (${e.origin})`);
  return {
    ok: !!fetched && result.status === "offer",
    lines: [
      `You allowed ${host(origin)}. Only then did this tab fetch ${fetched ? `${fetched.fetchedUrls.manifest} and ${fetched.fetchedUrls.hocon.replace("/./", "/")}` : "nothing"}, the exact network named ${linkedName(seller)}.`,
      `Agents that ran, all in this tab, on your router: ${agents.join(", ")}.`,
      `Requests to ${host(origin)}: ${toSeller.length}, all ${[...new Set(toSeller.map((r) => r.method))].join("/")}, ${toSeller.some((r) => r.keyed) ? "one with the key" : "none with the key"}.`,
      verdictLine(result),
      `${seconds} s.`,
    ],
  };
}

const linkedName = (seller) => seller.link.split("/").pop();

async function missingName({ ask }) {
  const wrong = `${sellerOrigin(SPLITBOX)}/splitbox_offers_v9`;
  const { seen, value } = await watched(async () => {
    const engine = new Engine({ originUrl: SITE });
    await engine.loadTop();
    linkSeller(engine, wrong);
    return askForAnotherWay({ engine, product: productFor(SPLITBOX), home: sampleHome(), consent: confirmWith(ask, SPLITBOX) });
  });
  if (value.status === "declined") return declined(SPLITBOX);
  const paths = seen.filter((r) => r.host === host(wrong)).map((r) => r.path);
  return {
    ok: value.status === "unavailable" && !paths.some((p) => p.endsWith(".network.json") || p.startsWith("/offers/")),
    lines: [`Linked to ${wrong}.`, verdictLine(value), `Fetched from ${host(wrong)}: ${[...new Set(paths)].join(", ")}. No other network was loaded or run, and no records or notes were read.`],
  };
}

async function keyStaysHome({ ask }) {
  const peer = `${sellerOrigin(SPLITBOX)}/test-networks/other-router`;
  const engine = new Engine({ originUrl: `${SITE}/test-networks/key-caller`, byokKey: TEST_KEY });
  engine.onLinkRequired = async () => `${peer}/other_router`;
  engine.onConsent = ask;
  const { seen } = await watched(async () => {
    await engine.loadTop();
    return engine.run("Go.");
  }, TEST_KEY);
  const declared = (await fetchJson(`${peer}/agent-manifest.json`)).llm_router.base_url;
  const named = (await fetchJson(`${peer}/other_router.json`)).llm_config.model_name;
  const toRouter = seen.filter((r) => r.host === "router.invalid");
  const toPeer = seen.filter((r) => r.host === host(peer));
  const peerCalls = engine.trace.events.filter((e) => e.kind === "model_call" && e.phase === "start" && e.origin === host(peer));
  return {
    ok: toRouter.length > 0 && toRouter.every((r) => r.keyed === "yours") && toPeer.every((r) => !r.keyed) && !seen.some((r) => r.host === host(declared)) && seen.every((r) => !r.body.includes(TEST_KEY)),
    lines: [
      "This run uses a made-up test key, not yours. The caller's router is router.invalid, answered in this tab by a stand-in model.",
      `${toRouter.length} model calls went to router.invalid, ${toRouter.every((r) => r.keyed === "yours") ? "each with the test key in its Authorization header" : "not all with the test key"}.`,
      `${toPeer.length} requests went to ${host(peer)} for public files: ${toPeer.some((r) => r.keyed) ? "one carried the key" : "none carried the key"}. No request body anywhere held the key.`,
      `The peer's manifest asks for ${declared}. Requests sent there: ${seen.filter((r) => r.host === host(declared)).length}.`,
      `Its agent ran on ${[...new Set(peerCalls.map((e) => e.model))].join(", ") || "the caller's model"}, the caller's choice, not ${named}.`,
    ],
  };
}

const CANARY = { label: "PLANCANARY-7740", address: "Flat 4B, 17 Canary Row, Testville ZX1 9QQ", widths: ["1103 mm", "803 mm", "997 mm", "951 mm"] };

async function privatePlan({ key, ask }) {
  const missing = needKey(key);
  if (missing) return missing;
  const home = sampleHome();
  home.label = `${CANARY.label} ${CANARY.address}`;
  home.address = CANARY.address;
  home.route.name = `${CANARY.label} route`;
  const e = home.route.elements;
  [e[0].width, e[1].clear, e[2].width] = CANARY.widths;
  [e[3].width, e[4].width] = [CANARY.widths[3], CANARY.widths[3]];
  const markers = [CANARY.label, "Canary Row", "ZX1 9QQ", "1103", "803", "997", "951"];
  const { seen, result, engine } = await heroRun({ key, ask, home });
  if (result.status === "declined") return declined(SPLITBOX);
  const outgoing = seen.filter((r) => r.host !== location.host);
  const hits = outgoing.flatMap((r) => markers.filter((m) => `${r.path} ${r.body}`.includes(m)).map((m) => `${m} → ${r.host}`));
  const handed = engine.trace.events.find((e) => e.kind === "remote_call" && e.phase === "start");
  return {
    ok: hits.length === 0 && result.status === "offer" && Object.keys(handed?.requestPayload?.sly_data ?? {}).length === 0,
    lines: [
      `This run's private plan: ${CANARY.label}, ${CANARY.address}, widths ${CANARY.widths.join(", ")}.`,
      `${outgoing.length} requests left this site. Plan values found in their addresses or bodies: ${hits.length ? hits.join("; ") : "none"}.`,
      `sly_data handed to ${handed?.peerOrigin ?? "the seller"}: ${Object.keys(handed?.requestPayload?.sly_data ?? {}).join(", ") || "nothing"}.`,
      `What the seller's planner was sent: “${handed?.requestPayload?.user_message?.text ?? ""}”`,
      verdictLine(result),
    ],
  };
}

async function grantedField({ ask }) {
  const engine = new Engine({ originUrl: `${SITE}/test-networks/private-caller` });
  engine.onLinkRequired = async () => `${sellerOrigin(SPLITBOX)}/test-networks/plain-peer/plain_peer`;
  engine.onConsent = ask;
  const slyData = { preferred_units: "mm", floorplan_widths: "1103/803/997/951 mm" };
  await engine.loadTop();
  await engine.run("Go.", { slyData });
  const call = engine.trace.events.find((e) => e.kind === "remote_call" && e.phase === "start");
  const handed = Object.keys(call?.requestPayload?.sly_data ?? {});
  const allowed = engine.topFrontSpec().allow.to_downstream.sly_data;
  return {
    ok: !!call && handed.join() === allowed.join(),
    lines: [
      `Private context in this run: ${Object.keys(slyData).join(", ")}. The caller's front agent allows only ${allowed.join(", ")} to leave.`,
      call ? `The request handed to ${call.peerOrigin} carried: ${handed.join(", ") || "nothing"}.` : "No request reached the peer.",
      `${Object.keys(slyData).filter((k) => !handed.includes(k)).join(", ")} never left this site.`,
    ],
  };
}

async function stop(folder, link = null) {
  const engine = new Engine({ originUrl: `${SITE}/test-networks/${folder}` });
  if (link) engine.onLinkRequired = async ({ sourceNetwork }) => `${SITE}/test-networks/${link[sourceNetwork]}`;
  try {
    await engine.loadTop();
  } catch (error) {
    return { ok: true, lines: [`The runtime refused to load it: ${error.message}`, "No model was called."] };
  }
  await engine.run("Go.");
  const said = engine.trace.events.flatMap((e) => {
    if (e.kind === "composition_limit") return [`Stopped: ${e.reason}.`];
    if (e.kind === "tool" && e.status === "error" && e.phase === "end") return [`Stopped: ${e.error}`];
    if (e.kind === "tool" && e.phase === "end" && /^Skipped/.test(e.resultPreview ?? "")) return [`Stopped: ${e.resultPreview.replace(/ Continue with .*$/, "")}`];
    return [];
  });
  const agents = engine.trace.events.filter((e) => e.kind === "agent" && e.phase === "start").length;
  return { ok: said.length > 0, lines: [...new Set(said)].slice(0, 3).concat(agents === 1 ? "1 agent ran." : `${agents} agent runs in all.`) };
}

async function unreachable() {
  const link = "https://unreachable-seller.invalid/splitbox_offers";
  const engine = new Engine({ originUrl: SITE });
  await engine.loadTop();
  engine.runtimeAllowedPeers.add(new URL(link).origin);
  linkSeller(engine, link);
  const result = await askForAnotherWay({ engine, product: productFor(SPLITBOX), home: sampleHome(), consent: async () => "allow" });
  return { ok: result.status === "unavailable" && !result.fit, lines: [`Linked to ${link}, a seller that can't be reached.`, verdictLine(result), "The page shows “unavailable”. It never says the sofa doesn't fit."] };
}

const CHECKS = [
  {
    spec: "Publish a two-agent HOCON network and a manifest from an ordinary HTTPS web host.",
    body: "ClearPath's manifest, its two-agent network, its link map and the agent MCP card are plain files on a static host, readable from any site. The two test sellers publish theirs the same way.",
    runs: [{ label: "Fetch the public files on all three origins", run: publicFiles }],
  },
  {
    spec: "Load and run that network in a browser with the site’s published default router and model; if BYOK is offered, also demonstrate the user-selected path.",
    body: "The published default router is Otari and the default model is Gemini 3.1 Flash Lite with thinking off. The first run asks SplitBox on that default with your key. The second runs the same ask on a model you pick here. Each asks you first, then prints a receipt of every model call. Receipts say only whether your key was in the Authorization header; no part of it is printed.",
    recorded: "check2",
    runs: [
      { label: "Run on the default router and model (asks you first)", run: defaultPath, key: true },
      { label: "Run on the model picked here (asks you first)", run: overridePath, key: true, model: true },
    ],
  },
  {
    spec: "Call an internal agent and at least one grounded capability through MCP or a registered local site action.",
    body: "This runs ClearPath's whole network: delivery_scout asks the linked seller, then hands the proposal to the internal agent offer_clerk, which calls the page's registered action apply_offer. The runtime checks the call's arguments against the action's JSON Schema before the page checks every package on the route. Nothing is read from SplitBox until you allow it. The timed Ask button on the home page skips these extra model turns and calls the same action from the page's own code.",
    recorded: "check3",
    runs: [{ label: "Run ClearPath's full network (asks you first)", run: delegation, key: true }],
  },
  {
    spec: "After user approval, load an exact named network from a second origin and run it locally in the caller’s browser.",
    body: "Nothing is sent to a seller until you allow it here. Then the runtime fetches that seller's manifest, finds the exact network the link names, checks it and runs it in this tab on your router. The same code asks Fernhouse when the link points there. A link to a name the seller doesn't publish stops without running anything else.",
    recorded: "check4",
    runs: [
      { label: "Ask SplitBox (asks you first)", run: (o) => namedBorrow({ ...o, seller: SPLITBOX }), key: true },
      { label: "Ask Fernhouse with the same code (asks you first)", run: (o) => namedBorrow({ ...o, seller: FERNHOUSE }), key: true },
      { label: "Link to a network SplitBox doesn't publish (asks you first)", run: missingName },
    ],
  },
  {
    spec: "When a user key is active, show that the second site never receives it and cannot change the caller’s router.",
    body: "A caller with a made-up test key runs a network from SplitBox's origin whose manifest names a different router and model. This page wraps its own fetch and logs every request the run makes.",
    runs: [{ label: "Run with a test key and watch the requests", run: keyStaysHome }],
  },
  {
    spec: "Show that private context is absent at the peer unless a named field is explicitly allowed.",
    body: "The first run asks SplitBox while this tab holds a made-up private plan with an address and odd widths, then searches every outgoing request for them. The second gives a test caller two private fields and lets exactly one go to a named peer.",
    recorded: "check6",
    runs: [
      { label: "Ask SplitBox with a private plan in the tab (asks you first)", run: privatePlan, key: true },
      { label: "Allow one named field to a test peer", run: grantedField },
    ],
  },
  {
    spec: "Stop an invalid network, a composition cycle, an over-budget request, and a denied origin with visible errors.",
    body: "Each run loads a small published test network and runs it on the in-browser stand-in model. The last one points the real ask at a seller that can't be reached.",
    runs: [
      { label: "A network whose agent names a missing agent", run: () => stop("missing-agent") },
      { label: "A network file that isn’t valid", run: () => stop("not-a-network") },
      { label: "Two networks that hand off to each other", run: () => stop("cycle-a", { cycle_a: "cycle-b/cycle_b", cycle_b: "cycle-a/cycle_a" }) },
      { label: "A request that fans out to 30 agent runs", run: () => stop("over-budget") },
      { label: "A network that calls a site its manifest doesn’t allow", run: () => stop("denied-origin") },
      { label: "A seller that can't be reached", run: unreachable },
    ],
  },
];

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function render(recorded) {
  document.querySelector("#checks").innerHTML = CHECKS.map((c, i) => `
    <li class="check">
      <div class="check-head"><span class="num">${i + 1}</span><span class="pill">Runs live</span>${c.runs.some((r) => r.key) ? '<span class="pill quiet">Uses your key</span>' : '<span class="pill quiet">No key needed</span>'}</div>
      <p class="spec">“${escape(c.spec)}”</p>
      <p>${escape(c.body)}</p>
      ${c.runs.map((r, k) => `<div class="run" id="run-${i}-${k}">${r.model ? `<label class="model">Model <select id="model-${i}-${k}">${OVERRIDES.map((m) => `<option>${m}</option>`).join("")}</select></label>` : ""}<button type="button" data-check="${i}" data-run="${k}">${escape(r.label)}</button><pre class="out" id="out-${i}-${k}" hidden></pre></div>`).join("")}
      ${c.recorded && recorded?.[c.recorded] ? `<details class="recorded"><summary>Recorded run, ${escape(recorded.date)}</summary><pre class="out">${escape(recorded[c.recorded].join("\n"))}</pre></details>` : ""}
    </li>`).join("");
}

function asker(place) {
  return (info) => new Promise((resolve) => {
    const card = document.createElement("div");
    card.className = "ask";
    card.innerHTML = `<p>Run <b>${escape(info.peerLabel)}</b> from <b>${escape(info.peerOrigin)}</b> in this tab?${info.brief ? ` It gets only: “${escape(info.brief)}”` : ""}</p><p class="promise">Your floorplan stays here. Nothing is fetched from that site until you allow it.</p><div><button type="button" data-answer="allow">Allow once</button><button type="button" class="ghost" data-answer="decline">Don’t allow</button></div>`;
    place.append(card);
    card.addEventListener("click", (event) => {
      const answer = event.target.closest("[data-answer]")?.dataset.answer;
      if (!answer) return;
      card.remove();
      resolve(answer);
    });
  });
}

function keyNow() {
  return document.querySelector("#key").value.trim();
}

async function boot() {
  const note = document.querySelector("#key-note");
  const connected = await finishConnect();
  if (connected) note.textContent = connected.message;
  const saved = tabKey().key;
  if (saved?.startsWith("otk_")) document.querySelector("#key").value = saved;
  document.querySelector("#key-connect").addEventListener("click", () => OtariConnect.connect((text) => { note.textContent = text; }));
  document.querySelector("#key").addEventListener("change", () => {
    const key = keyNow();
    if (key) keepKey(key);
  });
  document.querySelector("#key-forget").addEventListener("click", () => {
    forgetKey();
    document.querySelector("#key").value = "";
    note.textContent = "Forgotten. No Otari key is kept in this browser for ClearPath.";
  });
  const recorded = await fetchJson(`${SITE}/evidence/live-gate.json`).then((gate) => gate.conformance ?? null, () => null);
  render(recorded);
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-check]");
    if (!button) return;
    const { check, run } = button.dataset;
    const out = document.getElementById(`out-${check}-${run}`);
    button.disabled = true;
    out.hidden = false;
    out.textContent = "Running…";
    delete out.dataset.ok;
    try {
      const model = document.getElementById(`model-${check}-${run}`)?.value;
      const result = await CHECKS[check].runs[run].run({ ask: asker(button.parentElement), key: keyNow(), model });
      out.textContent = result.lines.join("\n");
      out.dataset.ok = String(result.ok);
    } catch (error) {
      out.textContent = `This run failed: ${error.message}`;
      out.dataset.ok = "false";
    }
    button.disabled = false;
  });
}

if (typeof document !== "undefined" && document.querySelector("#checks")) boot();

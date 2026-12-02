import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { serve } from "../scripts/serve.mjs";

const out = process.argv[2];
if (!out) throw new Error("Usage: node test/hero-proof.mjs <folder for screenshots and results>");
mkdirSync(out, { recursive: true });
const originsFile = new URL("../origins.local.json", import.meta.url).pathname;
const origins = JSON.parse(readFileSync(originsFile, "utf8"));
execFileSync(process.execPath, [new URL("../scripts/build.mjs", import.meta.url).pathname, originsFile], { stdio: "inherit" });
const servers = await Promise.all(["clearpath", "splitbox"].map((name) => serve(name, Number(new URL(origins[name]).port))));

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};
const SHOTS = {
  desktop: { jam: "01-jam-desktop.png", mid: "02-swap-mid-desktop.png", fit: "03-fit-desktop.png", consent: "04-consent-desktop.png" },
  mobile: { jam: "05-mobile-jam.png", fit: "06-mobile-fit.png" },
};
const RECORD_FRAMES = () => {
  window.__frames = [];
  const step = (t) => {
    window.__frames.push(t);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
};

const browser = await chromium.launch({ headless: true });
const results = { runs: [], allow: null };
try {
  for (const [name, device] of Object.entries(VIEWPORTS)) {
    for (let run = 1; run <= 3; run++) results.runs.push(await interaction(name, device, run));
  }
  results.allow = await allowRun();
} finally {
  await browser.close();
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
}
writeFileSync(`${out}/hero-proof.json`, `${JSON.stringify(results, null, 2)}\n`);
for (const r of results.runs) {
  console.log(`${r.viewport} run ${r.run}: ${r.frames.count} frames, ${r.frames.within18}% ≤18 ms, max ${r.frames.max} ms, over 33.4 ms ${r.frames.over33}; console errors ${r.consoleErrors.length}; overflow ${r.overflow}; denial peer requests ${r.denial.peerRequests}`);
}
console.log(`allow run: ${JSON.stringify(results.allow.summary)}`);
const failed = results.runs.filter((r) => r.frames.within18 < 95 || r.frames.over33 > 0 || r.consoleErrors.length || r.overflow || r.denial.peerRequests !== 0 || !r.checks.every((c) => c.ok));
if (failed.length || !results.allow.summary.ok) process.exitCode = 1;

async function interaction(name, device, run) {
  const context = await browser.newContext(device);
  const page = await context.newPage();
  await page.addInitScript(RECORD_FRAMES);
  const consoleErrors = [];
  const requests = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  page.on("request", (r) => requests.push(r.url()));
  const checks = [];
  const check = (what, ok) => checks.push({ what, ok: !!ok });
  const phase = (p) => page.waitForFunction((want) => document.body.dataset.phase === want, p, { timeout: 15000 });
  const settled = (tone) => page.waitForFunction((want) => document.body.dataset.phase === "settled" && document.body.dataset.tone === want, tone, { timeout: 15000 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  let overflowSeen = false;
  const shot = async (key) => {
    const file = SHOTS[name][key];
    if (run === 1 && file) await page.screenshot({ path: `${out}/${file}` });
  };

  const started = Date.now();
  await page.goto(`${origins.clearpath}/`);
  await settled("jam");
  check("jam headline", (await page.textContent("#headline")) === "This box jams");
  overflowSeen ||= await overflow();
  await page.waitForTimeout(500);
  await shot("jam");
  await page.click("label.switch");
  await page.waitForFunction(() => document.getElementById("door-readout").textContent.includes("800 mm"));
  check("leaf removed opens the door to 800 mm and the big box still jams", (await page.textContent("#one-status")).includes("Jams"));
  await page.click("label.switch");
  await page.waitForFunction(() => document.getElementById("door-readout").textContent.includes("755 mm"));
  await page.waitForTimeout(300);
  const clicked = Date.now();
  await page.click("#swap");
  await phase("swap");
  await page.waitForTimeout(1900);
  overflowSeen ||= await overflow();
  await shot("mid");
  await settled("fit");
  const swapMs = Date.now() - clicked;
  check("fit headline", (await page.textContent("#headline")) === "These boxes fit this measured route");
  check("both options readable", (await page.textContent("#one-status")).includes("Jams") && (await page.textContent("#alt-status")).includes("Fits this measured route"));
  await page.waitForTimeout(1000);
  overflowSeen ||= await overflow();
  await shot("fit");
  const peerBefore = requests.filter((u) => u.startsWith(origins.splitbox)).length;
  await page.click("#ask");
  await page.waitForSelector("#consent[open]");
  check("consent card says the floorplan stays here", (await page.textContent("#consent .promise")) === "Your floorplan stays here.");
  overflowSeen ||= await overflow();
  await shot("consent");
  await page.click("#consent-deny");
  await page.waitForFunction(() => document.getElementById("ask-result").textContent.includes("SplitBox wasn't contacted."));
  await page.waitForTimeout(800);
  const peerRequests = requests.filter((u) => u.startsWith(origins.splitbox)).length - peerBefore;
  overflowSeen ||= await overflow();
  const frames = await page.evaluate(() => window.__frames);
  await context.close();
  return {
    viewport: name, run, seconds: (Date.now() - started) / 1000, swapMs,
    frames: frameStats(frames), consoleErrors, overflow: overflowSeen,
    denial: { peerRequests, peerRequestsWholeRun: requests.filter((u) => u.startsWith(origins.splitbox)).length },
    checks,
  };
}

function frameStats(stamps) {
  const gaps = stamps.slice(1).map((t, i) => t - stamps[i]).filter((g) => g > 0);
  const sorted = [...gaps].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    count: gaps.length,
    within18: +((100 * gaps.filter((g) => g <= 18).length) / gaps.length).toFixed(2),
    over33: gaps.filter((g) => g > 33.4).length,
    p50: +pick(0.5).toFixed(2), p95: +pick(0.95).toFixed(2), max: +Math.max(...gaps).toFixed(2),
  };
}

async function allowRun() {
  const context = await browser.newContext(VIEWPORTS.desktop);
  const page = await context.newPage();
  const consoleErrors = [];
  const outgoing = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  page.on("request", (r) => {
    if (!r.url().startsWith(origins.clearpath)) outgoing.push({ url: r.url(), method: r.method(), auth: !!r.headers().authorization, body: r.postData() ?? "" });
  });
  const records = JSON.parse(readFileSync(new URL("../splitbox/offers/records.json", import.meta.url), "utf8"));
  const mode = records.skus[0].modes.find((m) => m.mode_id === "HAL-SEC-3");
  const proposal = {
    contract: "clearpath-offer/v1", records_version: records.records_version, sku: "SBX-HALDEN-3S", variant: "oat-linen", mode_id: mode.mode_id,
    packages: mode.packages.map((p) => ({ package_id: p.package_id, size: p.size })), assembly: mode.assembly.map((a) => a.step),
    operations: ["curbside_drop", "home_delivery"],
    evidence: [{ note_id: "N4", quote: "Section-carton sets qualify for split-box home delivery" }],
  };
  const sse = (delta) => `data: ${JSON.stringify({ model: "google/gemini-3.1-flash-lite", choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`;
  const call = (name, args) => sse({ tool_calls: [{ index: 0, id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  await context.route("https://api.otari.ai/**", async (route) => {
    const body = JSON.parse(route.request().postData());
    const tools = (body.tools ?? []).map((t) => t.function.name);
    const reply = body.messages.some((m) => m.role === "tool") ? sse({ content: "done" })
      : tools.includes("delivery_offers") ? call("delivery_offers", { request: body.messages.at(-1).content })
      : tools.includes("offer_checker") ? call("offer_checker", proposal) : sse({ content: "done" });
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: reply });
  });
  await page.goto(`${origins.clearpath}/`);
  await page.waitForFunction(() => document.body.dataset.phase === "settled" && document.body.dataset.tone === "jam");
  await page.click("#ask");
  await page.waitForSelector("#consent[open]");
  const allowed = Date.now();
  await page.click("#consent-allow");
  await page.fill("#key-input", "otk_test_STUBKEY_0000");
  await page.click("#key-form button[type=submit]");
  await page.waitForFunction(() => document.querySelector(".ask-verdict"), null, { timeout: 15000 });
  const ms = Date.now() - allowed;
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${out}/07-offer-desktop-stub-router.png` });
  const verdict = await page.textContent(".ask-verdict");
  const markers = ["2600 mm", "1100 mm", "950 mm", "820 mm", "Landing", "Living room", "Sample flat"];
  const leaked = outgoing.filter((r) => markers.some((m) => r.body.includes(m) || r.url.includes(m)));
  const toPeer = outgoing.filter((r) => r.url.startsWith(origins.splitbox));
  const toRouter = outgoing.filter((r) => r.url.startsWith("https://api.otari.ai"));
  await context.close();
  const summary = {
    ok: /fit/i.test(verdict) && leaked.length === 0 && toPeer.every((r) => r.method === "GET" && !r.auth) && toRouter.every((r) => r.auth) && consoleErrors.length === 0,
    verdict, msFromAllowWithStubRouter: ms, peerRequests: toPeer.length, routerRequests: toRouter.length,
    otherHosts: [...new Set(outgoing.filter((r) => !r.url.startsWith(origins.splitbox) && !r.url.startsWith("https://api.otari.ai")).map((r) => new URL(r.url).host))],
    planMarkersLeaked: leaked.length, consoleErrors,
  };
  return { summary };
}

import { solve } from "../fit-kit/index.js";

const SITE = new URL("../", import.meta.url).href;
const escape = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const tag = (verdict) => `<span class="tag ${escape(verdict)}">${escape(verdict)}</span>`;
const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;

async function fetchJson(path) {
  const response = await fetch(new URL(path, SITE), { cache: "no-store" });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function runFixtures(evidence) {
  return evidence.fixtures.map((fixture) => {
    const checks = fixture.checks.map((check) => {
      const started = performance.now();
      const got = solve(check.input);
      return { ...check, got: got.verdict, ms: performance.now() - started, clearance: got.packages?.length && got.verdict === "fits" ? Math.min(...got.packages.map((p) => p.clearance)) : null, certificate: got.packages?.find((p) => p.certificate)?.certificate?.kind ?? null };
    });
    return { ...fixture, checks, pass: checks.every((c) => c.got === c.oracle) };
  });
}

export function scoreGate(gate, limitMs = 5000) {
  const runs = gate.runs ?? [];
  const valid = runs.filter((r) => r.valid);
  const within = valid.filter((r) => r.ms <= limitMs);
  const ms = runs.map((r) => r.ms);
  return { total: runs.length, valid: valid.length, within: within.length, p50: ms.length ? median(ms) : null, max: ms.length ? Math.max(...ms) : null, models: [...new Set(runs.map((r) => r.model))] };
}

function fixtureTable(rows) {
  return `<div class="table"><table><thead><tr><th>Fixture</th><th>Group</th><th>Oracle label</th><th>fit-kit, in this tab</th><th class="n">ms</th><th>How the label was derived</th></tr></thead><tbody>${rows.flatMap((f) => f.checks.map((c, k) => `
    <tr><td class="t">${k === 0 ? escape(f.id) : ""}${c.name ? `<br><span class="small">${escape(c.name)}</span>` : ""}</td><td class="t">${k === 0 ? escape(f.group) : ""}</td><td>${tag(c.oracle)}</td><td>${tag(c.got)}${c.clearance !== null ? ` <span class="small">${c.clearance} mm</span>` : ""}${c.certificate ? ` <span class="small">${escape(c.certificate)} proof</span>` : ""}</td><td class="n">${c.ms.toFixed(1)}</td><td class="ev">${escape(c.evidence)}</td></tr>`)).join("")}</tbody></table></div>`;
}

function gateTable(gate) {
  return `<div class="table"><table><thead><tr><th class="n">#</th><th>Device</th><th>Run</th><th class="n">Time</th><th class="n">Model calls</th><th>Checked verdict</th><th>≤ 5.0 s</th></tr></thead><tbody>${gate.runs.map((r) => `
    <tr><td class="n">${r.n}</td><td class="t">${escape(r.device)} ${escape(r.viewport)}</td><td>${escape(r.kind)}</td><td class="n">${seconds(r.ms)}</td><td class="n">${r.completions}</td><td>${escape(r.verdict)}</td><td>${r.valid && r.ms <= 5000 ? '<span class="tag pass">yes</span>' : '<span class="tag fail">no</span>'}</td></tr>`).join("")}</tbody></table></div>`;
}

function eventList(gate) {
  const items = (gate.events ?? []).map((e) => `<li><b>${escape(e.title)}.</b> ${escape(e.detail)}${e.quote ? ` <q>${escape(e.quote)}</q>` : ""} <span class="small">${escape(e.when ?? gate.date)} · ${escape(e.model ?? "")}</span></li>`);
  return items.length ? `<ul class="plain">${items.join("")}</ul>` : "<p class=\"small\">No live seller runs are published yet.</p>";
}

function egressList(gate) {
  const e = gate.egress;
  if (!e) return "";
  return `<ul class="plain">${e.lines.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>`;
}

export function render(fixtures, gate) {
  const checks = fixtures.flatMap((f) => f.checks);
  const passed = fixtures.filter((f) => f.pass).length;
  const falseClears = checks.filter((c) => c.got === "fits" && c.oracle !== "fits").length;
  const falseBlocks = checks.filter((c) => c.got === "blocked" && c.oracle !== "blocked").length;
  const score = gate ? scoreGate(gate) : null;
  return `
  <p class="eyebrow">Results</p>
  <h1>What ClearPath has shown, and what runs again in your browser.</h1>
  <p class="lead">Two kinds of evidence, kept apart. <b>Re-run now:</b> the 20 fit fixtures are solved again by fit-kit in this tab as the page loads. <b>Recorded:</b> the timed live runs, the seller runs, the veto, the note flip and the egress checks happened on ${escape(gate?.date ?? "the recorded date")} against the test publishers; this page only counts them from <code>evidence/live-gate.json</code> and doesn't repeat them.</p>
  <div class="stats">
    <div class="stat ${passed === fixtures.length ? "fit" : "jam"}"><b>${passed}/${fixtures.length}</b><span>Re-run now: fixtures where fit-kit matches the separate label</span></div>
    <div class="stat"><b>${falseClears + falseBlocks}</b><span>Re-run now: false clears or false blocks across ${checks.length} checks on this set</span></div>
    ${score ? `<div class="stat ${score.within === score.total ? "fit" : "jam"}"><b>${score.within}/${score.total}</b><span>Recorded: live runs with a checked verdict painted within 5.0 s</span></div>
    <div class="stat"><b>${seconds(score.p50)}</b><span>Recorded: median live run · slowest ${seconds(score.max)}</span></div>` : ""}
  </div>

  <h2>Re-run now: 20 team-authored, separately labelled fixtures</h2>
  <p>We wrote these fixtures ourselves; they test fit-kit against labels derived without it, not against real deliveries. ${escape(fixtures.labelledBy)} Contact counts as a block; every wall gets a 10 mm tolerance. fit-kit proposes paths over a lattice of positions and rotations and verifies each path's continuous sweep; every block carries an opening, headroom or turn certificate. A search that runs out of budget says “unverified”, never “blocked”. Stairs and tilting return “unsupported”.</p>
  ${fixtureTable(fixtures)}

  ${gate ? `<h2>Recorded: ten timed live runs</h2>
  <p>${escape(gate.summary)}</p>
  <p class="small">Clock: ${escape(gate.clock)} Model ${score.models.map((m) => `<code>${escape(m)}</code>`).join(", ")}, thinking ${escape(gate.thinking)}, on ${escape(gate.router)}. ${escape(gate.date)}.</p>
  ${gateTable(gate)}

  <h2>Recorded: test publishers, the local veto and the conformance runs</h2>
  ${eventList(gate)}

  <h2>Recorded: nothing private leaves the tab</h2>
  ${egressList(gate)}` : ""}

  <h2>fit-kit, on its own</h2>
  <p>The fit check is a small Apache 2.0 library with no dependencies and its own licence file. Copy it into an empty folder and import it directly:</p>
  <pre class="code">curl -sL https://github.com/markmdev/clearpath/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 clearpath-main/fit-kit</pre>
  <pre class="code">import { solve } from "./fit-kit/index.js";

const result = solve({
  route: { tolerance: "10 mm", elements: [
    { kind: "straight", label: "Landing", width: "1100 mm", length: "2600 mm" },
    { kind: "door", label: "Flat door", clear: "800 mm", wall: "120 mm" },
    { kind: "room", label: "Living room", width: "3400 mm", length: "3000 mm" },
  ] },
  packages: [{ label: "Sofa carton", size: "2240 × 960 × 700 mm", carry: "on-side" }],
});
result.verdict; // "fits" | "blocked" | "unverified" | "unsupported"</pre>`;
}

async function start() {
  const main = document.querySelector("#results");
  try {
    const [evidence, gate] = await Promise.all([fetchJson("evidence/fixtures.json"), fetchJson("evidence/live-gate.json")]);
    const fixtures = runFixtures(evidence);
    fixtures.labelledBy = `Labels come from ${evidence.labelled_by.replace(/^test\/oracle\.js and test\/labels\.js: /, "an independent oracle: ")}`;
    main.innerHTML = render(fixtures, gate);
  } catch (error) {
    main.querySelector("h1").textContent = "The evidence files couldn’t be read";
    main.insertAdjacentHTML("beforeend", `<p class="lead">${escape(error.message)}</p>`);
  }
}

if (typeof document !== "undefined" && document.querySelector("#results")) start();

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { solve } from "../fit-kit/solver.js";

const PASSES = 5;
const fixtures = JSON.parse(readFileSync(new URL("./fixtures.json", import.meta.url), "utf8")).fixtures;
const queries = fixtures.map((f) => ({ id: f.id, inputs: f.checks.map((c) => JSON.stringify(c.input)) }));

export function runBench(solveFn, list, passes) {
  const rows = [];
  for (let pass = 1; pass <= passes; pass++) {
    for (const query of list) {
      const started = performance.now();
      const verdicts = query.inputs.map((typed) => solveFn(JSON.parse(typed)).verdict);
      rows.push({ pass, id: query.id, ms: performance.now() - started, verdicts });
    }
  }
  return rows;
}

function summary(rows) {
  const sorted = rows.map((r) => r.ms).sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const slowest = rows.reduce((a, b) => (b.ms > a.ms ? b : a));
  return { queries: rows.length, p50: +pick(0.5).toFixed(2), p95: +pick(0.95).toFixed(2), max: +sorted.at(-1).toFixed(2), slowest: `${slowest.id} (pass ${slowest.pass})` };
}

const node = summary(runBench(solve, queries, PASSES));
console.log(`node      ${JSON.stringify(node)}`);

if (!process.argv.includes("--node-only")) {
  const { chromium } = await import("playwright");
  const { serve } = await import("../scripts/serve.mjs");
  const originsFile = new URL("../origins.local.json", import.meta.url).pathname;
  const origins = JSON.parse(readFileSync(originsFile, "utf8"));
  execFileSync(process.execPath, [new URL("../scripts/build.mjs", import.meta.url).pathname, originsFile], { stdio: "ignore" });
  const server = await serve("clearpath", Number(new URL(origins.clearpath).port));
  const browser = await chromium.launch();
  try {
    for (const [name, device] of [["chromium desktop", { viewport: { width: 1440, height: 900 } }], ["chromium mobile", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }]]) {
      const page = await browser.newPage(device);
      await page.goto(`${origins.clearpath}/agent-manifest.json`);
      const rows = await page.evaluate(async ({ list, passes, source }) => {
        const { solve } = await import("/fit-kit/solver.js");
        const runBench = new Function(`return (${source})`)();
        return runBench(solve, list, passes);
      }, { list: queries, passes: PASSES, source: runBench.toString() });
      console.log(`${name.padEnd(9)} ${JSON.stringify(summary(rows))}`);
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseHocon } from "../runtime/hocon.js";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";
import { fixtureEvidence } from "../scripts/evidence.mjs";

const root = new URL("../", import.meta.url);
const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
const ours = tracked.filter((path) => !path.startsWith("runtime/") && /\.(js|mjs|css|html)$/.test(path));
const read = (path) => readFileSync(new URL(path, root), "utf8");

test("our own code carries no ordinary comments", () => {
  const found = [];
  for (const path of ours) {
    const text = read(path);
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (/^\s*\/\/(?!\s*WHY:)/.test(line) || /^\s*\/\*/.test(line) || /<!-{2}/.test(line)) found.push(`${path}:${i + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test("no file names a local machine path", () => {
  const home = ["", "Users", ""].join("/");
  const found = tracked.filter((path) => /\.(js|mjs|json|jsonc|css|html|md|hocon|txt)$/.test(path) && read(path).includes(home));
  assert.deepEqual(found, []);
});

test("the package entry point is fit-kit, and it checks a route on its own", async () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.exports["."], "./fit-kit/index.js");
  assert.equal(JSON.parse(read("fit-kit/package.json")).exports["."], "./index.js");
  const kit = await import("clearpath");
  const result = kit.solve({
    route: { name: "Door", tolerance: "10 mm", elements: [{ kind: "straight", label: "Landing", width: "1200 mm", length: "2600 mm" }, { kind: "door", label: "Doorway", clear: "820 mm", wall: "120 mm" }, { kind: "room", label: "Room", width: "3000 mm", length: "3000 mm" }] },
    packages: [{ label: "Carton", size: "1800 × 700 × 600 mm", carry: "flat", goal: { element: 2, along: "2000 mm" } }],
  });
  assert.equal(result.verdict, "fits");
  assert.equal(kit.solve({ route: { name: "Stairs", elements: [{ kind: "straight", label: "Hall", width: "1000 mm", length: "2000 mm" }] }, packages: [{ label: "Crate", size: "1000 × 900 × 600 mm", carry: "tilted" }] }).verdict, "unsupported");
});

test("the published fixture evidence is exactly what the independent oracle derives today", () => {
  const published = JSON.parse(read("evidence/fixtures.json"));
  assert.deepEqual(published, JSON.parse(JSON.stringify(fixtureEvidence())));
  const checks = published.fixtures.flatMap((f) => f.checks);
  assert.ok(checks.every((c) => c.expect === c.oracle));
});

const network = (folder, name) => new AgentNetwork(JSON.parse(read(`${folder}/${name}.json`)), name);

test("the conformance test networks load, except the two that must fail closed", () => {
  for (const [folder, name] of [["site/test-networks/cycle-a", "cycle_a"], ["site/test-networks/cycle-b", "cycle_b"], ["site/test-networks/over-budget", "over_budget"], ["site/test-networks/denied-origin", "denied_origin"], ["site/test-networks/key-caller", "key_caller"], ["site/test-networks/private-caller", "private_caller"], ["splitbox/test-networks/other-router", "other_router"], ["splitbox/test-networks/plain-peer", "plain_peer"]]) {
    assert.deepEqual(validateNetwork(network(folder, name)).errors, [], name);
  }
  assert.ok(validateNetwork(network("site/test-networks/missing-agent", "missing_agent")).errors.length > 0);
  assert.throws(() => JSON.parse(read("site/test-networks/not-a-network/not_a_network.json")));
  assert.deepEqual(validateNetwork(new AgentNetwork(parseHocon(read("site/clearpath_scout.hocon")), "clearpath_scout")).errors, []);
});

test("no page or receipt prints any part of a key", () => {
  const found = tracked.filter((path) => /^(site|bridge|evidence)\//.test(path) && /key ends|slice\(-4\)|keySuffix/i.test(read(path)));
  assert.deepEqual(found, []);
});

test("ClearPath never saves a pasted key beyond the tab", () => {
  const found = ours.filter((path) => /^(site|bridge)\//.test(path) && /OtariConnect\.saveKey|upsertByokProfile|localStorage\.setItem/.test(read(path)));
  assert.deepEqual(found, []);
});

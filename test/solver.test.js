import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { solve } from "../fit-kit/solver.js";
import { buildScene, poseIn, readRoute } from "../fit-kit/scene.js";
import { clearance, makeBox } from "../fit-kit/geometry.js";
import { certifyPath, firstContact } from "../fit-kit/verify.js";
import { deriveLabel } from "./labels.js";
import { clearBy, expand, footprintOf, parkedSolid, plan, witnessClears } from "./oracle.js";

const locked = JSON.parse(readFileSync(new URL("./fixtures.json", import.meta.url), "utf8"));
const checks = locked.fixtures.flatMap((fixture) => fixture.checks.map((check) => ({ fixture, check })));

const toLocal = (route, pose) => {
  const rad = ((route.transform?.deg ?? 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: pose.x * c + pose.y * s, y: -pose.x * s + pose.y * c, th: pose.th - rad };
};

test("the locked set has 20 fixtures in the agreed groups", () => {
  const groups = {};
  for (const fixture of locked.fixtures) groups[fixture.group] = (groups[fixture.group] ?? 0) + 1;
  assert.deepEqual(groups, { strip: 4, corner: 4, finite: 6, "walk-up": 4, "bad-data": 2 });
  const walkup = checks.filter(({ fixture }) => fixture.group === "walk-up");
  assert.ok(walkup.filter(({ check }) => check.expect === "fits" && check.source === "witness").length >= 2);
  assert.ok(walkup.filter(({ check }) => check.expect === "blocked").length >= 2);
});

test("every expected label comes from primitive geometry or the independent oracle, never from fit-kit", () => {
  for (const { fixture, check } of checks) {
    const derived = deriveLabel(check);
    assert.equal(derived.label, check.expect, `${fixture.id} ${check.name ?? ""}: ${derived.evidence}`);
  }
});

test("fit-kit gets 20 of 20 locked labels with no false clears and no false blocks", (t) => {
  const rows = [];
  for (const fixture of locked.fixtures) {
    const results = fixture.checks.map((check) => ({ check, got: solve(check.input).verdict }));
    rows.push({ fixture, results, pass: results.every(({ check, got }) => check.expect === got) });
  }
  const falseClears = rows.flatMap((r) => r.results).filter(({ check, got }) => got === "fits" && check.expect !== "fits");
  const falseBlocks = rows.flatMap((r) => r.results).filter(({ check, got }) => got === "blocked" && check.expect !== "blocked");
  const unknownOnDecided = rows.flatMap((r) => r.results).filter(({ check, got }) => got === "unverified" && check.expect !== "unverified");
  for (const row of rows) t.diagnostic(`${row.pass ? "PASS" : "FAIL"} ${row.fixture.id}: ${row.results.map(({ check, got }) => `${check.name ? `${check.name} ` : ""}expected ${check.expect}, got ${got}`).join("; ")}`);
  assert.equal(falseClears.length, 0);
  assert.equal(falseBlocks.length, 0);
  assert.equal(unknownOnDecided.length, 0);
  assert.equal(rows.filter((r) => r.pass).length, 20);
});

test("every path fit-kit calls a fit also passes the oracle's own dense check", () => {
  for (const { fixture, check } of checks.filter(({ check }) => check.expect === "fits")) {
    const result = solve(check.input);
    const scene = plan(check.input.route);
    for (const [k, pkg] of result.packages.entries()) {
      const footprint = footprintOf(check.input.packages[k]);
      const local = pkg.path.map((pose) => toLocal(check.input.route, pose));
      const dense = witnessClears(scene, footprint, local);
      assert.ok(dense.clear, `${fixture.id} ${pkg.label} touches at segment ${dense.segment}`);
      scene.solids.push(parkedSolid(footprint, local.at(-1)));
      scene.cornerCache = null;
    }
  }
});

test("a keyframe path that is clear at every animation sample still fails the continuous check", () => {
  const { check } = checks.find(({ fixture }) => fixture.id === "box-between-samples-clip");
  const footprint = footprintOf(check.input.packages[0]);
  const oracleScene = plan(check.input.route);
  const keyframes = expand(oracleScene, footprint, check.naive.frames);
  const samples = [];
  for (let i = 0; i + 1 < keyframes.length; i++) {
    const [a, b] = [keyframes[i], keyframes[i + 1]];
    const n = Math.max(1, Math.ceil(Math.max(Math.hypot(b.x - a.x, b.y - a.y) / check.naive.everyMm, Math.abs(b.th - a.th) / ((check.naive.everyDeg * Math.PI) / 180))));
    for (let k = 0; k <= n; k++) samples.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, th: a.th + ((b.th - a.th) * k) / n, t: k / n });
  }
  assert.ok(samples.every((pose) => clearBy(oracleScene, footprint, pose, oracleScene.tolerance)), "naive sampling sees no contact");
  const scene = buildScene(readRoute(check.input.route));
  const box = makeBox(...footprint);
  const verdict = certifyPath(scene, box, keyframes);
  assert.equal(verdict.certified, false);
  const contact = firstContact(scene, box, keyframes);
  const sampleTimes = samples.map((s) => s.t);
  assert.ok(contact && sampleTimes.every((t) => Math.abs(t - contact.t) > 0.01), "first contact falls between two animation samples");
  assert.equal(solve(check.input).verdict, "fits");
});

test("the certified clearance is a lower bound on the clearance measured densely along the path", () => {
  for (const { check } of checks.filter(({ check }) => check.expect === "fits")) {
    const scene = buildScene(readRoute(check.input.route));
    const result = solve(check.input);
    const [first] = result.packages;
    const box = makeBox(...footprintOf(check.input.packages[0]));
    const local = first.path.map((pose) => toLocal(check.input.route, pose));
    let lowest = Infinity;
    for (let i = 0; i + 1 < local.length; i++) {
      for (let k = 0; k <= 200; k++) {
        const t = k / 200;
        const pose = { x: local[i].x + (local[i + 1].x - local[i].x) * t, y: local[i].y + (local[i + 1].y - local[i].y) * t, th: local[i].th + (local[i + 1].th - local[i].th) * t };
        lowest = Math.min(lowest, clearance(scene, box, pose.x, pose.y, pose.th));
      }
    }
    assert.ok(first.clearance <= lowest + 1e-6, `${first.label}: claimed ${first.clearance} mm, measured ${lowest.toFixed(1)} mm`);
    assert.ok(first.clearance > scene.tolerance);
  }
});

test("the hero's one big box clears the door, then first touches a wall at the hall corner", () => {
  const { check } = checks.find(({ fixture }) => fixture.id === "walkup-hero-one-box");
  const [sofa] = solve(check.input).packages;
  assert.equal(sofa.verdict, "blocked");
  assert.equal(sofa.certificate.kind, "turn");
  assert.ok(["Entry hall", "Hall corner"].includes(sofa.contact.part), sofa.contact.part);
  const door = check.input.route.elements.findIndex((e) => e.kind === "door");
  const scene = buildScene(readRoute(check.input.route));
  assert.ok(sofa.contact.pose.x > scene.elements[door].end[0] + makeBox(2240, 700).hl, "the whole box is past the door when it first touches");
});

test("the same route in inches gives the same verdicts as in millimetres", () => {
  const { check } = checks.find(({ fixture }) => fixture.id === "walkup-hero-three-boxes");
  const toInches = (value) => typeof value === "string" && /^[-\d.\s×]+ mm$/.test(value)
    ? `${value.slice(0, -3).split("×").map((n) => (Number(n) / 25.4).toFixed(4)).join(" × ")} in`
    : value;
  const inches = JSON.parse(JSON.stringify(check.input), (_, value) => toInches(value));
  const metric = solve(check.input);
  const imperial = solve(inches);
  assert.deepEqual(imperial.packages.map((p) => p.verdict), metric.packages.map((p) => p.verdict));
  assert.ok(Math.abs(imperial.packages[0].clearance - metric.packages[0].clearance) <= 1);
});

test("removing the measured door leaf changes the door clearance but not the jam at the corner", () => {
  const { check } = checks.find(({ fixture }) => fixture.id === "walkup-hero-three-boxes");
  const without = structuredClone(check.input);
  without.route.elements[1].leaf.removed = true;
  const scene = (input) => buildScene(readRoute(input.route));
  const gate = (s) => s.gates.filter((g) => g.element === 1).reduce((a, b) => Math.min(a, b.open), Infinity);
  assert.equal(gate(scene(check.input)), 755);
  assert.equal(gate(scene(without)), 800);
  const sofa = structuredClone(locked.fixtures.find((f) => f.id === "walkup-hero-one-box").checks[0].input);
  sofa.route.elements[1].leaf.removed = true;
  assert.equal(solve(sofa).verdict, "blocked");
});

test("a route with stairs or a tilted package is outside the flat check", () => {
  for (const smoke of locked.unsupported) {
    const result = solve(smoke.input);
    assert.equal(result.verdict, "unsupported", smoke.id);
    assert.equal(result.label, "Needs a 3D check");
  }
});

test("a timeout-sized search budget gives 'Fit not verified', never 'Blocked'", () => {
  const route = readRoute(locked.fixtures.find((f) => f.id === "box-side-door-clear").checks[0].input.route);
  const scene = buildScene(route);
  const box = makeBox(1150, 600);
  const start = poseIn(scene, { element: 0, along: "1500 mm" });
  const goal = poseIn(scene, { element: 3, along: "1500 mm" });
  const starved = certifyPath(scene, box, [start, goal], { budget: 3 });
  assert.equal(starved.certified, false);
  assert.notEqual(starved.reason, undefined);
});

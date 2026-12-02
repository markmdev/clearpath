import assert from "node:assert/strict";
import { test } from "node:test";
import { routePlan } from "../fit-kit/solver.js";
import { checkFit } from "../site/offer.js";
import { SAMPLE_DIMENSIONS, SAMPLE_ONE_BOX, SAMPLE_SWAP, dimensionProblem, sampleHome } from "../site/sample.js";

const home = (changes, leafRemoved = false) => sampleHome({ leafRemoved, dimensions: { ...SAMPLE_DIMENSIONS, ...changes } });
const doorOpening = (h) => {
  const plan = routePlan(h.route);
  return Math.min(...plan.gates.filter((g) => g.label === "Flat door").map((g) => g.open));
};

test("the sample corner jams the one big box and passes the three smaller ones", () => {
  assert.equal(checkFit(home({}), SAMPLE_ONE_BOX).verdict, "blocked");
  assert.equal(checkFit(home({}), SAMPLE_SWAP).verdict, "fits");
});

test("widening both halls lets the one big box round the corner, limited by the door", () => {
  const fit = checkFit(home({ entryHall: 1400, innerHall: 1400 }), SAMPLE_ONE_BOX);
  assert.equal(fit.verdict, "fits");
  assert.ok(fit.packages[0].clearance >= 10 && fit.packages[0].clearance < (755 - 700) / 2);
});

test("a door narrower than every box's carried side blocks all of them with an opening certificate", () => {
  const fit = checkFit(home({ door: 650 }), SAMPLE_SWAP);
  assert.equal(fit.verdict, "blocked");
  assert.ok(fit.packages.every((p) => p.certificate.kind === "opening"));
});

test("the door leaf clearance is subtracted until the leaf is removed", () => {
  assert.equal(Math.round(doorOpening(home({ door: 820, leaf: 60 }))), 760);
  assert.equal(Math.round(doorOpening(home({ door: 820, leaf: 60 }, true))), 820);
});

test("a corner measured in inches gets the same verdicts and clearances as the same corner in millimetres", () => {
  const inches = { door: 33, leaf: 1.75, entryHall: 40, innerHall: 38 };
  const inMm = home(Object.fromEntries(Object.entries(inches).map(([k, v]) => [k, v * 25.4])));
  const inIn = home({});
  const e = inIn.route.elements;
  e[1].clear = `${inches.door} in`;
  e[1].leaf.intrusion = `${inches.leaf} in`;
  e[2].width = `${inches.entryHall} in`;
  e[3].width = `${inches.innerHall} in`;
  e[4].width = `${inches.innerHall} in`;
  for (const packages of [SAMPLE_ONE_BOX, SAMPLE_SWAP]) {
    const a = checkFit(inMm, packages);
    const b = checkFit(inIn, packages);
    assert.deepEqual(a.packages.map((p) => [p.verdict, p.clearance]), b.packages.map((p) => [p.verdict, p.clearance]));
  }
});

test("out-of-range dimensions are refused before any check runs", () => {
  assert.equal(dimensionProblem(SAMPLE_DIMENSIONS), null);
  assert.equal(dimensionProblem({ ...SAMPLE_DIMENSIONS, door: 300 }).name, "door");
  assert.equal(dimensionProblem({ ...SAMPLE_DIMENSIONS, innerHall: Number.NaN }).name, "innerHall");
  assert.equal(dimensionProblem({ ...SAMPLE_DIMENSIONS, leaf: 200 }).name, "leaf");
});

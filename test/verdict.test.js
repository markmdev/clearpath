import assert from "node:assert/strict";
import { test } from "node:test";
import { present } from "../site/verdict.js";

const fits = { verdict: "fits", packages: [{ verdict: "fits", clearance: 44 }, { verdict: "fits", clearance: 51 }, { verdict: "fits", clearance: 60 }] };
const jams = { verdict: "blocked", packages: [{ verdict: "blocked", label: "Assembled sofa carton", certificate: { kind: "turn", gate: "Hall corner" } }] };
const unknown = { verdict: "unverified", packages: [{ verdict: "unverified", reasons: ["No checked path was found, and no proof that none exists."] }] };

test("one verdict reads the same in the headline, the option card and the screen reader label", () => {
  const fit = present(fits, { who: "SplitBox" });
  assert.equal(fit.tone, "fit");
  assert.match(fit.headline, /^SplitBox's boxes fit this measured route$/);
  assert.equal(fit.status, "Fits this measured route · 44 mm to spare");
  assert.match(fit.aria, /fit this measured route/);
  const jam = present(jams, { who: "SplitBox" });
  assert.equal(jam.tone, "jam");
  assert.equal(jam.headline, "SplitBox's box jams");
  assert.equal(jam.status, "Jams at the hall corner");
  assert.match(jam.aria, /jams/);
  assert.equal(present(jams, {}).headline, "This box jams");
});

test("an unverified fit is never called a jam, anywhere", () => {
  for (const who of [undefined, "SplitBox", "Fernhouse"]) {
    const view = present(unknown, { who });
    assert.equal(view.tone, "unknown");
    assert.equal(view.headline, "Fit not verified");
    assert.equal(view.status, "Fit not verified");
    assert.match(view.aria, /^Floor plan: fit not verified/);
    assert.doesNotMatch(`${view.headline} ${view.status} ${view.aria}`, /jam|block/i);
  }
});

test("an invalid measurement clears any earlier verdict", () => {
  const view = present(fits, { invalid: { message: "Entry door, clear width must be between 500 and 1400 mm." } });
  assert.equal(view.tone, "invalid");
  assert.doesNotMatch(`${view.headline} ${view.status} ${view.aria}`, /fit this|fits this|spare|jam/i);
});

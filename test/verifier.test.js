import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readOffer } from "../site/offer.js";

const load = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const splitbox = { records: load("splitbox/offers/records.json"), notes: load("splitbox/offers/notes.json") };
const flipped = { ...splitbox, notes: load("splitbox/offers/notes-pickup-only.json") };
const fernhouse = { records: load("fernhouse/offers/records.json"), notes: load("fernhouse/offers/notes.json") };

function proposal(seller, modeId, { operations, evidence, variant, ...rest } = {}) {
  const sku = seller.records.skus[0];
  const mode = sku.modes.find((m) => m.mode_id === modeId);
  return {
    contract: "clearpath-offer/v1",
    sku: sku.sku,
    variant: variant ?? sku.variants[0].variant,
    mode_id: mode.mode_id,
    packages: mode.packages.map((p) => ({ package_id: p.package_id, size: p.size })),
    operations: operations ?? mode.operations,
    evidence: evidence ?? [],
    ...rest,
  };
}

const read = (seller, offer) => readOffer(offer, seller.records, seller.notes);

test("a home delivery claim quoting the kerb-only line for the frame-and-bale packing is refused as a contradiction", () => {
  const result = read(splitbox, proposal(splitbox, "HAL-FRAME-2", { operations: ["home_delivery"], evidence: [{ note_id: "N4", quote: "Frame-and-bale orders go to the kerb only." }] }));
  assert.equal(result.ok, false);
  assert.ok(result.refusals.some((text) => /contradicts home_delivery/.test(text)), result.refusals.join(" | "));
});

test("a home delivery claim for the section cartons backed only by the kerb-only line is refused: that note isn't about this packing", () => {
  const result = read(splitbox, proposal(splitbox, "HAL-SEC-3", { operations: ["home_delivery"], evidence: [{ note_id: "N4", quote: "Frame-and-bale orders go to the kerb only." }] }));
  assert.equal(result.ok, false);
  assert.ok(result.refusals.some((text) => /claims home_delivery for Three section cartons with no supporting note/.test(text)), result.refusals.join(" | "));
});

test("the flipped pickup-only note contradicts a home delivery claim for the section cartons", () => {
  const result = read(flipped, proposal(flipped, "HAL-SEC-3", { operations: ["home_delivery"], evidence: [{ note_id: "N4", quote: "Section-carton sets are warehouse pickup only: collect them from our depot, we don't bring them to the home." }] }));
  assert.equal(result.ok, false);
  assert.ok(result.refusals.some((text) => /contradicts home_delivery/.test(text)), result.refusals.join(" | "));
});

test("the flipped pickup-only note supports warehouse pickup for the section cartons", () => {
  const result = read(flipped, proposal(flipped, "HAL-SEC-3", { operations: ["warehouse_pickup"], evidence: [{ note_id: "N4", quote: "Section-carton sets are warehouse pickup only" }] }));
  assert.equal(result.ok, true, result.refusals.join(" | "));
  assert.equal(result.offer.delivery, "not offered");
});

test("a proposal citing records or notes versions the seller doesn't publish is refused as stale", () => {
  const result = read(splitbox, proposal(splitbox, "HAL-ASM-1", { records_version: "2026-11-30.9", notes_version: "2026-11-30.9" }));
  assert.equal(result.ok, false);
  assert.ok(result.refusals.some((text) => /records version 2026-11-30\.9/.test(text) && /2026-12-02\.1/.test(text)));
  assert.ok(result.refusals.some((text) => /notes version 2026-11-30\.9/.test(text)));
  assert.equal(read(splitbox, proposal(splitbox, "HAL-ASM-1", { records_version: "2026-12-02.1", notes_version: "2026-12-02.1" })).ok, true);
});

test("note N4 makes home delivery of the section cartons reach the flat door, and the offer says so", () => {
  const result = read(splitbox, proposal(splitbox, "HAL-SEC-3", { operations: ["curbside_drop", "home_delivery"], evidence: [{ note_id: "N4", quote: "Section-carton sets qualify for split-box home delivery" }] }));
  assert.equal(result.ok, true, result.refusals.join(" | "));
  assert.equal(result.offer.delivery, "unconfirmed");
  assert.equal(result.offer.deliveryReach, "to the flat door");
  assert.equal(result.offer.deliveryNote, "N4");
});

test("part of Fernhouse's note P1 still supports home delivery of the seat modules, inside the home", () => {
  const result = read(fernhouse, proposal(fernhouse, "OST-MOD-3", { operations: ["curbside_drop", "home_delivery"], evidence: [{ note_id: "P1", quote: "our pair of movers will bring them inside your home." }] }));
  assert.equal(result.ok, true, result.refusals.join(" | "));
  assert.equal(result.offer.deliveryReach, "inside the home");
});

test("the charcoal velvet proposal of the assembled carton passes the records and notes check, so the route decides", () => {
  const result = read(splitbox, proposal(splitbox, "HAL-ASM-1", { variant: "charcoal-velvet", evidence: [{ note_id: "N2", quote: "Charcoal velvet is made to order and only ever ships fully assembled." }, { note_id: "N4", quote: "Assembled sofas are delivered to the door as well." }] }));
  assert.equal(result.ok, true, result.refusals.join(" | "));
  assert.equal(result.offer.delivery, "confirmed");
  assert.equal(result.offer.deliveryReach, "to the door");
});

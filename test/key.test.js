import assert from "node:assert/strict";
import { test } from "node:test";
import { OtariConnect } from "../runtime/otari-connect.js";
import { forgetKey, keepKey, tabKey } from "../site/key.js";
import { TabConsent, approveAsk } from "../site/consent.js";

class Store {
  constructor() { this.items = new Map(); }
  getItem(name) { return this.items.has(name) ? this.items.get(name) : null; }
  setItem(name, value) { this.items.set(name, String(value)); }
  removeItem(name) { this.items.delete(name); }
  dump() { return JSON.stringify([...this.items]); }
}

const KEY = "otk_test_SESSIONONLY_51c2";

function browser() {
  globalThis.localStorage = new Store();
  globalThis.sessionStorage = new Store();
  globalThis.location = new URL("https://clearpath.test/");
}

function newTab() {
  globalThis.sessionStorage = new Store();
}

test("a pasted key lives in this tab only: a new tab starts with no key", () => {
  browser();
  keepKey(KEY);
  assert.equal(tabKey().key, KEY);
  assert.ok(!localStorage.dump().includes(KEY));
  newTab();
  assert.equal(tabKey().key, "");
});

test("a key saved to the browser by an older build is never picked up, and Forget clears both stores", () => {
  browser();
  OtariConnect.saveKey(KEY);
  assert.ok(localStorage.dump().includes(KEY));
  newTab();
  assert.equal(tabKey().key, "");
  keepKey(KEY);
  forgetKey();
  assert.equal(tabKey().key, "");
  assert.ok(!localStorage.dump().includes(KEY));
  assert.ok(!sessionStorage.dump().includes(KEY));
});

const SELLER = "https://splitbox.test";

test("Allow once contacts the seller this time and remembers nothing", async () => {
  browser();
  const consents = new TabConsent();
  const out = await approveAsk({ origin: SELLER, consents, card: async () => ({ allow: true, remember: false }), keySheet: async () => ({ key: KEY }), currentKey: () => ({ key: "" }) });
  assert.equal(out.go, true);
  assert.equal(consents.has(SELLER), false);
});

test("cancelling the key sheet after Allow never leaves a remembered consent", async () => {
  browser();
  const consents = new TabConsent();
  const out = await approveAsk({ origin: SELLER, consents, card: async () => ({ allow: true, remember: true }), keySheet: async () => null, currentKey: () => ({ key: "" }) });
  assert.equal(out.go, false);
  assert.equal(consents.has(SELLER), false);
});

test("remembering for this tab is explicit, and lasts only for this tab", async () => {
  browser();
  const consents = new TabConsent();
  let cards = 0;
  const card = async () => { cards += 1; return { allow: true, remember: true }; };
  await approveAsk({ origin: SELLER, consents, card, keySheet: async () => ({ key: KEY }), currentKey: () => ({ key: "" }) });
  await approveAsk({ origin: SELLER, consents, card, keySheet: async () => ({ key: KEY }), currentKey: () => ({ key: KEY }) });
  assert.equal(cards, 1);
  newTab();
  assert.equal(new TabConsent().has(SELLER), false);
});

test("Don't allow contacts nobody and asks for no key", async () => {
  browser();
  let sheet = 0;
  const out = await approveAsk({ origin: SELLER, consents: new TabConsent(), card: async () => ({ allow: false }), keySheet: async () => { sheet += 1; return { key: KEY }; }, currentKey: () => ({ key: "" }) });
  assert.equal(out.go, false);
  assert.equal(sheet, 0);
});

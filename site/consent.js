const ITEM = "clearpath-consented-peers";

export class TabConsent {
  constructor(storage = globalThis.sessionStorage) {
    this.storage = storage;
  }

  all() {
    return new Set(JSON.parse(this.storage.getItem(ITEM) ?? "[]"));
  }

  has(origin) {
    return this.all().has(origin);
  }

  remember(origin) {
    this.storage.setItem(ITEM, JSON.stringify([...this.all(), origin]));
  }

  forget() {
    this.storage.removeItem(ITEM);
  }
}

export async function approveAsk({ origin, consents, card, keySheet, currentKey }) {
  const choice = consents.has(origin) ? { allow: true, remember: false } : await card();
  if (!choice.allow) return { go: false, why: "declined" };
  const now = currentKey();
  const setup = now.key ? now : await keySheet();
  if (!setup?.key) return { go: false, why: "no key" };
  if (choice.remember) consents.remember(origin);
  return { go: true, setup };
}

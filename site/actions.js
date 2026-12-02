import { OFFER_CONTRACT, readOffer } from "./offer.js";

const text = { type: "string", maxLength: 2000 };
const list = (items, maxItems = 24) => ({ type: "array", items, maxItems });

export const PROPOSAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["contract", "sku", "variant", "mode_id", "packages", "operations", "evidence"],
  properties: {
    contract: { type: "string", enum: [OFFER_CONTRACT] },
    records_version: text,
    notes_version: text,
    sku: text,
    variant: text,
    mode_id: text,
    packages: list({
      type: "object",
      additionalProperties: false,
      required: ["package_id", "size"],
      properties: { package_id: text, size: text },
    }, 12),
    assembly: list(text),
    operations: list(text, 8),
    evidence: list({
      type: "object",
      additionalProperties: false,
      required: ["note_id", "quote"],
      properties: { note_id: text, quote: text },
    }, 8),
    unknowns: list(text, 8),
  },
};

export const APPLY_OFFER = {
  name: "apply_offer",
  description: "Applies one seller's clearpath-offer/v1 proposal to the shopper's screen. The page checks every package against the seller's published records and notes, then checks each one on the shopper's own route in this tab. The receipt says whether the proposal was shown; it never carries the route or the verdict.",
  inputSchema: PROPOSAL_SCHEMA,
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["status", "message"],
    properties: {
      status: { type: "string", enum: ["shown", "refused", "unavailable"] },
      message: { type: "string" },
      problems: list(text, 12),
    },
  },
  effect: "write",
  availability: "local-only",
};

const desk = { open: null };

export function openDesk({ records, notes, check, show }) {
  const session = { records, notes, check, show };
  desk.open = session;
  return () => {
    if (desk.open === session) desk.open = null;
  };
}

export async function applyOffer(proposal) {
  const session = desk.open;
  if (!session) return { status: "unavailable", message: "No seller's records are open on this page." };
  const read = readOffer(proposal, session.records, session.notes);
  if (!read.ok) {
    session.show({ status: "refused", proposal, refusals: read.refusals });
    return { status: "refused", message: "The proposal doesn't match the seller's published records or notes.", problems: read.refusals };
  }
  const fit = await session.check(read.offer.packages);
  session.show({ status: "offer", proposal, offer: read.offer, fit });
  return { status: "shown", message: `${read.offer.publisher}'s ${read.offer.mode.label} was checked on the shopper's route in this tab and shown to the shopper.` };
}

export function registerActions(actions) {
  actions.register({ ...APPLY_OFFER, execute: applyOffer });
}

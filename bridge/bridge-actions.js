import { PROPOSAL_SCHEMA } from "../site/actions.js";
import { readOffer } from "../site/offer.js";
import { openSeller } from "../site/offer-sources.js";
import { SELLERS } from "../site/sellers.js";

const RECEIPT = {
  type: "object",
  additionalProperties: false,
  required: ["status", "message"],
  properties: {
    status: { type: "string", enum: ["checked", "refused", "unavailable"] },
    message: { type: "string" },
    problems: { type: "array", items: { type: "string", maxLength: 2000 }, maxItems: 12 },
  },
};

export function sharedApplyOffer({ sellers, fetchImpl, home }) {
  async function execute(proposal) {
    const unread = [];
    for (const link of sellers) {
      let records;
      let notes;
      try {
        [records, notes] = await (await openSeller(fetchImpl, new URL(link).origin)).read();
      } catch (error) {
        unread.push(`${new URL(link).host}: ${error.message}`);
        continue;
      }
      if (!records.skus.some((sku) => sku.sku === proposal.sku)) continue;
      const read = readOffer(proposal, records, notes);
      if (!read.ok) return { status: "refused", message: `The proposal doesn't match ${records.publisher}'s published records or notes.`, problems: read.refusals };
      return {
        status: "checked",
        message: `${read.offer.publisher}'s ${read.offer.mode.label} matches its published records and notes. This check never sees a home: only the shopper's own ClearPath tab, at ${home}/, checks the boxes on their measured route.`,
      };
    }
    return { status: "unavailable", message: `No test seller linked from ClearPath publishes ${proposal.sku}.`, ...(unread.length ? { problems: unread } : {}) };
  }
  return {
    name: "apply_offer",
    description: "Checks one seller's clearpath-offer/v1 proposal against that seller's published records and notes. Called from another site, it sees no home and decides no fit: the shopper's own ClearPath tab does that.",
    inputSchema: PROPOSAL_SCHEMA,
    outputSchema: RECEIPT,
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    execute,
  };
}

export function registerActions(actions) {
  actions.register(sharedApplyOffer({ sellers: SELLERS.map((s) => s.link), fetchImpl: (...args) => fetch(...args), home: "CLEARPATH_ORIGIN" }));
}

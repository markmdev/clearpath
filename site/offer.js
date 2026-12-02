import { solve } from "../fit-kit/solver.js";
import { InputProblem, parseSize } from "../fit-kit/units.js";

export const OFFER_CONTRACT = "clearpath-offer/v1";
const HOME_DELIVERY = "home_delivery";
const squash = (text) => String(text ?? "").replace(/[\s ]+/g, " ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();

export function readOffer(proposal, records, notes) {
  const refusals = [];
  const refuse = (text) => refusals.push(text);
  if (!proposal || typeof proposal !== "object") return { ok: false, refusals: ["The seller's agent sent no proposal."] };
  if (proposal.contract !== OFFER_CONTRACT) refuse(`The proposal follows “${proposal.contract ?? "no contract"}”, not ${OFFER_CONTRACT}.`);
  const sku = records.skus.find((s) => s.sku === proposal.sku);
  if (!sku) return { ok: false, refusals: [...refusals, `${proposal.sku ?? "No SKU"} isn't in ${records.publisher}'s records.`] };
  const variant = sku.variants.find((v) => v.variant === proposal.variant);
  if (!variant) refuse(`${sku.name} has no “${proposal.variant}” variant in the records.`);
  const mode = sku.modes.find((m) => m.mode_id === proposal.mode_id);
  if (!mode) return { ok: false, refusals: [...refusals, `${sku.name} has no packing “${proposal.mode_id}” in the records.`] };

  const offered = new Map((proposal.packages ?? []).map((p) => [p.package_id, p]));
  for (const record of mode.packages) {
    const sent = offered.get(record.package_id);
    if (!sent) {
      refuse(`The proposal leaves out ${record.label} (${record.package_id}).`);
      continue;
    }
    try {
      const said = parseSize(sent.size, record.package_id).mm;
      const truth = parseSize(record.size, record.package_id).mm;
      if (said.some((v, i) => Math.abs(v - truth[i]) > 1)) refuse(`The proposal gives ${record.package_id} as ${sent.size}; the record says ${record.size}.`);
    } catch (problem) {
      if (!(problem instanceof InputProblem)) throw problem;
      refuse(`The proposal's size for ${record.package_id} isn't readable: “${sent.size}”.`);
    }
    offered.delete(record.package_id);
  }
  for (const extra of offered.keys()) refuse(`${extra} isn't a package of ${mode.label}.`);

  const byId = new Map(notes.notes.map((n) => [n.id, n]));
  const evidence = (proposal.evidence ?? []).map((e) => {
    const note = byId.get(e.note_id);
    const found = !!note && squash(note.text).includes(squash(e.quote)) && squash(e.quote).length > 0;
    if (!found) refuse(`The quote “${e.quote}” isn't in ${records.publisher}'s note ${e.note_id}.`);
    return { note: e.note_id, title: note?.title ?? null, quote: e.quote, found };
  });

  const operations = [...new Set(proposal.operations ?? [])];
  const inRecords = operations.filter((op) => mode.operations.includes(op));
  const fromNotes = operations.filter((op) => !mode.operations.includes(op));
  if (fromNotes.length && !evidence.some((e) => e.found)) refuse(`The proposal claims ${fromNotes.join(", ")} for ${mode.label} with no supporting note.`);

  const delivery = inRecords.includes(HOME_DELIVERY) ? "confirmed"
    : fromNotes.includes(HOME_DELIVERY) ? "unconfirmed"
    : "not offered";

  return {
    ok: refusals.length === 0,
    refusals,
    offer: {
      publisher: records.publisher,
      recordsVersion: records.records_version,
      notesVersion: notes.notes_version,
      sku: sku.sku,
      name: sku.name,
      variant: variant?.label ?? proposal.variant,
      mode: { id: mode.mode_id, label: mode.label },
      packages: mode.packages.map((p) => ({ id: p.package_id, label: p.label, size: p.size, carry: p.carry, rigid: p.rigid })),
      assembly: mode.assembly,
      operations: { inRecords, fromNotes },
      delivery,
      evidence,
      unknowns: proposal.unknowns ?? [],
    },
  };
}

export function checkFit(home, packages) {
  const spots = home.spots[packages.length] ?? [];
  const chosen = [];
  const outcome = [];
  for (const [i, pkg] of packages.entries()) {
    const goal = spots[i] ?? { element: home.route.elements.length - 1 };
    const place = { goal, ...(spots[i] && goal.turn ? { approach: home.approach } : {}) };
    let best = null;
    for (const carry of pkg.carry ?? ["flat"]) {
      const trial = { id: pkg.id, label: pkg.label, size: pkg.size, carry, ...place };
      const result = solve({ route: home.route, packages: [...chosen, trial] });
      const mine = result.packages?.[chosen.length] ?? { verdict: result.verdict, reasons: result.reasons };
      if (!best || better(mine, best.result)) best = { trial, result: mine };
      if (mine.verdict === "fits") break;
    }
    outcome.push({ label: pkg.label, ...best.result });
    if (best.result.verdict === "fits") chosen.push(best.trial);
  }
  const verdict = outcome.every((p) => p.verdict === "fits") ? "fits"
    : outcome.some((p) => p.verdict === "blocked") ? "blocked" : "unverified";
  return { verdict, packages: outcome };
}

function rank(verdict) {
  return { fits: 3, unverified: 2, blocked: 1, unsupported: 0 }[verdict] ?? 0;
}

function better(next, current) {
  if (rank(next.verdict) !== rank(current.verdict)) return rank(next.verdict) > rank(current.verdict);
  return (next.contact?.along ?? -1) > (current.contact?.along ?? -1);
}

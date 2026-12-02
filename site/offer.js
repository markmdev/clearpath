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

  if (proposal.records_version && proposal.records_version !== records.records_version) refuse(`The proposal cites ${records.publisher}'s records version ${proposal.records_version}; ${records.publisher} publishes ${records.records_version}.`);
  if (proposal.notes_version && proposal.notes_version !== notes.notes_version) refuse(`The proposal cites ${records.publisher}'s notes version ${proposal.notes_version}; ${records.publisher} publishes ${notes.notes_version}.`);

  const byId = new Map(notes.notes.map((n) => [n.id, n]));
  const evidence = (proposal.evidence ?? []).map((e) => {
    const note = byId.get(e.note_id);
    const sentences = note ? quotedSentences(note.text, e.quote) : [];
    const found = sentences.length > 0;
    if (!found) refuse(`The quote “${e.quote}” isn't in ${records.publisher}'s note ${e.note_id}.`);
    return { note: e.note_id, title: note?.title ?? null, quote: e.quote, found, sentences };
  });

  const operations = [...new Set(proposal.operations ?? [])];
  const inRecords = operations.filter((op) => mode.operations.includes(op));
  const fromNotes = operations.filter((op) => !mode.operations.includes(op));
  const aboutMode = evidence.filter((e) => e.found).flatMap((e) => e.sentences.filter((s) => namesPacking(s, mode)).map((sentence) => ({ note: e.note, sentence })));
  const support = new Map();
  for (const op of operations) {
    const backing = aboutMode.find(({ sentence }) => reading(sentence, op) === "yes");
    const against = aboutMode.find(({ sentence }) => contradicts(sentence, op));
    if (against) refuse(`${records.publisher}'s note ${against.note} contradicts ${op} for ${mode.label}: “${against.sentence}”`);
    else if (backing) support.set(op, backing);
    else if (fromNotes.includes(op)) refuse(`The proposal claims ${op} for ${mode.label} with no supporting note.`);
  }

  const delivery = inRecords.includes(HOME_DELIVERY) ? "confirmed"
    : fromNotes.includes(HOME_DELIVERY) ? "unconfirmed"
    : "not offered";
  const homeNote = support.get(HOME_DELIVERY) ?? null;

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
      deliveryReach: delivery === "not offered" ? null : reachOf(homeNote?.sentence),
      deliveryNote: homeNote?.note ?? null,
      evidence: evidence.map(({ sentences, ...e }) => e),
      unknowns: proposal.unknowns ?? [],
    },
  };
}

const OPERATION_TERMS = {
  home_delivery: /\bhome delivery\b|\b(?:inside|into|to) (?:your |the )?home\b|\bto the (?:flat |front )?door\b/g,
  curbside_drop: /\bkerb\b|\bcurb(?:side)?\b/g,
  warehouse_pickup: /\b(?:warehouse )?pick ?up\b|\bcollect (?:them |it )?from\b|\bdepot\b/g,
};
const NEGATION = /\b(?:not|never|no|don't|doesn't|won't|cannot|can't)\b/;
const ONLY = /\bonly\b/;
const PACKING_STOP = new Set(["sofa", "one", "two", "three", "four", "carton", "cartons", "and", "the", "with", "set", "sets"]);

function sentencesOf(text) {
  const out = [];
  const pattern = /[^.!?]+(?:[.!?]+|$)/g;
  for (let m; (m = pattern.exec(text)) && m[0].length;) out.push({ text: m[0].trim(), start: m.index, end: m.index + m[0].length });
  return out;
}

function quotedSentences(noteText, quote) {
  const text = squash(noteText);
  const wanted = squash(quote);
  const at = wanted ? text.indexOf(wanted) : -1;
  if (at < 0) return [];
  return sentencesOf(text).filter((s) => s.start < at + wanted.length && s.end > at).map((s) => s.text);
}

const stem = (word) => word.toLowerCase().slice(0, 5);

function namesPacking(sentence, mode) {
  const words = new Set(sentence.split(/[^A-Za-z]+/).filter(Boolean).map(stem));
  return mode.label.split(/[^A-Za-z]+/).filter((w) => w.length >= 4 && !PACKING_STOP.has(w.toLowerCase())).some((w) => words.has(stem(w)));
}

function mentions(sentence, op) {
  const terms = OPERATION_TERMS[op];
  if (!terms) return [];
  return [...sentence.toLowerCase().matchAll(terms)].map((m) => {
    const before = sentence.toLowerCase().slice(0, m.index).split(/\s+/).slice(-5).join(" ");
    return NEGATION.test(before) ? "no" : "yes";
  });
}

function reading(sentence, op) {
  const said = mentions(sentence, op);
  if (said.includes("yes")) return "yes";
  if (said.includes("no")) return "no";
  return "silent";
}

function contradicts(sentence, op) {
  const own = reading(sentence, op);
  if (own === "yes") return false;
  if (own === "no") return true;
  return ONLY.test(sentence.toLowerCase()) && Object.keys(OPERATION_TERMS).some((other) => other !== op && reading(sentence, other) === "yes");
}

function reachOf(sentence) {
  const text = sentence?.toLowerCase() ?? "";
  if (/\bflat door\b/.test(text)) return "to the flat door";
  if (/\bfront door\b/.test(text)) return "to the front door";
  if (/\bto the door\b/.test(text)) return "to the door";
  if (/\b(?:inside|into) (?:your |the )?home\b/.test(text)) return "inside the home";
  return null;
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

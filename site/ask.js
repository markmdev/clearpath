import { ChatMessageType } from "../runtime/kernel.js";
import { consumeRemoteBudget } from "../runtime/runner.js";
import { randomUuid } from "../runtime/web-crypto.js";
import { APPLY_OFFER, openDesk } from "./actions.js";
import { OFFER_CONTRACT, checkFit } from "./offer.js";

export const LINK = "delivery_offers";
export const CLERK = "offer_clerk";

export function briefFor(product) {
  return `Product: ${product.name} (${product.sku}), ${product.variantLabel}. Brief: deliver into the home; no unpacking in shared hallways or stairwells. Answer with a ${OFFER_CONTRACT} proposal.`;
}

export function linkedPeer(engine) {
  const target = engine.top?.network?.getLink(LINK);
  if (!target) return null;
  const url = new URL(target);
  const network = url.pathname.split("/").filter(Boolean).pop();
  return { origin: new URL("./", url).href.replace(/\/$/, ""), network, target };
}

export function linkSeller(engine, target) {
  engine.top.network.setLink(LINK, target);
  return linkedPeer(engine);
}

const host = (origin) => new URL(origin).host;

async function json(fetchImpl, url) {
  const response = await fetchImpl(url, { cache: "no-store", credentials: "omit" });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}

export async function openSeller(fetchImpl, peer) {
  const manifest = await json(fetchImpl, `${peer.origin}/agent-manifest.json`);
  const contract = manifest.offer_contract;
  if (contract?.version !== OFFER_CONTRACT) throw new Error(`${host(peer.origin)} doesn't publish a ${OFFER_CONTRACT} offer contract.`);
  const sources = Promise.all([
    json(fetchImpl, new URL(contract.records, `${peer.origin}/`).href),
    json(fetchImpl, new URL(contract.notes, `${peer.origin}/`).href),
  ]);
  return { brand: manifest.brand, proposalAgent: contract.proposal_agent, sources };
}

export function composition({ signal, onAgentCall }) {
  return {
    remoteCalls: 0,
    peerCalls: new Map(),
    maxRemoteCalls: 4,
    maxCallsPerPeer: 1,
    agentCalls: 0,
    maxAgentCalls: 24,
    deadline: Date.now() + 90_000,
    signal,
    onAgentCall,
  };
}

export async function applyProposal(engine, proposal, { records, notes, check }) {
  const scope = { base: engine.top.base, network: engine.top.network.name };
  const action = engine.actions.catalog(scope).find((a) => a.name === APPLY_OFFER.name);
  if (!action) return { status: "unavailable", reason: "This page has no apply_offer action registered." };
  let shown = null;
  const close = openDesk({ records, notes, check, show: (result) => { shown = result; } });
  try {
    let plan;
    try {
      plan = engine.actions.prepare({ kind: "action", action: action.ref, arguments: proposal });
    } catch (invalid) {
      return { status: "refused", proposal, refusals: [`The proposal doesn't follow ${OFFER_CONTRACT}: ${invalid.message}`] };
    }
    const [receipt] = await engine.actions.execute(plan, async () => true, randomUuid());
    if (receipt.status !== "succeeded") return { status: "unavailable", reason: receipt.error };
    return { ...shown, receipt: receipt.result };
  } finally {
    close();
  }
}

export async function askForAnotherWay({ engine, product, home, consent, signal, fetchImpl = fetch, check = (packages) => checkFit(home, packages), onStep = () => {} }) {
  if (!engine.top) await engine.loadTop();
  const peer = linkedPeer(engine);
  if (!peer) return { status: "unavailable", reason: "No seller is linked." };
  const brief = briefFor(product);
  const decision = await consent({ origin: peer.origin, host: host(peer.origin), network: peer.network, brief });
  if (decision !== "allow") return { status: "declined", peer };

  const started = performance.now();
  const done = (result) => ({ ...result, peer, brief, ms: performance.now() - started });
  onStep("contacting");
  const chain = [`${engine.top.base}::${engine.top.network.name}`];
  let session;
  let seller;
  try {
    [session, seller] = await Promise.all([
      engine.resolveRemote(peer.target, chain, undefined, engine.top.manifest),
      openSeller(fetchImpl, peer),
    ]);
  } catch (error) {
    return done({ status: "unavailable", reason: error.message });
  }

  const stop = new AbortController();
  const relay = () => stop.abort(signal.reason);
  signal?.addEventListener("abort", relay, { once: true });
  let proposal = null;
  const plan = composition({
    signal: stop.signal,
    onAgentCall: ({ origin, agent, args }) => {
      if (origin !== peer.origin || agent !== seller.proposalAgent) return {};
      proposal = args;
      stop.abort(new Error("proposal received"));
      return { answer: "Received. The buyer's tab checks this proposal itself." };
    },
  });
  const overBudget = consumeRemoteBudget(plan, `${peer.origin}::${peer.network}`);
  if (overBudget) return done({ status: "unavailable", reason: overBudget });
  onStep("asking");
  const request = { user_message: { type: ChatMessageType.HUMAN, text: brief }, sly_data: {}, chat_filter: { chat_filter_type: "MINIMAL" } };
  const answer = await session.invoke(request, { chain, composition: plan });
  signal?.removeEventListener("abort", relay);
  if (!proposal) {
    const said = typeof answer === "string" ? answer : answer?.text;
    return done({ status: "unavailable", reason: said?.startsWith("Error from") ? said : `${host(peer.origin)}'s agent didn't send a proposal.` });
  }

  onStep("checking");
  let records;
  let notes;
  try {
    [records, notes] = await seller.sources;
  } catch (error) {
    return done({ status: "unavailable", reason: error.message, proposal });
  }
  return done(await applyProposal(engine, proposal, { records, notes, check }));
}

export async function delegateInNetwork({ engine, product, check, signal, fetchImpl = fetch }) {
  if (!engine.top) await engine.loadTop();
  const peer = linkedPeer(engine);
  const brief = briefFor(product);
  const seller = await openSeller(fetchImpl, peer);
  const [records, notes] = await seller.sources;
  let proposal = null;
  let shown = null;
  const close = openDesk({ records, notes, check, show: (result) => { shown = result; } });
  engine.onConsent = async (info) => (info.peerOrigin === host(peer.origin) ? "allow" : "decline");
  try {
    const result = await engine.runTurn(brief, {
      alone: true,
      signal,
      onAgentCall: ({ origin, agent, args }) => {
        if (origin === peer.origin && agent === peer.network) return { request: brief };
        if (origin === peer.origin && agent === seller.proposalAgent) {
          proposal = args;
          return { answer: JSON.stringify({ checked_by: "the buyer's page", proposal: args }) };
        }
        if (origin === engine.top.base && agent === CLERK && proposal) return { request: JSON.stringify(proposal) };
        return {};
      },
    });
    return { peer, brief, proposal, shown, answer: result.text };
  } finally {
    close();
  }
}

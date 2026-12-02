import { OFFER_CONTRACT, checkFit, readOffer } from "./offer.js";

export const SCOUT_LINE = "Ask the linked seller for another way to deliver.";

export function briefFor(product) {
  return `Product: ${product.name} (${product.sku}), ${product.variantLabel}. Brief: deliver into the home; no unpacking in shared hallways or stairwells. Answer with a ${OFFER_CONTRACT} proposal.`;
}

export function linkedPeer(engine) {
  const target = engine.top?.network?.getLink("delivery_offers");
  if (!target) return null;
  const url = new URL(target);
  const network = url.pathname.split("/").filter(Boolean).pop();
  return { origin: new URL("./", url).href.replace(/\/$/, ""), network, target };
}

async function json(fetchImpl, url) {
  const response = await fetchImpl(url, { cache: "no-store", credentials: "omit" });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}

export async function askForAnotherWay({ engine, product, home, consent, signal, fetchImpl = fetch, check = checkFit, onStep = () => {} }) {
  if (!engine.top) await engine.loadTop();
  const peer = linkedPeer(engine);
  if (!peer) return { status: "unavailable", reason: "No seller is linked." };
  const brief = briefFor(product);
  const decision = await consent({ origin: peer.origin, host: new URL(peer.origin).host, network: peer.network, brief });
  if (decision !== "allow") return { status: "declined", peer };

  const started = performance.now();
  engine.onConsent = async (info) => (info.peerOrigin === new URL(peer.origin).host ? "allow" : "decline");
  onStep("contacting");
  let contract;
  try {
    const manifest = await json(fetchImpl, `${peer.origin}/agent-manifest.json`);
    contract = manifest.offer_contract;
    if (contract?.version !== OFFER_CONTRACT) return { status: "unavailable", peer, reason: `${new URL(peer.origin).host} doesn't publish a ${OFFER_CONTRACT} offer contract.` };
  } catch (error) {
    return { status: "unavailable", peer, reason: error.message };
  }
  const sources = Promise.all([
    json(fetchImpl, new URL(contract.records, `${peer.origin}/`).href),
    json(fetchImpl, new URL(contract.notes, `${peer.origin}/`).href),
  ]);
  sources.catch((error) => error);

  const stop = new AbortController();
  const relay = () => stop.abort(signal.reason);
  signal?.addEventListener("abort", relay, { once: true });
  let proposal = null;
  let failure = null;
  const watch = (event) => {
    const e = event.detail;
    if (e.kind === "remote_fetch" && e.status === "error") {
      failure = e.error;
      stop.abort(new Error(e.error));
    }
  };
  engine.trace.addEventListener("event", watch);
  const onAgentCall = ({ origin, agent, args }) => {
    if (origin === peer.origin && agent === peer.network) {
      onStep("asking");
      return { request: brief };
    }
    if (origin === peer.origin && agent === contract.proposal_agent) {
      proposal = args;
      stop.abort(new Error("proposal received"));
      return { answer: "Received. The buyer's tab checks this proposal itself." };
    }
    return {};
  };
  try {
    await engine.runTurn(SCOUT_LINE, { alone: true, signal: stop.signal, onAgentCall });
  } catch (error) {
    if (!proposal && !failure) failure = error.message;
  } finally {
    engine.trace.removeEventListener("event", watch);
    signal?.removeEventListener("abort", relay);
  }
  if (!proposal) return { status: "unavailable", peer, reason: failure ?? `${new URL(peer.origin).host}'s agent didn't send a proposal.` };

  onStep("checking");
  let records;
  let notes;
  try {
    [records, notes] = await sources;
  } catch (error) {
    return { status: "unavailable", peer, reason: error.message, proposal };
  }
  const read = readOffer(proposal, records, notes);
  if (!read.ok) return { status: "refused", peer, proposal, refusals: read.refusals, ms: performance.now() - started };
  const fit = await check(home, read.offer.packages);
  return { status: "offer", peer, proposal, offer: read.offer, fit, ms: performance.now() - started };
}

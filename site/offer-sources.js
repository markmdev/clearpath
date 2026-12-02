import { OFFER_CONTRACT } from "./offer.js";

const host = (origin) => new URL(origin).host;

async function json(fetchImpl, url) {
  const response = await fetchImpl(url, { cache: "no-store", credentials: "omit" });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}

export async function openSeller(fetchImpl, origin) {
  const manifest = await json(fetchImpl, `${origin}/agent-manifest.json`);
  const contract = manifest.offer_contract;
  if (contract?.version !== OFFER_CONTRACT) throw new Error(`${host(origin)} doesn't publish a ${OFFER_CONTRACT} offer contract.`);
  return {
    brand: manifest.brand,
    proposalAgent: contract.proposal_agent,
    read: () => Promise.all([
      json(fetchImpl, new URL(contract.records, `${origin}/`).href),
      json(fetchImpl, new URL(contract.notes, `${origin}/`).href),
    ]),
  };
}

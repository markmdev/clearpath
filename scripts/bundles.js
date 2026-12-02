import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { parseHocon } from "../runtime/hocon.js";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

function tree(folder, prefix = "") {
  const out = new Map();
  const base = new URL(`${folder}/`, root);
  if (!existsSync(base)) return out;
  for (const name of readdirSync(base)) {
    const path = `${folder}/${name}`;
    if (statSync(new URL(path, root)).isDirectory()) {
      for (const [inner, text] of tree(path, `${prefix}${name}/`)) out.set(inner, text);
    } else {
      out.set(`${prefix}${name}`, readFileSync(new URL(path, root)));
    }
  }
  return out;
}

const withOrigins = (text, origins) => Object.entries(origins).reduce(
  (out, [name, origin]) => out.replaceAll(`${name.toUpperCase()}_ORIGIN`, origin),
  String(text),
);

export function renderPacket(records, notes) {
  const lines = [];
  for (const sku of records.skus) {
    lines.push(`SKU ${sku.sku}: ${sku.name}. Variants: ${sku.variants.map((v) => `${v.variant} (${v.label})`).join("; ")}.`);
    for (const mode of sku.modes) {
      lines.push(`- Packing ${mode.mode_id}: ${mode.label}. Services in the records: ${mode.operations.join(", ") || "none"}.${mode.assembly.length ? ` Assembly: ${mode.assembly.map((a) => a.step).join(" ")}` : ""} Packages:`);
      for (const p of mode.packages) lines.push(`  - ${p.package_id} (${p.label}, ${p.rigid ? "rigid" : "soft"}): size ${p.size}`);
    }
  }
  lines.push("Notes:");
  for (const note of notes.notes) lines.push(`[${note.id}] ${note.title}. ${note.text}`);
  return lines.join("\n");
}

const DISCOVERY = ["index.html", "links.json", "agent-mcp.json", "_headers", ".well-known/nsdeploy.json", ".well-known/nsdeploy-agent.json"];

export function publisherBundle(folder, origins, { notes = "notes.json", manifest: patchManifest } = {}) {
  const files = new Map();
  const records = JSON.parse(read(`${folder}/offers/records.json`));
  const noteDoc = JSON.parse(read(`${folder}/offers/${notes}`));
  const manifest = JSON.parse(withOrigins(read(`${folder}/agent-manifest.json`), origins));
  const entry = manifest.networks[0];
  const source = read(`${folder}/${entry.name}.hocon`)
    .replaceAll("OFFER_PACKET", renderPacket(records, noteDoc))
    .replaceAll("RECORDS_VERSION", records.records_version)
    .replaceAll("NOTES_VERSION", noteDoc.notes_version);
  files.set(`${entry.name}.network.json`, `${JSON.stringify(parseHocon(withOrigins(source, origins)), null, 2)}\n`);
  files.set("agent-manifest.json", `${JSON.stringify(patchManifest ? patchManifest(manifest) : manifest, null, 2)}\n`);
  files.set("offers/records.json", `${JSON.stringify(records, null, 2)}\n`);
  files.set("offers/notes.json", `${JSON.stringify(noteDoc, null, 2)}\n`);
  for (const name of DISCOVERY) files.set(name, withOrigins(read(`${folder}/${name}`), origins));
  for (const [path, bytes] of tree(`${folder}/test-networks`)) files.set(`test-networks/${path}`, bytes);
  return files;
}

export function clearpathBundle(origins, { links } = {}) {
  const files = new Map();
  for (const [path, bytes] of tree("runtime")) files.set(`runtime/${path}`, bytes);
  for (const [path, bytes] of tree("fit-kit")) files.set(`fit-kit/${path}`, bytes);
  for (const [path, bytes] of tree("site/test-networks")) files.set(`test-networks/${path}`, bytes);
  for (const [path, bytes] of tree("evidence")) files.set(`evidence/${path}`, bytes);
  for (const name of readdirSync(new URL("site/", root))) {
    if (/\.(js|css)$/.test(name)) files.set(`site/${name}`, withOrigins(read(`site/${name}`), origins));
  }
  for (const name of readdirSync(new URL("bridge/", root))) files.set(`bridge/${name}`, withOrigins(read(`bridge/${name}`), origins));
  const network = parseHocon(withOrigins(read("site/clearpath_scout.hocon"), origins));
  files.set("clearpath_scout.network.json", `${JSON.stringify(network, null, 2)}\n`);
  for (const name of [...DISCOVERY, "_redirects", "agent-manifest.json", "conformance.html", "results.html"]) {
    files.set(name, withOrigins(read(`site/${name}`), origins));
  }
  if (links) files.set("links.json", `${JSON.stringify(links, null, 2)}\n`);
  return files;
}

export const PUBLISHERS = {
  splitbox: "splitbox",
  fernhouse: "fernhouse",
};

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { clearpathBundle, publisherBundle, PUBLISHERS } from "./bundles.js";

const [originsFile = "origins.local.json", notes = "notes.json"] = process.argv.slice(2);
const origins = JSON.parse(readFileSync(originsFile, "utf8"));
const root = new URL("../dist/", import.meta.url);

function write(name, files) {
  const base = new URL(`${name}/`, root);
  rmSync(base, { recursive: true, force: true });
  for (const [path, body] of files) {
    const target = new URL(path, base);
    mkdirSync(dirname(target.pathname), { recursive: true });
    writeFileSync(target, body);
  }
  console.log(`dist/${name}: ${files.size} files`);
}

write("clearpath", clearpathBundle(origins));
write("splitbox", publisherBundle(PUBLISHERS.splitbox, origins, { notes }));
write("fernhouse", publisherBundle(PUBLISHERS.fernhouse, origins));

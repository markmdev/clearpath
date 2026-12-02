import { readFileSync, writeFileSync } from "node:fs";
import { deriveLabel } from "../test/labels.js";

export function fixtureEvidence() {
  const locked = JSON.parse(readFileSync(new URL("../test/fixtures.json", import.meta.url), "utf8"));
  return {
    version: 1,
    frozen: locked.frozen,
    labelled_by: "test/oracle.js and test/labels.js: primitive geometry, oracle-checked witness paths and oracle slice proofs. fit-kit is never used to label a fixture.",
    fixtures: locked.fixtures.map((fixture) => ({
      id: fixture.id,
      group: fixture.group,
      title: fixture.title,
      checks: fixture.checks.map((check) => {
        const derived = deriveLabel(check);
        return { name: check.name ?? null, expect: check.expect, oracle: derived.label, source: check.source, evidence: derived.evidence, input: check.input };
      }),
    })),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(new URL("../evidence/fixtures.json", import.meta.url), `${JSON.stringify(fixtureEvidence(), null, 1)}\n`);
  console.log("evidence/fixtures.json written");
}

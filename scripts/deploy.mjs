import { execFileSync } from "node:child_process";

const originsFile = process.argv[2] ?? "origins.live.json";
execFileSync(process.execPath, [new URL("./build.mjs", import.meta.url).pathname, originsFile], { stdio: "inherit" });
for (const folder of ["site", "splitbox", "fernhouse"]) {
  const output = execFileSync("npx", ["--yes", "wrangler@4", "deploy", "--config", `${folder}/wrangler.jsonc`], { encoding: "utf8" });
  const url = /https:\/\/\S+\.workers\.dev/.exec(output)?.[0];
  const version = /Current Version ID: (\S+)/.exec(output)?.[1];
  console.log(`${folder}: ${url ?? "no URL printed"} · version ${version ?? "unknown"}`);
}

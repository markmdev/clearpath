# ClearPath

ClearPath is a buyer's agent for a renter whose sofa won't get round their hall: it asks the seller's own agent for a packing only the seller can offer, like the same sofa in three section cartons, using a short public brief. Every package that comes back is checked against the renter's measured flat route, from the landing to the room, by a local geometry solver in their browser tab, which vetoes anything that won't fit. The floorplan never leaves the tab.

Built for the Open Agentic Web Challenge on the Open Agentic Web Profile 0.2/0.3 browser runtime.

## Live

| Site | What it is |
| --- | --- |
| [clearpath.markmorgan-dev.workers.dev](https://clearpath.markmorgan-dev.workers.dev) | The buyer's page: the sofa jams, and **Ask SplitBox** gets a live offer from a test publisher's agent. Pick **Charcoal velvet** to watch ClearPath veto the one-carton sofa the agent proposes. **Try the sample swap** is a keyless preview with sample data. **Your own corner** takes your own measurements. |
| [/conformance.html](https://clearpath.markmorgan-dev.workers.dev/conformance.html) | All seven profile checks, run live in your browser. |
| [/results.html](https://clearpath.markmorgan-dev.workers.dev/results.html) | The 20 team-authored, separately labelled fit fixtures, re-run in your browser on load, and the recorded live runs from [`evidence/`](evidence). |
| [splitbox-test-publisher.markmorgan-dev.workers.dev](https://splitbox-test-publisher.markmorgan-dev.workers.dev) | SplitBox, a test seller with a two-agent packing planner. |
| [fernhouse-test-publisher.markmorgan-dev.workers.dev](https://fernhouse-test-publisher.markmorgan-dev.workers.dev) | Fernhouse, a second test seller with different wording and agent names. |

SplitBox and Fernhouse are test publishers made for ClearPath. They aren't shops and have no tie to any retailer. Live asks run on your own [Otari](https://otari.ai) account, under $0.001 an ask: connect it or paste a key when ClearPath asks. The key stays in that tab's session storage only, so closing the tab forgets it, and **Forget Otari key** clears it from the browser at once. Each ask shows the seller's full origin and the exact brief first; **Allow once** is the default, and remembering a seller for the tab is a separate, unticked choice.

## How it works

1. The local check finds that the sofa's one big box jams at the hall corner.
2. **Ask SplitBox** opens a consent card that names the seller's full origin and shows the exact brief it gets, with the finish you picked. Saying no sends nothing.
3. After you allow it, the tab fetches SplitBox's published network by its exact name and runs it in your tab on your model router. SplitBox's planner reads SplitBox's own packing records and prose notes and proposes one packing (`clearpath-offer/v1`), quoting the notes it relied on. That is one model call.
4. ClearPath's registered action `apply_offer` validates the proposal against its JSON Schema, then against SplitBox's published records and notes: every package must match the records, every quote must be in the named note, a service the records don't list must be backed by a quoted sentence about that packing, a quote that contradicts a claimed service is refused, and a stale records or notes version is refused. Note-only delivery is shown as a claim from the note, with how far it reaches (SplitBox's note N4 says *to the flat door*). Then it checks every package on your route. No model sees your route or the verdict.

For charcoal velvet, SplitBox's notes say it only ships assembled, so its agent proposes the one-carton sofa, and the local check refuses it at the hall corner on screen.

ClearPath's own two-agent network (`delivery_scout` → `offer_clerk` → `apply_offer`) does the same job with extra model turns. The timed button skips those turns, and `/conformance.html` runs the full network. The test seller picker switches the link to Fernhouse without any ClearPath adapter.

Other sites can call `clearpath_scout` too. Its action bridge (`bridge/`) shares one public read under the same name, `apply_offer`, which checks a proposal against the seller's published records and notes and nothing else. Called from another site it sees no home, no shopper state and no route, and decides no fit: that happens only in the shopper's own ClearPath tab. Cognizant's `check_partner.mjs` passes on all three origins.

## fit-kit

`fit-kit/` is a dependency-free Apache 2.0 library for flat-route fit checks, with its own `LICENSE`. It proposes paths over a lattice of positions and rotations (SE(2)), verifies each path's continuous sweep independently with a 10 mm tolerance on every wall, and proves every block with an opening, headroom or turn certificate. A search it can't settle returns `unverified`, never `blocked`.

To use it on its own, copy the folder into an empty directory. It needs Node 20 or later and nothing else:

```sh
mkdir sofa-check && cd sofa-check
curl -sL https://github.com/markmdev/clearpath/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 clearpath-main/fit-kit
```

Then, in `check.mjs` next to it:

```js
import { solve } from "./fit-kit/index.js";

const result = solve({
  route: { tolerance: "10 mm", elements: [
    { kind: "straight", label: "Landing", width: "1100 mm", length: "2600 mm" },
    { kind: "door", label: "Flat door", clear: "800 mm", wall: "120 mm" },
    { kind: "straight", label: "Entry hall", width: "1000 mm", length: "2400 mm" },
    { kind: "turn", label: "Hall corner", dir: "left", width: "950 mm" },
    { kind: "straight", label: "Inner hall", width: "950 mm", length: "2700 mm" },
    { kind: "room", label: "Living room", width: "3400 mm", length: "3000 mm" },
  ] },
  packages: [{ label: "Sofa carton", size: "2240 × 960 × 700 mm", carry: "on-side" }],
});

console.log(result.verdict, result.packages[0].certificate);
```

`node check.mjs` prints `blocked` and the turn certificate. Inside this repository the same module is also the package entry point, `import { solve } from "clearpath"`.

`verdict` is `fits`, `blocked`, `unverified` or `unsupported`. Lengths take `mm`, `cm`, `m`, `in` or `ft`.

**Scope:** this is a flat-route 2D check. A package stays on one face the whole way. Stairs, lifts and tilting (3D) return `unsupported`, and the check can't confirm that a seller's measurements or stock are true.

## Develop

```sh
npm install
npm test
npm run build && npm run serve
```

`npm test` runs the 20 frozen, team-authored fit fixtures against labels from an independent oracle (`test/oracle.js`), the protocol and egress tests on the real runtime with a scripted model, the offer-verifier, verdict, key and consent tests, the custom-dimension tests and the repository checks. `npm run evidence` rewrites `evidence/fixtures.json` from the oracle. `npm run serve` serves the three sites on `127.0.0.1:8411–8413`.

To deploy, copy `origins.example.json` to `origins.live.json` with your own `workers.dev` hostnames, then run `npm run deploy`. It builds the three bundles and deploys them with Wrangler.

`runtime/` is copied unchanged from the sponsor's `agentify-website` skill snapshot, which carries the sponsor's own edits to nsDeploy's runtime; `runtime/README.md` lists them (Apache 2.0, see `runtime/LICENSE.txt`). `bridge/` holds the action bridge page other sites load, its manifest, and the public `apply_offer` it shares.

## License

Apache 2.0. See [LICENSE](LICENSE).

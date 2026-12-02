# ClearPath

ClearPath is a buyer's agent for a renter whose sofa won't get round their stairs or hall: it asks the seller's own agent for a packing only the seller can offer, like the same sofa in three section cartons, using a short public brief. Every package that comes back is checked against the renter's measured route by a local geometry solver in their browser tab, which vetoes anything that won't fit, and the floorplan never leaves the tab.

Built for the Open Agentic Web Challenge on the Open Agentic Web Profile 0.2/0.3 browser runtime.

## Live

| Site | What it is |
| --- | --- |
| [clearpath.markmorgan-dev.workers.dev](https://clearpath.markmorgan-dev.workers.dev) | The buyer's page: the sofa jams, the sample swap fits, **Ask SplitBox** gets a real seller offer. **Your own corner** takes your own measurements. |
| [/conformance.html](https://clearpath.markmorgan-dev.workers.dev/conformance.html) | All seven profile checks, run live in your browser. |
| [/results.html](https://clearpath.markmorgan-dev.workers.dev/results.html) | The evidence, computed in your browser from [`evidence/`](evidence). |
| [splitbox-test-publisher.markmorgan-dev.workers.dev](https://splitbox-test-publisher.markmorgan-dev.workers.dev) | SplitBox, a test seller with a two-agent packing planner. |
| [fernhouse-test-publisher.markmorgan-dev.workers.dev](https://fernhouse-test-publisher.markmorgan-dev.workers.dev) | Fernhouse, a second test seller with different wording and agent names. |

SplitBox and Fernhouse are test publishers made for ClearPath. They aren't shops and have no tie to any retailer. Live asks run on your own [Otari](https://otari.ai) account: connect it or paste a key when ClearPath asks.

## How it works

1. The local check finds that the sofa's one big box jams at the hall corner.
2. **Ask SplitBox** opens a consent card that names the seller's full origin and shows the exact brief it gets. Saying no sends nothing.
3. After you allow it, the tab fetches SplitBox's published network by its exact name and runs it in your tab on your model router. SplitBox's planner reads SplitBox's own packing records and prose notes and proposes one packing (`clearpath-offer/v1`), quoting the notes it relied on. That is one model call.
4. ClearPath's registered action `apply_offer` validates the proposal against its JSON Schema, then against SplitBox's published records and notes, then checks every package on your route. No model sees your route or the verdict.

ClearPath's own two-agent network (`delivery_scout` → `offer_clerk` → `apply_offer`) does the same job with extra model turns. The timed button skips those turns, and `/conformance.html` runs the full network. The test seller picker switches the link to Fernhouse without any ClearPath adapter.

## fit-kit

`fit-kit/` is a dependency-free Apache 2.0 library for flat-route fit checks. It searches continuous position and rotation (SE(2)) with a 10 mm tolerance on every wall, verifies every swept path independently, and proves every block with an opening or turn certificate. A search it can't settle returns `unverified`, never `blocked`.

```js
import { solve } from "clearpath";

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

result.verdict;
result.packages[0].certificate;
```

`verdict` is `fits`, `blocked`, `unverified` or `unsupported`. Lengths take `mm`, `cm`, `m`, `in` or `ft`.

**Scope:** this is a flat-route 2D check. A package stays on one face the whole way. Stairs, lifts and tilting (3D) return `unsupported`, and the check can't confirm that a seller's measurements or stock are true.

## Develop

```sh
npm install
npm test
npm run build && npm run serve
```

`npm test` runs the 20 frozen fit fixtures against labels from an independent oracle (`test/oracle.js`), the protocol and egress tests on the real runtime with a scripted model, the custom-dimension tests and the repository checks. `npm run evidence` rewrites `evidence/fixtures.json` from the oracle. `npm run serve` serves the three sites on `127.0.0.1:8411–8413`.

To deploy, copy `origins.example.json` to `origins.live.json` with your own `workers.dev` hostnames, then run `npm run deploy`. It builds the three bundles and deploys them with Wrangler.

`runtime/` is the sponsor's browser runtime, vendored unchanged from its pinned copy (Apache 2.0, see `runtime/LICENSE.txt`).

## License

Apache 2.0. See [LICENSE](LICENSE).

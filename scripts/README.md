# scripts/

Developer tools for measuring the nesting engine. None of them ship in the app. Each runs with `tsx` straight against `packages/nest-core/src`, and is type-checked by `npm run typecheck`.

| Script | npm | What it is for |
|---|---|---|
| [`nest-benchmark/runBenchmark.ts`](nest-benchmark/runBenchmark.ts) | `npm run bench -- …` | Fixed public jobs: ESICUP instances, downloaded once into `nest-benchmark/.cache/`, and the committed fixtures. The numbers in `docs/research/nfp-baseline.md` come from it. Compare engine changes with `--work L/A`, which runs a fixed amount of search work with the clock frozen, so a given seed reproduces the same layout on any machine. |
| [`nest-benchmark/measureJob.ts`](nest-benchmark/measureJob.ts) | `npm run bench:job -- --dir <folder> …` | Any folder of DXF files, such as a real shop job that can't be committed. Runs at equal work per seed. Reports parts placed, sheets used, the last sheet's used extent and its reusable offcut, and can write the last sheet as SVG with its remnant pieces. |
| [`nest-benchmark/measureBrowser.ts`](nest-benchmark/measureBrowser.ts) | — | A DXF folder through the real app in Chromium: time to read the files, to the first layout and to the end of the run, page lag while nesting, and peak memory. `--slowdown K --cores N` stands in for a slower computer (Chrome's own CPU throttling can't slow Web Workers; the header comment says how this does). Builds the app itself unless given `--url`. `--trace <file>` saves a Chrome performance trace of the run for DevTools' Performance panel. The numbers in `docs/research/nfp-baseline.md`'s "On a slower computer" and "Layout landing on a slower computer" sections come from it. |
| [`deploy/checkDeployment.ts`](deploy/checkDeployment.ts) | `npm run check:deploy` | Checks a deployed Nest from outside, with no login: the page and bundle, the build-time settings (backend and Portal URLs, sign-in on), the nesting worker and its WASM, https, the backend's signed-out answer and CORS, and Portal. `--url <preview> --preview` checks a pages.dev preview. See `docs/DEPLOY.md`. |
| [`nest-simulation/runSimulation.ts`](nest-simulation/runSimulation.ts) | `npm run simulate -- …` | Generates hundreds of varied synthetic parts and nests them with both engines. It writes an HTML report to `nest-simulation/output/`, which is not committed. |

Each file's header comment documents its options.

Throwaway experiments belong outside the repository, for example in the OS temp folder. Anything worth keeping becomes a script here, with its inputs passed as arguments.

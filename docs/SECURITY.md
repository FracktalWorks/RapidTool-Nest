# Security review

What Nest was checked for before public release, how, and what was found. Repeat the review on each release candidate (Metorite #1515): the automated checks run in CI and in `npm run check:deploy`; the written checks below say what to look at again.

**Last review:** 2026-12-29, repeated on the release candidate: `main` at e2e8685 plus the changes in its pull request (Quick-Load removed, #1579; axios updated, finding 11). First review: 2026-12-16, on 2b91f46.

## What Nest is exposed to

Nest runs entirely in the user's browser. It takes untrusted files (DXF drawings, `.rtnest` project files), signs in through the suite's shared `.appliedadditive.com` cookie, and writes DXF/SVG files that go to cutting machines. It has no server of its own: the backend (`RapidTool-Backend`) is used for sign-in only.

So the realistic attacks are: a hostile file that runs code, crashes or freezes the tab, or corrupts a saved project; another site framing Nest or riding the sign-in cookie; and anything sensitive shipped in the bundle.

**The sign-in gate is not a security boundary.** `AuthGate` runs in the browser, and so does all of Nest's work; anyone can run the bundle's code without signing in. It protects nothing a visitor couldn't reach anyway: there is no server-side data behind it. Anything that must be enforced (a paid tier, usage limits) has to be enforced by the backend, not by Nest's front end.

## Findings

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | A DXF of blocks that insert each other (a few KB), one block array (MINSERT) with billions of copies, or an array of a block full of references to a missing block expanded or looped without limit: out of memory, or minutes of work with the page frozen | High | **Fixed** — reading stops with a warning after 100,000 entities visited (skipped ones included) plus block copies and HATCH boundary edges, or 1,000,000 outline points; arrays of zero rows or columns are skipped; each block's contents are prepared once (`dxf/entities.ts`; `tests/unit/dxfHostileInput.test.ts`). These caps bound memory and how much is read, not the time each piece takes — see finding 5 |
| 2 | Opening a `.rtnest` attached auto-save to the file before its contents were checked; a file that then failed to load stayed attached and the next edit overwrote it with the current session | Medium | **Fixed** — files are parsed and checked before anything is attached or restored (`FileAutoSave.read`) |
| 3 | `.rtnest` contents were restored unchecked: a part id like `constructor` read the prototype's value, unknown sheet keys were `Object.assign`ed into the sheet store (including over its functions), huge quantities and malformed points reached the engine | Medium | **Fixed** — `parseProjectFile` checks every field, copies only known ones, refuses ids named after `Object.prototype` members, repeats, non-numeric points, more than 100,000 copies in all, newer formats (and `FileAutoSave.read` refuses files over 100 MB before reading them); holes of under 3 points are dropped. Nest itself never makes a job over 100,000 copies (`MAX_PROJECT_INSTANCES`): the quantity controls stop there, and imports past it are trimmed with a warning, so every project it saves opens again (`tests/unit/parseProjectFile.test.ts`, `tests/unit/projectInstanceCap.test.ts`, `tests/e2e/project-file-fallback.spec.ts`) |
| 4 | No Content-Security-Policy, HSTS or framing protection: any site could frame Nest | Medium | **Fixed** — `public/_headers`; tested on the built app in every browser (`tests/e2e-headers`), checked on the live site by `npm run check:deploy` |
| 5 | DXF parsing runs on the main thread, and some work isn't bounded by finding 1's caps: grouping outlines grows with the square of their number (10,000 separate outlines ≈ 6 s; 200,000, or 3,000 concentric, over a minute), joining open lines into outlines does too (one open chain of 80,000 LINEs, about 9 MB: 19 s); and one entity can be costly on its own — a spline's drawing grows with the square of its control points (4,000 points, about 100 KB: 23 s) and is redone for every copy of a block holding it; a polyface mesh's outline (the `dxf` package's `polyfaceOutline`) grows with the square of its faces (8,000 faces, about 1.4 MB: 9 s; 30,000, about 5 MB: minutes). Finding 1's caps count what is read and drawn, so they bound memory, not this time. The page was frozen meanwhile, with no way to stop it | Medium | **Fixed** (#1521) — every DXF read (upload, Apply Layer Rules, a units choice) runs `parseDXF` in a Web Worker (`src/features/import/worker/`); the page stays responsive and shows "Reading <file>…" with a Cancel that stops the whole batch and changes nothing. A file still reading after 60 s is stopped from outside (`terminate()`: one long synchronous step can't be interrupted from inside) with an error naming it; the rest of an upload still imports, and a stopped re-read leaves every part and the layer or units choice as they were. 60 s because real shop files read in under 0.2 s and the slowest legitimate file the 50 MB upload limit allows, a 47 MB nest-sheet export, in about 8 s — about 30 s on a machine four times slower. Reset, New project, opening a project and Clear all stop a read in progress; Undo and Redo are off until it ends, since it commits on top of the session as it then stands. Splines over degree 11 (real files use 2–3) are skipped with a warning. Tests: `tests/unit/readDxfInWorker.test.ts`, `tests/e2e/dxf-read-worker.spec.ts` (3,000 concentric circles and a 10,000-face polyface mesh, cancelled and timed out) |
| 6 | `npm audit`: 1 critical, 4 high (cross-spawn, vite's dev-server editor launch, brace-expansion, zod, source-map-js) | Low — all build and dev tooling, none in the shipped bundle | **Fixed** — `npm audit fix`, lockfile only; 0 left |
| 7 | The backend answers a disallowed origin's preflight with 500 instead of a refusal (it is refused) | Low | Fixed in the backend repo (Metorite #1522), not yet deployed: its deploy pipeline is blocked. `check:deploy` still sees 500 with no `allow-origin` on 2026-12-29 |
| 8 | A DXF entity with non-numeric coordinates is skipped but reported as an unsupported entity type; a polyline kept its other vertices (a different shape); an ARC or ELLIPSE with an infinite end angle froze the tab drawing it forever, and one with a finite but huge angle (1e9°, about 30 bytes) drew hundreds of millions of points before finding 1's point cap was checked: a frozen tab or out of memory | Low; the infinite and huge angles Medium | **Fixed** — each case is skipped whole with its own warning (`dxf/entities.ts`; `tests/unit/dxfHostileInput.test.ts`). A LINE, polyline, CIRCLE, ARC, ELLIPSE, SPLINE or INSERT with a coordinate, size, angle, scale, count or spline value that isn't a finite number is skipped before it is drawn ("had coordinates that aren't numbers"). One that leaves out a value the drawing has no default for — a centre, radius, angle, POLYLINE vertex coordinate (an LWPOLYLINE vertex's y defaults to 0), spline degree or knots — is skipped as "missing a value needed to draw it". One whose finite values overflow to infinity once drawn (a huge insert scale) is skipped as "had coordinates too large to draw", even when only some of its points overflow. Only NaN points from degenerate geometry (a spline weight of 0) are still dropped from an entity that is kept. ARC and ELLIPSE angles within 64 turns are drawn exactly as before (at most about 9,200 points); beyond that the start is moved by whole turns into the first, so the entity draws as the same angles within 64 turns do, and a sweep longer than that is read modulo a turn, as DXF means it (one within rounding of whole turns being a full turn) — a 1e9° arc draws the same outline as 280°, in about a millisecond (Metorite #1533). An angle beyond 1e10 radians (about 5.7e11° for an ARC), far past any drawing's, is skipped as "couldn't be read" |
| 9 | Pull-request previews (`*.rapidtool-nest.pages.dev`) are built with sign-in off, so anyone with a preview link can use that build | Accepted | The member's decision (2026-12-15, docs/DEPLOY.md "Previews"); given the note above, it exposes nothing the production site doesn't |
| 10 | Re-reading DXFs (Apply Layer Rules, units choice) gives every part of a file the last part's quantity and rotation | Medium — wrong quantities, not a security hole | **Fixed** (Metorite #1524, 2026-12-21) |
| 11 | `npm audit` (2026-12-29): axios 1.21.0, GHSA-26pv-57r2-4g6r — with a base URL made only of slashes, a path starting with slashes or backslashes joined into a protocol-relative URL, sending the request to another host | Low — not reachable: Nest's base URL is the backend's full address plus `/api` (`services/api/client.ts`), never only slashes, and every path it requests starts with a fixed `/auth/…` prefix | **Fixed** — `npm audit fix`, lockfile only (axios 1.23.0); 0 left |
| 12 | `services/api/auth.ts` and `authStore` still carry password-reset and email-verification calls from the code this was ported from; `verifyEmail` puts its token in the URL unencoded | Info — nothing calls them: Portal owns sign-in and accounts (root `CLAUDE.md`), and a token could only add query parameters to Nest's own backend | Left as is; remove them if the auth layer is touched again |

## Areas checked

### Sign-in and session

| Check | How | Result |
|---|---|---|
| No sign-in bypass in a production build | `check:deploy` "sign-in on": the live bundle has no mock user (`VITE_DISABLE_AUTH` unset); `.env.production` doesn't exist and `.env.example` documents the flag as local-only | Pass |
| `returnTo` can't become an open redirect | Nest sends only its own `window.location.href`; Portal's `utils/trustedReturn.ts` accepts only exact origins from its env (`new URL(url).origin`), so `javascript:`, other hosts and look-alike subdomains are refused | Pass |
| The 401 → refresh → retry interceptor can't loop | `services/api/client.ts`: each request retries once (`_retry`), login/refresh calls are never retried, the refresh call bypasses the interceptor, concurrent 401s share one refresh | Pass |
| Logout clears the session | `authStore.logout` calls `/auth/logout`, which revokes the refresh token and clears both httpOnly cookies with the domain options they were set with; Nest then drops the user and `AuthGate` sends the browser to Portal | Pass |
| Backend CORS allows only the suite, with credentials | `check:deploy`: Nest's origin gets `allow-origin` + `allow-credentials: true`; a foreign origin gets no `allow-origin` (finding 7 for the status code) | Pass |
| No tokens in browser storage | Sign-in uses httpOnly cookies; browser storage holds only the theme choice and the project file's handle (IndexedDB) | Pass |

### Untrusted DXF input

| Check | How | Result |
|---|---|---|
| File text is never rendered as HTML | No `dangerouslySetInnerHTML`, `innerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or `new Function` in `src/` or `packages/`; layer, block and file names reach the page only as React text | Pass |
| Self-inserting blocks | Stopped at 16 levels with a warning | Pass |
| Block fan-out, huge arrays, empty arrays, references to missing blocks, huge polylines copied many times | Finding 1 | Fixed |
| Huge coordinates, `NaN`/`Infinity` | Parsed without crashing. Entities with non-finite values, missing required values, or points that overflow when drawn are skipped whole, each with its own warning (finding 8). ARC and ELLIPSE angles beyond 64 turns are read modulo a turn, so a huge one draws at most one turn (finding 8) | Fixed |
| Large files, high-degree splines, slow geometry | 50 MB upload limit; splines over degree 11 skipped; parsing in a worker with Cancel and a 60 s limit per file (finding 5) | Fixed |
| HATCH boundaries (read since #1510) | Each boundary edge counts toward finding 1's entity cap and its points toward the point cap; an edge with a non-finite or missing value, a huge angle or a rational spline refuses the whole hatch with a warning; edges must join, or the hatch is refused (one repair: a line edge after a spline edge that starts at exactly (0, 0), which is how the `dxf` package loses a line's start after a spline with fit data, is joined to the edge before it); comparing fills with outlines uses a grid, so 5,000 fills read in about 1 s on the development machine (`tests/unit/dxfHatch.test.ts` allows 20 s, for slow CI machines) | Pass |
| The import worker (#1521) | A dedicated worker from Nest's own origin; it receives the file's text and returns parsed data by structured clone, never code or markup; the page's policy covers it (`worker-src 'self'`; the `/assets/nest.worker-*` rule doesn't match it). `tests/e2e-headers`' full-job test uploads its five DXFs, so they are read in this worker, under that policy, and the test fails on any policy violation; it doesn't check the worker's own response headers | Pass |

### Untrusted project files (`.rtnest`)

| Check | How | Result |
|---|---|---|
| Loading can't run code | Plain `JSON.parse`; nothing evaluated; no HTML sinks | Pass |
| Prototype pollution | `JSON.parse` makes `__proto__` an own key; `parseProjectFile` copies only known fields into fresh objects and refuses prototype-named ids (finding 3) | Fixed |
| Malformed or oversized files | Refused with a reason before anything is restored or attached: over 100 MB by `FileAutoSave.read`, malformed by `parseProjectFile` (findings 2, 3) | Fixed |

### Exported files

| Check | How | Result |
|---|---|---|
| SVG | `export/svgWriter.ts` writes only numbers and fixed class names; nothing from a file or the user reaches it | Pass |
| DXF | `dxf/writer.ts` and the remnant/common-cut writers write fixed layer names and numbers; no part or file name is written, so no group-code injection | Pass |
| Download names | Fixed patterns (`nest-sheet-N.dxf`, `sheet-N-remnant-…`). Since #1327 (2026-12-30) they start with the project name, typed by the user or read from an opened project file (`parseProjectFile` checks it is a string; `projectStore.setName` trims it and caps it at 100 characters), passed through `src/utils/fileNameStem.ts`: characters Windows and macOS refuse (`<>:"/\?*` and the vertical bar), control characters and invisible direction or zero-width characters removed (so a shared project file can't disguise an extension inside a ZIP), no leading or trailing dot or hyphen, at most 80 characters, counted by code point so a character is never cut in half (`tests/unit/fileNameStem.test.ts`). The name reaches only file names, the project file, the printed ticket's title and the page as React text, never the contents of a DXF or SVG | Pass |
| Cut tickets | Part names rendered by React as text | Pass |

### Delivery

| Check | How | Result |
|---|---|---|
| Security headers | `public/_headers` (below) | Fixed (finding 4) |
| No secrets in the bundle | Built bundle searched for keys, tokens and private URLs: only the public backend and Portal origins (a build with no `VITE_API_URL` keeps the `localhost` fallback instead). Repeated 2026-12-29 on a build with production's `VITE_API_URL` and `VITE_PORTAL_URL`: the JavaScript names only those two origins, plus libraries' own strings (SVG namespaces, React, JSZip and Immer error links, a `http://localhost` default base URL for a script with no `location`); no key or token; and no sample DXF ships in it (Quick-Load removed, #1579) | Pass |
| Dependencies | `npm audit` | Fixed (finding 6) |

## Security headers

`public/_headers` (Cloudflare Pages) sends, on every path:

- `Content-Security-Policy`: scripts, styles, fonts, workers and connections from Nest's own origin only, plus the backend for sign-in; `'wasm-unsafe-eval'` for the clipper WASM engine; `frame-ancestors 'none'`; no plugins (`object-src 'none'`); `base-uri` and `form-action` pinned. Styles allow `'unsafe-inline'` for style attributes.
- `Strict-Transport-Security` (one year), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` turning off camera, microphone, location, payment and USB.

The nesting worker (`/assets/nest.worker-*`) gets its own policy with `'unsafe-eval'` as well: the clipper2 WASM bindings (Emscripten embind) build functions at run time with `new Function`. The page's policy doesn't allow it.

**Changing the policy:** edit `public/_headers`, run `npm run test:e2e:headers` (builds the app and runs a full job under the headers in each browser, failing on any policy violation), and after the release `npm run check:deploy` (compares the live headers with the file). If the backend URL changes, update `connect-src`.

## Repeating the review

1. `npm audit --omit=dev` and `npm audit`: no high or critical left unexplained.
2. `npm run test:unit`, `npm run test:e2e`, `npm run test:e2e:headers` (CI runs all three).
3. After deploying: `npm run check:deploy`.
4. Search `src/` and `packages/` for the HTML sinks listed above; any new one needs a reason here.
5. Read the diff since the last review for new inputs (file types, URL parameters, messages from other windows), new places text reaches the page or an exported file, and new network calls (each needs `connect-src`).
6. Update the table above and the date.

# Deploying Nest

Nest is a static web app: Vite builds it into `dist/`, and Cloudflare Pages serves it at **https://nest.appliedadditive.com**. It has no server of its own. Nesting runs in the user's browser, and the only backend it calls is RapidTool-Backend, for sign-in.

## How a release goes out

**Until the one-time switch below ("Switching production to the `release` branch") is done, production still builds from `main`, and every merge goes live.** After it:

Merging to `main` does not reach customers. `main` deploys to **staging**, `https://main.rapidtool-nest.pages.dev`. Production is the `release` branch, and it only moves forward to a `main` commit that has been checked.

1. Merge to `main`. CI (`.github/workflows/ci.yml`) runs on the pull request and again on the push to `main`; the release gate reads the push run's checks on that commit: the typecheck, lint, unit tests, the real-DXF suite, and the browser tests in all three engines.
2. Cloudflare Pages builds `main` as a preview and serves it at the staging address.
3. Run `npm run release`. It is a dry run, and it refuses unless all of these hold:
   - the commit is on `origin/main`, and `release` can fast-forward to it;
   - every GitHub check on the commit passed;
   - staging serves that commit (each build stamps it as `<meta name="rapidtool-nest-commit">`) and passes `check:deploy --preview`.
4. Do the manual job check on staging: import a real job, nest it, export it, and open the export.
5. Run `npm run release -- --commit <sha> --yes`. It pushes that commit to `release` with a plain push, so git refuses anything that isn't a fast-forward. Pages then builds it as production.
6. When the production build is live, run `npm run check:deploy -- --expect-commit <sha>`, then do the manual sign-in check (below). Every check must pass.

Release from a quiet `main`: staging always serves `main`'s newest build, so the commit you release is the one staging serves.

### Rolling back

1. Open the Pages project → **Deployments**, pick the last good production deployment and choose **Rollback to this deployment**. It is live in seconds, with no rebuild.
2. Fix forward: revert or fix the bad commit on `main`, check it on staging, and release it as above. `release` never moves backwards and is never force-pushed; the dashboard rollback covers the time in between.

## Cloudflare Pages project

| Setting | Value |
|---|---|
| Project | `rapidtool-nest` (Cloudflare dashboard → Workers & Pages) |
| Production branch | `release` (before #1519's switch: `main`) |
| Preview branches | All non-production branches: `main` is staging, and every pull request gets its own preview |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Custom domain | `nest.appliedadditive.com` |

Everything happens on push: `main` to staging, `release` to production. There is no `wrangler` config in the repo; the old Workers deployment was retired in favour of Pages (PROGRESS.md, 2026-11-03).

### Environment variables

Vite bakes `VITE_*` values into the bundle **at build time**. After changing one in the dashboard, redeploy (Deployments → Retry deployment, or push a commit). A missing value falls back to its local default, so a build without `VITE_API_URL` quietly calls `http://localhost:3000`. `npm run check:deploy` catches that.

Set these under Settings → Environment variables → **Production**:

| Variable | Production value | Notes |
|---|---|---|
| `VITE_API_URL` | `https://rapi.appliedadditive.com` | RapidTool-Backend. `src/services/api/client.ts` appends `/api`. |
| `VITE_PORTAL_URL` | `https://portal.appliedadditive.com` | Where `AuthGate` sends a signed-out user to sign in. |
| `VITE_API_TIMEOUT` | `10000` (optional) | Milliseconds. |
| `VITE_DISABLE_AUTH` | **unset** (or `false`) | `true` swaps sign-in for a mock user. Never set it for Production. |

### Switching production to the `release` branch (one-time, Metorite #1519)

The repo side (`npm run release`, the commit stamp, `--expect-commit`) is in place. The switch itself is done by a member:

1. Create `release` at the commit production serves now: `git push origin <that sha>:refs/heads/release`. Find the sha in the Pages dashboard (Deployments → the current production deployment). Builds made before #1519 carry no commit stamp, so `npm run check:deploy`'s "page names its commit" shows it only from the first stamped production build on.
2. In the Pages project → Settings → Builds & deployments, set **Production branch** to `release`. `main` then builds as a preview at `https://main.rapidtool-nest.pages.dev`.
3. Give the **Preview** environment its variables (below), so staging passes `check:deploy --preview`.
4. In GitHub, protect `release`: no force pushes and no deletion, with pushes limited to whoever releases.
5. Release once with `npm run release` to confirm the flow end to end.

### Previews and staging

Every pull request gets a preview at `https://<hash>.rapidtool-nest.pages.dev`, plus a branch alias. The suite's sign-in cookie lives on `.appliedadditive.com`, so it never reaches a `pages.dev` address. A preview built with sign-in on sends you to Portal and can never come back signed in.

As of 2026-12-15 the **Preview** environment has no variables set. Its builds call `http://localhost:3000` and require sign-in, so a preview can't be used. Check with:

```bash
npm run check:deploy -- --url https://<hash>.rapidtool-nest.pages.dev --preview
```

Staging (`main`'s preview) has the same problem, and `npm run release` checks staging with `--preview`, so the Preview environment needs its variables before the first release. Choose one:

- **Previews without sign-in.** Set `VITE_DISABLE_AUTH=true` (and the two URLs above) under the Preview environment. Anyone who finds a preview URL can then use that build.
- **Previews behind Cloudflare Access.** The same variables, plus a Cloudflare Access policy on `*.rapidtool-nest.pages.dev`, so only the team can open previews. `check:deploy` can't sign in to Access, so the policy would have to leave `main.rapidtool-nest.pages.dev` open, or the staging check in `npm run release` fails.

## Domain, HTTPS and sign-in

- **DNS.** `nest.appliedadditive.com` is a CNAME to `rapidtool-nest.pages.dev`, set at the domain's DNS host (Hostinger), the same way as the `fixtures`, `portal` and `tooltrace` subdomains. Cloudflare issues the certificate and redirects `http` to `https`.
- **Shared sign-in.** RapidTool-Backend sets one httpOnly session cookie for `.appliedadditive.com`. Every product under that domain sends it with `withCredentials`, so signing in once at Portal signs you in everywhere. Nest stores no tokens of its own (root `CLAUDE.md`, "Cross-product auth").
- **Backend CORS.** The backend's `CORS_ORIGINS` (an AWS App Runner setting, not in its repo) must list `https://nest.appliedadditive.com`. Without it the browser drops the cookie and Nest bounces back to Portal.
- **Sign-in flow.** A signed-out visit to Nest goes to `https://portal.appliedadditive.com/auth/login?returnTo=<Nest URL>`. Portal sends the user back after sign-in, and Nest reads the session from `GET /api/auth/me`.

## Checks

### `npm run check:deploy`

This script (`scripts/deploy/checkDeployment.ts`) checks the live site from outside, with no login. It checks that:

- the page and its script load, and the page names the commit it was built from (`--expect-commit <sha>` requires a given one);
- the page and both workers (DXF reading and nesting) send every header in `public/_headers`, with the same values (security headers: `docs/SECURITY.md`);
- the bundle was built with the production backend and Portal URLs and with sign-in on;
- the DXF reading worker loads, and the nesting worker and its clipper WASM load, the WASM as `application/wasm`;
- `http` redirects to `https`;
- the backend answers a signed-out `/api/auth/me` with 401;
- the backend's CORS allows this origin with credentials, and refuses other origins;
- Portal's sign-in page loads;
- the site is served under `.appliedadditive.com`.

It exits 1 if any check fails.

### Manual: a real sign-in and a real job

The script can't sign in, so after a release a person does this once:

1. In a private window, open https://nest.appliedadditive.com. It should land on Portal's sign-in page.
2. Sign in. It should return to Nest signed in: Account Settings, at the foot of the left toolbar, shows your account.
3. Import a real DXF job, or use Quick-Load. Nest it, then export the DXF.
4. Open the exported DXF in the shop's CAM or CAD software, or re-import it into Nest. It should show every part.

## Supported browsers

| Browser | Engine | Project files |
|---|---|---|
| Chrome, Edge (and other Chromium browsers) | Chromium | New / Open / Save to a file on disk, with autosave and "Resume" after a reload (File System Access API) |
| Firefox | Gecko | Open project (file picker) and Download project — no autosave to disk |
| Safari | WebKit | Same as Firefox |

Everything else works the same in all three: DXF import, nesting in Web Workers with the clipper WASM module, and the DXF, SVG and cut-ticket exports. CI's `browsers` job runs the whole browser suite (`tests/e2e`) in each engine on every pull request. Locally, `npm run test:e2e` runs all three. Playwright's Firefox crashes on some pre-release Windows builds even on a blank page; there, run `npx playwright test --project=chromium --project=webkit` and let CI cover Firefox.

## Not set up yet

- **Error reporting.** A crash in a customer's browser reaches no one.

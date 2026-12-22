# Deploying Nest

Nest is a static web app: Vite builds it into `dist/`, and Cloudflare Pages serves it at **https://nest.appliedadditive.com**. It has no server of its own. Nesting runs in the user's browser, and the only backend it calls is RapidTool-Backend, for sign-in.

## How a release goes out

1. Merge to `main`. CI (`.github/workflows/ci.yml`) has already run the typecheck, lint, unit tests and the real-DXF suite on the pull request.
2. Cloudflare Pages builds `main` by itself and makes it the production deployment. The pull request's "Cloudflare Pages" check links to the build.
3. When the build is live, run `npm run check:deploy`. It checks the live site from outside and needs no login (see below). All checks must pass.
4. Do the manual check (below): a real sign-in and a real job.

To roll back, open the Pages project → **Deployments**, pick the last good production deployment and choose **Rollback to this deployment**. It is live in seconds, with no rebuild. Then revert the bad commit on `main`, so the next push doesn't bring it back.

## Cloudflare Pages project

| Setting | Value |
|---|---|
| Project | `rapidtool-nest` (Cloudflare dashboard → Workers & Pages) |
| Production branch | `main` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Custom domain | `nest.appliedadditive.com` |

Everything happens on push. There is no `wrangler` config in the repo; the old Workers deployment was retired in favour of Pages (PROGRESS.md, 2026-11-03).

### Environment variables

Vite bakes `VITE_*` values into the bundle **at build time**. After changing one in the dashboard, redeploy (Deployments → Retry deployment, or push a commit). A missing value falls back to its local default, so a build without `VITE_API_URL` quietly calls `http://localhost:3000`. `npm run check:deploy` catches that.

Set these under Settings → Environment variables → **Production**:

| Variable | Production value | Notes |
|---|---|---|
| `VITE_API_URL` | `https://rapi.appliedadditive.com` | RapidTool-Backend. `src/services/api/client.ts` appends `/api`. |
| `VITE_PORTAL_URL` | `https://portal.appliedadditive.com` | Where `AuthGate` sends a signed-out user to sign in. |
| `VITE_API_TIMEOUT` | `10000` (optional) | Milliseconds. |
| `VITE_DISABLE_AUTH` | **unset** (or `false`) | `true` swaps sign-in for a mock user. Never set it for Production. |

### Previews

Every pull request gets a preview at `https://<hash>.rapidtool-nest.pages.dev`, plus a branch alias. The suite's sign-in cookie lives on `.appliedadditive.com`, so it never reaches a `pages.dev` address. A preview built with sign-in on sends you to Portal and can never come back signed in.

As of 2026-12-15 the **Preview** environment has no variables set. Its builds call `http://localhost:3000` and require sign-in, so a preview can't be used. Check with:

```bash
npm run check:deploy -- --url https://<hash>.rapidtool-nest.pages.dev --preview
```

To make previews usable, choose one:

- **Previews without sign-in.** Set `VITE_DISABLE_AUTH=true` (and the two URLs above) under the Preview environment. Anyone who finds a preview URL can then use that build.
- **Previews behind Cloudflare Access.** The same variables, plus a Cloudflare Access policy on `*.rapidtool-nest.pages.dev`, so only the team can open previews.

## Domain, HTTPS and sign-in

- **DNS.** `nest.appliedadditive.com` is a CNAME to `rapidtool-nest.pages.dev`, set at the domain's DNS host (Hostinger), the same way as the `fixtures`, `portal` and `tooltrace` subdomains. Cloudflare issues the certificate and redirects `http` to `https`.
- **Shared sign-in.** RapidTool-Backend sets one httpOnly session cookie for `.appliedadditive.com`. Every product under that domain sends it with `withCredentials`, so signing in once at Portal signs you in everywhere. Nest stores no tokens of its own (root `CLAUDE.md`, "Cross-product auth").
- **Backend CORS.** The backend's `CORS_ORIGINS` (an AWS App Runner setting, not in its repo) must list `https://nest.appliedadditive.com`. Without it the browser drops the cookie and Nest bounces back to Portal.
- **Sign-in flow.** A signed-out visit to Nest goes to `https://portal.appliedadditive.com/auth/login?returnTo=<Nest URL>`. Portal sends the user back after sign-in, and Nest reads the session from `GET /api/auth/me`.

## Checks

### `npm run check:deploy`

This script (`scripts/deploy/checkDeployment.ts`) checks the live site from outside, with no login. It checks that:

- the page and its script load;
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

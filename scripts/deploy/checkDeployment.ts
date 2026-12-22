/**
 * check-deployment — checks a deployed Nest from the outside, the way a
 * browser meets it: the page, the bundle's build-time settings, the files the
 * workers load, and the sign-in chain (backend and Portal).
 *
 * It needs no login and changes nothing. What it can't check is a real
 * sign-in and a real job; docs/DEPLOY.md lists those as the manual steps.
 *
 * Usage:
 *   npm run check:deploy                     # production
 *   npm run check:deploy -- --url https://<hash>.rapidtool-nest.pages.dev --preview
 *     --preview: a pages.dev preview can't share the suite's sign-in cookie,
 *     so it must be built with sign-in off (docs/DEPLOY.md, "Previews").
 *   --api <origin>    backend the bundle must point at (default https://rapi.appliedadditive.com)
 *   --portal <origin> Portal the bundle must send sign-ins to (default https://portal.appliedadditive.com)
 *   --expect-commit <sha> the page must be built from this commit (npm run release uses it)
 *
 * Exits 1 when any check fails.
 */
import { fileURLToPath } from 'node:url';
import { headersForPath, readPagesHeaders } from './pagesHeaders';
import { COMMIT_META, servedCommit } from './appCommit';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

function arg(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const url = arg('--url', 'https://nest.appliedadditive.com').replace(/\/$/, '');
const api = arg('--api', 'https://rapi.appliedadditive.com').replace(/\/$/, '');
const portal = arg('--portal', 'https://portal.appliedadditive.com').replace(/\/$/, '');
const preview = process.argv.includes('--preview');
const expectCommit = arg('--expect-commit', '').toLowerCase();
if (process.argv.includes('--expect-commit') && !/^[0-9a-f]{7,40}$/.test(expectCommit)) {
  console.error('--expect-commit needs a commit sha (7 to 40 hex characters).');
  process.exit(1);
}

const checks: Check[] = [];
const check = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

/** Every request gives up after this long, so a hung host fails the check instead of stalling it. */
const TIMEOUT_MS = 15000;
const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

async function text(path: string): Promise<{ status: number; type: string; body: string; headers: Headers }> {
  const res = await fetch(path, { redirect: 'manual', signal: timeout() });
  return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text(), headers: res.headers };
}

const headerRules = readPagesHeaders(fileURLToPath(new URL('../../public/_headers', import.meta.url)));
const squash = (v: string) => v.replace(/\s+/g, ' ').trim();

/** The live response carries every header public/_headers gives this path, with the same value. */
function checkHeaders(label: string, path: string, headers: Headers) {
  for (const { name, value } of headersForPath(headerRules, path).values()) {
    const live = headers.get(name);
    check(`${label}: ${name}`, live !== null && squash(live) === squash(value), live === null ? 'missing' : squash(live) === squash(value) ? 'as in public/_headers' : `differs from public/_headers: ${live}`);
  }
}

async function main() {
  const page = await text(`${url}/`);
  check('page loads', page.status === 200 && page.type.includes('text/html'), `${page.status} ${page.type}`);
  checkHeaders('page', '/', page.headers);
  const commit = servedCommit(page.body);
  check('page names its commit', commit !== undefined && /^[0-9a-f]{40}$/.test(commit), commit ?? `no <meta name="${COMMIT_META}">`);
  if (expectCommit) check('serves the commit being released', commit !== undefined && expectCommit.length >= 7 && commit.startsWith(expectCommit), `serves ${commit ?? 'no commit'}, expected ${expectCommit}`);
  const entry = /src="(\/assets\/[^"]+\.js)"/.exec(page.body)?.[1];
  check('page names its script', entry !== undefined, entry ?? 'no /assets/*.js script tag');
  if (!entry) return;

  const bundle = await text(`${url}${entry}`);
  check('script loads', bundle.status === 200, `${bundle.status} ${entry}`);
  // Vite bakes VITE_* settings in at build time: a missing one shows as its local fallback.
  check('built with the backend URL', bundle.body.includes(api) && !bundle.body.includes('http://localhost:3000'), bundle.body.includes('http://localhost:3000') ? 'bundle still calls http://localhost:3000 (VITE_API_URL not set for this environment)' : `expects ${api}`);
  check('built with the Portal URL', bundle.body.includes(portal), `expects ${portal}`);
  const signInOff = bundle.body.includes('mock-user-id');
  check(preview ? 'sign-in off (preview)' : 'sign-in on', preview ? signInOff : !signInOff, signInOff ? 'built with VITE_DISABLE_AUTH=true (mock user)' : 'built with real sign-in');

  const dxfWorker = /assets\/dxfRead\.worker[\w.-]*\.js/.exec(bundle.body)?.[0];
  check('DXF reading worker is referenced', dxfWorker !== undefined, dxfWorker ?? 'no dxfRead.worker asset in the bundle');
  if (dxfWorker) {
    const w = await text(`${url}/${dxfWorker}`);
    check('DXF reading worker loads', w.status === 200 && w.type.includes('javascript'), `${w.status} ${w.type}`);
    checkHeaders('DXF worker', `/${dxfWorker}`, w.headers);
  }

  const worker = /assets\/nest\.worker[\w.-]*\.js/.exec(bundle.body)?.[0];
  check('nesting worker is referenced', worker !== undefined, worker ?? 'no nest.worker asset in the bundle');
  if (worker) {
    const w = await text(`${url}/${worker}`);
    check('nesting worker loads', w.status === 200 && w.type.includes('javascript'), `${w.status} ${w.type}`);
    checkHeaders('nesting worker', `/${worker}`, w.headers);
    const wasm = /assets\/[\w.-]+\.wasm/.exec(w.body)?.[0];
    if (wasm) {
      const res = await fetch(`${url}/${wasm}`, { signal: timeout() });
      // Browsers stream-compile WASM only with this type; anything else falls back or fails.
      check('clipper WASM loads as application/wasm', res.status === 200 && (res.headers.get('content-type') ?? '').includes('application/wasm'), `${res.status} ${res.headers.get('content-type')}`);
      await res.arrayBuffer();
    } else {
      check('clipper WASM is referenced', false, 'no .wasm asset in the worker');
    }
  }

  if (url.startsWith('https://')) {
    const plain = await fetch(url.replace('https://', 'http://') + '/', { redirect: 'manual', signal: timeout() });
    check('http redirects to https', [301, 302, 307, 308].includes(plain.status) && (plain.headers.get('location') ?? '').startsWith('https://'), `${plain.status} ${plain.headers.get('location') ?? ''}`);
  }

  if (preview) return;

  const me = await fetch(`${api}/api/auth/me`, { signal: timeout() });
  const meBody = await me.text();
  check('backend answers signed-out requests', me.status === 401 && meBody.includes('LOGIN_REQUIRED'), `${me.status} ${meBody.slice(0, 80)}`);

  // The shared .appliedadditive.com cookie only rides along if the backend allows this origin with credentials.
  const pre = await fetch(`${api}/api/auth/me`, { method: 'OPTIONS', headers: { Origin: url, 'Access-Control-Request-Method': 'GET' }, signal: timeout() });
  const allowOrigin = pre.headers.get('access-control-allow-origin');
  const allowCreds = pre.headers.get('access-control-allow-credentials');
  check('backend allows this origin with credentials', allowOrigin === url && allowCreds === 'true', `allow-origin ${allowOrigin ?? '(none)'}, allow-credentials ${allowCreds ?? '(none)'}`);
  const foreign = await fetch(`${api}/api/auth/me`, { method: 'OPTIONS', headers: { Origin: 'https://not-a-rapidtool-site.example', 'Access-Control-Request-Method': 'GET' }, signal: timeout() });
  const foreignAllowed = foreign.headers.get('access-control-allow-origin');
  check('backend refuses other origins', foreignAllowed === null, foreignAllowed === null ? `${foreign.status}, no allow-origin` : `allow-origin ${foreignAllowed}`);

  const login = await fetch(`${portal}/auth/login?returnTo=${encodeURIComponent(url + '/')}`, { signal: timeout() });
  check('Portal sign-in page loads', login.status === 200, `${login.status}`);
  await login.arrayBuffer();

  check('served under .appliedadditive.com (shared sign-in cookie)', new URL(url).hostname.endsWith('.appliedadditive.com'), new URL(url).hostname);
}

main()
  .catch((err) => check('reachable', false, err instanceof Error ? err.message : String(err)))
  .finally(() => {
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name} — ${c.detail}`);
    const failed = checks.filter((c) => !c.ok).length;
    console.log(failed === 0 ? `\nAll ${checks.length} checks passed for ${url}` : `\n${failed} of ${checks.length} checks failed for ${url}`);
    process.exitCode = failed === 0 ? 0 : 1;
  });

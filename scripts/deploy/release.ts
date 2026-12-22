/**
 * release — promotes a checked `main` commit to production by fast-forwarding
 * the `release` branch to it (Cloudflare Pages builds `release` as
 * production). docs/DEPLOY.md, "How a release goes out", is the full flow.
 *
 * It refuses unless:
 *   - the commit is on origin/main, and origin/release is behind it (no force pushes, ever);
 *   - every required GitHub check on the commit succeeded (REQUIRED_CHECKS), and no other check failed;
 *   - the staging address serves that commit and passes `check:deploy --preview`.
 * Without --yes it stops there and prints the manual check; with --yes it pushes.
 *
 * Usage:
 *   npm run release                       # dry run for origin/main's head
 *   npm run release -- --commit <sha>     # dry run for a given main commit
 *   npm run release -- --yes              # push it to release
 *   --staging <url>  the address main deploys to (default https://main.rapidtool-nest.pages.dev)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The CI jobs of .github/workflows/ci.yml plus Cloudflare's build; rename here when a job is renamed. */
const REQUIRED_CHECKS = ['verify', 'browsers (chromium)', 'browsers (firefox)', 'browsers (webkit)', 'Cloudflare Pages'];

function fail(message: string): never {
  console.error(`\nNot released: ${message}`);
  process.exit(1);
}

function arg(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  if (i < 0) return fallback;
  const value = process.argv[i + 1];
  if (!value || value.startsWith('--')) fail(`${flag} needs a value.`);
  return value;
}

const staging = arg('--staging', 'https://main.rapidtool-nest.pages.dev').replace(/\/$/, '');
const push = process.argv.includes('--yes');

function run(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    const stderr = (e as { stderr?: string }).stderr?.trim();
    fail(`\`${cmd} ${args.join(' ')}\` failed${stderr ? `: ${stderr}` : ''}`);
  }
}
const git = (...args: string[]) => run('git', args);
const isAncestor = (a: string, b: string) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' }).status === 0;

git('fetch', '--quiet', 'origin', 'main');
// ls-remote --exit-code answers 2 when the branch doesn't exist; anything else non-zero is a real failure.
const lsRelease = spawnSync('git', ['ls-remote', '--exit-code', 'origin', 'refs/heads/release'], { encoding: 'utf8' });
if (lsRelease.status !== 0 && lsRelease.status !== 2) fail(`could not read origin's release branch: ${lsRelease.stderr.trim()}`);
const hasRelease = lsRelease.status === 0;
if (hasRelease) git('fetch', '--quiet', 'origin', 'release');

const sha = git('rev-parse', '--verify', `${arg('--commit', 'origin/main')}^{commit}`);
console.log(`Commit   ${sha}  ${git('log', '-1', '--format=%s', sha)}`);

if (!isAncestor(sha, 'origin/main')) fail('the commit is not on origin/main.');
if (hasRelease) {
  const current = git('rev-parse', 'origin/release');
  if (current === sha) fail('release is already at this commit.');
  if (!isAncestor(current, sha)) fail(`origin/release (${current.slice(0, 7)}) is not behind this commit, so this would not be a fast-forward.`);
  console.log(`Release  ${current} -> ${sha} (${git('rev-list', '--count', `${current}..${sha}`)} commits)`);
} else {
  console.log('Release  no release branch yet: this push creates it.');
}

// The gate reads the runs of CI's push-to-main trigger (ci.yml `on: push: branches: [main]`).
const repo = run('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']);
const runs = JSON.parse(run('gh', ['api', `repos/${repo}/commits/${sha}/check-runs?per_page=100`])) as {
  total_count: number;
  check_runs: Array<{ name: string; status: string; conclusion: string | null }>;
};
if (runs.total_count > runs.check_runs.length) fail(`the commit has ${runs.total_count} checks, more than one page; extend this script.`);
const passed = (r: { status: string; conclusion: string | null }) => r.status === 'completed' && r.conclusion === 'success';
for (const r of runs.check_runs) console.log(`  ${passed(r) ? 'PASS' : 'FAIL'}  check: ${r.name} (${r.conclusion ?? r.status})`);
const missing = REQUIRED_CHECKS.filter((name) => !runs.check_runs.some((r) => r.name === name && passed(r)));
if (missing.length > 0) fail(`required checks not passed yet: ${missing.join(', ')}.`);
const others = runs.check_runs.filter((r) => !passed(r));
if (others.length > 0) fail(`checks not passed: ${others.map((r) => r.name).join(', ')}.`);

console.log(`\nStaging  ${staging}`);
// Node runs tsx's CLI directly: no shell, so paths with spaces and odd URLs pass through as-is.
const tsxCli = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
const checkScript = fileURLToPath(new URL('./checkDeployment.ts', import.meta.url));
const stagingCheck = spawnSync(process.execPath, [tsxCli, checkScript, '--url', staging, '--preview', '--expect-commit', sha], { stdio: 'inherit' });
if (stagingCheck.status !== 0) fail('staging does not pass check:deploy for this commit (wait for its build, or see the failures above).');

console.log(`
Manual check on staging (docs/DEPLOY.md), before releasing:
  1. Open ${staging}, import a real DXF job (or Quick-Load), nest it and export the DXF.
  2. Open the export in the shop's CAM/CAD software, or re-import it: every part is there.`);

if (!push) {
  console.log(`\nDry run: nothing pushed. To release, run: npm run release -- --commit ${sha} --yes`);
  process.exit(0);
}

// A plain push: git itself refuses anything that isn't a fast-forward.
execFileSync('git', ['push', 'origin', `${sha}:refs/heads/release`], { stdio: 'inherit' });
console.log(`
Pushed. When the Pages production build for ${sha.slice(0, 7)} is live:
  npm run check:deploy -- --expect-commit ${sha}
then do the manual sign-in check in docs/DEPLOY.md.`);

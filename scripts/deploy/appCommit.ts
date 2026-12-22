/**
 * The commit a build was made from, stamped into index.html as
 * <meta name="rapidtool-nest-commit">, so `npm run check:deploy` and
 * `npm run release` can tell which commit an address serves.
 */
import { execSync } from 'node:child_process';
import type { Plugin } from 'vite';

export const COMMIT_META = 'rapidtool-nest-commit';

function buildCommit(): string {
  // Cloudflare Pages names the commit it builds; locally and in CI, ask git.
  if (process.env.CF_PAGES_COMMIT_SHA) return process.env.CF_PAGES_COMMIT_SHA;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

export function commitMeta(): Plugin {
  return {
    name: 'rapidtool-nest-commit',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { name: COMMIT_META, content: buildCommit() }, injectTo: 'head' }],
  };
}

export function servedCommit(html: string): string | undefined {
  return new RegExp(`<meta name="${COMMIT_META}" content="([^"]*)"`).exec(html)?.[1];
}

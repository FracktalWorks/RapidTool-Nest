/**
 * Reads a Cloudflare Pages `_headers` file and answers which headers a path
 * gets, with Pages' rules: every rule whose pattern matches applies in file
 * order, a header set by two rules is joined with ", ", and `! Name` drops a
 * header an earlier rule set. Patterns: `*` matches anything (slashes
 * included), `:name` one path segment's text. Used by `vite preview` (so the
 * built app is tested under the real headers) and by `npm run check:deploy`.
 */
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

interface HeaderRule {
  pattern: RegExp;
  lines: Array<{ detach: true; name: string } | { detach: false; name: string; value: string }>;
}

function patternToRegExp(pattern: string): RegExp {
  const source = pattern
    .split(/(\*|:[A-Za-z]\w*)/)
    .map((piece) => (piece === '*' ? '.*' : piece.startsWith(':') ? '[^/]+' : piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`);
}

export function parsePagesHeaders(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      rules.push({ pattern: patternToRegExp(raw.trim()), lines: [] });
      continue;
    }
    const rule = rules.at(-1);
    if (!rule) throw new Error(`_headers: header line before any path: ${raw.trim()}`);
    const line = raw.trim();
    if (line.startsWith('!')) {
      rule.lines.push({ detach: true, name: line.slice(1).trim() });
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) throw new Error(`_headers: not a header line: ${line}`);
    rule.lines.push({ detach: false, name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
  }
  return rules;
}

/** The headers `path` gets, keyed by lower-case name. */
export function headersForPath(rules: HeaderRule[], path: string): Map<string, { name: string; value: string }> {
  const out = new Map<string, { name: string; value: string }>();
  for (const rule of rules) {
    if (!rule.pattern.test(path)) continue;
    for (const line of rule.lines) {
      const key = line.name.toLowerCase();
      if (line.detach) {
        out.delete(key);
        continue;
      }
      const prior = out.get(key);
      out.set(key, { name: line.name, value: prior ? `${prior.value}, ${line.value}` : line.value });
    }
  }
  return out;
}

export function readPagesHeaders(file: string): HeaderRule[] {
  return parsePagesHeaders(readFileSync(file, 'utf8'));
}

/** Serves `vite preview` with the headers Cloudflare Pages would send. */
export function pagesHeadersPreview(file: string): Plugin {
  return {
    name: 'pages-headers-preview',
    configurePreviewServer(server) {
      const rules = readPagesHeaders(file);
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? '/', 'http://preview').pathname;
        for (const { name, value } of headersForPath(rules, path).values()) res.setHeader(name, value);
        next();
      });
    },
  };
}

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The same aliases as vite.config.ts. Without the package ones, `@rapidtool/*` resolves through
  // node_modules' workspace links, which point at whichever checkout ran `npm install` — so a git
  // worktree reusing another checkout's node_modules would test that checkout's packages.
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@rapidtool/cad-ui': fileURLToPath(new URL('./packages/cad-ui/src', import.meta.url)),
      '@rapidtool/cad-core': fileURLToPath(new URL('./packages/cad-core/src', import.meta.url)),
      '@rapidtool/nest-core': fileURLToPath(new URL('./packages/nest-core/src', import.meta.url)),
      '@rapidtool/storage': fileURLToPath(new URL('./packages/storage/src', import.meta.url)),
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
});

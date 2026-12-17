import { defineConfig, devices } from '@playwright/test';

// The built app under public/_headers (Content-Security-Policy and the rest),
// served by `vite preview` the way Cloudflare Pages serves it — see
// scripts/deploy/pagesHeaders.ts. The dev server sends none of these headers,
// so tests/e2e can't catch a policy that breaks the app.
export default defineConfig({
  testDir: './tests/e2e-headers',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    // Its own output folder: this build has sign-in off and must never be
    // mistaken for dist/, the one that gets deployed.
    command: 'npx vite build --outDir dist-headers-test --emptyOutDir && npx vite preview --outDir dist-headers-test --port 4173 --strictPort',
    url: 'http://localhost:4173',
    // Sign-in is a redirect to Portal; the headers are what's under test here.
    env: { VITE_DISABLE_AUTH: 'true' },
    reuseExistingServer: false,
    timeout: 180_000,
  },
});

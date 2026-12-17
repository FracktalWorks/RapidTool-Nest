import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from '../e2e/fixturePaths';

// The whole job — import, the precise engine's WASM worker, exports, project
// save — under the production Content-Security-Policy, with no violation.
test('a full job runs under the security headers without a policy violation', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text());
  });
  page.on('pageerror', (err) => problems.push(String(err)));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`));
  });

  const response = await page.goto('/');
  const headers = response!.headers();
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['content-security-policy']).not.toContain("'unsafe-eval'");
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['strict-transport-security']).toContain('max-age=');

  const workerResponse = page.waitForResponse((r) => /\/assets\/nest\.worker-[^/]+\.js$/.test(new URL(r.url()).pathname));
  await loadIndustrialFixture(page);
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('button.w-full', { hasText: 'Nest' }).click();
  await expect(page.getByText('All Parts Placed', { exact: true })).toBeVisible({ timeout: 60000 });
  expect((await workerResponse).headers()['content-security-policy']).toContain("'unsafe-eval'");

  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  const [dxf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Sheet (DXF)' }).click()]);
  expect(dxf.suggestedFilename()).toMatch(/\.dxf$/);

  expect(problems, problems.join('; ')).toEqual([]);
});

test('the app cannot be framed', async ({ page }) => {
  // The page renders when it isn't framed, so the framed check below can't
  // pass just because the app failed to load.
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Industrial Sheet Metal/ })).toBeVisible();
  const response = await page.request.get('/');
  expect(response.headers()['content-security-policy']).toMatch(/frame-ancestors 'none'/);

  // A frame of the app inside itself: same origin, so its document is
  // readable, and frame-ancestors 'none' must still block it. Read from the
  // page rather than through a frame locator, which waits forever on a
  // blocked frame in Firefox.
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.id = 'framed-app';
    frame.src = '/';
    document.body.appendChild(frame);
  });
  const framedAppRendered = () =>
    page.evaluate(() => {
      const doc = (document.getElementById('framed-app') as HTMLIFrameElement | null)?.contentDocument;
      return !!doc?.getElementById('root')?.childElementCount;
    });
  // Unblocked, the app renders in the frame within a second or two; give it five.
  await page.waitForTimeout(5000);
  expect(await framedAppRendered()).toBe(false);
});

import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

// Regression test for the Viewport2D memoization refactor (PlacedPart.tsx):
// hovering one part must still highlight it and dim every other placement.
// The refactor's whole point was to stop recomputing every placement's
// geometry on a hover event — this proves the *visible* hover behavior is
// unchanged by that internal restructuring.
test('nested parts highlight on hover and dim the rest', async ({ page }) => {
  await loadIndustrialFixture(page);

  // Import -> Quantities -> Sheet Setup -> Nest: three clicks.
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  // Scoped to the full-width panel action button — the left toolbar rail
  // also has an icon button whose accessible name is "Nest".
  await page.locator('button.w-full', { hasText: 'Nest' }).click();
  // exact: true — the viewport header also shows "All parts placed" (lowercase)
  // once nested, which otherwise makes this locator ambiguous.
  await expect(page.getByText('All Parts Placed', { exact: true })).toBeVisible({ timeout: 15000 });

  const paths = page.locator('svg g.pointer-events-auto path');
  const count = await paths.count();
  expect(count).toBeGreaterThan(0);

  const legendButtons = page.locator('div.border-t.border-border.bg-card\\/60 button');
  await legendButtons.first().hover();
  // Assertion-based wait, not an arbitrary sleep — polls until the hover
  // state has actually propagated (at least one path reached the
  // highlighted fill-opacity), so this can't flake on a slow run and can't
  // waste time on a fast one either.
  await expect(page.locator('svg g.pointer-events-auto path[fill-opacity="0.9"]').first()).toBeVisible();

  const opacities: number[] = [];
  for (let i = 0; i < count; i++) {
    opacities.push(parseFloat((await paths.nth(i).getAttribute('fill-opacity')) ?? '0'));
  }

  const highlighted = opacities.filter((o) => o === 0.9).length;
  const dimmed = opacities.filter((o) => o === 0.2).length;

  expect(highlighted).toBeGreaterThan(0);
  expect(dimmed).toBe(count - highlighted);
});

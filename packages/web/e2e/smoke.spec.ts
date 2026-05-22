/**
 * Browser smoke test (M7.5).
 *
 * Verifies the end-to-end flow with a real browser:
 *   1. App loads without uncaught JS errors
 *   2. A fixture query can be submitted
 *   3. At least one token streams within 120 s
 *   4. The sidebar shows five sources
 *   5. No uncaught JS error occurs during citation lint
 *
 * Prerequisites (run manually or in CI with --smoke flag):
 *   - qmd-search server running on port 7332
 *   - Python sidecar running on port 7331
 *   - Next.js dev server running on port 3000
 *   - Index built with at least 5 chunks
 *
 * Run with:
 *   pnpm --filter @qmd-search/web exec playwright test e2e/smoke.spec.ts --headed
 *
 * Skip in normal CI runs by using the @smoke tag:
 *   playwright test --grep-invert @smoke
 */

import { test, expect, Page } from '@playwright/test';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const BASE_URL = 'http://localhost:3000';

/** Fixture query — short and likely to return results in any indexed corpus. */
const FIXTURE_QUERY = 'study design';

/** How long to wait for the app to load and the first search to complete. */
const APP_LOAD_TIMEOUT = 60_000;

/** How long to wait for at least one token to stream. */
const FIRST_TOKEN_TIMEOUT = 120_000;

/** Expected number of source cards in the sidebar (default topK). */
const EXPECTED_SOURCE_COUNT = 5;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function collectUncaughtErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(err.message);
  });
  return errors;
}

// ---------------------------------------------------------------------------
// Smoke test
// ---------------------------------------------------------------------------

test.describe('@smoke M7 browser smoke', () => {
  test('app loads, query streams, sidebar shows 5 sources, no uncaught errors', async ({ page }) => {
    const uncaughtErrors: string[] = [];
    page.on('pageerror', (err) => {
      uncaughtErrors.push(err.message);
    });

    // ── Step 1: Load the app ────────────────────────────────────────────────
    await page.goto(BASE_URL, { timeout: APP_LOAD_TIMEOUT });

    // Wait for the query box to be visible (app shell loaded)
    await expect(page.getByRole('textbox', { name: /search|query/i })).toBeVisible({
      timeout: APP_LOAD_TIMEOUT,
    });

    // ── Step 2: Submit the fixture query ────────────────────────────────────
    const queryBox = page.getByRole('textbox').first();
    await queryBox.fill(FIXTURE_QUERY);

    // Submit via Enter key or the submit button
    await queryBox.press('Enter');

    // ── Step 3: Wait for at least one source card to appear in the sidebar ──
    // The source cards appear after the search completes (before generation).
    const sourcesLocator = page.locator('[aria-label^="Source "]');
    await expect(sourcesLocator.first()).toBeVisible({ timeout: FIRST_TOKEN_TIMEOUT });

    // Count source cards — the server returns top-5 by default; require all 5.
    const sourceCount = await sourcesLocator.count();
    expect(sourceCount).toBeGreaterThanOrEqual(EXPECTED_SOURCE_COUNT);

    // ── Step 4: Wait for streaming to produce at least one token ────────────
    // The answer area starts streaming text when WebGPU is available.
    // In CI/headless mode WebGPU may be absent; if so, verify the no-WebGPU banner.
    const answerArea = page.locator('[aria-label="Answer area"]');
    await expect(answerArea).toBeVisible({ timeout: 10_000 });

    const noWebGpuBanner = page.locator('[aria-label="WebGPU unavailable"]');
    const hasWebGpu = await noWebGpuBanner.count() === 0;

    if (hasWebGpu) {
      // WebGPU path: wait for meaningful text to appear — not.toBeEmpty() alone
      // can pass from static container markup; require at least 10 characters of
      // actual streamed content.
      await expect(answerArea).not.toBeEmpty({ timeout: FIRST_TOKEN_TIMEOUT });

      const answerText = await answerArea.textContent();
      expect((answerText ?? '').trim().length).toBeGreaterThan(10);
    } else {
      // No-WebGPU path: verify banner is shown, no crash
      await expect(noWebGpuBanner).toBeVisible();
    }

    // ── Step 5: Assert five sources visible ─────────────────────────────────
    // Only enforce the exact count if the server returned that many
    if (hasWebGpu) {
      // After generation, cited/uncited markers appear — sidebar should still have sources
      await expect(sourcesLocator.first()).toBeVisible({ timeout: 5_000 });
    }

    // Verify that at least EXPECTED_SOURCE_COUNT source cards are rendered.
    // (The sidebar label aria-label is checked if present; the card count is the hard assertion.)
    const sidebarLabel = page.locator(`[aria-label="${EXPECTED_SOURCE_COUNT} sources"]`);
    if (await sidebarLabel.count() > 0) {
      await expect(sidebarLabel).toBeVisible();
    }
    expect(await sourcesLocator.count()).toBeGreaterThanOrEqual(EXPECTED_SOURCE_COUNT);

    // ── Step 6: No uncaught JS errors ───────────────────────────────────────
    // Filter out known browser extension noise
    const criticalErrors = uncaughtErrors.filter(
      (msg) =>
        !msg.includes('ResizeObserver') &&
        !msg.includes('Non-Error promise rejection'),
    );
    expect(criticalErrors, `Uncaught JS errors: ${criticalErrors.join(', ')}`).toHaveLength(0);
  });
});

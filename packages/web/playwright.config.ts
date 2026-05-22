/**
 * Playwright configuration for M7.5 smoke tests.
 *
 * Run manually:
 *   pnpm --filter @qmd-search/web exec playwright test
 *
 * Normal unit-test runs (vitest) do not invoke Playwright.
 */

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  timeout: 180_000, // generous budget for model download
  retries: 0,
  workers: 1, // single worker — model loading is sequential
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:3000',
    headless: true,
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});

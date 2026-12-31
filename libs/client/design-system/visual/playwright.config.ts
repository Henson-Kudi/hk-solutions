import { defineConfig } from '@playwright/test';

/**
 * The design system's screenshot tests (ADR 0129). Run through
 * `pnpm visual`, which runs them in Playwright's Linux image so the images
 * here match CI's to the pixel.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '*.visual.ts',
  // A failed run's diffs (expected, actual, difference) go under dist/.
  outputDir: '../../../../dist/visual-test-results',
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  fullyParallel: true,
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:6108',
    viewport: { width: 760, height: 520 },
  },
  expect: {
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', scale: 'css' },
  },
  webServer: {
    command: 'node serve.mjs',
    url: 'http://127.0.0.1:6108/index.json',
    reuseExistingServer: false,
  },
});

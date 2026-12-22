import { defineConfig, devices } from '@playwright/test';

/**
 * Starter Playwright config from the verification framework, for a repo that has no
 * end-to-end tests yet. Copy it to the top folder of the repo under test, then change it
 * to fit the app. It is set up the way a test-and-fix run needs it:
 *
 *   - Tests run against the app's local dev server, never a deployed site.
 *   - The address comes from the environment variable PLAYWRIGHT_BASE_URL, because a run
 *     starts one dev server per test slot, each on a port of its own.
 *   - There is no webServer block: the run starts and stops the dev servers itself, with
 *     the startCommand in verification.config.json.
 *   - No retries: a retry can turn a real failure into a pass.
 */

// Where screenshots, traces and results go. Playwright empties this folder at the start of
// every command. A run that needs to keep one passes --output with a folder of its own.
const OUTPUT_DIR = 'test-results';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: OUTPUT_DIR,

  // One test at a time unless the command says otherwise. A run passes --workers itself.
  workers: 1,
  fullyParallel: true,
  retries: 0,

  // The most one test may take, and the most one check or one click may wait. Without the
  // two shorter limits, a click on a button that never appears waits the whole test timeout.
  timeout: 60_000,
  expect: { timeout: 10_000 },

  // "list" is what a person or an agent reads in the terminal, "json" is for tools, and
  // "html" is the report to open in a browser. open: 'never' matters: by default a failed
  // run starts a report server and waits for Ctrl+C, which hangs a shell nobody is watching.
  reporter: [
    ['list'],
    ['json', { outputFile: `${OUTPUT_DIR}/results.json` }],
    ['html', { open: 'never' }],
  ],

  use: {
    // Keep the default the same as app.url in verification.config.json.
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000',
    actionTimeout: 10_000,
    navigationTimeout: 30_000,

    // What a fixer gets to look at when a test fails.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

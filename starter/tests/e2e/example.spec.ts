import { test, expect } from '@playwright/test';

// The one test a new repo starts with: the app's first page loads, shows something, and
// throws no errors while doing so. It needs the app's dev server to be running.
//
// Replace it with tests of what the app must do. A good test fails when that thing breaks:
// a run's sabotage check plants a small bug behind each test to see whether the test notices.
test('the start page loads without errors', async ({ page }) => {
  // Collect errors that the page's own code throws while it loads.
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  // '/' is the baseURL from playwright.config.ts.
  const response = await page.goto('/');

  expect(response, 'the app answered at its address').not.toBeNull();
  expect(response!.status(), 'the start page did not answer with an error status').toBeLessThan(400);
  await expect(page.locator('body'), 'the page shows something').not.toBeEmpty();
  expect(pageErrors, 'the page threw no errors while loading').toEqual([]);
});

# Starter kit

For a repo that has no end-to-end tests yet. It gives the repo a Playwright setup that a
test-and-fix run can use, and one test to start from.

A repo that already has Playwright tests does not need it.

## What is in it

- `playwright.config.ts`: a Playwright config set up the way a run needs it.
- `tests/e2e/example.spec.ts`: one test. It checks that the app's start page loads without errors.

## What happens to it

The files are copied into the repo under test, and from then on they belong to that repo.
The framework never reads them again. Change them freely.

The setup prompt offers to do the copying when it finds a repo without Playwright. It asks first.

## Doing it by hand

Run these in the top folder of the repo under test.

1. Copy `playwright.config.ts` and the `tests` folder from this folder into the repo.
2. Install Playwright and its browser:

   ```
   npm install --save-dev @playwright/test
   npx playwright install chromium
   ```

3. Add these two lines to the repo's `.gitignore`:

   ```
   test-results/
   playwright-report/
   ```

4. Check that Playwright finds the test:

   ```
   npx playwright test --list
   ```

5. Start the app's dev server, then run the test:

   ```
   npx playwright test
   ```

## Before the first run

- **Set the address.** The default address in `playwright.config.ts` and `app.url` in
  `verification.config.json` must be the same.
- **Set the start command.** `app.startCommand` in `verification.config.json` is the command
  that starts the app's dev server.
- **Make the ports settable.** A run starts several copies of the app, each on ports of its
  own. Every port the start command opens has to be settable by a command-line option or an
  environment variable. Say how in the config's `app.copy`.
- **Commit and push the files.** A run tests committed code from the repo's version branch.
  Files that are only on this computer are not part of it.

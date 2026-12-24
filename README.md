# Verification framework

Runs a nightly test-and-fix run on a product repo with Claude Code. Claude agents review the
Playwright tests and fix what fails. A model from another vendor checks the result before
anything is pushed.

The framework names no product. Everything about the product under test is in one file,
`verification.config.json`.

**Status:** version 1. It runs every night on one product, Central Plant, on one Windows computer.
See [What it does not do yet](#what-it-does-not-do-yet) before you try it on yours.

## What you need

- **The Claude desktop app**, version 1.1.5368 or later, signed in. Its Code tab runs Claude Code on your computer, and its scheduled tasks start the nightly run.
- **Node 18 or later, npm and git.** Git must be signed in to GitHub.
- **A web app in a GitHub repo** that starts a local dev server with one command.
- **Playwright end-to-end tests** in that repo. If it has none, the `starter` folder gives it a first one.
- **Version branches with a number**, such as `builder-12`. A run starts from the newest one and pushes the next one. It never touches `main`.
- **An API key for a model from another vendor**, reached through an address that accepts OpenAI's chat format.
- **A computer that stays awake** at the time the run is scheduled.

## Quick start

1. Clone this repo beside the folder that will hold your product's repos, under the name `verification-framework`.
2. Replace `verification.config.json` with a copy of `verification.config.example.json`, and fill it in. [The settings](#the-settings) says what goes where. The config in this repo is Central Plant's own.
3. Save your API key in `verification-keys.env`, as [The key file](#the-key-file) describes.
4. Open `prompts/setup-prompt.md`. Replace the repos listed at its top with yours, then paste all of it into a new Claude Code session. It clones the repos, installs their packages, adds the permission rules and creates the scheduled tasks. It asks before it changes anything outside the workspace folder.
5. Start a trial run, from a session in the workspace folder:

   ```
   Mode: trial. Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
   ```

A trial works on 3 tests, takes about 25 minutes and pushes nothing. Its last message is a summary that starts with the result.

## The settings

All of them are in `verification.config.json`. Start from `verification.config.example.json`.

| Setting | What to put |
|---|---|
| `product` | A short name for your product. |
| `target` | Your repo: its folder name, its GitHub address, the pattern of its version branches with `<n>` for the number, and the branch that approved results go into. |
| `supportingRepos` | Other repos your app needs beside it. Leave it as `[]` if there are none. |
| `app` | The command that starts your dev server, and the address it answers at. |
| `changeReview` | The outside model that reads each commit: its address (`baseUrl`), its `model` name, and the name of its key in the key file. While the address or the model is empty, nothing is sent and no commit is reviewed. `repairRounds` is how often a rejected change is redone. |
| `modelCheckedSteps` | The outside model that judges pictures, filled in the same way. Leave it empty to have a Claude reviewer judge them. |
| `outsideModel` | Two switches, `testSnapshots` and `reviewBeforePush`. Each turns one use of the outside model on or off. |
| `pictureReview` | Leave `listFile` empty unless your tests save pictures with a list of things to confirm. |
| `browserWorkerLimit` | How many browsers may run at once on your computer, and why. |
| `testReview`, `sabotage` | On which nights the test audit and the sabotage check run. |
| `consolidation` | Whether a run may merge tests that start the same way, and its two limits. |
| `cleanup` | How many of the newest runs keep their clones, and for how many days a run that could still be published keeps them. |
| `dryRun` | `true` means a run does all the work and pushes nothing. Start with `true`. |
| `maxTests` | The most tests one run works on. Start with 10, and set it to 0 for the whole suite. |
| `notes` | Anything else a run should know about your product. |

## What it does not do yet

- **Tests other than Playwright.** Unit tests and API tests are not part of a run.
- **Projects that are not Node projects on GitHub**, or that work through pull requests into `main`. A run writes a pull request draft but opens none.
- **More than one product per copy.** One framework folder holds one config, so one product.
- **More than two tests at once.** The worker count is a setting, but the run is written around two test slots.
- **macOS and Linux.** It is written to work there, but it has only run on Windows.
- **A setup prompt for any product.** The one here lists Central Plant's repos, which is why step 4 has you replace them.

## What is where

```
verification.config.json     the product settings: the one file you edit
verification-keys.env        the outside model's API key. You create it. It is never committed.
verification.config.example.json   a blank config to start from

prompts/                     what Claude reads
  run-prompt.md              the run itself
  publish-prompt.md          publishes a run you approved into the approved branch
  setup-prompt.md            sets up a computer: clones, installs, schedules
  setup-check-prompt.md      checks a setup without running tests

helpers/                     what a run executes
  checker-helper.cjs         asks the outside model about a picture
  review-helper.cjs          asks the outside model about a commit
  repair-commit.cjs          takes back a commit that the review blocked
  source-guard.cjs           checks that tested source is released as a package
  run-lock.js                lets only one run work at a time
  clean-runs.cjs             removes older runs' clones and keeps their reports

starter/                     a Playwright config and one test, for a repo that has none
```

## Where it sits

Clone it beside the workspace folder that holds the product's repos, under the name
`verification-framework`. Runs start in the workspace folder and reach it as
`../verification-framework`.

## What a run leaves

In the workspace folder, one folder per run:

```
runs/
  <run id>/
    report.md  pull-request.md  result.json  outside-review.json
    set/        the run's clones: the large part
```

Each run starts by removing the `set` folder of older runs. Reports are never removed. The clones
of the newest runs stay, and so do those of a run that could still be published. The two limits are
under `cleanup` in `verification.config.json`. To see what would be removed without removing it:

```
node ../verification-framework/helpers/clean-runs.cjs
```

## Starting things

Each of these is a message for a Claude Code session started in the workspace folder.

A run:

```
Mode: on-demand. Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
```

Publishing a run you approve:

```
Read ../verification-framework/prompts/publish-prompt.md, and follow it exactly.
Approve: <run id>
```

For a first setup, open `prompts/setup-prompt.md`, copy all of it, and paste it into a new session.

## The key file

Save a text file named `verification-keys.env` in this folder, with one line per key:

```
REVIEWER_API_KEY=<the key>
```

The name before the `=` is the one that `apiKeyEnvVar` gives in `verification.config.json`.
The file is listed in `.gitignore`.

## Checking the helpers

Each of these needs no test run:

```
node helpers/review-helper.cjs --self-test
node helpers/checker-helper.cjs --self-test
node helpers/repair-commit.cjs --self-test
```

The first two send two small requests to the outside model. The third needs no key and no network.

## License

No license has been chosen yet. Until one is added, the code is here to be read. It gives no permission to use it in your own work or to pass it on.

## Maintainer

Caleb Ebers.

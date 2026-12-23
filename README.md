# Verification framework

Runs a nightly test-and-fix run on a product repo with Claude Code. Claude agents review the
Playwright tests and fix what fails. A model from another vendor checks the result before
anything is pushed.

The framework names no product. Everything about the product under test is in one file,
`verification.config.json`.

## What is where

```
verification.config.json     the product settings: the one file you edit
verification-keys.env        the outside model's API key. You create it. It is never committed.

prompts/                     what Claude reads
  run-prompt.md              the run itself
  publish-prompt.md          publishes a run you approved into the approved branch
  setup-prompt.md            sets up a computer: clones, installs, schedules
  setup-check-prompt.md      checks a setup without running tests

helpers/                     what a run executes
  checker-helper.cjs         asks the outside model about a picture
  review-helper.cjs          asks the outside model about a commit
  repair-commit.cjs          folds a redone commit into the run's branch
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

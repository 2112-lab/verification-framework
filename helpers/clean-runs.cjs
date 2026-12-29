// Cleanup helper: removes the clones of older runs and keeps their reports.
//
// Why: every run makes its own clones of the product's repos, with their packages installed, so
// one run takes a gigabyte or more. Nothing removed them, and they piled up. A run's reports are
// tiny and worth keeping. Its clones are only needed while the run could still be published.
//
// What a run leaves, in the workspace folder:
//   runs/<run id>/report.md, pull-request.md, result.json, outside-review*.json   kept for good
//   runs/<run id>/set/                 the run's clones (the large part)
//   runs/<run id>/slot-1/, slot-2/     test slots, normally removed by the run itself
//
// Which clones are kept:
//   - those of the newest runs (cleanup.keepNewest in verification.config.json, 3 if not set);
//   - those of a run that could still be published: its result file says that nothing was
//     pushed, its final check passed and nothing stopped its push. A dry run's commits exist
//     only in its clones. They are kept for cleanup.keepPublishableDays days (14 if not set).
// Every other run loses its set and slot folders. A run that the publish prompt has published
// has a published.json and needs its clones no longer.
//
// Use, from the workspace folder:
//   node clean-runs.cjs                 list what would happen, remove nothing
//   node clean-runs.cjs --delete        remove
//   node clean-runs.cjs --delete --during-run     the same, called by a run that holds the run lock
//   node clean-runs.cjs --self-test
// Options: --workspace <folder>, --keep-newest <n>, --keep-publishable-days <n>.
//
// It only ever removes folders named set, slot-1 or slot-2 inside runs/<run id>/. It never
// touches a report, a run folder of the old layout (<product>-testfix-<run id> in the workspace
// folder itself: those are listed, not removed), or anything outside the workspace folder.
// While the run lock is held it removes nothing, unless --during-run says the caller holds it.
//
// Exit code: 0 done or listed, 1 something could not be removed, 3 wrong arguments.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

class UsageError extends Error {}
const RUN_ID = /^\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-z]+$/;
const CLONE_FOLDERS = ['set', 'slot-1', 'slot-2'];
const LOCK_NAME = 'verification-run.lock';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// The two limits, from the framework's config. This file is in the framework's helpers folder.
function limitsFromConfig() {
  for (const dir of [path.join(__dirname, '..'), __dirname]) {
    const c = readJson(path.join(dir, 'verification.config.json'));
    if (c) return c.cleanup || {};
  }
  return {};
}

const daysOld = (runId, now) => Math.floor((now - new Date(Number(runId.slice(0, 4)), Number(runId.slice(5, 7)) - 1, Number(runId.slice(8, 10)))) / 86400000);

/**
 * Decide, for every run in <workspace>/runs, whether its clones stay.
 * @returns {{runs: Array<{id, clones: string[], keep: boolean, why: string}>, oldLayout: string[]}}
 */
function plan({ workspace, keepNewest, keepPublishableDays, now = new Date() }) {
  const runsDir = path.join(workspace, 'runs');
  const ids = fs.existsSync(runsDir)
    ? fs.readdirSync(runsDir).filter((n) => RUN_ID.test(n) && fs.statSync(path.join(runsDir, n)).isDirectory()).sort().reverse()
    : [];
  const runs = ids.map((id, index) => {
    const dir = path.join(runsDir, id);
    const clones = CLONE_FOLDERS.filter((n) => fs.existsSync(path.join(dir, n)));
    const result = readJson(path.join(dir, 'result.json'));
    const age = daysOld(id, now);
    let keep = false;
    let why;
    if (!clones.length) why = 'reports only, nothing to remove';
    else if (index < keepNewest) [keep, why] = [true, `one of the newest ${keepNewest} runs`];
    else if (fs.existsSync(path.join(dir, 'published.json'))) why = 'it was published';
    else if (!result) why = 'it has no result file, so it cannot be published';
    else if (result.mode === 'trial') why = 'it was a trial, which has nothing to publish';
    else if (result.pushed === true) why = 'the run pushed its result itself';
    else if (!(result.finalCheck && result.finalCheck.passed === true)) why = 'its final check did not pass';
    else if (!Array.isArray(result.stoppedBy) || result.stoppedBy.length) why = 'something stopped its push, so it cannot be published';
    else if (age > keepPublishableDays) why = `it could have been published, but is ${age} days old (the limit is ${keepPublishableDays})`;
    else [keep, why] = [true, `it could still be published (${age} of ${keepPublishableDays} days)`];
    return { id, dir, clones, keep, why };
  });
  const oldLayout = fs.existsSync(workspace)
    ? fs.readdirSync(workspace).filter((n) => /-testfix-\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-z]+$/.test(n) || /^slot-[12]-\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-z]+$/.test(n)).sort()
    : [];
  return { runs, oldLayout };
}

function clean({ workspace, doDelete, duringRun, keepNewest, keepPublishableDays, now }) {
  const { runs, oldLayout } = plan({ workspace, keepNewest, keepPublishableDays, now });
  const locked = fs.existsSync(path.join(workspace, LOCK_NAME)) && !duringRun;
  const lines = [];
  let removed = 0;
  let failed = 0;
  for (const r of runs) {
    if (!r.clones.length) {
      lines.push(`${r.id}  ${r.why}`);
    } else if (r.keep) {
      lines.push(`${r.id}  KEPT its clones: ${r.why}`);
    } else if (!doDelete || locked) {
      lines.push(`${r.id}  WOULD REMOVE its clones: ${r.why}`);
    } else {
      const problems = [];
      for (const name of r.clones) {
        const target = path.join(r.dir, name);
        // Only ever a folder with one of the three names, directly inside this run's folder.
        if (path.dirname(path.resolve(target)) !== path.resolve(r.dir) || !CLONE_FOLDERS.includes(path.basename(target))) continue;
        try {
          fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
        } catch (e) {
          problems.push(`${name}: ${String(e.message).split(/\r?\n/)[0]}`);
        }
      }
      if (problems.length) {
        failed += 1;
        lines.push(`${r.id}  COULD NOT REMOVE all of its clones (${problems.join('; ')})`);
      } else {
        removed += 1;
        lines.push(`${r.id}  REMOVED its clones: ${r.why}`);
      }
    }
  }
  for (const n of oldLayout) lines.push(`${n}  old layout, not touched: remove it by hand when you no longer need it`);
  const kept = runs.filter((r) => r.keep).length;
  const wouldRemove = runs.filter((r) => r.clones.length && !r.keep).length;
  let last;
  if (doDelete && locked) last = `CLEANUP REMOVED NOTHING: a run holds the run lock. ${wouldRemove} run(s) would lose their clones.`;
  else if (doDelete) last = `CLEANUP DONE: removed the clones of ${removed} run(s), kept those of ${kept}.${failed ? ` ${failed} could not be removed.` : ''} Reports are never removed.`;
  else last = `CLEANUP LISTED ONLY: ${wouldRemove} run(s) would lose their clones, ${kept} would keep them. Add --delete to remove.`;
  lines.push(last);
  return { lines, failed };
}

// ---- self-test: node clean-runs.cjs --self-test -----------------------------------------------
// Builds a throw-away workspace in the temp folder. Needs no network and touches nothing else.
function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-runs-self-test-'));
  let wrong = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) wrong += 1;
    console.log(`${ok ? 'OK   ' : 'WRONG'} ${name}${ok || !detail ? '' : ' -> ' + detail}`);
  };
  const now = new Date(2026, 11, 30);
  const make = (id, { result, published, clones = true, slot = false } = {}) => {
    const dir = path.join(root, 'runs', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.md'), 'report');
    if (clones) { fs.mkdirSync(path.join(dir, 'set', 'app'), { recursive: true }); fs.writeFileSync(path.join(dir, 'set', 'app', 'file.txt'), 'x'); }
    if (slot) fs.mkdirSync(path.join(dir, 'slot-1', 'app'), { recursive: true });
    if (result) fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
    if (published) fs.writeFileSync(path.join(dir, 'published.json'), '{}');
  };
  const good = { mode: 'nightly', pushed: false, finalCheck: { passed: true }, stoppedBy: [] };
  try {
    make('2026-12-29-0101-aaaaaaa', { result: { ...good, finalCheck: { passed: false } } });      // newest: kept whatever it says
    make('2026-12-28-0101-aaaaaaa', { result: good });                                             // second newest: kept
    make('2026-12-27-0101-aaaaaaa', { result: good });                                             // could be published: kept
    make('2026-12-26-0101-aaaaaaa', { result: good, published: true });                            // published: removed
    make('2026-12-25-0101-aaaaaaa', { result: { ...good, stoppedBy: ['a test failed'] }, slot: true }); // stopped: removed, slot too
    make('2026-12-24-1500-aaaaaaa', { result: { ...good, mode: 'trial' } });                        // trial: removed
    make('2026-12-23-0101-aaaaaaa', {});                                                           // no result file: removed
    make('2026-12-10-0101-aaaaaaa', { result: good });                                             // publishable but too old: removed
    make('2026-12-09-0101-aaaaaaa', { result: good, clones: false });                              // reports only
    fs.mkdirSync(path.join(root, 'product-testfix-2026-12-01-0101-aaaaaaa'));                      // old layout: listed, not touched
    fs.writeFileSync(path.join(root, 'runs', 'publish-2026-12-26-0900.md'), 'record');             // not a run folder
    const opts = { workspace: root, keepNewest: 2, keepPublishableDays: 14, now };
    const has = (id, name) => fs.existsSync(path.join(root, 'runs', id, name));

    let r = clean({ ...opts, doDelete: false });
    check('listing removes nothing', has('2026-12-23-0101-aaaaaaa', 'set') && /LISTED ONLY: 5 run\(s\) would lose their clones, 3 would keep/.test(r.lines.at(-1)), r.lines.at(-1));

    fs.writeFileSync(path.join(root, LOCK_NAME), 'lock');
    r = clean({ ...opts, doDelete: true });
    check('with the run lock held and no --during-run, nothing is removed', has('2026-12-23-0101-aaaaaaa', 'set') && /REMOVED NOTHING/.test(r.lines.at(-1)), r.lines.at(-1));

    r = clean({ ...opts, doDelete: true, duringRun: true });
    const line = (id) => r.lines.find((l) => l.startsWith(id)) || '';
    check('the newest runs keep their clones, whatever their result', has('2026-12-29-0101-aaaaaaa', 'set') && has('2026-12-28-0101-aaaaaaa', 'set'));
    check('a run that could still be published keeps its clones', has('2026-12-27-0101-aaaaaaa', 'set') && /could still be published/.test(line('2026-12-27')));
    check('a published run loses its clones', !has('2026-12-26-0101-aaaaaaa', 'set') && /it was published/.test(line('2026-12-26')));
    check('a run whose push was stopped loses its clones and a leftover slot', !has('2026-12-25-0101-aaaaaaa', 'set') && !has('2026-12-25-0101-aaaaaaa', 'slot-1'));
    check('a trial loses its clones', !has('2026-12-24-1500-aaaaaaa', 'set'));
    check('a run without a result file loses its clones', !has('2026-12-23-0101-aaaaaaa', 'set'));
    check('a publishable run past the day limit loses its clones', !has('2026-12-10-0101-aaaaaaa', 'set') && /20 days old/.test(line('2026-12-10')), line('2026-12-10'));
    check('every report is still there', ['2026-12-26-0101-aaaaaaa', '2026-12-25-0101-aaaaaaa', '2026-12-24-1500-aaaaaaa', '2026-12-23-0101-aaaaaaa', '2026-12-10-0101-aaaaaaa'].every((id) => has(id, 'report.md')));
    check('result files are still there', has('2026-12-25-0101-aaaaaaa', 'result.json'));
    check('a run with reports only is left alone', /reports only/.test(line('2026-12-09')));
    check('an old-layout folder is listed and not touched', fs.existsSync(path.join(root, 'product-testfix-2026-12-01-0101-aaaaaaa')) && r.lines.some((l) => /old layout, not touched/.test(l)));
    check('a file in runs that is not a run folder is left alone', fs.existsSync(path.join(root, 'runs', 'publish-2026-12-26-0900.md')));
    check('it reports what it did', /DONE: removed the clones of 5 run\(s\), kept those of 3/.test(r.lines.at(-1)), r.lines.at(-1));
    r = clean({ ...opts, doDelete: true, duringRun: true });
    check('a second pass has nothing left to remove', /removed the clones of 0 run\(s\)/.test(r.lines.at(-1)), r.lines.at(-1));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(wrong ? `SELF-TEST FAILED: ${wrong} check(s) wrong` : 'SELF-TEST PASSED');
  return wrong ? 1 : 0;
}

function parseArgs(argv) {
  const a = { workspace: process.cwd(), doDelete: false, duringRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${k} needs a value`);
      i += 1;
      return argv[i];
    };
    const count = () => {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 0) throw new UsageError(`${k} needs a whole number, 0 or more`);
      return n;
    };
    if (k === '--workspace') a.workspace = value();
    else if (k === '--delete') a.doDelete = true;
    else if (k === '--during-run') a.duringRun = true;
    else if (k === '--keep-newest') a.keepNewest = count();
    else if (k === '--keep-publishable-days') a.keepPublishableDays = count();
    else if (k === '--self-test') a.selfTest = true;
    else throw new UsageError(`unknown option ${k}`);
  }
  return a;
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.selfTest) {
      process.exitCode = selfTest();
    } else {
      const fromConfig = limitsFromConfig();
      const pick = (given, configured, fallback) => (given !== undefined ? given : Number.isInteger(configured) && configured >= 0 ? configured : fallback);
      const r = clean({
        workspace: path.resolve(args.workspace),
        doDelete: args.doDelete,
        duringRun: args.duringRun,
        keepNewest: pick(args.keepNewest, fromConfig.keepNewest, 3),
        keepPublishableDays: pick(args.keepPublishableDays, fromConfig.keepPublishableDays, 14),
      });
      for (const l of r.lines) console.log(l);
      process.exitCode = r.failed ? 1 : 0;
    }
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.log(`NOTHING CHANGED: ${e.message}`);
    console.log('Usage: node clean-runs.cjs [--delete] [--during-run] [--workspace <folder>] [--keep-newest <n>] [--keep-publishable-days <n>]');
    console.log('       node clean-runs.cjs --self-test');
    process.exitCode = 3;
  }
}

module.exports = { plan, clean };

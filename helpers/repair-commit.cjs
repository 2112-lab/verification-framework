// Repair helper: folds a correction into the commit it corrects.
//
// Why: when the outside review blocks a commit and a fresh auditor confirms the finding, the run
// redoes that commit's work. The correction is first committed on top of the run branch. If it
// stayed there, the branch would still hold the blocked commit, and any later review of the
// branch would block it again. So the correction is folded into the commit it corrects: the
// branch then holds one commit that does the work properly, and the reviewer reads that one.
//
// What it does: in <repo>, on the branch that is checked out, the newest commit is the
// correction and --commit names the blocked commit below it. The script rebuilds the branch from
// the blocked commit's parent: the blocked commit and the correction become one commit, and every
// commit that came after the blocked one is put back on top, unchanged. Those commits get new
// ids. It then checks that the files are exactly what they were before the fold, so folding can
// never change what was tested.
//
// It only ever moves the branch that is checked out, never pushes, and keeps the old history
// under refs/repair-backup/, so nothing is lost.
//
// Taking a commit back (--drop): a run has each commit reviewed right after it makes it. When
// the review blocks the commit and an auditor confirms the finding, the commit is taken back
// before anything else is committed, and the work is redone. --drop removes the commit only if
// it is the newest one on the branch that is checked out, and keeps it under
// refs/repair-backup/. It prints a line that starts with COMMIT DROPPED. This is the mode the
// run prompt uses. The fold described above is for a blocked commit that already has other
// commits on top of it.
//
// Use:
//   node repair-commit.cjs --drop --repo <repo folder> --commit <the blocked commit>
//   node repair-commit.cjs --repo <repo folder> --commit <the blocked commit> [--message-file <file>]
//   node repair-commit.cjs --self-test
//
// --message-file: the new message for the folded commit. Without it the blocked commit's own
// message is kept. Give one when the correction changes what the commit does, so that the
// message still says what the commit does.
//
// What it prints: one line per commit that got a new id, "<old id> -> <new id> <subject>", then
// a last line that starts with one of:
//   REPAIR FOLDED      the branch now holds the folded commit. The line gives the range to review.
//   REPAIR DROPPED     the two commits cancel each other out, so the blocked commit is gone.
//   REPAIR NOT FOLDED  the fold did not work (a later commit changes the same lines). The branch
//                      is back where it was BEFORE the correction was committed: the correction
//                      is dropped, and the blocked commit is still there.
//
// Exit code: 0 folded or dropped, 1 not folded, 3 wrong arguments or a repo that is not in the
// state described above (nothing is changed then).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

class UsageError extends Error {}

// Runs git in the repo and returns what it printed. Throws when git fails.
function git(repo, args, opts = {}) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}
const tryGit = (repo, args) => {
  try {
    return { ok: true, out: git(repo, args) };
  } catch (e) {
    return { ok: false, out: String(e.stdout || '') + String(e.stderr || e.message) };
  }
};
const firstLine = (s) => String(s).trim().split(/\r?\n/)[0];

/**
 * Fold the newest commit of the checked-out branch into an earlier commit.
 * @returns {{state: 'folded'|'dropped'|'not folded', lines: string[], why?: string}}
 */
function foldRepair({ repo, commit, messageFile }) {
  // ---- look, and change nothing, until the repo is known to be in the expected state ----
  let branch, blocked, correction, parent;
  try {
    branch = git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']).trim();
  } catch {
    throw new UsageError(`${repo} has no branch checked out (or is not a git repo): check out the run branch first`);
  }
  if (git(repo, ['status', '--porcelain', '--untracked-files=no']).trim()) throw new UsageError(`${repo} has changes that are not committed: commit the correction first`);
  try {
    blocked = git(repo, ['rev-parse', '--verify', commit + '^{commit}']).trim();
  } catch {
    throw new UsageError(`git does not know the commit ${commit} in ${repo}`);
  }
  correction = git(repo, ['rev-parse', 'HEAD']).trim();
  if (blocked === correction) throw new UsageError('--commit names the newest commit, but the newest commit must be the correction and --commit the blocked commit below it');
  if (!tryGit(repo, ['merge-base', '--is-ancestor', blocked, correction]).ok) throw new UsageError(`the commit ${commit} is not on the branch ${branch}`);
  try {
    parent = git(repo, ['rev-parse', '--verify', blocked + '^']).trim();
  } catch {
    throw new UsageError('the blocked commit is the first commit of the repo, which this script does not fold');
  }
  if (git(repo, ['rev-list', '--merges', `${parent}..${correction}`]).trim()) throw new UsageError('there is a merge commit between the blocked commit and the correction, which this script does not rebuild');
  let message = null;
  if (messageFile) {
    try {
      message = fs.readFileSync(messageFile, 'utf8').trim();
    } catch {
      throw new UsageError(`the message file ${messageFile} could not be read`);
    }
    if (!message) throw new UsageError(`the message file ${messageFile} is empty`);
  }
  const beforeCorrection = git(repo, ['rev-parse', correction + '^']).trim();
  // The commits after the blocked one and below the correction, oldest first.
  const between = git(repo, ['rev-list', '--reverse', `${blocked}..${beforeCorrection}`]).split(/\r?\n/).filter(Boolean);
  const subject = (sha) => firstLine(git(repo, ['log', '-1', '--format=%s', sha]));

  // ---- from here on the repo is changed; the old history stays under a backup ref ----
  const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
  const backup = `refs/repair-backup/${branch.replace(/[^A-Za-z0-9._/-]/g, '-')}-${stamp}`;
  git(repo, ['update-ref', backup, correction]);

  const giveUp = (why) => {
    // Stop whatever is half done, go back to the branch, and put it where it was before the
    // correction was committed. The correction itself stays reachable through the backup ref.
    tryGit(repo, ['cherry-pick', '--abort']);
    tryGit(repo, ['reset', '--hard', '-q']);
    git(repo, ['checkout', '-q', '-f', branch]);
    git(repo, ['reset', '--hard', '-q', beforeCorrection]);
    return { state: 'not folded', lines: [], why: `${why}. The branch ${branch} is back at ${beforeCorrection.slice(0, 7)}, where it was before the correction was committed. The correction is kept at ${backup}.` };
  };

  git(repo, ['checkout', '-q', '--detach', parent]);
  // Bring in the blocked commit's changes and the correction's changes, without committing.
  for (const sha of [blocked, correction]) {
    const r = tryGit(repo, ['cherry-pick', '--no-commit', sha]);
    if (!r.ok) return giveUp(`the correction does not fit right after the blocked commit, because a later commit changes the same lines (${firstLine(r.out)})`);
  }
  const lines = [];
  let folded = null;
  const empty = tryGit(repo, ['diff', '--cached', '--quiet']).ok;
  if (!empty) {
    // One commit, with the blocked commit's author and date, and its message unless a new one is given.
    if (message) {
      const tmp = path.join(os.tmpdir(), `repair-message-${process.pid}.txt`);
      fs.writeFileSync(tmp, message + '\n', 'utf8');
      try {
        const author = git(repo, ['log', '-1', '--format=%an <%ae>', blocked]).trim();
        const date = git(repo, ['log', '-1', '--format=%aI', blocked]).trim();
        git(repo, ['commit', '-q', '--no-verify', '-F', tmp, '--author', author, '--date', date]);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    } else {
      git(repo, ['commit', '-q', '--no-verify', '-C', blocked]);
    }
    folded = git(repo, ['rev-parse', 'HEAD']).trim();
    lines.push(`${blocked.slice(0, 7)} -> ${folded.slice(0, 7)} ${subject(folded)} (the blocked commit, with the correction folded in)`);
  } else {
    tryGit(repo, ['reset', '--hard', '-q']);
    lines.push(`${blocked.slice(0, 7)} -> (gone) ${subject(blocked)} (the correction undoes it completely)`);
  }
  // Put the later commits back on top, one by one, each with its own message, author and date.
  for (const sha of between) {
    const r = tryGit(repo, ['cherry-pick', '--allow-empty', '--keep-redundant-commits', sha]);
    if (!r.ok) return giveUp(`the later commit ${sha.slice(0, 7)} does not fit on top of the folded commit (${firstLine(r.out)})`);
    lines.push(`${sha.slice(0, 7)} -> ${git(repo, ['rev-parse', '--short=7', 'HEAD']).trim()} ${subject(sha)}`);
  }
  // The fold must not change a single file: what was tested is what the branch holds.
  if (!tryGit(repo, ['diff', '--quiet', correction, 'HEAD']).ok) return giveUp('after the fold the files were not the same as before it');
  const tip = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['checkout', '-q', '-B', branch, tip]);
  return { state: folded ? 'folded' : 'dropped', lines, parent, folded, tip, branch, backup, between: between.length };
}

/**
 * Take back the newest commit of the branch that is checked out. Refuses, and changes nothing,
 * when the named commit is not the newest one. Returns the exit code.
 */
function dropNewest({ repo, commit }) {
  let branch;
  try {
    branch = git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']).trim();
  } catch {
    throw new UsageError(`${repo} has no branch checked out (or is not a git repo): check out the run branch first`);
  }
  if (git(repo, ['status', '--porcelain', '--untracked-files=no']).trim()) throw new UsageError(`${repo} has changes that are not committed`);
  let sha;
  try {
    sha = git(repo, ['rev-parse', '--verify', commit + '^{commit}']).trim();
  } catch {
    throw new UsageError(`git does not know the commit ${commit} in ${repo}`);
  }
  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  if (sha !== head) throw new UsageError(`the commit ${commit} is not the newest commit of ${branch}: something was committed after it, so it cannot be taken back this way`);
  const parents = git(repo, ['rev-list', '--parents', '-n', '1', head]).trim().split(' ').slice(1);
  if (parents.length !== 1) throw new UsageError(parents.length ? 'that commit is a merge commit' : 'that commit is the first commit of the repo');
  const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
  const backup = `refs/repair-backup/${branch.replace(/[^A-Za-z0-9._/-]/g, '-')}-${stamp}-${head.slice(0, 7)}`;
  git(repo, ['update-ref', backup, head]);
  git(repo, ['reset', '--hard', '-q', parents[0]]);
  console.log(`COMMIT DROPPED: ${branch} is back at ${parents[0].slice(0, 7)}. The commit ${head.slice(0, 7)} was taken back and is kept at ${backup}.`);
  return 0;
}

function report(r) {
  for (const l of r.lines) console.log(l);
  if (r.state === 'not folded') {
    console.log(`REPAIR NOT FOLDED: ${r.why}`);
    return 1;
  }
  const range = `${r.parent.slice(0, 12)}..HEAD`;
  if (r.state === 'folded') console.log(`REPAIR FOLDED: ${r.branch} now holds ${r.folded.slice(0, 7)} in place of the blocked commit. ${r.between + 1} commit(s) have a new id and need a review: range ${range}. The old history is kept at ${r.backup}.`);
  else console.log(`REPAIR DROPPED: the correction undoes the blocked commit completely, so ${r.branch} no longer holds it. ${r.between} commit(s) have a new id and need a review: range ${range}. The old history is kept at ${r.backup}.`);
  return 0;
}

// ---- self-test: node repair-commit.cjs --self-test --------------------------------------------
// Builds small throw-away repos in the temp folder and folds corrections in them. It needs no
// network and no key, and touches nothing outside its own temp folder.
function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-self-test-'));
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) failed += 1;
    console.log(`${ok ? 'OK   ' : 'WRONG'} ${name}${ok || !detail ? '' : ' -> ' + detail}`);
  };
  const make = (name) => {
    const repo = path.join(root, name);
    fs.mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'run']);
    git(repo, ['config', 'user.name', 'Self Test']);
    git(repo, ['config', 'user.email', 'self-test@example.invalid']);
    git(repo, ['config', 'commit.gpgsign', 'false']);
    // Keep line ends as written, so the checks below compare the same text on every system.
    git(repo, ['config', 'core.autocrlf', 'false']);
    return repo;
  };
  const write = (repo, file, text) => fs.writeFileSync(path.join(repo, file), text, 'utf8');
  const commitAll = (repo, msg) => {
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '--allow-empty', '-m', msg]);
    return git(repo, ['rev-parse', 'HEAD']).trim();
  };
  const subjects = (repo) => git(repo, ['log', '--reverse', '--format=%s']).trim().split(/\r?\n/);
  const read = (repo, file) => fs.readFileSync(path.join(repo, file), 'utf8');
  try {
    // 1. A blocked commit in the middle, a correction on top: folded, later commit kept, files unchanged.
    {
      const repo = make('middle');
      write(repo, 'test.js', 'check a\ncheck b\ncheck c\n');
      write(repo, 'app.js', 'app v1\n');
      commitAll(repo, 'start');
      write(repo, 'test.js', 'check a\ncheck c\n');
      const blocked = commitAll(repo, 'Update the test');
      write(repo, 'app.js', 'app v2\n');
      commitAll(repo, 'Fix the app');
      write(repo, 'test.js', 'check a\ncheck b, stricter\ncheck c\n');
      const correction = commitAll(repo, 'correction');
      const r = foldRepair({ repo, commit: blocked });
      check('middle: it reports a fold', r.state === 'folded', JSON.stringify(r));
      check('middle: the branch has 3 commits, with their messages', subjects(repo).join('|') === 'start|Update the test|Fix the app', subjects(repo).join('|'));
      check('middle: the files are what they were after the correction', read(repo, 'test.js') === 'check a\ncheck b, stricter\ncheck c\n' && read(repo, 'app.js') === 'app v2\n');
      check('middle: the folded commit holds the corrected test', git(repo, ['show', 'HEAD~1:test.js']) === 'check a\ncheck b, stricter\ncheck c\n');
      check('middle: the blocked commit is no longer on the branch', !tryGit(repo, ['merge-base', '--is-ancestor', blocked, 'HEAD']).ok);
      check('middle: the run branch is checked out again', git(repo, ['symbolic-ref', '--short', 'HEAD']).trim() === 'run');
      check('middle: the old history is kept', git(repo, ['for-each-ref', '--format=%(objectname)', 'refs/repair-backup/']).trim() === correction);
      check('middle: it gives the range to review', report(r) === 0);
    }
    // 2. A new message for the folded commit.
    {
      const repo = make('message');
      write(repo, 'app.js', 'v1\n');
      commitAll(repo, 'start');
      write(repo, 'app.js', 'special case for the test\n');
      const blocked = commitAll(repo, 'Fix the total: wrong sum');
      write(repo, 'app.js', 'real fix\n');
      commitAll(repo, 'correction');
      const msg = path.join(root, 'msg.txt');
      fs.writeFileSync(msg, 'Fix the total: the sum skipped the last item\n\nIt now adds every item.\n');
      const r = foldRepair({ repo, commit: blocked, messageFile: msg });
      check('message: folded', r.state === 'folded', JSON.stringify(r));
      check('message: the folded commit has the new message', git(repo, ['log', '-1', '--format=%B']).trim() === 'Fix the total: the sum skipped the last item\n\nIt now adds every item.', git(repo, ['log', '-1', '--format=%B']));
      check('message: two commits on the branch', subjects(repo).length === 2);
    }
    // 3. A later commit changes the same lines: not folded, and the branch is back before the correction.
    {
      const repo = make('conflict');
      write(repo, 'test.js', 'line one\n');
      commitAll(repo, 'start');
      write(repo, 'test.js', 'line one, loosened\n');
      const blocked = commitAll(repo, 'Update the test');
      write(repo, 'test.js', 'line one, loosened and renamed\n');
      const later = commitAll(repo, 'Rename in the test');
      write(repo, 'test.js', 'line one, strict and renamed\n');
      commitAll(repo, 'correction');
      const r = foldRepair({ repo, commit: blocked });
      check('conflict: it reports that it did not fold', r.state === 'not folded', JSON.stringify(r));
      check('conflict: the branch is back before the correction', git(repo, ['rev-parse', 'HEAD']).trim() === later);
      check('conflict: the run branch is checked out, with nothing half done', git(repo, ['symbolic-ref', '--short', 'HEAD']).trim() === 'run' && !git(repo, ['status', '--porcelain']).trim());
      check('conflict: the blocked commit is still there', tryGit(repo, ['merge-base', '--is-ancestor', blocked, 'HEAD']).ok);
      check('conflict: exit code 1', report(r) === 1);
    }
    // 4. The correction undoes the blocked commit completely: the commit is gone.
    {
      const repo = make('undo');
      write(repo, 'test.js', 'a test\n');
      commitAll(repo, 'start');
      fs.rmSync(path.join(repo, 'test.js'));
      const blocked = commitAll(repo, 'Remove the test');
      write(repo, 'other.js', 'other\n');
      commitAll(repo, 'Another change');
      write(repo, 'test.js', 'a test\n');
      commitAll(repo, 'correction');
      const r = foldRepair({ repo, commit: blocked });
      check('undo: it reports that the commit is gone', r.state === 'dropped', JSON.stringify(r));
      check('undo: the branch holds start and the other change', subjects(repo).join('|') === 'start|Another change', subjects(repo).join('|'));
      check('undo: the test file is back', read(repo, 'test.js') === 'a test\n');
    }
    // 5. Things it must refuse without changing anything.
    {
      const repo = make('refuse');
      write(repo, 'a.js', '1\n');
      commitAll(repo, 'start');
      write(repo, 'a.js', '2\n');
      const blocked = commitAll(repo, 'blocked');
      write(repo, 'a.js', '3\n');
      const tip = commitAll(repo, 'correction');
      const refuses = (name, fn) => {
        let refused = false;
        try {
          fn();
        } catch (e) {
          refused = e instanceof UsageError;
        }
        check(`refuse: ${name}`, refused && git(repo, ['rev-parse', 'HEAD']).trim() === tip);
      };
      refuses('a commit git does not know', () => foldRepair({ repo, commit: 'deadbeef' }));
      refuses('the newest commit named as the blocked one', () => foldRepair({ repo, commit: tip }));
      write(repo, 'a.js', 'not committed\n');
      refuses('changes that are not committed', () => foldRepair({ repo, commit: blocked }));
      git(repo, ['checkout', '-q', '--', 'a.js']);
      refuses('an empty message file', () => {
        const f = path.join(root, 'empty.txt');
        fs.writeFileSync(f, '  \n');
        foldRepair({ repo, commit: blocked, messageFile: f });
      });
    }
    // 6. Taking back the newest commit.
    {
      const repo = make('drop');
      write(repo, 'a.js', '1\n');
      commitAll(repo, 'start');
      write(repo, 'a.js', '2\n');
      const first = commitAll(repo, 'first change');
      write(repo, 'a.js', '3\n');
      const tip = commitAll(repo, 'blocked change');
      let refused = false;
      try {
        dropNewest({ repo, commit: first });
      } catch (e) {
        refused = e instanceof UsageError;
      }
      check('drop: it refuses a commit that is not the newest, and changes nothing', refused && git(repo, ['rev-parse', 'HEAD']).trim() === tip);
      const code = dropNewest({ repo, commit: tip });
      check('drop: it takes back the newest commit', code === 0 && git(repo, ['rev-parse', 'HEAD']).trim() === first && read(repo, 'a.js') === '2\n');
      check('drop: the commit that was taken back is kept as a backup', git(repo, ['for-each-ref', '--format=%(objectname)', 'refs/repair-backup/']).trim() === tip);
      check('drop: the branch is still checked out, with nothing half done', git(repo, ['symbolic-ref', '--short', 'HEAD']).trim() === 'run' && !git(repo, ['status', '--porcelain']).trim());
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(failed ? `SELF-TEST FAILED: ${failed} check(s) wrong` : 'SELF-TEST PASSED');
  return failed ? 1 : 0;
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${k} needs a value`);
      i += 1;
      return argv[i];
    };
    if (k === '--repo') a.repo = value();
    else if (k === '--commit') a.commit = value();
    else if (k === '--message-file') a.messageFile = value();
    else if (k === '--drop') a.drop = true;
    else if (k === '--self-test') a.selfTest = true;
    else throw new UsageError(`unknown option ${k}`);
  }
  if (!a.selfTest && (!a.repo || !a.commit)) throw new UsageError('give --repo <repo folder> and --commit <the blocked commit>');
  return a;
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2));
    process.exitCode = args.selfTest ? selfTest() : args.drop ? dropNewest(args) : report(foldRepair(args));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.log(`NOTHING CHANGED: ${e.message}`);
    console.log('Usage: node repair-commit.cjs --drop --repo <repo folder> --commit <the blocked commit>');
    console.log('       node repair-commit.cjs --repo <repo folder> --commit <the blocked commit> [--message-file <file>]');
    console.log('       node repair-commit.cjs --self-test');
    process.exitCode = 3;
  }
}

module.exports = { foldRepair };

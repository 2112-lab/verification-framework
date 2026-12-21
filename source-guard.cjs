// Source guard: tells whether the source a run tested with is the source that was released.
//
// Why: the app under test loads some supporting repos as source, from the folder beside it. A
// published copy of the app installs the released package of each instead. If the tested source
// has changes that are not in the release, the run verified something that would not ship.
//
// What it does, for one supporting repo:
//   1. reads which version of the package the target repo installs, from the target repo's
//      package-lock.json at a given commit;
//   2. finds the commit of that release in the supporting repo: the release tag if a tag pattern
//      is given and the tag exists, or else the commit that set that version in package.json;
//   3. compares the source folder at that commit with the source folder at the tested commit.
//
// Use:
//   node source-guard.cjs --target <target repo folder> --at <commit in the target repo>
//        --repo <supporting repo folder> --tested <commit in the supporting repo>
//        --package <package name> [--source <folder, default src>] [--release-tag <v<version>>]
//        [--json]
//   node source-guard.cjs --self-test
//
// It prints one line:
//   LEVEL: ...    the tested source is the released source                       exit code 0
//   AHEAD: ...    the tested source differs from the release, and by how much    exit code 1
//   UNKNOWN: ...  it could not tell, and why                                     exit code 2
//   USAGE: ...    wrong arguments                                                exit code 3
// With --json it prints one JSON object with the same facts instead.
// It only reads the two repos. It changes nothing and sends nothing anywhere.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

class UsageError extends Error {}
class Unknown extends Error {}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
function tryGit(repo, args) {
  try {
    return git(repo, args);
  } catch {
    return null;
  }
}
const short = (sha) => String(sha).slice(0, 7);

// The version of the package that the target repo installs at the given commit.
function installedVersion(target, at, pkg) {
  const lockText = tryGit(target, ['show', `${at}:package-lock.json`]);
  if (lockText === null) throw new Unknown(`the target repo has no package-lock.json at ${short(at)}, so the installed version of ${pkg} is not known`);
  let lock;
  try {
    lock = JSON.parse(lockText);
  } catch (e) {
    throw new Unknown(`the target repo's package-lock.json at ${short(at)} is not valid JSON: ${e.message}`);
  }
  const entry = (lock.packages && lock.packages[`node_modules/${pkg}`]) || (lock.dependencies && lock.dependencies[pkg]);
  if (!entry || !entry.version) throw new Unknown(`the target repo's package-lock.json at ${short(at)} does not install ${pkg}`);
  return String(entry.version);
}

// The commit of the release with that version in the supporting repo.
function releaseCommit(repo, version, tagPattern) {
  if (tagPattern) {
    const tag = tagPattern.replace('<version>', version);
    const sha = tryGit(repo, ['rev-parse', '--verify', '--quiet', `${tag}^{commit}`]);
    if (sha && sha.trim()) return { sha: sha.trim(), how: `tag ${tag}` };
  }
  // No tag: the commit whose package.json has this version while its parent's does not.
  const candidates = (tryGit(repo, ['log', '--all', '--format=%H', `-S"version": "${version}"`, '--', 'package.json']) || '').split(/\r?\n/).filter(Boolean);
  const versionAt = (sha) => {
    const text = tryGit(repo, ['show', `${sha}:package.json`]);
    if (text === null) return null;
    try {
      return String(JSON.parse(text).version);
    } catch {
      return null;
    }
  };
  for (const sha of candidates) {
    if (versionAt(sha) !== version) continue;
    if (versionAt(`${sha}^`) === version) continue;
    return { sha, how: 'the commit that set this version in package.json' };
  }
  throw new Unknown(`no release of version ${version} was found in ${path.basename(path.resolve(repo))}: ${tagPattern ? `no tag ${tagPattern.replace('<version>', version)} and ` : ''}no commit that set that version in package.json. The repo may need a git fetch with tags`);
}

function guard({ target, at, repo, tested, pkg, source = 'src', tagPattern = '' }) {
  for (const [name, dir] of [['--target', target], ['--repo', repo]]) {
    if (!fs.existsSync(dir)) throw new UsageError(`${name}: there is no folder at ${dir}`);
  }
  const atSha = tryGit(target, ['rev-parse', '--verify', '--quiet', `${at}^{commit}`]);
  if (!atSha) throw new UsageError(`--at: the target repo does not know the commit ${at}`);
  const testedSha = tryGit(repo, ['rev-parse', '--verify', '--quiet', `${tested}^{commit}`]);
  if (!testedSha) throw new UsageError(`--tested: the supporting repo does not know the commit ${tested}`);
  const version = installedVersion(target, atSha.trim(), pkg);
  const release = releaseCommit(repo, version, tagPattern);
  const files = git(repo, ['diff', '--name-only', release.sha, testedSha.trim(), '--', source]).split(/\r?\n/).filter(Boolean);
  const commits = Number(git(repo, ['rev-list', '--count', `${release.sha}..${testedSha.trim()}`, '--', source]).trim());
  return {
    state: files.length ? 'AHEAD' : 'LEVEL',
    package: pkg,
    installedVersion: version,
    releaseCommit: release.sha,
    releaseFoundBy: release.how,
    testedCommit: testedSha.trim(),
    source,
    filesThatDiffer: files.length,
    commitsAfterRelease: commits,
  };
}

function line(r) {
  if (r.state === 'LEVEL') return `LEVEL: ${r.package} ${r.installedVersion}: the tested source (${short(r.testedCommit)}) is the released source (${short(r.releaseCommit)}, ${r.releaseFoundBy}).`;
  return `AHEAD: ${r.package}: the tested source (${short(r.testedCommit)}) differs from release ${r.installedVersion} (${short(r.releaseCommit)}, ${r.releaseFoundBy}) in ${r.filesThatDiffer} file(s) under ${r.source}; ${r.commitsAfterRelease} commit(s) after the release change them. The target repo installs ${r.installedVersion}, so what was tested is not what would ship. Release ${r.package} from ${short(r.testedCommit)}, install that version in the target repo, and run again.`;
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${k} needs a value`);
      return argv[++i];
    };
    if (k === '--target') a.target = value();
    else if (k === '--at') a.at = value();
    else if (k === '--repo') a.repo = value();
    else if (k === '--tested') a.tested = value();
    else if (k === '--package') a.pkg = value();
    else if (k === '--source') a.source = value();
    else if (k === '--release-tag') a.tagPattern = value();
    else if (k === '--json') a.json = true;
    else throw new UsageError(`unknown argument ${k}`);
  }
  for (const [name, v] of [['--target', a.target], ['--at', a.at], ['--repo', a.repo], ['--tested', a.tested], ['--package', a.pkg]]) {
    if (!v) throw new UsageError(`${name} is missing`);
  }
  return a;
}

// ---- self-test: node source-guard.cjs --self-test ----------------------------------------------
// Builds two throwaway repos in the temp folder and checks the three answers.
function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-guard-'));
  const g = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=guard', '-c', 'user.email=guard@example.invalid', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (dir, file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const commit = (dir, message) => {
    g(dir, 'add', '-A');
    g(dir, 'commit', '-q', '-m', message);
    return g(dir, 'rev-parse', 'HEAD').trim();
  };
  let failed = 0;
  const check = (name, ok, detail) => {
    if (!ok) failed++;
    console.log(`${ok ? 'OK   ' : 'WRONG'} ${name}${ok ? '' : ' -> ' + detail}`);
  };
  try {
    const lib = path.join(root, 'lib');
    const app = path.join(root, 'app');
    for (const d of [lib, app]) {
      fs.mkdirSync(d);
      execFileSync('git', ['init', '-q', d]);
    }
    write(lib, 'package.json', JSON.stringify({ name: '@x/lib', version: '1.0.0' }, null, 2));
    write(lib, 'src/index.js', 'export const one = 1;\n');
    commit(lib, 'start');
    write(lib, 'package.json', JSON.stringify({ name: '@x/lib', version: '1.0.1' }, null, 2));
    const released = commit(lib, '1.0.1');
    g(lib, 'tag', 'v1.0.1');
    write(lib, 'README.md', 'docs only\n');
    const docsOnly = commit(lib, 'docs');
    write(lib, 'src/index.js', 'export const one = 2;\n');
    const ahead = commit(lib, 'change the source');
    write(app, 'package-lock.json', JSON.stringify({ packages: { 'node_modules/@x/lib': { version: '1.0.1' } } }, null, 2));
    const appHead = commit(app, 'app');
    const base = { target: app, at: appHead, repo: lib, pkg: '@x/lib' };

    let r = guard({ ...base, tested: released, tagPattern: 'v<version>' });
    check('the release commit itself is LEVEL, found by its tag', r.state === 'LEVEL' && /tag v1\.0\.1/.test(r.releaseFoundBy), JSON.stringify(r));
    r = guard({ ...base, tested: docsOnly, tagPattern: 'v<version>' });
    check('a later commit that changes nothing under src is still LEVEL', r.state === 'LEVEL', JSON.stringify(r));
    r = guard({ ...base, tested: ahead, tagPattern: 'v<version>' });
    check('a later commit that changes src is AHEAD, by 1 file and 1 commit', r.state === 'AHEAD' && r.filesThatDiffer === 1 && r.commitsAfterRelease === 1, JSON.stringify(r));
    r = guard({ ...base, tested: ahead });
    check('without a tag pattern the release is found from package.json', r.state === 'AHEAD' && r.releaseCommit === released, JSON.stringify(r));
    write(lib, 'package.json', JSON.stringify({ name: '@x/lib', version: '1.0.2' }, null, 2));
    commit(lib, '1.0.2');
    r = guard({ ...base, tested: released });
    check('with a newer version in the repo, the older release is still found', r.state === 'LEVEL' && r.releaseCommit === released, JSON.stringify(r));
    let threw = null;
    try {
      guard({ ...base, tested: released, pkg: '@x/other' });
    } catch (e) {
      threw = e;
    }
    check('a package the lockfile does not install is UNKNOWN', threw instanceof Unknown, String(threw));
    write(app, 'package-lock.json', JSON.stringify({ packages: { 'node_modules/@x/lib': { version: '9.9.9' } } }, null, 2));
    const appNew = commit(app, 'app installs a version that was never released');
    threw = null;
    try {
      guard({ ...base, at: appNew, tested: released });
    } catch (e) {
      threw = e;
    }
    check('a version with no release in the repo is UNKNOWN', threw instanceof Unknown, String(threw));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(failed ? `SELF-TEST FAILED: ${failed} check(s) wrong.` : 'SELF-TEST PASSED: the guard tells released source from changed source.');
  return failed === 0;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) {
    process.exitCode = selfTest() ? 0 : 1;
  } else if (!argv.length) {
    console.log('Usage: node source-guard.cjs --target <target repo folder> --at <commit> --repo <supporting repo folder> --tested <commit> --package <name> [--source <folder>] [--release-tag <v<version>>] [--json]');
    console.log('       node source-guard.cjs --self-test');
  } else {
    let args = {};
    try {
      args = parseArgs(argv);
      const r = guard(args);
      console.log(args.json ? JSON.stringify({ ...r, line: line(r) }) : line(r));
      process.exitCode = r.state === 'LEVEL' ? 0 : 1;
    } catch (e) {
      if (e instanceof UsageError) {
        console.error(`USAGE: ${e.message}`);
        process.exitCode = 3;
      } else if (e instanceof Unknown) {
        const text = `UNKNOWN: ${e.message}.`;
        console.log(args.json ? JSON.stringify({ state: 'UNKNOWN', package: args.pkg, line: text }) : text);
        process.exitCode = 2;
      } else {
        console.error(e);
        process.exitCode = 2;
      }
    }
  }
}

module.exports = { guard, line };

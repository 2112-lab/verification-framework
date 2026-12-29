// Lets only one test-and-fix run (nightly, on-demand or trial) use a workspace folder and its browser workers at a time.
// A publish session (publish-prompt.md) takes the same lock with the mode "publish", so nothing is published while a run works.
// Run it from the workspace folder: node <path to this file> acquire <mode> | beat <token> | release <token> | status
// The lock file is written to the folder the command runs in, so the framework repo itself never changes.
// Exit codes: 0 = ok, 1 = wrong usage, 2 = another run is active, 3 = this run no longer holds the lock,
// 4 = the command was not run from the workspace folder
const fs = require('fs');
const path = require('path');
const LOCK = path.join(process.cwd(), 'verification-run.lock');

// The workspace folder is the one that holds the target repo's clone. Taking the lock anywhere else
// would start a whole run, with its clones and reports, in the wrong place. Returns the name of the
// folder that is missing here, or null when this is the workspace folder. With no readable config it
// returns null too: the run's own first check reports a missing config.
function missingRepoFolder() {
  let config;
  try { config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'verification.config.json'), 'utf8')); }
  catch (e) { return null; }
  const folder = config && config.target && config.target.folder;
  if (!folder) return null;
  return fs.existsSync(path.join(process.cwd(), folder)) ? null : folder;
}
const STALE_MINUTES = 120;
const [cmd, arg] = process.argv.slice(2);

const now = () => new Date().toISOString();
const done = (code, text) => { console.log(text); process.exit(code); };
const age = () => Math.round((Date.now() - fs.statSync(LOCK).mtimeMs) / 60000);
function read() {
  try { return JSON.parse(fs.readFileSync(LOCK, 'utf8')); }
  catch (e) { return e.code === 'ENOENT' ? null : { mode: 'unknown', token: 'unreadable' }; }
}
function create(mode) {
  const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const body = JSON.stringify({ mode, token, started: now(), lastBeat: now() });
  try { fs.writeFileSync(LOCK, body, { flag: 'wx' }); return token; }
  catch (e) { if (e.code === 'EEXIST') return null; throw e; }
}

if (cmd === 'acquire' && ['nightly', 'on-demand', 'trial', 'publish'].includes(arg)) {
  const missing = missingRepoFolder();
  if (missing) done(4, `WRONG FOLDER: ${process.cwd()} has no folder named ${missing}, so it is not the workspace folder. Nothing was locked. Run this from the folder that holds ${missing}.`);
  let note = '';
  const held = read();
  if (held && age() >= STALE_MINUTES) {
    note = ` (took over from a ${held.mode} run with no sign of life for ${age()} minutes)`;
    fs.unlinkSync(LOCK);
  }
  const token = create(arg);
  if (token) done(0, `LOCKED token=${token}${note}`);
  const other = read() || { mode: 'unknown' };
  done(2, `BUSY: a ${other.mode} run started ${other.started || 'at an unknown time'} is active`);
} else if ((cmd === 'beat' || cmd === 'release') && arg) {
  const held = read();
  if (!held || held.token !== arg) done(3, 'LOST: this run no longer holds the lock');
  if (cmd === 'release') { fs.unlinkSync(LOCK); done(0, 'RELEASED'); }
  fs.writeFileSync(LOCK, JSON.stringify({ ...held, lastBeat: now() }));
  done(0, 'OK');
} else if (cmd === 'status') {
  const held = read();
  done(0, held ? `HELD by a ${held.mode} run, started ${held.started}, last beat ${age()} minutes ago` : 'FREE');
} else {
  done(1, 'Usage: run-lock.js acquire <nightly|on-demand|trial|publish> | beat <token> | release <token> | status');
}

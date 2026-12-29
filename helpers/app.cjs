#!/usr/bin/env node
'use strict';
/**
 * Starts, checks and stops copies of the app under test, and runs Playwright against one copy.
 *
 * A run tests up to three copies of the app at once: "main" (the main clone) and one for each
 * test slot, "slot-1" and "slot-2". Each copy runs from its own checkout on ports of its own.
 * This helper knows from the product config how a copy gets its ports, so nobody has to write
 * start and stop scripts for each run, and no test command can go over the browser worker limit.
 *
 *   node app.cjs ports                                 the ports each copy would get, and whether they are free
 *   node app.cjs start <name> <checkout>               start a copy and return at once
 *   node app.cjs wait <name> <checkout> [seconds]      wait until the copy answers (120 seconds if not given)
 *   node app.cjs address <name> <checkout>             print the copy's address
 *   node app.cjs test <name> <checkout> [--label <label>] [playwright arguments...]
 *   node app.cjs list <name> <checkout> [playwright arguments...]   list the tests, without running any
 *   node app.cjs stop <name> <checkout>                stop the copy and every process it started
 *   node app.cjs --self-test                           try all of it on a tiny stand-in app
 *
 * <name> is main, slot-1 or slot-2. <checkout> is that copy's checkout of the target repo:
 * <run folder>/set/<repo> for main, <run folder>/slot-1/<repo> for slot-1. What the helper
 * knows about a running copy is kept in <run folder>/app/<name>.json, with its output beside it
 * in <name>.log.
 *
 * What it reads from verification.config.json, in the folder above this one:
 *   app.startCommand   starts the app on its usual ports. The main copy uses it as it is.
 *   app.url            the address the app answers at then. Its port is the app's first port.
 *   app.otherPorts     any further ports the start command opens, such as an API's. [] if none.
 *   app.copy.command   starts a copy on other ports. <port> stands for the copy's first port,
 *                      <port2>, <port3>... for its own version of each port in otherPorts.
 *   app.copy.env       environment variables to set for a copy, with the same placeholders.
 *   app.copy.portOffsets  how far slot-1's and slot-2's ports are from the usual ones. [1, 2] if not given.
 *   browserWorkerLimit.workers   the most Playwright workers one command may use on the main copy.
 *   tests.playwrightArgs   options added to every test and list command, such as
 *                      ["--project", "chromium"] or ["--headed"]. [] if not given.
 * A slot's test command always uses one worker.
 *
 * If a copy's ports are taken, by another program or by your own copy of the app, the copy moves
 * 10 ports up, then 20, and says so. The helper never stops a process it did not start.
 *
 * Exit codes: 0 fine, 1 wrong arguments or config, 2 not ready or still running, 3 over the
 * worker limit. "test" ends with Playwright's own exit code.
 */
const { spawn, spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');

const NAMES = ['main', 'slot-1', 'slot-2'];

class UsageError extends Error {}

// ---------- the config ----------

function loadConfig() {
  const file = process.env.APP_CONFIG_FILE || path.join(__dirname, '..', 'verification.config.json');
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UsageError(`cannot read the product config ${file}: ${String(e.message).split('\n')[0]}`);
  }
  if (!cfg.app || !cfg.app.startCommand || !cfg.app.url) throw new UsageError(`the config's app section needs startCommand and url (${file})`);
  return cfg;
}

// The app's usual ports: the one in app.url first, then app.otherPorts.
function usualPorts(cfg) {
  const u = new URL(cfg.app.url);
  const first = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const others = (cfg.app.otherPorts || []).map(Number);
  for (const p of [first, ...others]) if (!Number.isInteger(p) || p < 1 || p > 65535) throw new UsageError(`"${p}" in app.url or app.otherPorts is not a port number`);
  return [first, ...others];
}

// How a copy is started on other ports, or null when the config does not say.
function copySettings(cfg) {
  const c = cfg.app.copy;
  if (!c || (!c.command && !c.env)) return null;
  const settings = { command: c.command || cfg.app.startCommand, env: c.env || {}, offsets: Array.isArray(c.portOffsets) ? c.portOffsets.map(Number) : [1, 2] };
  const text = settings.command + ' ' + Object.values(settings.env).join(' ');
  if (!/<port\d*>/.test(text)) throw new UsageError('app.copy never uses <port>, so every copy would start on the same ports: put <port> into app.copy.command or into a value of app.copy.env');
  return settings;
}

function offsetOf(cfg, name) {
  if (name === 'main') return 0;
  const k = Number(name.slice(5));
  const copy = copySettings(cfg);
  const given = copy ? copy.offsets[k - 1] : undefined;
  return Number.isInteger(given) && given > 0 ? given : k;
}

// Puts a copy's ports in place of <port>, <port2>, <port3>...
function fill(text, ports) {
  return String(text).replace(/<port(\d*)>/g, (whole, n) => {
    const i = n ? Number(n) - 1 : 0;
    if (ports[i] === undefined) throw new UsageError(`the config uses ${whole}, but the app has ${ports.length} port(s): add the missing one to app.otherPorts`);
    return String(ports[i]);
  });
}

function addressOf(cfg, ports) {
  const u = new URL(cfg.app.url);
  u.port = String(ports[0]);
  return u.origin + (u.pathname === '/' ? '' : u.pathname.replace(/\/$/, ''));
}

// ---------- ports and processes ----------

function tryConnect(port, host) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    let done = false;
    const end = (v) => { if (!done) { done = true; s.destroy(); resolve(v); } };
    s.setTimeout(700);
    s.once('connect', () => end(true));
    s.once('timeout', () => end(false));
    s.once('error', () => end(false));
  });
}

// True when something accepts connections on the port, on either kind of local address.
async function inUse(port) {
  return (await tryConnect(port, '127.0.0.1')) || (await tryConnect(port, '::1'));
}

function output(cmd, args) {
  try {
    return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  } catch (e) {
    return '';
  }
}

// The ids of the processes that listen on a port right now. Best effort.
function listeners(port) {
  if (process.platform === 'win32') {
    const ids = new Set();
    for (const line of output('netstat', ['-ano']).split(/\r?\n/)) {
      const f = line.trim().split(/\s+/);
      if (f[0] === 'TCP' && f[3] === 'LISTENING' && f[1].endsWith(':' + port)) ids.add(f[4]);
    }
    return [...ids];
  }
  return output('lsof', ['-nP', '-ti', 'tcp:' + port, '-sTCP:LISTEN']).split(/\s+/).filter(Boolean);
}

// One short phrase about who holds a port, for a message to a person. Best effort.
function holder(port) {
  const ids = listeners(port);
  if (!ids.length) return 'in use';
  let what = '';
  if (process.platform === 'win32') what = (output('tasklist', ['/FI', 'PID eq ' + ids[0], '/FO', 'CSV', '/NH']).split(',')[0] || '').replace(/"/g, '').trim();
  else what = output('ps', ['-p', ids[0], '-o', 'comm=']).trim();
  return `in use by process ${ids.join(', ')}${what ? ' (' + what + ')' : ''}`;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

// Stops a process and everything it started.
function killTree(pid) {
  if (process.platform === 'win32') output('taskkill', ['/PID', String(pid), '/T', '/F']);
  else {
    try { process.kill(-Number(pid), 'SIGTERM'); } catch (e) { try { process.kill(Number(pid), 'SIGTERM'); } catch (e2) { /* already gone */ } }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The ports a copy gets: its own if they are free, otherwise the first free set 10, 20... ports up.
async function choosePorts(cfg, name) {
  const wanted = usualPorts(cfg).map((p) => p + offsetOf(cfg, name));
  const taken = [];
  for (const p of wanted) if (await inUse(p)) taken.push(p);
  if (!taken.length) return { ports: wanted, moved: false, taken };
  if (!copySettings(cfg)) return { ports: null, moved: false, taken };
  for (let step = 10; step <= 90; step += 10) {
    const next = wanted.map((p) => p + step);
    let free = true;
    for (const p of next) if (await inUse(p)) { free = false; break; }
    if (free) return { ports: next, moved: true, taken };
  }
  return { ports: null, moved: false, taken };
}

// ---------- where a copy's record is kept ----------

function checkName(name) {
  if (!NAMES.includes(name)) throw new UsageError(`"${name}" is not a copy's name: use main, slot-1 or slot-2`);
}

function recordFile(name, checkout) {
  checkName(name);
  if (!checkout) throw new UsageError('give the copy\'s checkout folder');
  const dir = path.resolve(checkout);
  if (!fs.existsSync(dir)) throw new UsageError(`the checkout folder ${dir} does not exist`);
  const set = path.basename(path.dirname(dir));
  const expected = name === 'main' ? 'set' : name;
  if (set !== expected) throw new UsageError(`${name}'s checkout is <run folder>/${expected}/<repo>, but ${dir} is in a folder named ${set}`);
  return { dir, file: path.join(path.dirname(path.dirname(dir)), 'app', name + '.json') };
}

function readRecord(name, checkout) {
  const { file } = recordFile(name, checkout);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// ---------- the commands ----------

async function start(cfg, name, checkout) {
  const { dir, file } = recordFile(name, checkout);
  const old = readRecord(name, checkout);
  if (old && (alive(old.pid) || (await inUse(old.ports[0])))) {
    console.log(`ALREADY RUNNING ${name}: ${old.address} (ports ${old.ports.join(', ')})`);
    return old;
  }
  const chosen = await choosePorts(cfg, name);
  if (!chosen.ports) {
    const why = chosen.taken.map((p) => `port ${p} is ${holder(p)}`).join('; ');
    if (!copySettings(cfg)) throw new UsageError(`${name} cannot start: ${why}, and the config's app.copy does not say how a copy is started on other ports`);
    throw new UsageError(`${name} cannot start: ${why}, and no free ports were found up to 90 above them`);
  }
  const usual = usualPorts(cfg);
  const onUsualPorts = chosen.ports.every((p, i) => p === usual[i]);
  let command = cfg.app.startCommand;
  const env = {};
  if (!onUsualPorts) {
    const copy = copySettings(cfg);
    if (!copy) throw new UsageError(`${name} needs ports of its own, and the config's app.copy does not say how a copy is started on other ports`);
    command = fill(copy.command, chosen.ports);
    for (const [k, v] of Object.entries(copy.env)) env[k] = fill(v, chosen.ports);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const log = file.replace(/\.json$/, '.log');
  const record = { name, pid: 0, checkout: dir, ports: chosen.ports, address: addressOf(cfg, chosen.ports), command, env, log, started: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  // The copy runs under a small keeper process: this same script in its "keep" mode. The keeper
  // has no console of its own, outlives this command, and writes the copy's output to the log.
  // Starting the app's command directly, detached, loses its output on Windows.
  const keeper = spawn(process.execPath, [__filename, '__keep', file], { detached: true, windowsHide: true, stdio: 'ignore' });
  keeper.unref();
  record.pid = keeper.pid;
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  if (chosen.moved) console.log(`MOVED ${name}: ${chosen.taken.map((p) => `port ${p} is ${holder(p)}`).join('; ')}, so this copy uses ${chosen.ports.join(', ')}`);
  console.log(`STARTED ${name}: ${record.address} (ports ${chosen.ports.join(', ')}), process ${keeper.pid}, output in ${log}`);
  return record;
}

// The keeper: runs one copy's command, writes its output to the copy's log, and ends when it ends.
function keep(file) {
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = fs.createWriteStream(record.log, { flags: 'a' });
  const stamp = () => new Date().toTimeString().slice(0, 8);
  out.write(`[app helper ${stamp()}] starting: ${record.command}\n`);
  const child = spawn(record.command, { cwd: record.checkout, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...record.env } });
  child.stdout.on('data', (d) => out.write(d));
  child.stderr.on('data', (d) => out.write(d));
  child.on('error', (e) => out.write(`[app helper ${stamp()}] could not start the command: ${e.message}\n`));
  child.on('close', (code) => {
    out.write(`[app helper ${stamp()}] the command ended with code ${code}\n`);
    out.end(() => process.exit(code === null ? 1 : code));
  });
  // On macOS and Linux a stop reaches the keeper as a signal: pass it on to the command.
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { child.kill(sig); } catch (e) { /* already gone */ } });
}

function httpStatus(url) {
  return new Promise((resolve) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { agent: false, timeout: 3000 }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.on('error', () => resolve(0));
  });
}

async function wait(name, checkout, seconds) {
  const record = readRecord(name, checkout);
  if (!record) throw new UsageError(`${name} was not started: no record of it`);
  const limit = (Number(seconds) > 0 ? Number(seconds) : 120) * 1000;
  const t0 = Date.now();
  for (;;) {
    const status = await httpStatus(record.address + '/');
    let others = true;
    for (const p of record.ports.slice(1)) if (!(await inUse(p))) others = false;
    if (status && status < 500 && others) {
      console.log(`READY ${name}: ${record.address} answers (status ${status}) after ${Math.round((Date.now() - t0) / 1000)} s`);
      return true;
    }
    const ended = !alive(record.pid);
    if (ended || Date.now() - t0 > limit) {
      const why = ended ? 'its command has ended' : `${status ? 'it answers with status ' + status : 'it does not answer'}${others ? '' : ', and not all of its ports ' + record.ports.join(', ') + ' are open'} after ${Math.round(limit / 1000)} s`;
      console.log(`NOT READY ${name}: ${record.address}: ${why}`);
      const tail = fs.existsSync(record.log) ? fs.readFileSync(record.log, 'utf8').replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/).slice(-15).join('\n') : '';
      if (tail.trim()) console.log('The end of its output:\n' + tail);
      return false;
    }
    await sleep(1000);
  }
}

async function stop(name, checkout) {
  const { file } = recordFile(name, checkout);
  const record = readRecord(name, checkout);
  if (!record) {
    console.log(`NOT RUNNING ${name}: no record of it`);
    return true;
  }
  killTree(record.pid);
  await sleep(500);
  // Whatever this copy started that still listens on the copy's own ports goes too.
  for (const p of record.ports) for (const pid of listeners(p)) killTree(pid);
  await sleep(500);
  const left = [];
  for (const p of record.ports) if (await inUse(p)) left.push(p);
  fs.renameSync(file, file.replace(/\.json$/, '.stopped.json'));
  console.log(left.length ? `STILL LISTENING ${name}: ports ${left.join(', ')}` : `STOPPED ${name}: ports ${record.ports.join(', ')} are free`);
  return !left.length;
}

// The options the config adds to every Playwright command (tests.playwrightArgs).
function productArguments(cfg) {
  const given = (cfg.tests || {}).playwrightArgs;
  if (given === undefined || given === null) return [];
  if (!Array.isArray(given) || given.some((a) => typeof a !== 'string')) throw new UsageError('tests.playwrightArgs has to be a list of texts, such as ["--project", "chromium"]');
  if (given.some((a) => a === '-j' || a.startsWith('--workers'))) throw new UsageError('tests.playwrightArgs may not set the worker count: browserWorkerLimit decides it');
  return given;
}

// Works out a test command's arguments. Throws when it asks for more workers than allowed.
function testArguments(cfg, name, args) {
  const max = name === 'main' ? Number((cfg.browserWorkerLimit || {}).workers) || 2 : 1;
  const rest = [];
  let workers = null;
  let label = null;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--label') { label = args[i + 1]; i += 1; }
    else if (a.startsWith('--workers=')) workers = a.slice(10);
    else if (a === '--workers' || a === '-j') { workers = args[i + 1]; i += 1; }
    else rest.push(a);
  }
  if (workers !== null && !(Number(workers) >= 1 && Number(workers) <= max)) {
    const e = new UsageError(`${name} may use at most ${max} Playwright worker(s), and this command asks for ${workers}`);
    e.code = 3;
    throw e;
  }
  rest.push('--workers=' + (workers === null ? max : Number(workers)));
  // The config's own options come after the command's file names and before another option.
  // Playwright's --project takes every name that follows it, so a file name after it would be
  // read as one more project.
  rest.push(...productArguments(cfg));
  if (label !== null) {
    if (!/^[\w.-]+$/.test(label || '')) throw new UsageError('a label may hold letters, digits, dots, dashes and underscores only');
    rest.push('--output', 'test-results/' + label);
  }
  if (!rest.some((a) => a.startsWith('--reporter'))) rest.push('--reporter=list');
  return { rest, label };
}

function test(cfg, name, checkout, args) {
  const { dir } = recordFile(name, checkout);
  const record = readRecord(name, checkout);
  if (!record) throw new UsageError(`${name} was not started, so there is nothing to test: start it and wait for it first`);
  const cli = path.join(dir, 'node_modules', '@playwright', 'test', 'cli.js');
  if (!fs.existsSync(cli)) throw new UsageError(`Playwright is not installed in ${dir}`);
  const { rest, label } = testArguments(cfg, name, args);
  const t0 = Date.now();
  console.log(`START ${new Date().toTimeString().slice(0, 8)} ${name} at ${record.address}`);
  // The tests take their address from PLAYWRIGHT_BASE_URL. The html reporter must not open a browser and wait.
  const r = spawnSync(process.execPath, [cli, 'test', ...rest], { cwd: dir, stdio: 'inherit', env: { ...process.env, PLAYWRIGHT_BASE_URL: record.address, PLAYWRIGHT_HTML_OPEN: 'never' } });
  const code = r.status === null ? 1 : r.status;
  console.log(`PLAYWRIGHT EXIT ${code} after ${((Date.now() - t0) / 1000).toFixed(1)} s (${name}, ${record.address}${label ? ', output folder ' + path.join(dir, 'test-results', label) : ''})`);
  return code;
}

// Lists the tests in a checkout, with the config's own options, and runs none. Needs no running copy.
function list(cfg, name, checkout, args) {
  const { dir } = recordFile(name, checkout);
  const cli = path.join(dir, 'node_modules', '@playwright', 'test', 'cli.js');
  if (!fs.existsSync(cli)) throw new UsageError(`Playwright is not installed in ${dir}`);
  // File names first, the config's options last: see testArguments.
  const r = spawnSync(process.execPath, [cli, 'test', ...args, '--list', ...productArguments(cfg)], { cwd: dir, stdio: 'inherit' });
  return r.status === null ? 1 : r.status;
}

async function ports(cfg) {
  const copy = copySettings(cfg);
  let ok = true;
  console.log(copy ? 'The config says how a copy is started on other ports (app.copy).' : 'The config does not say how a copy is started on other ports (no app.copy). This helper can then start only the main copy, on its usual ports. The run starts the slots\' copies itself.');
  for (const name of NAMES) {
    if (!copy && name !== 'main') {
      console.log(`${name}: not started by this helper`);
      continue;
    }
    const wanted = usualPorts(cfg).map((p) => p + offsetOf(cfg, name));
    const state = [];
    let taken = false;
    for (const p of wanted) {
      const used = await inUse(p);
      if (used) taken = true;
      state.push(`${p} ${used ? holder(p) : 'free'}`);
    }
    let note = '';
    if (taken && copy) {
      // A copy can move, so this fails only when no free ports are found at all.
      const chosen = await choosePorts(cfg, name);
      if (chosen.ports) note = ` -> this copy will move to ${chosen.ports.join(', ')} when it starts`;
      else { note = ' -> THIS COPY CANNOT START: no free ports were found up to 90 above these'; ok = false; }
    }
    // Without app.copy a taken port is a limit, not a stop: most runs never need the main copy.
    if (taken && !copy) note = ' -> the main copy cannot start through this helper until these ports are free';
    console.log(`${name}: ${state.join(', ')}${note}`);
  }
  if (!ok) console.log('PORTS NOT OK: see above.');
  else console.log(copy ? 'PORTS OK: every copy can start.' : 'PORTS OK, WITH LIMITS: the config has no app.copy, so this helper starts only the main copy.');
  return ok;
}

// ---------- self-test ----------

async function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-helper-'));
  let failed = 0;
  const check = (what, ok, detail) => { if (!ok) failed += 1; console.log(`${ok ? 'OK   ' : 'WRONG'} ${what}${ok || !detail ? '' : ' -> ' + detail}`); };
  const body = (url) => new Promise((resolve) => { http.get(url, { agent: false }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(s)); }).on('error', () => resolve('')); });
  const blocker = net.createServer();
  try {
    // A free port to stand in for the app's usual one.
    const base = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });
    const server = "const http=require('http');const port=Number(process.env.PORT||" + base + ");http.createServer((q,s)=>s.end('copy on '+port)).listen(port);";
    for (const set of ['set', 'slot-1']) {
      fs.mkdirSync(path.join(tmp, set, 'app'), { recursive: true });
      fs.writeFileSync(path.join(tmp, set, 'app', 'server.js'), server);
    }
    const cfg = { app: { startCommand: 'node server.js', url: 'http://localhost:' + base, otherPorts: [], copy: { command: 'node server.js', env: { PORT: '<port>' } } }, browserWorkerLimit: { workers: 2 } };
    const main = path.join(tmp, 'set', 'app');
    const slot = path.join(tmp, 'slot-1', 'app');

    const a = await start(cfg, 'main', main);
    check('the main copy starts on the usual port', a.ports[0] === base, 'it got ' + a.ports[0]);
    check('the main copy answers', (await wait('main', main, 30)) && (await body(a.address + '/')) === 'copy on ' + base);

    // Something else sits on the port slot-1 would get, so slot-1 has to move.
    await new Promise((resolve) => blocker.listen(base + 1, resolve));
    const b = await start(cfg, 'slot-1', slot);
    check('a copy whose port is taken moves 10 ports up', b.ports[0] === base + 11, 'it got ' + b.ports[0]);
    check('that copy answers on its own port', (await wait('slot-1', slot, 30)) && (await body(b.address + '/')) === 'copy on ' + (base + 11));
    check('starting a running copy again starts nothing', (await start(cfg, 'slot-1', slot)).pid === b.pid);

    check('a slot may not use two workers', (() => { try { testArguments(cfg, 'slot-1', ['--workers=2']); return false; } catch (e) { return e.code === 3; } })());
    check('the main copy may use two workers', testArguments(cfg, 'main', ['x.spec.ts', '--workers=2']).rest.includes('--workers=2'));
    check('a slot gets one worker when none is named', testArguments(cfg, 'slot-1', ['x.spec.ts']).rest.includes('--workers=1'));
    check('a missing port is reported', (() => { try { fill('<port2>', [1]); return false; } catch (e) { return e instanceof UsageError; } })());
    const withOptions = { ...cfg, tests: { playwrightArgs: ['--project', 'chromium'] } };
    const built = testArguments(withOptions, 'slot-1', ['x.spec.ts']).rest;
    const at = built.indexOf('--project');
    check('the config\'s own Playwright options go into every test command', at > -1 && built[at + 1] === 'chromium');
    check('they come after the file names and before another option', at > built.indexOf('x.spec.ts') && (built[at + 2] === undefined || built[at + 2].startsWith('--')), built.join(' '));
    check('the config\'s options may not set the worker count', (() => { try { testArguments({ ...cfg, tests: { playwrightArgs: ['--workers=8'] } }, 'main', []); return false; } catch (e) { return e instanceof UsageError; } })());
    check('a checkout in the wrong folder is refused', (() => { try { recordFile('slot-2', slot); return false; } catch (e) { return e instanceof UsageError; } })());

    // A copy whose command ends at once must be reported quickly, with its output, not waited for.
    fs.mkdirSync(path.join(tmp, 'slot-2', 'app'), { recursive: true });
    const broken = { ...cfg, app: { ...cfg.app, copy: { command: 'node no-such-file.js', env: { PORT: '<port>' } } } };
    await start(broken, 'slot-2', path.join(tmp, 'slot-2', 'app'));
    const t0 = Date.now();
    const cameUp = await wait('slot-2', path.join(tmp, 'slot-2', 'app'), 60);
    check('a copy whose command fails is reported within seconds', !cameUp && Date.now() - t0 < 20000, `took ${Math.round((Date.now() - t0) / 1000)} s`);
    await stop('slot-2', path.join(tmp, 'slot-2', 'app'));

    // A config that does not say how copies start is a limit, not a reason to stop a run.
    const noCopy = { ...cfg, app: { startCommand: cfg.app.startCommand, url: cfg.app.url } };
    check('a config without app.copy does not fail the port check', await ports(noCopy));

    check('the main copy stops', (await stop('main', main)) && !(await inUse(base)));
    check('the moved copy stops', (await stop('slot-1', slot)) && !(await inUse(base + 11)));
    check('the port that was taken by something else is left alone', await inUse(base + 1));
  } catch (e) {
    check('the self-test ran to its end', false, e.message);
  } finally {
    await new Promise((resolve) => blocker.close(() => resolve()));
    for (const name of ['main', 'slot-1']) {
      const f = path.join(tmp, 'app', name + '.json');
      if (fs.existsSync(f)) killTree(JSON.parse(fs.readFileSync(f, 'utf8')).pid);
    }
    await sleep(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* a log may still be open for a moment */ }
  }
  console.log(failed ? `SELF-TEST FAILED: ${failed} check(s) wrong` : 'SELF-TEST PASSED');
  return !failed;
}

// ---------- the command line ----------

async function run(argv) {
  const [cmd, name, checkout, ...rest] = argv;
  if (cmd === '__keep') { keep(name); return undefined; }
  if (cmd === '--self-test') return (await selfTest()) ? 0 : 1;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log('Usage: node app.cjs ports\n       node app.cjs start|wait|address|stop <main|slot-1|slot-2> <checkout folder> [seconds for wait]\n       node app.cjs test <main|slot-1|slot-2> <checkout folder> [--label <label>] [playwright arguments...]\n       node app.cjs list <main|slot-1|slot-2> <checkout folder> [playwright arguments...]\n       node app.cjs --self-test');
    return cmd ? 0 : 1;
  }
  const cfg = loadConfig();
  if (cmd === 'ports') return (await ports(cfg)) ? 0 : 1;
  if (cmd === 'start') { await start(cfg, name, checkout); return 0; }
  if (cmd === 'wait') return (await wait(name, checkout, rest[0])) ? 0 : 2;
  if (cmd === 'stop') return (await stop(name, checkout)) ? 0 : 2;
  if (cmd === 'address') {
    const record = readRecord(name, checkout);
    if (!record) throw new UsageError(`${name} was not started: no record of it`);
    console.log(record.address);
    return 0;
  }
  if (cmd === 'test') return test(cfg, name, checkout, rest);
  if (cmd === 'list') return list(cfg, name, checkout, rest);
  throw new UsageError(`"${cmd}" is not a command of this helper`);
}

if (require.main === module) {
  // The exit code is set and Node is left to end by itself: on Windows, process.exit() right
  // after network calls can crash Node while it closes them.
  run(process.argv.slice(2)).then(
    (code) => { if (code !== undefined) process.exitCode = code; },
    (e) => {
      console.error(e instanceof UsageError ? `APP HELPER: ${e.message}` : e);
      process.exitCode = e && e.code ? e.code : 1;
    }
  );
}

module.exports = { usualPorts, copySettings, fill, testArguments, addressOf };

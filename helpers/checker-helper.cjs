// Checker helper: the one place where tests ask an outside model to judge an image.
//
// A test gives it an image (a screenshot) and one statement that must be true of the image.
// It answers pass or fail with a one-sentence reason. It never treats "no answer" as a pass
// or as a fail: when it can't get a verdict it throws an error that starts with
// "CHECKER UNAVAILABLE:".
//
// Use in a Playwright test:
//   const { expectSnapshot } = require('./checker-helper.cjs');
//   await expectSnapshot(await page.screenshot(), 'A pump is selected and outlined in yellow', { testInfo });
//
// Settings come from the environment variables CHECKER_BASE_URL, CHECKER_MODEL and
// CHECKER_API_KEY_ENV, or else from "modelCheckedSteps" in verification.config.json. That file
// lives in the framework repo's top folder, one folder above the original of this helper. It is
// looked for:
//   1. at the path in the environment variable CHECKER_CONFIG_FILE, if that is set;
//   2. in the folder above this file, where the framework's own copy finds it, then next to
//      this file;
//   3. in the folder this runs in and in each folder above it, and at each of those also inside
//      a folder named "verification-framework" (a copy of this helper in the app's repo finds
//      it this way when the framework folder sits beside the app's folders).
// The API key itself is read from the environment variable that apiKeyEnvVar names. If that
// variable is not set, it is read from the key file, so that storing a key is the same on every
// system: a text file named verification-keys.env in the framework folder, next to the config
// file, with one line per key in the form NAME=key, where NAME is what apiKeyEnvVar gives. The
// key file is listed in the framework folder's .gitignore, so it is never committed. The
// environment variable VERIFICATION_KEYS_FILE can name another file.
// This file never prints or stores the key.
//
// The switch: when the config has "outsideModel": { "testSnapshots": false }, this helper counts
// as not configured and sends nothing, whatever modelCheckedSteps holds.
//
// reasoningEffort (or the environment variable CHECKER_REASONING_EFFORT) is optional: how hard the
// model thinks before it answers. Its value is sent as it is, in the request field
// "reasoning_effort". Which values exist depends on the vendor and the model (often "low",
// "medium" and "high"). Left empty, the field is not sent and the model uses its own default.
// A value the vendor refuses is a fault in the setup, like a wrong model name: it is not
// retried, and the setting is never dropped silently.
//
// Try it without a test:  node checker-helper.cjs --self-test
//
// See which model names the key can use (needs the address and the key, not a model name):
//   node checker-helper.cjs --list-models
//
// Judge one saved picture from the command line (used by the picture review, where a test saved
// its pictures with a list of statements to confirm after it ran):
//   node checker-helper.cjs --check <image file> "<statement>"
// It prints "PASS: <reason>" or "FAIL: <reason>", then a line naming the judge.
// Exit code: 0 pass, 1 fail, 2 no verdict (the message starts with "CHECKER UNAVAILABLE:"),
// 3 wrong arguments (the message starts with "USAGE:").
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PREFIX = 'CHECKER UNAVAILABLE:';

class CheckerUnavailableError extends Error {
  constructor(why) {
    super(`${PREFIX} ${why}`);
    this.name = 'CheckerUnavailableError';
  }
}

class CheckerVerdictError extends Error {
  constructor(statement, reason) {
    super(`Checker verdict: FAIL\n  Statement: ${statement}\n  Reason: ${reason}`);
    this.name = 'CheckerVerdictError';
  }
}

const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CONFIG_NAME = 'verification.config.json';
const FRAMEWORK_FOLDER = 'verification-framework';

// The config file is looked for in the folder above this file, next to this file, then in the
// folder this runs in and in each
// folder above it. At each of those it may also sit inside a folder named "verification-framework".
function findConfig(start) {
  // In the framework this file is in the helpers folder, and the config is one folder up.
  // A copy of this helper kept somewhere else may have the config right beside it.
  for (const near of [path.join(__dirname, '..', CONFIG_NAME), path.join(__dirname, CONFIG_NAME)]) {
    if (fs.existsSync(near)) return near;
  }
  let dir = path.resolve(start);
  for (;;) {
    for (const candidate of [path.join(dir, CONFIG_NAME), path.join(dir, FRAMEWORK_FOLDER, CONFIG_NAME)]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

const KEYS_NAME = 'verification-keys.env';

// Looks for the API key in the key file: verification-keys.env next to the config file (or next
// to this helper), or the file that the environment variable VERIFICATION_KEYS_FILE names. The
// file has one line per key, NAME=key; empty lines and lines that start with # are skipped.
// Returns { key, files }: the key, or '' when no file has it, and the files it looked at.
function keyFromFile(name, configPath) {
  const files = process.env.VERIFICATION_KEYS_FILE
    ? [process.env.VERIFICATION_KEYS_FILE]
    : [...new Set([configPath && path.join(path.dirname(configPath), KEYS_NAME), path.join(__dirname, '..', KEYS_NAME), path.join(__dirname, KEYS_NAME)].filter(Boolean))];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue; // no such file is not an error: the key may be in an environment variable
    }
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 1 || line.slice(0, eq).trim() !== name) continue;
      const value = line.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
      if (value) return { key: value, files };
    }
  }
  return { key: '', files };
}

// needModel is false only for --list-models, which is how a model name gets chosen.
function loadSettings({ needModel = true } = {}) {
  const env = process.env;
  let fromFile = {};
  let switchedOff = false;
  let configPath = env.CHECKER_CONFIG_FILE || findConfig(process.cwd());
  if (configPath && fs.existsSync(configPath)) {
    try {
      const whole = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      fromFile = whole.modelCheckedSteps || {};
      // The config's switch for this use of the outside model. Only an explicit false turns it off.
      switchedOff = Boolean(whole.outsideModel && whole.outsideModel.testSnapshots === false);
    } catch (e) {
      throw new CheckerUnavailableError(`can't read ${configPath}: ${e.message}`);
    }
  } else {
    configPath = null;
  }
  const s = {
    provider: env.CHECKER_PROVIDER || fromFile.provider || '',
    baseUrl: env.CHECKER_BASE_URL || fromFile.baseUrl || '',
    model: env.CHECKER_MODEL || fromFile.model || '',
    apiKeyEnvVar: env.CHECKER_API_KEY_ENV || fromFile.apiKeyEnvVar || '',
    reasoningEffort: String(env.CHECKER_REASONING_EFFORT || fromFile.reasoningEffort || '').trim(),
    timeoutMs: num(env.CHECKER_TIMEOUT_MS, 60000),
    retryWaitsMs: (env.CHECKER_RETRY_WAITS_MS || '2000,6000').split(',').map((x) => num(x, 0)),
  };
  // Listing the key's models (needModel false) is a setup step, not a judgement, so the switch does not stop it.
  if (switchedOff && needModel) throw new CheckerUnavailableError(`not configured: switched off, because outsideModel.testSnapshots is false in ${configPath}`);
  const missing = ['baseUrl', needModel && 'model', 'apiKeyEnvVar'].filter((k) => k && !s[k]);
  if (missing.length) {
    const where = configPath ? `modelCheckedSteps in ${configPath}` : 'no verification.config.json found next to the helper, in this folder or any folder above it, or in a verification-framework folder inside one of those';
    throw new CheckerUnavailableError(`not configured: ${missing.join(', ')} missing (${where}, and no CHECKER_* environment variables)`);
  }
  let key = env[s.apiKeyEnvVar];
  if (!key) {
    const fromKeyFile = keyFromFile(s.apiKeyEnvVar, configPath);
    key = fromKeyFile.key;
    if (!key) throw new CheckerUnavailableError(`there is no API key: the environment variable ${s.apiKeyEnvVar} is empty or not set, and no line "${s.apiKeyEnvVar}=<key>" with a key was found in ${fromKeyFile.files.join(' or ')}`);
  }
  return { settings: s, key };
}

function toImage(image) {
  let buf;
  if (Buffer.isBuffer(image)) buf = image;
  else if (image instanceof Uint8Array) buf = Buffer.from(image);
  else if (typeof image === 'string') buf = fs.readFileSync(image);
  else throw new TypeError('checker: image must be a Buffer or a path to an image file');
  if (!buf.length) throw new TypeError('checker: the image is empty');
  const mime = buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : buf.slice(0, 4).toString('latin1') === 'RIFF' ? 'image/webp' : 'image/png';
  return { buf, mime };
}

const SYSTEM = [
  'You check one screenshot from an automated test of a web application.',
  'You are given a statement. Decide whether the statement is true of the screenshot, judging only what is visible in it.',
  'If you cannot tell from the screenshot, the statement is not shown to be true: answer false.',
  'Answer with JSON only, no other text: {"pass": true or false, "reason": "one short sentence saying what you see"}',
].join(' ');

function parseVerdict(text) {
  if (typeof text !== 'string') return null;
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let obj;
  try {
    obj = JSON.parse(text.slice(a, b + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj.pass !== 'boolean') return null;
  return { pass: obj.pass, reason: typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : '(the model gave no reason)' };
}

function messageText(data) {
  const c = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  return null;
}

// One request. Returns { text } or throws { retry: boolean, why: string }.
async function ask(settings, key, body) {
  const url = settings.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const clean = (s) => String(s).split(key).join('[key removed]').replace(/\s+/g, ' ').slice(0, 900);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), settings.timeoutMs);
  let res;
  let raw;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    raw = await res.text();
  } catch (e) {
    const cause = e && e.cause && e.cause.code ? ` (${e.cause.code})` : '';
    const why = e && e.name === 'AbortError' ? `no answer from ${url} within ${settings.timeoutMs} ms` : `can't reach ${url}: ${clean(e && e.message)}${cause}`;
    throw { retry: true, why };
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw { retry: false, why: `the vendor refused the API key (HTTP ${res.status}): ${clean(raw)}` };
  if (res.status === 404) throw { retry: false, why: `HTTP 404 from ${url}: check baseUrl and the model name "${settings.model}": ${clean(raw)}` };
  if (res.status === 429 || res.status >= 500) throw { retry: true, why: `HTTP ${res.status} from the vendor: ${clean(raw)}` };
  if (res.status === 400 && /temperature/i.test(raw) && 'temperature' in body) throw { retry: false, dropTemperature: true, why: `HTTP 400: ${clean(raw)}` };
  if (res.status === 400 && 'reasoning_effort' in body && /reasoning|thinking/i.test(raw)) throw { retry: false, why: `the vendor refused the reasoningEffort setting "${body.reasoning_effort}" for the model "${settings.model}" (HTTP 400): set a value this model accepts, or leave reasoningEffort empty: ${clean(raw)}` };
  if (!res.ok) throw { retry: false, why: `HTTP ${res.status} from the vendor: ${clean(raw)}` };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw { retry: true, why: `the vendor's reply was not JSON: ${clean(raw)}` };
  }
  return { text: messageText(data) };
}

async function askWithRetries(settings, key, body) {
  let last = 'unknown error';
  for (let attempt = 0; attempt <= settings.retryWaitsMs.length; attempt++) {
    if (attempt > 0) await sleep(settings.retryWaitsMs[attempt - 1]);
    try {
      return await ask(settings, key, body);
    } catch (e) {
      if (!e || typeof e.why !== 'string') throw e;
      last = e.why;
      if (e.dropTemperature) {
        delete body.temperature; // some models accept only their default temperature
        attempt--;
        continue;
      }
      if (!e.retry) break;
    }
  }
  throw new CheckerUnavailableError(last);
}

/**
 * Ask the checker model whether `statement` is true of `image`.
 * @param {{image: Buffer|string, statement: string}} input image is a screenshot Buffer or a file path
 * @returns {Promise<{pass: boolean, reason: string, provider: string, model: string, reasoningEffort: string}>}
 */
async function checkSnapshot({ image, statement } = {}) {
  if (typeof statement !== 'string' || statement.trim().length < 8) {
    throw new TypeError('checker: give one concrete sentence that must be true of the image');
  }
  const { buf, mime } = toImage(image);
  const { settings, key } = loadSettings();
  const body = {
    model: settings.model,
    temperature: 0,
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text: `Statement: ${statement.trim()}` },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } },
        ],
      },
    ],
  };
  if (settings.reasoningEffort) body.reasoning_effort = settings.reasoningEffort;
  let lastText = '';
  for (let round = 0; round < 2; round++) { // a reply that isn't the JSON verdict is asked for once more
    const { text } = await askWithRetries(settings, key, body);
    const verdict = parseVerdict(text);
    if (verdict) return { ...verdict, provider: settings.provider, model: settings.model, reasoningEffort: settings.reasoningEffort };
    lastText = String(text).replace(/\s+/g, ' ').slice(0, 200);
  }
  throw new CheckerUnavailableError(`the model answered twice without a usable verdict. Last answer: ${lastText}`);
}

/**
 * Like checkSnapshot, but throws when the verdict is fail, so a test can use it as an assertion.
 * Pass { testInfo } (Playwright) to keep the judged image and the verdict in the test's output.
 */
async function expectSnapshot(image, statement, options = {}) {
  const { buf, mime } = toImage(image);
  const verdict = await checkSnapshot({ image: buf, statement });
  const t = options.testInfo;
  if (t && typeof t.attach === 'function') {
    await t.attach('checker-verdict', { body: JSON.stringify({ statement, ...verdict }, null, 2), contentType: 'application/json' });
    if (!verdict.pass) await t.attach('checker-image', { body: buf, contentType: mime });
  } else if (!verdict.pass) {
    const dir = path.join(process.cwd(), 'test-results', 'checker');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `failed-${Date.now()}.${mime.split('/')[1]}`), buf);
  }
  if (!verdict.pass) throw new CheckerVerdictError(statement, verdict.reason);
  return verdict;
}

const isCheckerUnavailable = (e) => Boolean(e && typeof e.message === 'string' && e.message.startsWith(PREFIX));

// ---- self-test: node checker-helper.cjs --self-test -------------------------------------------
function solidPng(size, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([r, g, b]))]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function selfTest() {
  const red = solidPng(64, [220, 30, 30]);
  const cases = [
    ['The whole image is a single solid red colour', true],
    ['The whole image is a single solid blue colour', false],
  ];
  let ok = true;
  for (const [statement, want] of cases) {
    const v = await checkSnapshot({ image: red, statement });
    const good = v.pass === want;
    ok = ok && good;
    console.log(`${good ? 'OK   ' : 'WRONG'} "${statement}" -> ${v.pass ? 'pass' : 'fail'} (expected ${want ? 'pass' : 'fail'}). ${v.reason}`);
    if (cases[0][0] === statement) console.log(`      provider: ${v.provider || '(no label)'}, model: ${v.model}${v.reasoningEffort ? `, reasoning effort: ${v.reasoningEffort}` : ''}`);
  }
  console.log(ok ? 'SELF-TEST PASSED: the checker model can be reached and judges a simple image correctly.' : 'SELF-TEST FAILED: the model answered, but judged a simple image wrongly. Try another model.');
  return ok;
}

// ---- which models the key can use: node checker-helper.cjs --list-models ----------------------
// Asks the vendor for its model list (GET <baseUrl>/models) and prints the model names, one per
// line. It needs the address and the key but no model name, so it is how a model gets chosen.
async function listModels() {
  const { settings, key } = loadSettings({ needModel: false });
  const url = settings.baseUrl.replace(/\/+$/, '') + '/models';
  const clean = (s) => String(s).split(key).join('[key removed]').replace(/\s+/g, ' ').slice(0, 900);
  let res;
  let raw;
  try {
    res = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(settings.timeoutMs) });
    raw = await res.text();
  } catch (e) {
    throw new CheckerUnavailableError(`can't reach ${url}: ${clean(e && e.message)}`);
  }
  if (!res.ok) throw new CheckerUnavailableError(`HTTP ${res.status} from ${url}: ${clean(raw)}`);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new CheckerUnavailableError(`the vendor's reply was not JSON: ${clean(raw)}`);
  }
  const ids = (Array.isArray(data && data.data) ? data.data : []).map((m) => m && m.id).filter(Boolean).sort();
  for (const id of ids) console.log(id);
  console.log(`${ids.length} models from ${settings.provider || url}`);
  return ids.length;
}

// ---- one picture: node checker-helper.cjs --check <image file> "<statement>" -------------------
// Everything after the image file is the statement, so a statement passed as several words works.
async function checkFromCommandLine(argv) {
  const at = argv.indexOf('--check');
  const image = argv[at + 1];
  const statement = argv.slice(at + 2).join(' ').trim();
  if (!image || !statement) throw new TypeError('give an image file and a statement: node checker-helper.cjs --check <image file> "<statement>"');
  if (!fs.existsSync(image)) throw new TypeError(`there is no image file at ${image}`);
  const v = await checkSnapshot({ image, statement });
  console.log(`${v.pass ? 'PASS' : 'FAIL'}: ${v.reason}`);
  console.log(`judge: ${v.provider || '(no label)'}, model ${v.model}${v.reasoningEffort ? `, reasoning effort ${v.reasoningEffort}` : ''}`);
  return v.pass ? 0 : 1;
}

if (require.main === module) {
  // The exit code is set and Node is left to end by itself. Calling process.exit() right after a
  // web request sometimes crashes Node on Windows (exit code 3221226505) before the real code is
  // returned; that was seen in the review helper, which ends the same way.
  const end = (code) => { process.exitCode = code; };
  if (process.argv.includes('--self-test')) {
    selfTest().then(
      (ok) => end(ok ? 0 : 1),
      (e) => {
        console.error(isCheckerUnavailable(e) ? e.message : e);
        end(2);
      },
    );
  } else if (process.argv.includes('--check')) {
    checkFromCommandLine(process.argv).then(
      end,
      (e) => {
        if (isCheckerUnavailable(e)) {
          console.error(e.message);
          return end(2);
        }
        console.error(`USAGE: ${e && e.message ? e.message : e}`);
        end(3);
      },
    );
  } else if (process.argv.includes('--list-models')) {
    listModels().then(
      () => end(0),
      (e) => {
        console.error(isCheckerUnavailable(e) ? e.message : e);
        end(2);
      },
    );
  } else {
    console.log('Usage: node checker-helper.cjs --self-test');
    console.log('       node checker-helper.cjs --check <image file> "<statement>"');
    console.log('       node checker-helper.cjs --list-models');
  }
}

module.exports = { checkSnapshot, expectSnapshot, isCheckerUnavailable, CheckerUnavailableError, CheckerVerdictError };

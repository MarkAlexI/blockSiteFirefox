// Standalone privileged diagnostic for Mozilla #2087790. Never a production
// dependency or a blanket CI release gate: affected builds are a positive control.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DriverService } from 'selenium-webdriver/remote/index.js';
import firefox from 'selenium-webdriver/firefox.js';
import { zipSync } from 'fflate';
import { allocateLoopbackPorts } from './ports.mjs';
import { listenerLifecycleManifest, listenerLifecyclePage, listenerPhases,
  requireListenerLifecycleEvidence } from './listener-lifecycle-fixture.mjs';

const options = Object.fromEntries(process.argv.slice(2).map(arg => {
  const match = /^--(binary|driver|output|expect|batches)=(.+)$/.exec(arg);
  if (!match) throw new Error('Unknown argument: ' + arg);
  return match.slice(1);
}));
for (const key of ['binary', 'driver', 'output']) assert.ok(options[key], 'required --' + key);
const expectation = options.expect || 'observe';
assert.ok(['observe', 'retained', 'released'].includes(expectation));
const batches = (options.batches || '1000,10000').split(',').map(Number);
assert.ok(batches.length && batches.length <= 10 && batches.every(n => Number.isSafeInteger(n) && n > 0 && n <= 40000),
  'each batch must be one to 40000 pairs');
const output = path.resolve(options.output);
await mkdir(path.dirname(output), { recursive: true });
const root = await mkdtemp(path.join(tmpdir(), 'bd-listeners-'));
const id = 'listener-qa-' + randomUUID() + '@blockdistraction.test', uuid = randomUUID();
const manifest = listenerLifecycleManifest(id);
const html = '<!doctype html><meta charset="utf-8"><title>Owned listener QA</title><script src="probe.js"></script>';
const archive = zipSync({ 'manifest.json': Buffer.from(JSON.stringify(manifest)),
  'probe.html': Buffer.from(html), 'probe.js': Buffer.from('(' + listenerLifecyclePage.toString() + ')();') });
const xpi = path.join(root, 'listener-qa.xpi');
await writeFile(xpi, archive);

const report = { schemaVersion: 1, scope: 'separate temporary MV3 extension tab; storage.onChanged; no production code',
  fixture: { id, manifest, sha256: createHash('sha256').update(archive).digest('hex') },
  batches, expectation, phases: [], stress: [], status: 'not-run' };
let driver, service;
const save = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');
try {
  const [port, marionette, bidi] = await allocateLoopbackPorts(3);
  const legacy = process.env.BD_GECKODRIVER_LEGACY === '1';
  service = new DriverService(path.resolve(options.driver), {
    hostname: '127.0.0.1', loopback: true, port,
    args: ['--host=127.0.0.1', '--port=' + port, '--marionette-port=' + marionette,
      '--websocket-port=' + bidi, ...(!legacy ? ['--allow-system-access'] : [])],
    stdio: ['ignore', 'ignore', 'ignore']
  });
  const settings = new firefox.Options().setBinary(path.resolve(options.binary)).addArguments('-headless')
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ [id]: uuid }));
  driver = await firefox.Driver.createSession(settings, service);
  await driver.manage().setTimeouts({ script: 90000 });
  const capabilities = await driver.getCapabilities();
  report.browser = { version: capabilities.get('browserVersion'), build: capabilities.get('moz:buildID'),
    geckodriver: capabilities.get('moz:geckodriverVersion'), parentPid: capabilities.get('moz:processID'),
    headless: capabilities.get('moz:headless') };
  assert.equal(await driver.installAddon(xpi, true), id);
  const origin = await driver.getWindowHandle();
  const readParent = async () => {
    await driver.setContext('chrome');
    try {
      return await driver.executeScript(extensionId => {
        const { ExtensionParent } = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
        const contexts = [...ExtensionParent.ParentAPIManager.proxyContexts.entries()]
          .filter(([, context]) => context.extension?.id === extensionId)
          .map(([key, context]) => ({ id: String(key), viewType: context.viewType, proxies: context.listenerProxies.size }));
        let bytes = null;
        try {
          const mm = Cc['@mozilla.org/memory-reporter-manager;1'].getService(Ci.nsIMemoryReporterManager);
          bytes = { resident: mm.resident, residentUnique: mm.residentUnique };
        } catch {}
        return { contexts, bytes, at: Date.now() };
      }, id);
    } finally { await driver.setContext('content'); }
  };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const settleParent = async expectedContexts => {
    const deadline = Date.now() + 10000;
    let previous, stable = 0, last;
    do {
      last = await readParent();
      const signature = JSON.stringify(last.contexts);
      stable = signature === previous ? stable + 1 : 0;
      if (last.contexts.length === expectedContexts && stable >= 2) return last;
      previous = signature;
      await delay(100);
    } while (Date.now() < deadline);
    throw new Error('Parent proxy context did not settle: ' + JSON.stringify(last));
  };
  const newFixtureTab = async () => {
    await driver.switchTo().newWindow('tab');
    await driver.get('moz-extension://' + uuid + '/probe.html');
    await driver.wait(async () => driver.executeScript('return Boolean(window.bdListenerLifecycle)'), 10000);
  };
  const invoke = async (method, ...args) => {
    const value = await driver.executeAsyncScript((method, args, done) => {
      Promise.resolve().then(() => window.bdListenerLifecycle[method](...args))
        .then(result => done({ result }), error => done({ error: String(error), stack: error.stack }));
    }, method, args);
    if (value.error) throw new Error(value.error + '\n' + value.stack);
    return value.result;
  };
  const observe = async (method, ...args) => {
    const result = await invoke(method, ...args);
    return { ...result, parent: await settleParent(1) };
  };
  const closeFixtureTab = async () => {
    await driver.close();
    await driver.switchTo().window(origin);
    return settleParent(0);
  };

  await newFixtureTab();
  for (const [name, a, b] of listenerPhases) {
    const phase = { name, ...await observe('phase', name, { a, b }) };
    report.phases.push(phase);
    await save();
  }
  report.idleControl = await observe('idle', 500);
  for (const pairs of batches) {
    const started = performance.now();
    report.stress.push({ ...await observe('churn', pairs), durationMs: Math.round(performance.now() - started) });
    await save();
  }
  report.journal = await invoke('snapshot');
  report.closed = await closeFixtureTab();
  await newFixtureTab();
  report.reopened = await observe('phase', 'baseline', { a: false, b: false });
  report.reopenedJournal = await invoke('snapshot');
  report.finalClosed = await closeFixtureTab();
  report.summary = requireListenerLifecycleEvidence(report, expectation);
  report.status = 'passed';
  console.log(JSON.stringify({ browser: report.browser, summary: report.summary }));
} catch (error) {
  report.status = 'failed'; report.error = { name: error.name, message: error.message, stack: error.stack };
  console.error(error); process.exitCode = 1;
} finally {
  try { if (driver) await driver.quit(); else await service?.kill(); }
  catch (error) { report.cleanupError = String(error); report.status = 'failed'; process.exitCode = 1; }
  await rm(root, { recursive: true, force: true });
  await save();
}

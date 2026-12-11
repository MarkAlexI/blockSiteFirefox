import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

// Execute the actual harness methods without importing Selenium into the root
// unit-test job. These API models prove ordering, not native browser readiness.
const source = readFileSync(new URL('../e2e/fixtures.mjs', import.meta.url), 'utf8');
const method = (name, next) => source.slice(source.indexOf(`  async ${name}(`), source.indexOf(`\n  async ${next}(`));
const launchMethods = `({${method('launch', 'keepOnlyTab')}, ${method('keepOnlyTab', 'newPage')}})`;

test('actual Firefox launch waits for the DNR observer before opening extension UI or reading startup storage', async () => {
  const events = [];
  const preferences = new Map();
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  let reads = 0;
  const capabilities = new Map([['webSocketUrl', 'ws://127.0.0.1:3003'], ['moz:processID', 123], ['acceptInsecureCerts', false]]);
  const driver = {
    getCapabilities: async () => capabilities,
    setContext: async () => {}, executeScript: async () => true,
    getBidi: async () => ({ on() {} }),
    getAllWindowHandles: async () => ['probe'],
    switchTo: () => ({ window: async () => {} }),
    installAddon: async () => { throw new Error('persistent restart must not reinstall'); }
  };
  class Options {
    enableBidi() { return this; } addArguments() { return this; } set() { return this; }
    setAcceptInsecureCerts() { return this; }
    setPreference(key, value) { preferences.set(key, value); return this; }
  }
  const harness = {
    config: { headless: true, installation: 'persistent', restoreSessionOnStartup: true, output: '/unused' }, result: {},
    profile: '/unused/profile', id: 'owned-addon', uuid: 'owned-uuid', baseUrl: 'moz-extension://owned-uuid',
    proxy: { port: 4000, ca: 'TEST CERT' }, command: async () => {},
    newPage: async () => {
      events.push('extension UI');
      return { context: 'probe', evaluate: async () => { events.push('extension read'); return reads++ === 0 ? 'owned-addon' : true; } };
    }
  };
  Object.assign(harness, runInNewContext(launchMethods, {
    assert, path, process: { env: {} }, Buffer, Date, URL,
    allocateLoopbackPorts: async () => [3001, 3002, 3003], assertLoopbackPortsAvailable: async () => {},
    firefox: { Options, Driver: { createSession: async () => driver }, Context: { CHROME: 'chrome', CONTENT: 'content' } },
    DriverService: class {}, open: async () => ({ fd: 1, close: async () => {} }),
    equalEventually: async (read, expected) => assert.equal(await read(), expected)
  }));
  const running = harness.launch({ restarted: true, beforeExtensionProbe: async evidence => {
    assert.equal(evidence.processId, 123); assert.ok(Number.isFinite(evidence.launchedAt));
    assert.ok(evidence.driverAttachedAt >= evidence.launchedAt);
    assert.equal(preferences.get('browser.startup.page'), 3);
    events.push('DNR entered'); enter(); await held; events.push('DNR complete');
  } });
  assert.equal(await Promise.race([entered.then(() => true), running.then(() => false)]), true);
  assert.deepEqual(events, ['DNR entered']);
  release(); await running;
  assert.deepEqual(events, ['DNR entered', 'DNR complete', 'extension UI', 'extension read', 'extension read']);
});

test('actual Firefox restart forwards the pre-UI observer after normal quit and requires persistent installation', async () => {
  const events = [], observer = () => {};
  class EnvironmentError extends Error {}
  const restart = runInNewContext(`({${method('restart', 'capture')}}).restart`, { EnvironmentError });
  const harness = {
    config: { installation: 'persistent' }, capture: async () => events.push('capture before quit'),
    driver: { quit: async () => events.push('normal quit') },
    launch: async options => {
      events.push('new process'); assert.equal(options.restarted, true);
      assert.equal(options.beforeExtensionProbe, observer);
    }
  };
  await restart.call(harness, { beforeExtensionProbe: observer,
    beforeBrowserQuit: () => events.push('select only the HTTP tab'),
    afterBrowserQuit: () => events.push('arm HTTP probe') });
  assert.deepEqual(events, ['capture before quit', 'select only the HTTP tab', 'normal quit', 'arm HTTP probe', 'new process']);
  harness.config.installation = 'temporary';
  await assert.rejects(restart.call(harness), /persistent/);
});

function initialInstallModel(equalEventually) {
  const events = [];
  const state = { migrated: false, contexts: [], reads: 0 };
  const capabilities = new Map([['webSocketUrl', 'ws://127.0.0.1:3003'], ['acceptInsecureCerts', false]]);
  const driver = {
    getCapabilities: async () => capabilities,
    setContext: async () => {}, executeScript: async () => true,
    getBidi: async () => ({ on() {} }), installAddon: async () => 'owned-addon',
    getAllWindowHandles: async () => ['probe', 'install'],
    switchTo: () => ({ window: async () => {} }), close: async () => events.push('close install')
  };
  class Options {
    enableBidi() { return this; } addArguments() { return this; } set() { return this; }
    setAcceptInsecureCerts() { return this; } setPreference() { return this; }
  }
  const harness = {
    config: { headless: true, installation: 'persistent', output: '/unused' }, result: {},
    profile: '/unused/profile', id: 'owned-addon', uuid: 'owned-uuid', baseUrl: 'moz-extension://owned-uuid',
    manifest: { options_ui: { page: 'options/options.html' } }, proxy: { port: 4000, ca: 'TEST CERT' },
    command: async (method, params) => {
      if (method !== 'browsingContext.getTree') return;
      assert.equal(params.maxDepth, 0); events.push('observe install'); return { contexts: state.contexts };
    },
    newPage: async () => ({ context: 'probe', evaluate: async () => state.reads++ === 0 ? 'owned-addon' : state.migrated })
  };
  Object.assign(harness, runInNewContext(launchMethods, {
    assert, path, process: { env: {} }, Buffer, Date, URL,
    allocateLoopbackPorts: async () => [3001, 3002, 3003], assertLoopbackPortsAvailable: async () => {},
    firefox: { Options, Driver: { createSession: async () => driver }, Context: { CHROME: 'chrome', CONTENT: 'content' } },
    DriverService: class {}, open: async () => ({ fd: 1, close: async () => {} }), equalEventually
  }));
  return { harness, state, events, launch: () => harness.launch() };
}

test('initial Firefox install exposes the early interaction before migration and the owned install page', async () => {
  const url = 'moz-extension://owned-uuid/options/options.html';
  const model = initialInstallModel(async (read, expected, label, timeout) => {
    assert.equal(expected, true); assert.equal(timeout, 20_000);
    // A page alone cannot establish storage readiness.
    model.state.contexts = [{ url }];
    assert.equal(await read(), false); assert.deepEqual(model.events, ['after native installation']);
    model.state.migrated = true;
    // Migration is early: neither another extension nor a child frame is the install tab.
    model.state.contexts = [{ url: 'moz-extension://other/options/options.html' },
      { url: 'about:blank', children: [{ url }] }];
    assert.equal(await read(), false);
    assert.deepEqual(model.events, ['after native installation', 'observe install']);
    assert.equal(model.harness.phase, 'extension-startup');
    model.state.contexts = [{ url }];
    assert.equal(await read(), true);
    assert.deepEqual(model.events, ['after native installation', 'observe install', 'observe install']);
  });
  await model.harness.launch({ afterFreshInstall: async () => {
    assert.equal(model.harness.phase, 'addon-install');
    assert.equal(model.state.reads, 0, 'The normal Popup tab and its storage polling have not started');
    model.events.push('after native installation');
  } });
  assert.equal(model.harness.phase, 'seed');
  assert.deepEqual(model.events, ['after native installation', 'observe install', 'observe install', 'close install']);
});

test('initial Firefox migration alone fails within the original shared startup budget without reaching seed', async () => {
  const model = initialInstallModel(async (read, expected, label, timeout) => {
    assert.equal(timeout, 20_000);
    // A deterministic clock model exercises both stages in the same polling budget.
    for (let elapsed = 0; elapsed < timeout; elapsed += 250) {
      model.state.migrated = elapsed >= 10_000;
      assert.equal(await read(), false);
    }
    assert.fail(`${label}: timed out`);
  });
  await assert.rejects(model.launch(), /startup migration and native install page: timed out/);
  assert.equal(model.harness.phase, 'extension-startup');
  assert.equal(model.events.filter(event => event === 'observe install').length, 40);
  assert.ok(!model.events.includes('close install'));
});

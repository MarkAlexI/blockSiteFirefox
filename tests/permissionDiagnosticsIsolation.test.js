import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostPermissionMonitor, PERMISSION_CHECK_PERSIST_INTERVAL_MS } from '../utils/hostPermissionMonitor.js';

function harness({ granted = true, previous = true } = {}) {
  const calls = [], tabs = [], events = [];
  const faults = {};
  let access = granted, timestamp = 100;
  let state = { lastPermissionCheck: { hostAccess: previous, timestamp, reason: 'startup' } };
  const monitor = createHostPermissionMonitor({
    permissionsApi: { async contains() { calls.push('contains'); if (faults.permission) throw faults.permission; return access; } },
    diagnosticStore: {
      async getState() { calls.push('read'); if (faults.read) throw faults.read; return structuredClone(state); },
      async updateState(patch) { calls.push('write'); if (faults.write) throw faults.write; state = { ...state, ...structuredClone(patch) }; },
      async recordEvent(...event) { calls.push('event'); if (faults.event) throw faults.event; events.push(event); }
    },
    runtimeApi: { getURL: path => `moz-extension://fixture/${path}` },
    tabsApi: {
      async query() { calls.push('tabs.query'); if (faults.query) throw faults.query; return [...tabs]; },
      async create(options) { calls.push('tabs.create'); if (faults.create) throw faults.create; const tab = { id: tabs.length + 1, ...options }; tabs.push(tab); return tab; }
    },
    logger: { warn() {}, error() {} }, now: () => timestamp
  });
  return { monitor, faults, calls, tabs, events, state: () => state,
    setAccess(value) { access = value; }, setTime(value) { timestamp = value; } };
}

const outage = () => new Error('fixture diagnostic storage unavailable');

for (const phase of ['read', 'write']) {
  test(`granted permission survives diagnostic ${phase} failure and is checked first`, async () => {
    const h = harness(); h.faults[phase] = outage();
    const result = await h.monitor.check({ reason: 'startup' });
    assert.equal(h.calls[0], 'contains');
    assert.equal(result.granted, true); assert.equal(result.error, undefined);
    assert.equal(result.notified, false); assert.deepEqual(h.tabs, []);
    assert.equal(result.diagnosticFailures[0].phase, `state_${phase}`);
    assert.equal(result.diagnosticFailures[0].error, h.faults[phase]);
    assert.equal(h.state().lastPermissionCheck.hostAccess, true);
  });
}

test('a failed diagnostic event does not prevent onboarding for a real denial', async () => {
  const h = harness({ granted: false }); h.faults.event = outage();
  const result = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(result.granted, false); assert.equal(result.transitionedToMissing, true);
  assert.equal(result.notified, true); assert.equal(h.tabs.length, 1);
  assert.equal(h.state().lastPermissionCheck.hostAccess, false);
  assert.equal(result.diagnosticFailures[0].phase, 'event_write');
});

test('all diagnostic failures still allow a real denied permission to open onboarding once', async () => {
  const h = harness({ granted: false });
  h.faults.read = h.faults.write = h.faults.event = outage();
  const result = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(result.granted, false); assert.equal(result.notified, true);
  assert.equal(h.tabs.length, 1); assert.equal(h.calls.filter(x => x === 'contains').length, 1);
  assert.deepEqual(result.diagnosticFailures.map(e => e.phase), ['state_read', 'state_write', 'event_write']);
  h.tabs.length = 0;
  const repeated = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(repeated.previousHostAccess, false); assert.equal(repeated.transitionedToMissing, false);
  assert.equal(repeated.notified, false); assert.equal(h.tabs.length, 0);
});

test('stale persisted access cannot replay onboarding while diagnostic writes fail', async () => {
  const h = harness({ granted: false }); h.faults.write = outage();
  assert.equal((await h.monitor.check({ reason: 'scheduled_alarm' })).notified, true);
  h.tabs.length = 0;
  const repeated = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(h.state().lastPermissionCheck.hostAccess, true, 'durable snapshot remains stale');
  assert.equal(repeated.previousHostAccess, false, 'last actual query remains authoritative for transitions');
  assert.equal(repeated.notified, false); assert.equal(h.tabs.length, 0);
  delete h.faults.write;
  await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(h.state().lastPermissionCheck.hostAccess, false);
  h.setAccess(true);
  const restored = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(restored.transitionedToGranted, true); assert.equal(restored.granted, true);
  assert.equal(h.state().lastPermissionCheck.hostAccess, true);
});

test('permission API failure remains primary when every diagnostic operation also fails', async () => {
  const h = harness(); const primary = new TypeError('fixture permission failure');
  h.faults.permission = primary; h.faults.read = h.faults.write = h.faults.event = outage();
  const result = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(result.error, primary); assert.equal(result.granted, false);
  assert.equal(result.transitionedToMissing, false); assert.equal(result.notified, false);
  assert.equal(h.tabs.length, 0); assert.equal(h.state().lastPermissionCheck.hostAccess, true);
  assert.equal(result.diagnosticFailures.length, 3);
  for (const key of Object.keys(h.faults)) delete h.faults[key];
  assert.equal((await h.monitor.check({ reason: 'scheduled_alarm' })).granted, true);
});

test('an unreadable native permission is recorded as unknown rather than a confirmed denial', async () => {
  const h = harness(); h.faults.permission = outage();
  const failed = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(failed.granted, false); assert.equal(failed.error, h.faults.permission);
  assert.equal(h.state().lastPermissionCheck.hostAccess, null);
  assert.equal(h.tabs.length, 0);
  delete h.faults.permission; h.setAccess(false);
  const denied = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(denied.transitionedToMissing, true); assert.equal(denied.notified, true);
});

for (const phase of ['query', 'create']) {
  test(`onboarding ${phase} failure preserves the actual denial and has a separate error`, async () => {
    const h = harness({ granted: false }); const error = new Error('fixture onboarding failure');
    h.faults[phase] = error;
    const result = await h.monitor.check({ reason: 'scheduled_alarm' });
    assert.equal(result.granted, false); assert.equal(result.transitionedToMissing, true);
    assert.equal(result.notificationError, error); assert.equal(result.error, undefined);
    assert.equal(result.notified, false); assert.equal(h.state().lastPermissionCheck.hostAccess, false);
    delete h.faults[phase];
    assert.equal((await h.monitor.check({ reason: 'startup', notifyIfMissing: true })).notified, true);
  });
}

test('an explicit permission-removal event remains authoritative during a diagnostic outage', async () => {
  const h = harness(); h.faults.read = h.faults.write = h.faults.event = outage();
  const result = await h.monitor.check({ reason: 'permission_removed', assumeMissing: true, notifyIfMissing: true });
  assert.equal(result.granted, false); assert.equal(result.notified, true);
  assert.equal(h.calls.includes('contains'), false);
});

test('stable native queries do not slide the existing diagnostic persistence interval', async () => {
  const h = harness();
  for (const timestamp of [200, 60_100, 120_100]) {
    h.setTime(timestamp); await h.monitor.check({ reason: 'scheduled_alarm' });
  }
  assert.equal(h.calls.filter(x => x === 'write').length, 0);
  h.setTime(100 + PERMISSION_CHECK_PERSIST_INTERVAL_MS);
  await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(h.calls.filter(x => x === 'write').length, 1);
});

test('restoration is observed from native access even when diagnostic event recording fails', async () => {
  const h = harness({ previous: false }); h.faults.event = outage();
  const result = await h.monitor.check({ reason: 'scheduled_alarm' });
  assert.equal(result.transitionedToGranted, true); assert.equal(result.granted, true);
  assert.equal(h.state().lastPermissionCheck.hostAccess, true);
  assert.equal(result.diagnosticFailures[0].phase, 'event_write');
});

test('concurrent callers share one native permission query and recover after its failure', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const error = new Error('fixture permission query failed'); let queries = 0;
  const monitor = createHostPermissionMonitor({
    permissionsApi: { async contains() { queries++; if (queries === 1) { await gate; throw error; } return true; } },
    diagnosticStore: { async getState() { throw outage(); }, async updateState() { throw outage(); }, async recordEvent() { throw outage(); } },
    runtimeApi: {}, tabsApi: {}, logger: { error() {}, warn() {} }
  });
  const first = monitor.check(), joined = monitor.check();
  assert.equal(first, joined); release();
  const results = await Promise.all([first, joined]);
  assert.equal(results[0].error, error); assert.equal(results[1], results[0]);
  assert.equal(queries, 1);
  assert.equal((await monitor.check()).granted, true); assert.equal(queries, 2);
});

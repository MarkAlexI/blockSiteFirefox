import assert from 'node:assert/strict';
import { startNavigationRestartFixture } from './navigation-restart-fixture.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver,
  removeNavigationRestartObserver } from './navigation-restart-observer.mjs';
import { navigationRestartBackend } from './native-navigation-restart.mjs';
import { requireNavigationRestartEvidence } from './navigation-restart-evidence.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, accepts, label) {
  const deadline = Date.now() + 15000;
  let value;
  do { value = await read(); if (accepts(value)) return value; await delay(100); } while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
const assignment = (listId, daily = false) => ({ listId, disabledByUser: false,
  blockingMode: daily ? 'daily_limit' : 'always', schedule: null, dailyLimit: daily ? { minutes: 10 } : null });
const rule = (id, blockURL, redirectURL, assignments) => ({ id, blockURL, redirectURL,
  category: 'social', isWhitelist: false, assignments });
const attach = async (e, value) => {
  if (e.testInfo) await e.testInfo.attach('navigation-restart', { contentType: 'application/json', body: JSON.stringify(value) });
  else e.result.navigationRestart = value;
};

export const navigationRestartScenarios = [{
  id: '112', title: 'Navigation restart: two tabs retain isolated HTTP redirect chains through a real background restart',
  async run(e) {
    const server = await startNavigationRestartFixture(); e.navigationFixture = server;
    const evidence = { requests: server.requests, snapshots: {} }, navigations = [];
    let observer, backend;
    const read = () => observer.evaluate(readNavigationRestartObserver);
    const snapshot = async name => (evidence.snapshots[name] = await read());
    try {
      // Retain the supported partial-domain/wildcard matching contract. Both
      // unrelated budgets carry nonzero millisecond remainders.
      await e.seed({ pro: true, rules: [
        rule(1121, '127*/restart/protected/', `${server.origin}/restart/shared`, [assignment('general')]),
        rule(1122, 'unrelated-budget', '', [assignment('general', true), assignment('list-1', true)])
      ], rawUsage: { version: 2, usageSeconds: { '1122:general': 123, '1122:list-1': 43 },
        usageRemaindersMs: { '1122:general': 417, '1122:list-1': 991 }, lastSample: null } });
      const control = await e.openOptions(); await e.reconcile(control);
      const base = await control.evaluate(() => (globalThis.browser || chrome).runtime.getURL(''));
      evidence.blockedUrl = `${base}blocked.html`;
      observer = await e.newPage(`${base}manifest.json`);
      await observer.evaluate(installNavigationRestartObserver);
      backend = await navigationRestartBackend(e, observer); evidence.method = backend.method;
      await snapshot('initial');
      assert.deepEqual(evidence.snapshots.initial.dailyRuleUsage.usageSeconds, { '1122:general': 123, '1122:list-1': 43 });
      assert.deepEqual(evidence.snapshots.initial.dailyRuleUsage.usageRemaindersMs, { '1122:general': 417, '1122:list-1': 991 });
      evidence.alarmsAtStart = await until(() => observer.evaluate(() => (globalThis.browser || chrome).alarms.getAll()),
        alarms => alarms.every(alarm => alarm.scheduledTime - Date.now() > 6000), 'native alarm window before measurement');
      const pages = [await e.newPage(), await e.newPage()];
      evidence.tabIds = [];
      for (const [index, page] of pages.entries()) {
        // Do not await an HTTP navigation whose response intentionally remains
        // pending. Keep its rejection handled and retain every real error.
        navigations.push(page.goto(`${server.origin}/restart/protected/${index}`).then(() => null, error => {
          if (!/NS_BINDING_ABORTED|net::ERR_ABORTED/.test(error.message)) return String(error);
          return null;
        }));
        // Firefox can serialize concurrent requests for one exact URL until
        // the first response's no-store headers arrive. Both authorizations
        // must exist, but two simultaneous wire requests are not guaranteed.
        await until(() => server.pending, count => count >= 1, 'native shared target request is held');
        const state = await until(read, state => Object.keys(state.chains).length === index + 1 &&
          state.statistics.totalRedirects === evidence.snapshots.initial.statistics.totalRedirects + index + 1,
        'independent checkpoint and exactly one redirect per tab');
        const fresh = Object.keys(state.chains).map(Number).filter(id => !evidence.tabIds.includes(id));
        assert.equal(fresh.length, 1); evidence.tabIds.push(fresh[0]);
        assert.equal(state.tabs.find(tab => tab.id === fresh[0])?.status, 'loading', 'unfinished native document');
      }
      await snapshot('beforeStop');
      evidence.heldRequestsAtStop = server.pending;
      evidence.before = await backend.read();
      assert.equal(evidence.before.state, 'running');
      evidence.stopped = await backend.stop();
      await snapshot('stopped');
      // Reads come only from the inert observer/native browser backend. No
      // worker inspection, Options, Popup, runtime message or corrective intent.
      evidence.beforeRelease = await backend.read();
      assert.equal(evidence.beforeRelease.state, 'stopped', 'no accidental wake before the HTTP response');
      evidence.firstReleaseAt = server.release(0);
      await until(read, state => state.tabs.find(tab => tab.id === evidence.tabIds[0])?.url === evidence.blockedUrl &&
        !state.chains[evidence.tabIds[0]], 'first cold chain stops and completes');
      await snapshot('firstBlocked');
      evidence.after = await backend.read();
      assert.equal(evidence.after.state, 'running');
      assert.notEqual(evidence.after.contextId, evidence.before.contextId, 'a new native background realm handled navigation');
      assert.equal(evidence.after.processId, evidence.before.processId, 'same browser process');
      assert.equal(evidence.after.profile, evidence.before.profile, 'same browser profile');
      const second = evidence.tabIds[1];
      assert.deepEqual(evidence.snapshots.firstBlocked.chains[second], evidence.snapshots.beforeStop.chains[second],
        'completing the first tab does not clear or alter the other chain');
      await until(() => server.pending, count => count === 1, 'the other tab awaits its shared HTTP response');
      evidence.secondReleaseAt = server.release(1);
      await until(read, state => evidence.tabIds.every(id => state.tabs.find(tab => tab.id === id)?.url === evidence.blockedUrl) &&
        Object.keys(state.chains).length === 0 && state.statistics.totalBlocked === evidence.snapshots.initial.statistics.totalBlocked + 2,
      'both loops stop once and release their own checkpoints');
      await snapshot('final');
      await backend.finish();
      evidence.navigationErrors = (await Promise.all(navigations)).filter(Boolean);
      requireNavigationRestartEvidence(evidence);
    } finally {
      try {
        if (observer) {
          try { evidence.lastObservation = await read(); }
          finally { await observer.evaluate(removeNavigationRestartObserver); }
        }
      } finally {
        try { await backend?.finish(); await backend?.close(); await attach(e, evidence); }
        finally { e.navigationFixture = null; await server.close(); await Promise.all(navigations); }
      }
    }
  }
}];

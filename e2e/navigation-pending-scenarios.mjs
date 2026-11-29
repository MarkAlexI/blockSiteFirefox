import assert from 'node:assert/strict';
import { startNavigationPendingFixture } from './navigation-pending-fixture.mjs';
import { navigationRestartBackend } from './native-navigation-restart.mjs';
import { inBackground } from './scheduled-expiry-probes.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver, removeNavigationRestartObserver } from './navigation-restart-observer.mjs';
import { installPendingAuthorizationProbe, readPendingAuthorizationProbe, removePendingAuthorizationProbe,
  installPendingPageProbe, readPendingPageProbe } from './navigation-pending-probes.mjs';
import { requireNavigationPendingEvidence } from './navigation-pending-evidence.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, accepts, label) {
  const deadline = Date.now() + 15000; let value;
  do { value = await read(); if (accepts(value)) return value; await delay(100); } while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
const assignment = (listId, daily = false) => ({ listId, disabledByUser: false,
  blockingMode: daily ? 'daily_limit' : 'always', schedule: null, dailyLimit: daily ? { minutes: 10 } : null });

async function run(e, mode) {
  const server = await startNavigationPendingFixture(); e.navigationFixture = server;
  const namespace = e.worker ? 'chrome' : 'browser';
  const evidence = { engine: e.worker ? 'chromium' : 'firefox', mode, requests: server.requests, snapshots: {},
    target: `${server.origin}/pending/target?q=one%20two#target-fragment`,
    newer: `${server.origin}/pending/newer?q=one%20two#newer-fragment` };
  let observer, backend, terminated = false;
  const snapshot = async name => (evidence.snapshots[name] = await observer.evaluate(readNavigationRestartObserver));
  const worker = () => inBackground(e, readPendingAuthorizationProbe);
  try {
    await e.seed({ pro: true, rules: [
      { id: 1131, blockURL: `${server.origin}/pending/source`, redirectURL: evidence.target, category: 'social',
        isWhitelist: false, assignments: [assignment('general')] },
      { id: 1132, blockURL: 'unrelated-pending-budget', redirectURL: '', category: 'social', isWhitelist: false,
        assignments: [assignment('general', true), assignment('list-1', true)] }
    ], rawUsage: { version: 2, usageSeconds: { '1132:general': 123, '1132:list-1': 43 },
      usageRemaindersMs: { '1132:general': 417, '1132:list-1': 991 }, lastSample: null } });
    const control = await e.openOptions(); await e.reconcile(control);
    const installed = await control.evaluate(() => (globalThis.browser || chrome).declarativeNetRequest.getDynamicRules());
    const rule = installed.find(rule => rule.id === 1131);
    assert.equal(rule?.condition.urlFilter, `||${new URL(server.origin).host}/pending/source`);
    assert.equal(new URL(rule.action.redirect.url).searchParams.get('to'), evidence.target);
    evidence.installedRule = rule;
    const base = await control.evaluate(() => (globalThis.browser || chrome).runtime.getURL(''));
    observer = await e.newPage(`${base}manifest.json`); await observer.evaluate(installNavigationRestartObserver);
    backend = await navigationRestartBackend(e, observer); evidence.stopMethod = backend.method;
    await snapshot('initial');
    const positive = await e.newPage(`${server.origin}/pending/source`);
    await until(() => observer.evaluate(readNavigationRestartObserver), s => s.statistics.totalRedirects ===
      evidence.snapshots.initial.statistics.totalRedirects + 1 && Object.keys(s.chains).length === 0 &&
      s.tabs.some(tab => tab.url === evidence.target && tab.status === 'complete'), 'positive redirect counts once and completes');
    // Poll the inert observer across document replacement. Firefox 128 can
    // destroy a BiDi evaluation actor while the positive control commits.
    evidence.positiveUrl = await positive.url();
    assert.equal(evidence.positiveUrl, evidence.target, 'positive native redirect preserves its fragment');
    await snapshot('positive');
    await observer.evaluate(async url => {
      const api = globalThis.browser || chrome, tab = (await api.tabs.query({})).find(tab => tab.url === url);
      await api.tabs.remove(tab.id);
    }, evidence.target);
    await inBackground(e, installPendingAuthorizationProbe, { namespace });
    await snapshot('before');
    const page = await e.newPage(`${server.origin}/pending/source`);
    const gate = await until(worker, p => p.captured, 'native old-document authorization read is held');
    evidence.tabId = gate.native.id;
    await page.evaluate(installPendingPageProbe, { namespace, message: gate.requests[0].message,
      holdFinalRead: mode === 'page-read' });
    await until(worker, p => p.requests.length === 2, 'two real same-document message requests are pending');
    if (mode === 'page-read') {
      await inBackground(e, view => view.__bdPendingAuthorization.release());
      await until(() => page.evaluate(readPendingPageProbe), p => p.entered && p.reply?.success === true,
        'authorization succeeded and the final native tab read is held');
    }
    await observer.evaluate(({ id, url }) => (globalThis.browser || chrome).tabs.update(id, { url }),
      { id: evidence.tabId, url: evidence.newer });
    await until(() => server.pending, n => n === 1, 'newer navigation awaits real response headers');
    evidence.pendingDocument = await until(() => page.evaluate(readPendingPageProbe), p => p.beforeUnload >= 1,
      'native beforeunload precedes the held response and pagehide');
    await snapshot('pending');
    evidence.loading = await until(worker, p => p.loading.some(event => event.tabId === evidence.tabId), 'native same-tab loading boundary');
    if (mode === 'closed-channel') {
      assert.equal((await page.evaluate(readPendingPageProbe)).reply, undefined, 'native response is still pending at stop');
      evidence.stopped = await backend.stop(); terminated = true;
      await until(() => page.evaluate(readPendingPageProbe), p => typeof p.error === 'string' && p.error.length > 0,
        'native worker termination rejects the actual pending channel');
    } else if (mode === 'page-read') {
      await page.evaluate(() => globalThis.__bdPendingPage.release());
      await until(() => page.evaluate(readPendingPageProbe), p => p.returned, 'real final native tab read returns');
    } else {
      await inBackground(e, view => view.__bdPendingAuthorization.release());
      await until(() => page.evaluate(readPendingPageProbe), p => p.reply !== undefined, 'the obsolete authorization is delivered');
    }
    // Let the actual redirect continuation and any native navigation effects run
    // while the replacement HTTP response still cannot commit.
    await delay(100);
    evidence.settledDocument = await page.evaluate(readPendingPageProbe);
    await snapshot('settled'); evidence.pendingAtDecision = server.pending;
    assert.equal(evidence.settledDocument.href, evidence.pendingDocument.href, 'old redirect/fallback did not replace the pending visit');
    assert.equal(server.pending, 1, 'the pending request was not cancelled');
    evidence.releaseAt = server.release();
    await until(() => observer.evaluate(readNavigationRestartObserver), s => Object.keys(s.chains).length === 0 &&
      s.tabs.some(tab => tab.id === evidence.tabId && tab.url === evidence.newer && tab.status === 'complete'),
      'newer native visit commits with its fragment and clears the old checkpoint');
    evidence.finalUrl = await page.url();
    await snapshot('final');
    requireNavigationPendingEvidence(evidence);
  } finally {
    try {
      if (!terminated) await inBackground(e, removePendingAuthorizationProbe, { namespace });
      if (observer) { evidence.lastObservation = await observer.evaluate(readNavigationRestartObserver);
        await observer.evaluate(removeNavigationRestartObserver); }
    } finally {
      try { await backend?.finish(); await backend?.close();
        if (e.testInfo) await e.testInfo.attach('navigation-pending', { contentType: 'application/json', body: JSON.stringify(evidence) });
        else e.result.navigationPending = evidence;
      } finally { e.navigationFixture = null; await server.close(); }
    }
  }
}

export const navigationPendingScenarios = [
  { id: '113', title: 'Navigation pending: a new loading boundary cancels an old authorization without changing budgets', mode: 'authorization' },
  { id: '114', title: 'Navigation pending: a late final tab read cannot replace a newer uncommitted visit', mode: 'page-read' },
  { id: '115', title: 'Navigation pending: native background termination closes the channel without a stale fallback', mode: 'closed-channel' }
].map(({ mode, ...scenario }) => ({ ...scenario, run: e => run(e, mode) }));

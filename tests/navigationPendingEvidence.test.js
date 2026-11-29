import test from 'node:test';
import assert from 'node:assert/strict';
import { requireNavigationPendingEvidence } from '../e2e/navigation-pending-evidence.mjs';

// API-model records validate the oracle; native browser proof is kept in the
// scenario's navigation-pending attachment.
function evidence(mode = 'authorization', engine = 'firefox') {
  const newer = 'http://127.0.0.1:37541/pending/newer?q=one%20two#newer-fragment';
  const target = 'http://127.0.0.1:37541/pending/target?q=one%20two#target-fragment';
  const href = 'moz-extension://owned/redirect.html?from=source&to=' + encodeURIComponent(target);
  const usage = { usageSeconds: { '1132:general': 123, '1132:list-1': 43 },
    usageRemaindersMs: { '1132:general': 417, '1132:list-1': 991 }, lastSample: null };
  const snapshot = (at, redirects, final = false) => ({ at, dailyRuleUsage: structuredClone(usage), chains: {}, events: [],
    statistics: { totalRedirects: redirects, redirectsToday: redirects, totalBlocked: 0, blockedToday: 0, successfulFocusSessions: 5 },
    tabs: [{ id: 10, url: final ? newer : href, status: final ? 'complete' : 'loading',
      ...(engine === 'chromium' && !final ? { pendingUrl: newer } : {}) }] });
  const page = { href, originalHref: href, timeOrigin: 1234.5, beforeUnload: 1, pagehide: 0, reads: [] };
  const settled = { ...page, reply: { success: false, obsolete: true } };
  if (mode === 'page-read') Object.assign(settled, { reply: { success: true, to: target }, returned: true, reads: [{}] });
  if (mode === 'closed-channel') { delete settled.reply; settled.error = 'Native message port closed'; }
  return { mode, engine, newer, target, tabId: 10, positiveUrl: target, pendingDocument: page, settledDocument: settled,
    installedRule: { action: { redirect: { url: href } } }, loading: { loading: [{ tabId: 10 }] },
    stopped: { state: 'stopped', contextId: null }, pendingAtDecision: 1, releaseAt: 7, finalUrl: newer,
    snapshots: { initial: snapshot(1, 0), positive: snapshot(2, 1), before: snapshot(3, 1), pending: snapshot(4, mode === 'page-read' ? 2 : 1),
      settled: snapshot(6, mode === 'page-read' ? 2 : 1), final: snapshot(9, mode === 'page-read' ? 2 : 1, true) },
    requests: [{ path: '/pending/target', status: 200 }, { path: '/pending/newer', status: 200, finishedAt: 8 }] };
}

test('pending evidence accepts native-shaped early, post-authorization and closed-channel records in both engines', () => {
  for (const mode of ['authorization', 'page-read', 'closed-channel']) for (const engine of ['chromium', 'firefox'])
    requireNavigationPendingEvidence(evidence(mode, engine));
});

test('pending evidence rejects unload substitution, another document and a missing loading boundary', () => {
  for (const change of [e => { e.pendingDocument.pagehide = 1; }, e => { e.pendingDocument.beforeUnload = 0; },
    e => { e.settledDocument.timeOrigin++; }, e => { e.loading.loading = []; },
    e => { e.snapshots.pending.tabs[0].url = e.newer; }]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationPendingEvidence(e));
  }
});

test('pending evidence rejects Chromium without its real pendingUrl and a fabricated Firefox pendingUrl', () => {
  for (const engine of ['chromium', 'firefox']) {
    const e = evidence('authorization', engine);
    if (engine === 'chromium') delete e.snapshots.pending.tabs[0].pendingUrl;
    else e.snapshots.pending.tabs[0].pendingUrl = e.newer;
    assert.throws(() => requireNavigationPendingEvidence(e));
  }
});

test('pending evidence rejects zeroed, changed or temporarily corrupted millisecond budgets', () => {
  for (const change of [e => { e.snapshots.initial.dailyRuleUsage.usageSeconds = {}; },
    e => { e.snapshots.final.dailyRuleUsage.usageRemaindersMs['1132:general']++; }, e => {
      const usage = structuredClone(e.snapshots.initial.dailyRuleUsage); usage.lastSample = { timestamp: 5 };
      e.snapshots.final.events.push({ type: 'storage:local', value: { dailyRuleUsage: { newValue: usage } } });
    }]) { const e = evidence(); change(e); assert.throws(() => requireNavigationPendingEvidence(e)); }
});

test('pending evidence rejects extra target hits, a cancelled replacement, stale statistics and lost fragments', () => {
  for (const change of [e => { e.requests.push({ path: '/pending/target' }); }, e => { e.pendingAtDecision = 0; },
    e => { e.requests[1].abortedAt = 5; }, e => { e.snapshots.final.statistics.totalRedirects++; },
    e => { e.finalUrl = e.newer.split('#')[0]; }, e => { e.snapshots.final.chains = { 10: { hops: [] } }; }]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationPendingEvidence(e));
  }
});

test('closed-channel evidence requires an actual rejection and stopped background', () => {
  for (const change of [e => { delete e.settledDocument.error; }, e => { e.settledDocument.reply = { success: false }; },
    e => { e.stopped.state = 'running'; }]) {
    const e = evidence('closed-channel'); change(e); assert.throws(() => requireNavigationPendingEvidence(e));
  }
});

import assert from 'node:assert/strict';

export function requireNavigationPendingEvidence(e) {
  const { initial, positive, before, pending, settled, final } = e.snapshots;
  assert.ok(['authorization', 'page-read', 'closed-channel'].includes(e.mode));
  assert.ok(Number.isInteger(e.tabId) && e.tabId >= 0);
  assert.deepEqual(initial.dailyRuleUsage.usageSeconds, { '1132:general': 123, '1132:list-1': 43 });
  assert.deepEqual(initial.dailyRuleUsage.usageRemaindersMs, { '1132:general': 417, '1132:list-1': 991 });
  const budget = usage => {
    assert.deepEqual(usage.usageSeconds, initial.dailyRuleUsage.usageSeconds);
    assert.deepEqual(usage.usageRemaindersMs, initial.dailyRuleUsage.usageRemaindersMs);
    assert.equal(usage.lastSample, null, 'no unrelated budget owner');
  };
  for (const state of Object.values(e.snapshots)) budget(state.dailyRuleUsage);
  for (const event of final.events) if (event.type === 'storage:local' && event.value.dailyRuleUsage)
    budget(event.value.dailyRuleUsage.newValue);
  assert.equal(e.positiveUrl, e.target, 'native allowed redirect preserves its fragment');
  assert.equal(positive.statistics.totalRedirects - initial.statistics.totalRedirects, 1);
  assert.equal(positive.statistics.totalBlocked, initial.statistics.totalBlocked);
  assert.equal(e.pendingDocument.href, e.pendingDocument.originalHref);
  assert.equal(e.pendingDocument.href, e.installedRule.action.redirect.url, 'actual native redirect document');
  assert.equal(e.pendingDocument.pagehide, 0, 'this is a pending visit, not an unloaded document');
  assert.ok(e.pendingDocument.beforeUnload >= 1, 'native early unload boundary was observed');
  assert.equal(e.settledDocument.href, e.pendingDocument.href);
  assert.equal(e.settledDocument.timeOrigin, e.pendingDocument.timeOrigin, 'same old document during the race');
  assert.equal(e.settledDocument.pagehide, 0);
  const tab = pending.tabs.find(tab => tab.id === e.tabId);
  assert.ok(e.loading.loading.some(event => event.tabId === e.tabId), 'same-tab loading event reached the background');
  assert.equal(tab?.url, e.pendingDocument.href); assert.equal(tab.status, 'loading');
  if (e.engine === 'chromium') assert.equal(tab.pendingUrl, e.newer);
  else assert.equal(Object.hasOwn(tab, 'pendingUrl'), false, 'Firefox has no native pendingUrl');
  const delta = e.mode === 'page-read' ? 1 : 0;
  for (const state of [settled, final]) {
    for (const key of ['totalRedirects', 'redirectsToday']) assert.equal(state.statistics[key] - before.statistics[key], delta);
    for (const key of ['totalBlocked', 'blockedToday', 'successfulFocusSessions']) assert.equal(state.statistics[key], before.statistics[key]);
  }
  if (e.mode === 'authorization') assert.deepEqual(e.settledDocument.reply, { success: false, obsolete: true });
  if (e.mode === 'page-read') {
    assert.equal(e.settledDocument.reply?.success, true);
    assert.equal(e.settledDocument.reply.to, e.target);
    assert.equal(e.settledDocument.returned, true); assert.equal(e.settledDocument.reads.length, 1);
  }
  if (e.mode === 'closed-channel') {
    assert.equal(e.stopped.state, 'stopped'); assert.equal(e.stopped.contextId, null);
    assert.ok(e.settledDocument.error, 'actual native messaging Promise rejected');
    assert.equal(e.settledDocument.reply, undefined);
  } else assert.equal(e.settledDocument.error, undefined);
  assert.equal(e.pendingAtDecision, 1, 'the newer HTTP request was not cancelled by redirect/fallback');
  const newer = e.requests.filter(r => r.path === '/pending/newer');
  assert.equal(newer.length, 1); assert.equal(newer[0].status, 200); assert.equal(newer[0].abortedAt, undefined);
  assert.ok(e.releaseAt >= settled.at && newer[0].finishedAt >= e.releaseAt);
  assert.equal(e.requests.filter(r => r.path === '/pending/target').length, 1, 'only the positive control reached the old target');
  assert.equal(e.requests.some(r => r.path === '/pending/source'), false, 'native DNR intercepted the source');
  assert.equal(e.finalUrl, e.newer, 'newer visit and its fragment survive');
  assert.equal(new URL(e.newer).hash, '#newer-fragment');
  assert.equal(new URL(e.target).hash, '#target-fragment');
  const finalTab = final.tabs.find(tab => tab.id === e.tabId);
  assert.equal(finalTab?.url, e.newer); assert.equal(finalTab.status, 'complete');
  assert.deepEqual(final.chains, {});
}

import assert from 'node:assert/strict';

export function requireNavigationRestartEvidence(e) {
  const { initial, beforeStop, stopped, firstBlocked, final } = e.snapshots;
  const [first, second] = e.tabIds;
  assert.equal(e.tabIds.length, 2);
  assert.ok(e.tabIds.every(id => Number.isInteger(id) && id >= 0));
  assert.notEqual(first, second, 'two distinct native tabIds');
  assert.equal(e.before.state, 'running');
  for (const sample of [e.stopped, e.beforeRelease]) {
    assert.equal(sample.state, 'stopped', 'background is absent before HTTP release');
    assert.equal(sample.contextId, null);
  }
  assert.equal(e.after.state, 'running');
  assert.ok(e.before.contextId !== null && e.after.contextId !== null);
  assert.notEqual(e.after.contextId, e.before.contextId, 'native background identity changed');
  for (const sample of [e.stopped, e.beforeRelease, e.after]) {
    assert.equal(sample.processId, e.before.processId, 'same browser process');
    assert.equal(sample.profile, e.before.profile, 'same browser profile');
  }
  assert.ok(e.beforeRelease.at >= e.stopped.at && e.firstReleaseAt >= e.beforeRelease.at &&
    firstBlocked.at >= e.firstReleaseAt && e.after.at >= firstBlocked.at &&
    e.secondReleaseAt >= e.after.at, 'stopped, release, native recovery, then second release');
  assert.ok(e.heldRequestsAtStop >= 1, 'real HTTP request remains unfinished at stop');
  assert.deepEqual(initial.chains, {});
  assert.deepEqual(Object.keys(beforeStop.chains).map(Number).sort((a,b) => a-b), [...e.tabIds].sort((a,b) => a-b));
  const left = beforeStop.chains[first], right = beforeStop.chains[second];
  assert.equal(left.hops.length, 1); assert.equal(right.hops.length, 1);
  assert.equal(left.hops[0], right.hops[0], 'identical rule/target fingerprints');
  assert.equal(left.fingerprint, left.hops[0]); assert.equal(right.fingerprint, right.hops[0]);
  assert.ok(left.document && right.document); assert.notEqual(left.document, right.document);
  assert.equal(left.blocked, false); assert.equal(right.blocked, false);
  for (const id of e.tabIds) assert.equal(beforeStop.tabs.find(tab => tab.id === id)?.status, 'loading');
  assert.deepEqual(stopped.chains, beforeStop.chains, 'session checkpoints survive background destruction');
  assert.deepEqual(firstBlocked.chains, { [second]: right }, 'first completion preserves only the other unfinished chain');
  assert.equal(firstBlocked.tabs.find(tab => tab.id === first)?.url, e.blockedUrl);
  assert.equal(firstBlocked.tabs.find(tab => tab.id === second)?.status, 'loading');
  assert.deepEqual(final.chains, {});
  for (const id of e.tabIds) {
    const tab = final.tabs.find(tab => tab.id === id);
    assert.equal(tab?.url, e.blockedUrl); assert.equal(tab.status, 'complete');
  }
  const budget = usage => {
    assert.deepEqual(usage.usageSeconds, initial.dailyRuleUsage.usageSeconds, 'unrelated whole-second budgets are unchanged');
    assert.deepEqual(usage.usageRemaindersMs, initial.dailyRuleUsage.usageRemaindersMs, 'unrelated millisecond remainders are unchanged');
    assert.equal(usage.lastSample, null, 'no unrelated budget owner was created');
  };
  for (const [state, blocks] of [[beforeStop,0], [stopped,0], [firstBlocked,1], [final,2]]) {
    budget(state.dailyRuleUsage);
    for (const key of ['totalRedirects','redirectsToday']) assert.equal(state.statistics[key] - initial.statistics[key], 2, 'exactly two redirects');
    for (const key of ['totalBlocked','blockedToday']) assert.equal(state.statistics[key] - initial.statistics[key], blocks, 'one terminal block per tab');
    assert.equal(state.statistics.successfulFocusSessions, initial.statistics.successfulFocusSessions);
  }
  // Also reject a temporary loss/change later repaired before the final read.
  for (const event of final.events) {
    if (event.type === 'storage:local' && event.value.dailyRuleUsage) budget(event.value.dailyRuleUsage.newValue);
  }
  assert.ok(beforeStop.events.some(event => event.type === 'storage:session' &&
    Object.keys(event.value.redirectNavigationChainsV1?.newValue || {}).length === 2), 'passive session trace observed both checkpoints');
  assert.equal(firstBlocked.events.some(event => event.type === 'alarm' && event.at >= e.stopped.at), false,
    'no competing alarm warmed the background during the cold navigation');
  assert.equal(e.requests.filter(request => request.path === '/restart/shared').length, 2, 'no repeated target request after restart');
  assert.deepEqual(e.requests.filter(request => request.status === 301).map(request => request.path), ['/restart/shared','/restart/shared']);
  assert.deepEqual(e.requests.filter(request => request.status === 302).map(request => request.path), ['/restart/bridge/0','/restart/bridge/1']);
  assert.equal(e.requests.some(request => request.status === 508), false, 'fixture safety stop cannot pass as protection');
  assert.deepEqual(e.navigationErrors, []);
}

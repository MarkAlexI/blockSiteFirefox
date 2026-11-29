import assert from 'node:assert/strict';

export function requireNavigationLongEvidence(e) {
  assert.equal(e.length, 40, 'R07 measures forty distinct installed targets');
  assert.deepEqual(e.cases.map(item => item.mode), ['safe', 'loop']);
  const expectedSeconds = { '116999:general': 123, '116999:list-1': 43 };
  const expectedRemainders = { '116999:general': 417, '116999:list-1': 991 };
  const budget = usage => {
    assert.deepEqual(usage?.usageSeconds, expectedSeconds, 'unrelated whole-second budgets unchanged');
    assert.deepEqual(usage?.usageRemaindersMs, expectedRemainders, 'unrelated millisecond remainders unchanged');
    assert.equal(usage.lastSample, null, 'no unrelated foreground budget owner');
  };
  for (const item of e.cases) {
    assert.ok(Number.isInteger(item.tabId) && item.tabId >= 0);
    assert.equal(item.targets.length, e.length);
    assert.equal(new Set(item.targets).size, e.length);
    assert.equal(item.checkpoints.length, e.length, 'every hop observed while real response headers were held');
    assert.deepEqual(item.initial.chains, {}, 'a new completed visit starts independently');
    budget(item.initial.dailyRuleUsage);
    const expectedHops = item.targets.map((to, i) => {
      assert.equal(new URL(to).hash, `#hop-${String(i).padStart(2, '0')}%2Ffragment`, 'every authorized target retains its fragment');
      return JSON.stringify([item.sources[i], to]);
    });
    assert.equal(new Set(item.checkpoints.map(state => state.chains[item.tabId]?.document)).size, e.length,
      'forty native redirect documents, not repeated calls from one document');
    for (const [i, state] of item.checkpoints.entries()) {
      const chain = state.chains[item.tabId];
      assert.deepEqual(Object.keys(state.chains), [String(item.tabId)], 'one owned chain');
      assert.deepEqual(chain.hops, expectedHops.slice(0, i + 1), 'no arbitrary cap or early checkpoint reset');
      assert.equal(chain.fingerprint, expectedHops[i]);
      assert.equal(chain.blocked, false, 'a distinct target is allowed');
      assert.ok(chain.document);
      assert.equal(state.tabs.find(tab => tab.id === item.tabId)?.status, 'loading');
      budget(state.dailyRuleUsage);
      for (const key of ['totalRedirects', 'redirectsToday']) {
        assert.equal(state.statistics[key] - item.initial.statistics[key], i + 1, 'one count per authorized hop');
      }
      for (const key of ['totalBlocked', 'blockedToday']) {
        assert.equal(state.statistics[key], item.initial.statistics[key], 'no block before a repeated pair');
      }
    }
    const final = item.final;
    const tab = final.tabs.find(tab => tab.id === item.tabId);
    assert.equal(tab?.url, item.mode === 'safe' ? e.landing : e.blockedUrl);
    assert.equal(tab.status, 'complete');
    assert.deepEqual(final.chains, {}, 'native completion releases its own checkpoint');
    budget(final.dailyRuleUsage);
    for (const key of ['totalRedirects', 'redirectsToday']) {
      assert.equal(final.statistics[key] - item.initial.statistics[key], e.length, 'repeated pair adds no redirect');
    }
    for (const key of ['totalBlocked', 'blockedToday']) {
      assert.equal(final.statistics[key] - item.initial.statistics[key], item.mode === 'loop' ? 1 : 0,
        'one terminal loop block, no false positive on safe completion');
    }
    assert.equal(final.statistics.successfulFocusSessions, item.initial.statistics.successfulFocusSessions);
    for (const event of final.events) {
      if (event.type === 'storage:local' && event.value.dailyRuleUsage) budget(event.value.dailyRuleUsage.newValue);
    }
    assert.deepEqual(item.navigationErrors, []);
    const responses = e.requests.filter(request => request.mode === item.mode);
    assert.equal(responses.length, e.length, 'no repeated target reaches the HTTP server');
    assert.deepEqual(responses.map(request => request.step), Array.from({ length: e.length }, (_, i) => i));
    assert.deepEqual(responses.map(request => request.status), Array.from({ length: e.length }, (_, i) => i % 2 ? 302 : 301));
    assert.ok(responses.every(request => request.finishedAt), 'all real HTTP redirects completed');
    for (const [i, response] of responses.entries()) {
      assert.ok(response.at <= item.checkpoints[i].at && item.checkpoints[i].at <= response.finishedAt,
        'checkpoint observed between the real request and response completion');
    }
  }
  assert.equal(e.requests.some(request => request.status === 508), false, 'fixture safety stop is not enforcement');
  assert.equal(e.requests.some(request => /\/blocked\//.test(request.path)), false, 'installed DNR intercepts protected URLs');
  assert.ok(e.landing.endsWith('?encoded=a%2Fb#final%2Ffragment'), 'safe final URL retains query and fragment');
}

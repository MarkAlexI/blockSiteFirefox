import assert from 'node:assert/strict';

export function requireNavigationCompletionTransport(e) {
  const protocol = new URL(e.urls.start).protocol;
  assert.ok(['http:', 'https:'].includes(protocol));
  assert.equal(e.transport.protocol, protocol);
  assert.equal(e.transport.origin, new URL(e.urls.start).origin);
  for (const url of Object.values(e.urls)) assert.equal(new URL(url).origin, e.transport.origin,
    'every protected source, target and revisit uses the selected transport');
  assert.ok(e.requests.length > 0, 'actual server requests are required');
  if (protocol === 'https:') {
    assert.match(e.transport.tls?.certificateSha256, /^[0-9a-f]{64}$/);
    assert.match(e.transport.tls?.caSha256, /^[0-9a-f]{64}$/);
    assert.match(e.transport.tls?.spki, /^[A-Za-z0-9+/]{43}=$/);
  } else assert.equal(e.transport.tls, null);
  for (const request of e.requests) {
    assert.equal(request.encrypted, protocol === 'https:', 'native transport is measured at the server socket');
    if (protocol === 'https:') assert.match(request.tlsProtocol, /^TLSv1\.[23]$/);
    else assert.equal(request.tlsProtocol, null);
  }
}

export function requireNavigationCompletionEvidence(e) {
  requireNavigationCompletionTransport(e);
  assert.equal(e.provenance?.manifestUnchanged, true);
  assert.equal(e.provenance?.workerBodyUnchanged, true);
  assert.deepEqual(e.provenance.changes, ['scripts/service_worker.js', 'scripts/r09-completion-gate.js']);
  assert.ok(Number.isInteger(e.tabId));
  const s = e.snapshots, initial = s.initial;
  const expected = { initial: [0, 0], webHeld: [1, 0], webSpaHeld: [1, 0], webReleased: [1, 0],
    webRevisited: [2, 0], staleOldHeld: [2, 0], loopHeld: [3, 0], staleReleased: [3, 0],
    firstBlocked: [3, 1], revisitHeld: [4, 1], final: [4, 2] };
  assert.deepEqual(Object.keys(s), Object.keys(expected), 'all native boundaries are measured');
  const budget = usage => {
    assert.deepEqual(usage?.usageSeconds, { '1189:general': 123, '1189:list-1': 43 });
    assert.deepEqual(usage?.usageRemaindersMs, { '1189:general': 417, '1189:list-1': 991 });
    assert.equal(usage.lastSample, null, 'an unrelated Daily Limit never acquires this page');
  };
  for (const [name, [redirects, blocks]] of Object.entries(expected)) {
    const state = s[name]; budget(state.dailyRuleUsage);
    for (const key of ['totalRedirects', 'redirectsToday']) assert.equal(state.statistics[key] - initial.statistics[key], redirects, name);
    for (const key of ['totalBlocked', 'blockedToday']) assert.equal(state.statistics[key] - initial.statistics[key], blocks, name);
    assert.equal(state.statistics.successfulFocusSessions, initial.statistics.successfulFocusSessions);
    assert.deepEqual(state.probe.events.filter(event => event.kind === 'error'), [], 'the real handler settled without error');
    if (['webHeld', 'webSpaHeld', 'loopHeld', 'staleReleased', 'revisitHeld'].includes(name)) {
      assert.deepEqual(Object.keys(state.chains), [String(e.tabId)], 'only this tab owns the unfinished chain');
      const web = name.startsWith('web'), chain = state.chains[e.tabId];
      assert.deepEqual(chain.hops, [JSON.stringify([web ? e.urls.sourceWeb : e.urls.sourceLoop, web ? e.urls.web : e.urls.loop])]);
      assert.equal(chain.fingerprint, chain.hops[0]); assert.equal(chain.blocked, false); assert.ok(chain.document);
    } else assert.deepEqual(state.chains, {}, `${name}: completion really releases its checkpoint`);
  }
  for (const [id, target] of [[1181, e.urls.web], [1182, e.urls.loop]]) {
    const rule = e.installed.find(rule => rule.id === id);
    assert.deepEqual(rule?.condition.resourceTypes, ['main_frame']); assert.equal(rule.action.type, 'redirect');
    const page = new URL(rule.action.redirect.url);
    assert.equal(page.pathname, '/redirect.html'); assert.equal(page.searchParams.get('to'), target);
  }
  const verifyRelease = (before, after, expectedUrls, token) => {
    const ids = before.probe.held; assert.ok(ids.length, 'real completion delivery was held');
    assert.equal(before.probe.plan.token, token);
    for (const id of ids) {
      const native = before.probe.events.find(event => event.id === id && event.kind === 'native');
      assert.equal(native?.tabId, e.tabId); assert.equal(native?.token, token);
      assert.equal(native?.change.status, 'complete'); assert.ok(expectedUrls.includes(native?.tab.url));
      assert.ok(before.probe.events.some(event => event.id === id && event.kind === 'held'));
      assert.equal(before.probe.events.some(event => event.id === id && event.kind === 'delivered'), false);
      const released = after.probe.events.findIndex(event => event.kind === 'release' && event.ids.includes(id));
      const delivered = after.probe.events.findIndex(event => event.id === id && event.kind === 'delivered');
      const settled = after.probe.events.findIndex(event => event.id === id && event.kind === 'settled');
      assert.ok(released >= 0 && released < delivered && delivered < settled, 'the same native callback was processed after release');
      assert.equal(after.probe.events.filter(event => event.id === id && event.kind === 'delivered').length, 1);
    }
    assert.deepEqual(after.probe.held, []);
  };
  verifyRelease(s.webHeld, s.webReleased, [e.urls.web], 'web-spa-completion');
  verifyRelease(s.webSpaHeld, s.webReleased, [e.urls.web, e.urls.spa], 'web-spa-completion');
  verifyRelease(s.staleOldHeld, s.staleReleased, [e.urls.old], 'stale-native-completion');
  assert.deepEqual(s.webSpaHeld.chains, s.webHeld.chains);
  assert.deepEqual(s.staleReleased.chains, s.loopHeld.chains, 'old native completion cannot clear a newer guard');
  for (const name of ['loopHeld', 'staleReleased', 'revisitHeld']) {
    assert.equal(s[name].tabs.find(tab => tab.id === e.tabId)?.status, 'loading');
  }
  assert.notEqual(s.revisitHeld.chains[e.tabId].document, s.loopHeld.chains[e.tabId].document, 'a new native redirect document owns the revisit');
  assert.equal(e.spaDocument.before.href, e.urls.web); assert.equal(e.spaDocument.after.href, e.urls.spa);
  assert.equal(e.spaDocument.before.timeOrigin, e.spaDocument.after.timeOrigin, 'SPA is the same actual document');
  assert.equal(e.revisitedDocument.href, e.urls.web);
  assert.notEqual(e.revisitedDocument.timeOrigin, e.spaDocument.before.timeOrigin, 'the JS revisit is a new actual document');
  assert.deepEqual(e.scriptNavigations.map(command => command.from), [e.urls.spa, e.urls.old, e.blockedUrl]);
  assert.deepEqual(e.scriptNavigations.map(command => command.to), [
    `${e.urls.sourceWeb}?entry=js#revisit%2Ffragment`, `${e.urls.sourceLoop}#entry%2Ffragment`,
    `${e.urls.sourceLoop}#manual-revisit%2Ffragment`]);
  assert.equal(s.final.tabs.find(tab => tab.id === e.tabId)?.url, e.blockedUrl);
  const path = url => new URL(url).pathname;
  assert.equal(e.requests.filter(r => r.path === path(e.urls.web)).length, 2, 'SPA makes no document request; the JS revisit does');
  const returns = e.requests.filter(r => r.path === path(e.urls.loop));
  assert.equal(returns.length, 2, 'one real target request per independent loop visit');
  assert.deepEqual(returns.map(r => r.status), [302, 302]);
  for (const [i, request] of returns.entries()) {
    assert.equal(request.location, `${e.urls.sourceLoop}#return%2Ffragment`);
    assert.ok(request.at <= s[i ? 'revisitHeld' : 'loopHeld'].at);
    assert.ok(s[i ? 'revisitHeld' : 'staleReleased'].at <= request.releasedAt && request.releasedAt <= request.finishedAt);
  }
  assert.equal(e.requests.some(r => r.status === 508 || r.path.startsWith('/r09/protected/')), false);
  for (const event of e.events) if (event.type === 'storage:local' && event.value.dailyRuleUsage) budget(event.value.dailyRuleUsage.newValue);
  for (const event of e.events.slice(s.loopHeld.eventCount, s.staleReleased.eventCount)) {
    const change = event.type === 'storage:session' && event.value.redirectNavigationChainsV1;
    if (change) assert.deepEqual(change.newValue?.[e.tabId], s.loopHeld.chains[e.tabId], 'no transient clear hidden by a final read');
  }
}

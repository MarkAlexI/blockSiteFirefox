import assert from 'node:assert/strict';

export const traceUsage = Object.freeze({ usageSeconds: { '1229:general': 123, '1229:list-1': 43, '1222:list-1': 60 },
  usageRemaindersMs: { '1229:general': 417, '1229:list-1': 991 } });
export function requireTraceUsage(value) {
  assert.deepEqual(value.usageSeconds, traceUsage.usageSeconds);
  assert.deepEqual(value.usageRemaindersMs, traceUsage.usageRemaindersMs);
  assert.equal(value.lastSample, null);
}
export function traceDocumentIdSupport(userAgent) {
  const firefox = /Firefox\/(\d+)/.exec(userAgent), chrome = /(?:Chrome|Chromium)\/(\d+)/.exec(userAgent);
  assert.ok(firefox || chrome, 'identified native engine required');
  return firefox ? Number(firefox[1]) >= 153 : Number(chrome[1]) >= 106;
}
const withoutHash = value => { const url = new URL(value); url.hash = ''; return url.href; };

export function requireNavigationTrace(e) {
  assert.equal(e.provenance.manifestOnlyAddedPermission, true);
  assert.equal(e.provenance.allOtherRuntimeBytesUnchanged, true);
  assert.deepEqual(e.provenance.addedPermissions, ['webRequest', 'webNavigation']);
  assert.equal(e.provenance.sourceWorkerSha256, e.provenance.testWorkerSha256);
  assert.equal(e.journal.overflow, false);
  assert.equal(e.observer.listeners, 11);
  for (const row of e.journal.events) {
    assert.ok(Number.isFinite(row.receivedAt));
    if (row.source === 'request' || row.source === 'navigation') assert.ok(Number.isFinite(row.details.timeStamp));
  }
  const documentIds = traceDocumentIdSupport(e.observer.userAgent), initial = e.cases[0].before.statistics;
  assert.deepEqual(e.cases.map(item => item.entry.reason), ['always', 'daily_limit']);
  for (const [index, item] of e.cases.entries()) {
    const { entry, snapshots: s } = item, tabId = s.old.tab.id;
    assert.notEqual(new URL(entry.oldUrl).hostname, new URL(entry.nextUrl).hostname);
    assert.equal(item.beaconAccepted, true); assert.equal(item.pendingAtNext, true); assert.equal(item.pendingAtBlocked, true);
    for (const state of [item.before, item.afterBlocked, item.afterLate]) {
      requireTraceUsage(state.usage);
      assert.equal(state.statistics.totalRedirects, initial.totalRedirects);
      assert.equal(state.statistics.successfulFocusSessions, initial.successfulFocusSessions);
      assert.deepEqual(state.installed.map(rule => rule.id).sort((a, b) => a - b), [1221, 1222]);
      for (const rule of state.installed) assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    }
    assert.equal(item.before.statistics.totalBlocked, initial.totalBlocked + index);
    assert.equal(item.afterBlocked.statistics.totalBlocked, initial.totalBlocked + index + 1);
    assert.deepEqual(item.afterLate.statistics, item.afterBlocked.statistics, 'late old-document request has no accounting effect');
    for (const snapshot of Object.values(s)) {
      assert.equal(snapshot.tab.id, tabId);
      assert.equal(snapshot.tab.url, snapshot.document.url);
      assert.ok(Number.isFinite(snapshot.document.timeOrigin) && snapshot.document.timeOrigin > 0);
      if (new URL(snapshot.document.url).protocol === 'chrome-extension:') {
        assert.equal(snapshot.frameId, undefined); assert.equal(snapshot.documentId, undefined);
      } else {
        assert.equal(snapshot.frameId, 0);
        if (documentIds) assert.ok(typeof snapshot.documentId === 'string' && snapshot.documentId.length > 0);
      }
    }
    for (const [name, url] of [['old', entry.oldUrl], ['next', entry.nextUrl], ['history', entry.spaUrl], ['hash', entry.hashUrl]]) {
      assert.equal(s[name].document.url, url); assert.ok(s[name].document.token);
      assert.equal(s[name].document.role, name === 'old' ? 'old' : 'next');
    }
    assert.notEqual(s.old.document.timeOrigin, s.next.document.timeOrigin);
    assert.notEqual(s.old.document.token, s.next.document.token);
    if (documentIds) assert.notEqual(s.old.documentId, s.next.documentId, 'frame 0 is not a document identity');
    for (const name of ['history', 'hash']) for (const key of ['timeOrigin', 'token'])
      assert.equal(s[name].document[key], s.next.document[key], 'same-document history/hash retains the document');
    if (documentIds) for (const name of ['history', 'hash']) assert.equal(s[name].documentId, s.next.documentId);
    const blocked = new URL(s.blocked.document.url), base = new URL(e.extensionBaseUrl);
    assert.equal(blocked.protocol, base.protocol); assert.equal(blocked.hostname, base.hostname);
    assert.equal(blocked.pathname, '/blocked.html'); assert.equal(blocked.searchParams.get('reason'), entry.reason);
    assert.ok(s.blocked.document.heading);
    assert.notEqual(s.blocked.document.timeOrigin, s.hash.document.timeOrigin);
    if (documentIds && blocked.protocol !== 'chrome-extension:') assert.notEqual(s.blocked.documentId, s.hash.documentId);
    assert.deepEqual(s.afterLate, s.blocked, 'the old response cannot replace the current blocked document');
    const events = e.journal.events, find = (source, event, url) => events.filter(row => row.source === source &&
      row.event === event && row.details.tabId === tabId && (source === 'request'
        ? withoutHash(row.details.url) === withoutHash(url) : row.details.url === url));
    for (const [name, url] of [['old', entry.oldUrl], ['next', entry.nextUrl]]) {
      const requests = find('request', 'onBeforeRequest', withoutHash(url)); assert.equal(requests.length, 1);
      assert.equal(requests[0].details.type, 'main_frame'); assert.equal(requests[0].details.frameId, 0);
      assert.equal(requests[0].details.parentFrameId, -1);
      const committed = find('navigation', 'onCommitted', url); assert.equal(committed.length, 1);
      assert.equal(committed[0].details.frameId, 0);
      if (documentIds) assert.equal(committed[0].details.documentId, s[name].documentId);
      assert.ok(events.some(row => row.source === 'tabs' && row.details.tabId === tabId &&
        row.details.changeInfo.url === url), 'native tabs URL observation');
    }
    for (const [event, name, url] of [['onHistoryStateUpdated', 'history', entry.spaUrl],
      ['onReferenceFragmentUpdated', 'hash', entry.hashUrl]]) {
      const rows = find('navigation', event, url); assert.equal(rows.length, 1); assert.equal(rows[0].details.frameId, 0);
      if (documentIds) assert.equal(rows[0].details.documentId, s[name].documentId);
      assert.equal(find('request', 'onBeforeRequest', withoutHash(url)).length, 0, 'same-document URL has no main HTTP request');
    }
    const beacon = events.filter(row => row.source === 'request' && row.details.url === entry.beaconUrl);
    const started = beacon.filter(row => row.event === 'onBeforeRequest'), finished = beacon.filter(row => row.event === 'onCompleted');
    assert.equal(started.length, 1); assert.equal(finished.length, 1);
    assert.equal(beacon.some(row => row.event === 'onErrorOccurred'), false);
    assert.equal(started[0].details.tabId, tabId); assert.equal(started[0].details.frameId, 0);
    assert.equal(started[0].details.method, 'POST'); assert.equal(started[0].phase, `${entry.reason}:old`);
    assert.equal(finished[0].details.requestId, started[0].details.requestId);
    assert.equal(finished[0].details.statusCode, 204); assert.equal(finished[0].phase, `${entry.reason}:late-release`);
    if (documentIds) for (const row of [started[0], finished[0]]) assert.equal(row.details.documentId, s.old.documentId,
      'the late subrequest belongs to the old document, not the new document in frame 0');
    const hits = e.requests.filter(row => row.caseId === entry.caseId);
    assert.equal(hits.length, 3);
    for (const kind of ['old', 'next', 'beacon']) {
      const records = hits.filter(row => row.kind === kind); assert.equal(records.length, 1);
      assert.equal(records[0].status, kind === 'beacon' ? 204 : 200); assert.equal(records[0].abortedAt, undefined);
      assert.equal(records[0].method, kind === 'beacon' ? 'POST' : 'GET');
      assert.equal(records[0].url, withoutHash(entry[`${kind === 'next' ? 'next' : kind}Url`]));
    }
  }
  assert.equal(e.requests.some(row => row.kind === 'forbidden'), false);
  for (const event of e.storageEvents) if (event.type === 'storage:local' && event.value.dailyRuleUsage)
    requireTraceUsage(event.value.dailyRuleUsage.newValue);
  // API clocks are kept raw. No cross-API timestamp comparison or total order.
}

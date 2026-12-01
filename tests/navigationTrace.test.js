import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createNavigationTraceRuntime } from '../e2e/navigation-trace-runtime.mjs';
import { startNavigationTraceFixture } from '../e2e/navigation-trace-fixture.mjs';
import { installNavigationTraceObserver, setNavigationTracePhase, readNavigationTraceObserver,
  removeNavigationTraceObserver, blockedNavigationTraceSnapshot } from '../e2e/navigation-trace-observer.mjs';
import { traceUsage, traceDocumentIdSupport, requireNavigationTrace } from '../e2e/navigation-trace-evidence.mjs';

test('navigation trace permissions exist only in a disposable manifest with the exact source worker', async () => {
  const source = fileURLToPath(new URL('..', import.meta.url)), bytes = await readFile(new URL('../manifest.json', import.meta.url));
  const runtime = await createNavigationTraceRuntime(source);
  try {
    const before = JSON.parse(bytes), after = JSON.parse(await readFile(`${runtime.directory}/manifest.json`));
    assert.deepEqual(after, { ...before, permissions: [...before.permissions, 'webRequest', 'webNavigation'] });
    assert.deepEqual(await readFile(new URL('../manifest.json', import.meta.url)), bytes);
    assert.deepEqual(await readFile(`${runtime.directory}/scripts/service_worker.js`),
      await readFile(new URL('../scripts/service_worker.js', import.meta.url)));
    assert.deepEqual(runtime.provenance.changes, ['manifest.json']);
    assert.deepEqual(runtime.provenance.addedPermissions, ['webRequest', 'webNavigation']);
    assert.equal(runtime.provenance.allOtherRuntimeBytesUnchanged, true);
  } finally { await runtime.close(); }
  await assert.rejects(stat(runtime.directory), { code: 'ENOENT' });
});

test('cross-site HTTP fixture holds a real POST until explicitly released after the next document', async () => {
  const fixture = await startNavigationTraceFixture();
  const fetch = (url, method = 'GET') => new Promise((resolve, reject) => {
    const req = request(url, { method, agent: false }, res => {
      let body = ''; res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }); req.on('error', reject); req.end(method === 'POST' ? 'owned beacon' : undefined);
  });
  try {
    const entry = fixture.createCase('always');
    assert.notEqual(new URL(entry.oldUrl).hostname, new URL(entry.nextUrl).hostname);
    for (const [url, link] of [[entry.oldUrl, entry.nextUrl], [entry.nextUrl, entry.targetUrl]]) {
      const result = await fetch(url); assert.equal(result.status, 200);
      assert.equal(result.headers['cache-control'], 'no-store'); assert.ok(result.body.includes(link));
    }
    const late = fetch(entry.beaconUrl, 'POST');
    for (let i = 0; !fixture.beaconPending(entry.caseId) && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fixture.beaconPending(entry.caseId), true);
    assert.equal(fixture.requests.at(-1).finishedAt, undefined);
    fixture.releaseBeacon(entry.caseId); assert.equal((await late).status, 204);
    assert.equal(fixture.beaconPending(entry.caseId), false);
    assert.equal((await fetch(`${fixture.origins.old}/unknown`)).status, 404);
    assert.equal(fixture.owns(new URL('https://example.com')), false);
    assert.ok(fixture.requests.every(record => !record.abortedAt));
  } finally { await fixture.close(); await fixture.close(); }
});

test('three passive observers preserve native fields, independent clocks and explicit phase barriers', async () => {
  const events = [], createEvent = () => {
    const event = { listeners: [], addListener(fn, filter, extras) { assert.equal(extras, undefined); event.listeners.push(fn); },
      removeListener(fn) { event.listeners = event.listeners.filter(value => value !== fn); } };
    events.push(event); return event;
  };
  let ready = false;
  const api = { runtime: { async getPlatformInfo() { ready = true; } }, webRequest: {}, webNavigation: {}, tabs: { onUpdated: createEvent() } };
  for (const name of ['onBeforeRequest', 'onCompleted', 'onErrorOccurred']) api.webRequest[name] = createEvent();
  for (const name of ['onBeforeNavigate', 'onCommitted', 'onDOMContentLoaded', 'onCompleted',
    'onHistoryStateUpdated', 'onReferenceFragmentUpdated', 'onErrorOccurred']) api.webNavigation[name] = createEvent();
  const context = vm.createContext({ chrome: api, URL, structuredClone, Date, navigator: { userAgent: 'Firefox/128.0' } });
  const setup = await vm.runInContext(`(${installNavigationTraceObserver.toString()})({origins:['http://127.0.0.1:23456'],base:'moz-extension://owned'})`, context);
  assert.equal(setup.listeners, 11); assert.equal(ready, true);
  vm.runInContext(`(${setNavigationTracePhase.toString()})('always:late-release')`, context);
  const native = { tabId: 7, frameId: 0, parentFrameId: -1, documentId: 'old-native-id', requestId: 'native-request',
    url: 'http://127.0.0.1:23456/h07/owned/beacon', method: 'POST', type: 'ping', timeStamp: 7 };
  api.webRequest.onCompleted.listeners[0](native); native.documentId = 'mutated-after-delivery';
  api.webNavigation.onCommitted.listeners[0]({ tabId: 7, frameId: 0, url: native.url, documentId: 'new-native-id', timeStamp: 2 });
  api.tabs.onUpdated.listeners[0](7, { url: native.url, status: 'complete' }, { url: native.url, status: 'complete' });
  api.webRequest.onCompleted.listeners[0]({ ...native, url: 'https://unrelated.invalid' });
  const journal = vm.runInContext(`(${readNavigationTraceObserver.toString()})()`, context);
  assert.equal(journal.events.length, 3); assert.equal(journal.events[0].details.documentId, 'old-native-id');
  assert.deepEqual(journal.events.map(row => row.source), ['request', 'navigation', 'tabs']);
  assert.equal(journal.events[0].details.timeStamp, 7); assert.equal(journal.events[1].details.timeStamp, 2);
  assert.ok(journal.events.every(row => row.phase === 'always:late-release'));
  vm.runInContext(`(${removeNavigationTraceObserver.toString()})()`, context);
  assert.ok(events.every(event => event.listeners.length === 0));
});

function model(userAgent = 'Chrome/136.0') {
  const usage = () => ({ ...structuredClone(traceUsage), lastSample: null });
  const statistics = totalBlocked => ({ totalBlocked, totalRedirects: 0, successfulFocusSessions: 0 });
  const installed = [1221, 1222].map(id => ({ id, condition: { resourceTypes: ['main_frame'] } }));
  const state = blocks => ({ usage: usage(), statistics: statistics(blocks), installed: structuredClone(installed) });
  const e = { provenance: { manifestOnlyAddedPermission: true, allOtherRuntimeBytesUnchanged: true,
    addedPermissions: ['webRequest', 'webNavigation'], sourceWorkerSha256: 'same', testWorkerSha256: 'same' },
    observer: { userAgent, listeners: 11 }, extensionBaseUrl: userAgent.startsWith('Chrome/') ? 'chrome-extension://owned' : 'moz-extension://owned',
    journal: { overflow: false, events: [] },
    requests: [], cases: [], storageEvents: [] };
  const modern = traceDocumentIdSupport(userAgent);
  const emit = (source, event, details, phase) => e.journal.events.push({ source, event, details, phase, receivedAt: 5 });
  for (const [index, reason] of ['always', 'daily_limit'].entries()) {
    const caseId = `case-${index}`, tabId = 10 + index;
    const entry = { reason, caseId, oldUrl: `http://127.0.0.1:23456/h07/${caseId}/old#old%2Ffragment`,
      nextUrl: `http://127.0.0.2:23457/h07/${caseId}/next#next%2Ffragment`,
      spaUrl: `http://127.0.0.2:23457/h07/${caseId}/spa#history%2Ffragment`,
      hashUrl: `http://127.0.0.2:23457/h07/${caseId}/spa#hash%2Ffragment`,
      beaconUrl: `http://127.0.0.1:23456/h07/${caseId}/beacon`, targetUrl: `http://127.0.0.1:23456/h07-blocked/${reason}` };
    const doc = (name, url, timeOrigin) => ({ tab: { id: tabId, url, status: 'complete' }, frameId: 0,
      ...(modern ? { documentId: `${caseId}-${name}` } : {}),
      document: { url, timeOrigin, token: name === 'blocked' ? null : `${caseId}-${name}`, role: name === 'blocked' ? null : name,
        heading: name === 'blocked' ? 'Blocked' : null } });
    const old = doc('old', entry.oldUrl, 1000), next = doc('next', entry.nextUrl, 2000);
    const history = structuredClone(next), hash = structuredClone(next);
    for (const [value, url] of [[history, entry.spaUrl], [hash, entry.hashUrl]]) { value.tab.url = url; value.document.url = url; }
    const blocked = doc('blocked', `${e.extensionBaseUrl}/blocked.html?reason=${reason}`, 3000);
    if (userAgent.startsWith('Chrome/')) { delete blocked.frameId; delete blocked.documentId; }
    e.cases.push({ entry, before: state(index), afterBlocked: state(index + 1), afterLate: state(index + 1), beaconAccepted: true,
      pendingAtNext: true, pendingAtBlocked: true, snapshots: { old, next, history, hash, blocked, afterLate: structuredClone(blocked) } });
    for (const [name, snapshot, url] of [['old', old, entry.oldUrl], ['next', next, entry.nextUrl]]) {
      const requestUrl = url.split('#')[0];
      emit('request', 'onBeforeRequest', { tabId, url: userAgent.startsWith('Firefox/') ? url : requestUrl, type: 'main_frame', frameId: 0, parentFrameId: -1, timeStamp: 7 });
      emit('navigation', 'onCommitted', { tabId, frameId: 0, url, ...(modern ? { documentId: snapshot.documentId } : {}), timeStamp: 2 });
      emit('tabs', 'onUpdated', { tabId, changeInfo: { url } });
      e.requests.push({ caseId, kind: name, url: requestUrl, method: 'GET', status: 200 });
    }
    for (const [event, url] of [['onHistoryStateUpdated', entry.spaUrl], ['onReferenceFragmentUpdated', entry.hashUrl]])
      emit('navigation', event, { tabId, url, frameId: 0, ...(modern ? { documentId: next.documentId } : {}), timeStamp: 1 });
    const beacon = { tabId, frameId: 0, url: entry.beaconUrl, requestId: `beacon-${index}`, method: 'POST',
      ...(modern ? { documentId: old.documentId } : {}), timeStamp: 3 };
    emit('request', 'onBeforeRequest', beacon, `${reason}:old`);
    emit('request', 'onCompleted', { ...beacon, statusCode: 204 }, `${reason}:late-release`);
    e.requests.push({ caseId, kind: 'beacon', url: entry.beaconUrl, method: 'POST', status: 204 });
  }
  return e;
}
test('trace oracle accepts independent API order and legacy IDs but rejects stale ownership, budget and fixture violations', () => {
  for (const ua of ['Chrome/136.0', 'Firefox/158.0', 'Firefox/128.0']) {
    const e = model(ua); requireNavigationTrace(e); e.journal.events.reverse(); requireNavigationTrace(e);
  }
  const mutations = [e => e.provenance.addedPermissions.push('webRequestBlocking'), e => e.provenance.testWorkerSha256 = 'changed',
    e => e.journal.overflow = true, e => e.cases[0].pendingAtBlocked = false, e => e.cases[0].beaconAccepted = false,
    e => e.cases[0].snapshots.next.documentId = e.cases[0].snapshots.old.documentId,
    e => e.cases[0].snapshots.history.document.timeOrigin++, e => e.cases[0].snapshots.hash.document.url += 'lost-fragment',
    e => e.cases[0].snapshots.afterLate.document.timeOrigin++, e => e.cases[0].snapshots.blocked.tab.id++,
    e => e.cases[0].afterLate.usage.usageRemaindersMs['1229:general']--, e => e.cases[0].afterLate.statistics.totalBlocked++,
    e => e.cases[1].afterBlocked.installed[0].condition.resourceTypes.push('sub_frame'),
    e => e.journal.events.find(row => row.event === 'onCompleted').details.documentId = e.cases[0].snapshots.next.documentId,
    e => e.journal.events.find(row => row.event === 'onCompleted').phase = 'always:old',
    e => e.journal.events.find(row => row.event === 'onCompleted').details.requestId = 'wrong-request',
    e => e.journal.events.find(row => row.event === 'onHistoryStateUpdated').details.documentId = 'wrong-document',
    e => e.journal.events.splice(e.journal.events.findIndex(row => row.event === 'onCommitted'), 1),
    e => e.requests[0].abortedAt = 1, e => e.requests.push({ kind: 'forbidden' })];
  for (const mutate of mutations) { const e = model(); mutate(e); assert.throws(() => requireNavigationTrace(e)); }
});
test('blocked document snapshot joins direct DOM to a native commit without injecting into the extension page', async () => {
  const url = 'moz-extension://owned/blocked.html?reason=always', document = { url, timeOrigin: 1000, heading: 'Blocked' };
  let scriptCalls = 0;
  const context = vm.createContext({ URL, chrome: { tabs: { async get(id) { return { id, url, status: 'complete' }; } },
    scripting: { executeScript() { scriptCalls++; throw new Error('Extension-page injection forbidden'); } } },
    __bdNavigationTrace: { events: [{ source: 'navigation', event: 'onCommitted', details: {
      tabId: 5, frameId: 0, url, documentId: 'native-blocked-id' } }] } });
  const result = await vm.runInContext(`(${blockedNavigationTraceSnapshot.toString()})(${JSON.stringify({ tabId: 5, document })})`, context);
  assert.equal(result.frameId, 0); assert.equal(result.documentId, 'native-blocked-id');
  assert.equal(result.document.timeOrigin, 1000); assert.equal(scriptCalls, 0);
});

test('document ID assertions follow the verified Chrome106 and Firefox153 support boundaries', () => {
  for (const ua of ['Chrome/106.0', 'Firefox/153.0']) assert.equal(traceDocumentIdSupport(ua), true);
  for (const ua of ['Chrome/105.0', 'Firefox/152.0', 'Firefox/128.0']) assert.equal(traceDocumentIdSupport(ua), false);
  assert.throws(() => traceDocumentIdSupport('Unknown browser'));
});

test('Chromium blocked-page DOM has no invented navigation IDs when extension-scheme events are filtered', async () => {
  const url = 'chrome-extension://owned/blocked.html?reason=always', document = { url, timeOrigin: 1000, heading: 'Blocked' };
  const context = vm.createContext({ chrome: { tabs: { async get(id) { return { id, url, status: 'complete' }; } } }, URL });
  const result = await vm.runInContext(`(${blockedNavigationTraceSnapshot.toString()})(${JSON.stringify({ tabId: 5, document })})`, context);
  assert.equal(result.tab.id, 5); assert.equal(result.document.timeOrigin, 1000);
  assert.equal(Object.hasOwn(result, 'frameId'), false); assert.equal(Object.hasOwn(result, 'documentId'), false);
});

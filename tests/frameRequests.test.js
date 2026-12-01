import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { get } from 'node:http';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createFrameRequestRuntime } from '../e2e/frame-request-runtime.mjs';
import { startFrameRequestFixture } from '../e2e/frame-request-fixture.mjs';
import { installFrameRequestObserver, readFrameRequestObserver, removeFrameRequestObserver } from '../e2e/frame-request-observer.mjs';
import { frameUsage, requireFrameRequestEvidence } from '../e2e/frame-request-evidence.mjs';

test('frame request runtime changes only its disposable manifest permission and preserves the real worker', async () => {
  const source = fileURLToPath(new URL('..', import.meta.url));
  const sourceManifest = await readFile(new URL('../manifest.json', import.meta.url));
  const runtime = await createFrameRequestRuntime(source);
  try {
    const before = JSON.parse(sourceManifest), after = JSON.parse(await readFile(`${runtime.directory}/manifest.json`));
    assert.deepEqual(after, { ...before, permissions: [...before.permissions, 'webRequest'] });
    assert.deepEqual(await readFile(new URL('../manifest.json', import.meta.url)), sourceManifest);
    assert.deepEqual(await readFile(`${runtime.directory}/scripts/service_worker.js`),
      await readFile(new URL('../scripts/service_worker.js', import.meta.url)));
    assert.deepEqual(runtime.provenance.changes, ['manifest.json']);
    assert.deepEqual(runtime.provenance.addedPermissions, ['webRequest']);
    assert.equal(runtime.provenance.sourceWorkerSha256, runtime.provenance.testWorkerSha256);
    assert.equal(runtime.provenance.allOtherRuntimeBytesUnchanged, true);
  } finally { await runtime.close(); }
  await assert.rejects(stat(runtime.directory), { code: 'ENOENT' });
});

test('frame fixture serves three real noncacheable origins with encoded child fragments and no forwarding', async () => {
  const fixture = await startFrameRequestFixture();
  const fetch = url => new Promise((resolve, reject) => {
    const request = get(url, { agent: false }, response => {
      let body = ''; response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    request.once('error', reject);
  });
  try {
    assert.equal(new Set(Object.values(fixture.origins)).size, 3);
    const entry = fixture.createCase('control', 'main');
    for (const [i, role] of ['main', 'middle', 'leaf'].entries()) {
      const response = await fetch(entry.urls[role]);
      assert.equal(response.status, 200); assert.equal(response.headers['cache-control'], 'no-store');
      assert.ok(response.body.includes(`data-frame-role="${role}"`));
      const child = ['middle', 'leaf'][i];
      if (child) assert.ok(response.body.includes(entry.urls[child])); else assert.ok(!response.body.includes('<iframe'));
      assert.equal(fixture.owns(new URL(entry.urls[role])), true);
    }
    assert.equal(fixture.owns(new URL('https://example.com')), false);
    assert.equal((await fetch(`${fixture.origins.main}/unknown`)).status, 404);
    assert.equal(fixture.requests.length, 3);
    assert.ok(fixture.requests.every(r => r.method === 'GET' && r.status === 200));
  } finally { await fixture.close(); await fixture.close(); }
});

test('passive observer copies native request types and full frame IDs without inventing parents or blocking', async () => {
  let listener, filter, extras, roundtrip = false;
  const api = { runtime: { async getPlatformInfo() { roundtrip = true; } }, webRequest: { onBeforeRequest: {
    addListener(fn, value, extra) { listener = fn; filter = value; extras = extra; },
    hasListener(fn) { return listener === fn; }, removeListener(fn) { if (listener === fn) listener = null; }
  } } };
  const context = vm.createContext({ chrome: api, URL, structuredClone, Date });
  assert.equal(await vm.runInContext(`(${installFrameRequestObserver.toString()})(['http://127.0.0.1:23456/h06/own/main#fragment'])`, context), true);
  assert.equal(roundtrip, true, 'observer readiness includes its browser-process roundtrip');
  assert.deepEqual(structuredClone(filter), { urls: ['http://127.0.0.1/*'] });
  assert.equal(extras, undefined, 'no blocking or extraHeaders mode');
  const raw = { url: 'http://127.0.0.1:23456/h06/own/main', requestId: 'native', method: 'GET',
    type: 'sub_frame', tabId: 3, frameId: 25769803778, parentFrameId: 25769803777, timeStamp: 12345 };
  assert.equal(listener(raw), undefined); listener({ ...raw, url: 'http://127.0.0.1:23456/unrelated' });
  const state = vm.runInContext(`(${readFrameRequestObserver.toString()})()`, context);
  assert.equal(state.events.length, 1);
  for (const key of Object.keys(raw)) assert.deepEqual(state.events[0][key], raw[key]);
  vm.runInContext(`(${removeFrameRequestObserver.toString()})()`, context);
  assert.equal(listener, null);
});

function model() {
  const usage = () => ({ ...structuredClone(frameUsage), lastSample: null });
  const stats = blocks => ({ totalBlocked: blocks, totalRedirects: 0, successfulFocusSessions: 0 });
  const labels = [['embedded-before', 'main', false], ['top-middle-control', 'middle', false],
    ['top-leaf-control', 'leaf', false], ['embedded-protected', 'main', true],
    ['blocked-middle', 'middle', true], ['blocked-leaf', 'leaf', true]];
  const e = { extensionBaseUrl: 'moz-extension://owned', provenance: { manifestOnlyAddedPermission: true,
    allOtherRuntimeBytesUnchanged: true, sourceWorkerSha256: 'same', testWorkerSha256: 'same', addedPermissions: ['webRequest'] },
    journal: { overflow: false, events: [] }, requests: [], cases: [], storageEvents: [] };
  let blocks = 0;
  for (const [i, [label, topRole, protectedMode]] of labels.entries()) {
    const roles = ['main', 'middle', 'leaf'], urls = Object.fromEntries(roles.map((role, j) =>
      [role, `http://127.0.0.1:${24001 + j}/h06/case-${i}/${role}#${role}%2Ffragment`]));
    const entry = { caseId: `case-${i}`, label, topRole, protectedMode, urls };
    const installed = protectedMode ? [1211, 1212].map(id => ({ id, action: { type: 'redirect' }, condition: { resourceTypes: ['main_frame'] } })) : [];
    const item = { entry, before: { usage: usage(), statistics: stats(blocks) } }; e.cases.push(item);
    if (label.startsWith('blocked-')) {
      blocks++; item.url = `moz-extension://owned/blocked.html?reason=${topRole === 'middle' ? 'always' : 'daily_limit'}`;
      item.allowedResourceCount = 0;
    } else {
      const expected = roles.slice(roles.indexOf(topRole)), ids = expected.map((_, j) => j ? 25769803777 + j : 0);
      const frames = expected.map((role, j) => ({ role, url: urls[role], frameId: ids[j], timeOrigin: 1000 + i * 10 + j,
        top: j === 0, directChild: j === 1, children: expected[j + 1] ? [urls[expected[j + 1]]] : [],
        referrer: j ? new URL(urls[expected[j - 1]]).origin + '/' : '' }));
      item.url = urls[topRole]; item.snapshot = { tab: { id: 10 + i, url: item.url }, frames, deadline: null,
        dailyRuleUsage: usage(), dnr: protectedMode ? [1211, 1212] : [] };
      for (const [j, frame] of frames.entries()) {
        e.journal.events.push({ requestId: `${i}-${j}`, url: frame.url, type: j ? 'sub_frame' : 'main_frame',
          tabId: item.snapshot.tab.id, frameId: frame.frameId, parentFrameId: j ? ids[j - 1] : -1, method: 'GET', timeStamp: 1000 + j });
        e.requests.push({ caseId: entry.caseId, role: frame.role, status: 200 });
      }
    }
    item.after = { usage: usage(), statistics: stats(blocks), installed };
  }
  e.protectedParentAfter = structuredClone(e.cases[3].snapshot);
  e.storageEvents = [{ type: 'storage:local', value: { dailyRuleUsage: { newValue: usage() } } }];
  return e;
}
test('frame oracle rejects type/parent/frame collisions, scope changes, parent reload and exact-budget regressions', () => {
  requireFrameRequestEvidence(model());
  const mutations = [e => e.journal.events[0].type = 'sub_frame', e => e.journal.events[1].type = 'main_frame',
    e => e.journal.events[0].parentFrameId = 0, e => e.journal.events[2].parentFrameId = 0,
    e => e.journal.events[2].frameId = e.journal.events[1].frameId,
    e => e.journal.events[1].frameId = e.journal.events[1].frameId | 0,
    e => e.journal.events[1].tabId++, e => e.journal.events.pop(), e => e.journal.overflow = true,
    e => e.cases[3].after.installed[0].condition.resourceTypes.push('sub_frame'),
    e => e.protectedParentAfter.frames[0].timeOrigin++, e => e.cases[0].snapshot.frames[0].url += 'lost',
    e => e.cases[0].after.statistics.totalBlocked++, e => e.cases[1].after.statistics.totalRedirects++,
    e => e.cases[3].after.usage.usageRemaindersMs['1219:general']--,
    e => e.storageEvents[0].value.dailyRuleUsage.newValue.usageRemaindersMs['1219:list-1']--,
    e => e.cases[5].url = 'moz-extension://owned/blocked.html?reason=always',
    e => e.provenance.testWorkerSha256 = 'changed', e => e.provenance.addedPermissions.push('webRequestBlocking')];
  for (const mutate of mutations) { const e = model(); mutate(e); assert.throws(() => requireFrameRequestEvidence(e)); }
});

import assert from 'node:assert/strict';

const roles = ['main', 'middle', 'leaf'];
export const frameUsage = Object.freeze({
  usageSeconds: { '1219:general': 123, '1219:list-1': 43, '1212:list-1': 60 },
  usageRemaindersMs: { '1219:general': 417, '1219:list-1': 991 }
});
export function requireFrameUsage(value) {
  assert.deepEqual(value.usageSeconds, frameUsage.usageSeconds);
  assert.deepEqual(value.usageRemaindersMs, frameUsage.usageRemaindersMs);
  assert.equal(value.lastSample, null, 'embedded and exhausted pages never own these budgets');
}
const withoutHash = value => { const url = new URL(value); url.hash = ''; return url.href; };

export function requireFrameRequestEvidence(e) {
  assert.equal(e.provenance.manifestOnlyAddedPermission, true);
  assert.equal(e.provenance.allOtherRuntimeBytesUnchanged, true);
  assert.equal(e.provenance.sourceWorkerSha256, e.provenance.testWorkerSha256);
  assert.deepEqual(e.provenance.addedPermissions, ['webRequest']);
  assert.equal(e.journal.overflow, false);
  assert.deepEqual(e.cases.map(c => c.entry.label), ['embedded-before', 'top-middle-control', 'top-leaf-control',
    'embedded-protected', 'blocked-middle', 'blocked-leaf']);
  const initialStats = e.cases[0].before.statistics;
  for (const item of e.cases) {
    const { entry, before, after } = item;
    requireFrameUsage(before.usage); requireFrameUsage(after.usage);
    assert.equal(after.statistics.totalRedirects, initialStats.totalRedirects);
    assert.equal(after.statistics.successfulFocusSessions, initialStats.successfulFocusSessions);
    const blocked = entry.label.startsWith('blocked-');
    assert.deepEqual(after.installed.map(rule => rule.id).sort((a, b) => a - b), entry.protectedMode ? [1211, 1212] : []);
    for (const rule of after.installed) {
      assert.equal(rule.action.type, 'redirect'); assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    }
    assert.equal(after.statistics.totalBlocked - before.statistics.totalBlocked, blocked ? 1 : 0);
    const requests = e.requests.filter(r => r.caseId === entry.caseId);
    if (blocked) {
      assert.equal(requests.length, 0, 'native main_frame rule precedes the HTTP server');
      const url = new URL(item.url), base = new URL(e.extensionBaseUrl);
      assert.equal(url.origin, base.origin); assert.equal(url.hostname, base.hostname);
      assert.equal(url.protocol, base.protocol); assert.equal(url.pathname, '/blocked.html');
      assert.equal(url.searchParams.get('reason'), entry.topRole === 'middle' ? 'always' : 'daily_limit');
      assert.equal(item.allowedResourceCount, 0);
      continue;
    }
    const expectedRoles = roles.slice(roles.indexOf(entry.topRole));
    const frames = Object.fromEntries(item.snapshot.frames.map(frame => [frame.role, frame]));
    assert.deepEqual(Object.keys(frames).sort(), [...expectedRoles].sort());
    assert.equal(item.snapshot.frames.length, expectedRoles.length);
    assert.equal(new Set(item.snapshot.frames.map(frame => frame.frameId)).size, expectedRoles.length);
    assert.equal(item.snapshot.tab.url, entry.urls[entry.topRole]);
    assert.equal(item.url, entry.urls[entry.topRole]);
    for (const [index, role] of expectedRoles.entries()) {
      const frame = frames[role], parentRole = expectedRoles[index - 1], childRole = expectedRoles[index + 1];
      assert.equal(frame.url, entry.urls[role]); assert.equal(frame.top, index === 0);
      assert.equal(frame.directChild, index === 1);
      assert.deepEqual(frame.children, childRole ? [entry.urls[childRole]] : []);
      assert.ok(Number.isInteger(frame.frameId));
      assert.ok(Number.isFinite(frame.timeOrigin) && frame.timeOrigin > 0);
      if (index === 0) assert.equal(frame.frameId, 0); else assert.ok(frame.frameId > 0);
      const records = e.journal.events.filter(event => event.tabId === item.snapshot.tab.id &&
        withoutHash(event.url) === withoutHash(entry.urls[role]));
      assert.equal(records.length, 1, 'one real document request per frame');
      const request = records[0];
      assert.equal(request.type, index === 0 ? 'main_frame' : 'sub_frame');
      assert.equal(request.frameId, frame.frameId, 'webRequest and scripting refer to the same native frame');
      assert.equal(request.parentFrameId, parentRole ? frames[parentRole].frameId : -1);
      assert.equal(request.method, 'GET'); assert.equal(typeof request.requestId, 'string');
      assert.ok(Number.isFinite(request.timeStamp));
      if (parentRole) assert.equal(new URL(frame.referrer).origin, new URL(entry.urls[parentRole]).origin);
      const hits = requests.filter(r => r.role === role);
      assert.equal(hits.length, 1); assert.equal(hits[0].status, 200);
    }
    assert.equal(requests.length, expectedRoles.length);
    assert.equal(item.snapshot.deadline, null);
    assert.deepEqual(item.snapshot.dnr, entry.protectedMode ? [1211, 1212] : []);
  }
  assert.equal(e.cases.at(-1).after.statistics.totalBlocked - initialStats.totalBlocked, 2);
  for (const event of e.storageEvents) if (event.type === 'storage:local' && event.value.dailyRuleUsage) {
    requireFrameUsage(event.value.dailyRuleUsage.newValue);
  }
  assert.equal(new URL(e.protectedParentAfter.tab.url).href, e.cases[3].entry.urls.main);
  assert.equal(e.protectedParentAfter.frames.length, 3, 'blocked top-level controls did not replace the parent');
  for (const before of e.cases[3].snapshot.frames) {
    const after = e.protectedParentAfter.frames.find(frame => frame.role === before.role);
    assert.ok(after);
    for (const key of ['frameId', 'url', 'timeOrigin', 'children']) assert.deepEqual(after[key], before[key],
      'top-level block controls leave the existing parent and its documents intact');
  }
  requireFrameUsage(e.protectedParentAfter.dailyRuleUsage);
}

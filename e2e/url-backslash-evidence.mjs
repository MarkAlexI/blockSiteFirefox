import assert from 'node:assert/strict';

export const BACKSLASH = String.fromCharCode(92);
export const BACKSLASH_HOST = 'backslash143.bd-e2e.test';
export const BACKSLASH_NEGATIVE_HOST = 'negative143.bd-e2e.test';
export const BACKSLASH_POSITIVE_HOST = 'positive143.bd-e2e.test';
export function backslashMatrix(port, token) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  assert.match(token, /^[a-z0-9-]+$/i);
  return [['slash-target', 'normal', 'left/right', 'left' + BACKSLASH + 'right'],
    ['raw-target', 'normal', 'left' + BACKSLASH + 'right', 'left/right'],
    ['encoded-target', 'encoded', 'left%5Cright', 'left%5cright'],
    ['double-encoded-target', 'double-encoded', 'left%255Cright', 'left%255cright']]
    .map(([name, kind, leaf, alias]) => {
      const base = `${BACKSLASH_HOST}:${port}/qa143/${token}/${name}/*/`;
      return { name, kind, target: (name === 'raw-target' ? 'http://' : '') + base + leaf,
        duplicateTarget: 'http://' + base + alias,
        filter: '||' + base + (kind === 'normal' ? 'left/right' : leaf),
        positiveTarget: BACKSLASH_POSITIVE_HOST, positiveFilter: '||' + BACKSLASH_POSITIVE_HOST };
    });
}
export const backslashCases = () => [
  { name: 'slash', kind: 'normal', rawLeaf: 'left/right', serializedLeaf: 'left/right' },
  { name: 'raw', kind: 'normal', rawLeaf: 'left' + BACKSLASH + 'right', serializedLeaf: 'left/right' },
  { name: 'special-url', kind: 'normal', rawLeaf: 'left' + BACKSLASH + 'right', serializedLeaf: 'left/right', urlStyle: 'backslash' },
  { name: 'double-raw', kind: 'negative', rawLeaf: 'left' + BACKSLASH + BACKSLASH + 'right', serializedLeaf: 'left//right' },
  { name: 'encoded-slash', kind: 'negative', rawLeaf: 'left%2Fright', serializedLeaf: 'left%2Fright' },
  { name: 'encoded-upper', kind: 'encoded', rawLeaf: 'left%5Cright', serializedLeaf: 'left%5Cright' },
  { name: 'encoded-lower', kind: 'encoded', rawLeaf: 'left%5cright', serializedLeaf: 'left%5cright' },
  { name: 'double-encoded-upper', kind: 'double-encoded', rawLeaf: 'left%255Cright', serializedLeaf: 'left%255Cright' },
  { name: 'double-encoded-lower', kind: 'double-encoded', rawLeaf: 'left%255cright', serializedLeaf: 'left%255cright' },
  { name: 'query-backslash', kind: 'negative', rawLeaf: 'unrelated', serializedLeaf: 'unrelated', query: '?decoy=left' + BACKSLASH + 'right' },
  { name: 'other-host', kind: 'negative', host: BACKSLASH_NEGATIVE_HOST, rawLeaf: 'left/right', serializedLeaf: 'left/right' },
  { name: 'positive', kind: 'positive', host: BACKSLASH_POSITIVE_HOST, rawLeaf: 'left/right', serializedLeaf: 'left/right' }
];
export function backslashUri(port, token, phase, mode, index, item) {
  const marker = `${token}-${phase}-${mode}-${index}`, host = item.host || BACKSLASH_HOST;
  const authority = `${host}:${port}`, path = `/qa143/${token}/${phase}/${marker}/`, query = item.query || '';
  const inputUrl = item.urlStyle === 'backslash' ? 'http:' + BACKSLASH + BACKSLASH + authority +
    path.replaceAll('/', BACKSLASH) + item.rawLeaf + query : `http://${authority}${path}${item.rawLeaf}${query}`;
  // The expected serialization is declared independently of production URL parsing.
  return { marker, inputUrl, serializedUrl: `http://${authority}${path}${item.serializedLeaf}${query}` };
}
export const backslashMarker = value => new URL(value).pathname.split('/')[4];
export function replaceBackslashMarker(value, before, after) {
  assert.equal(value.split(before).length, 2, 'exactly one captured native path marker');
  return value.replace(before, after);
}
export const backslashExpectedBlock = (plan, item) => item.kind === plan.kind || item.kind === 'positive';
export function requireBackslashEvidence(e) {
  assert.equal(e.scenario, '143');
  const plans = backslashMatrix(e.port, e.token), cases = backslashCases(), allowed = [], blocked = [];
  assert.deepEqual(e.initialFilters, []);
  for (const [key, milliseconds] of [['21:general', 123417], ['21:list-1', 43991]])
    assert.equal(e.initialUsage.usageSeconds[key] * 1000 + (e.initialUsage.usageRemaindersMs[key] || 0), milliseconds);
  assert.equal(e.initialUsage.lastSample, null); assert.equal(e.phases.length, plans.length);
  const receipt = (visit, expected) => {
    for (const key of ['marker', 'inputUrl', 'serializedUrl']) assert.equal(visit[key], expected[key]);
    assert.equal(typeof visit.blocked, 'boolean');
    if (visit.blocked) {
      assert.deepEqual(visit.requests, []); assert.equal(visit.document, null);
      assert.ok(visit.controllerUrl.startsWith(e.blockedPage));
      const url = new URL(visit.controllerUrl); assert.equal(url.searchParams.get('reason'), 'always');
      assert.equal(decodeURIComponent(url.searchParams.get('url')), visit.enforcedTarget);
      blocked.push(visit);
    } else {
      assert.equal(visit.tabUrl, expected.serializedUrl, 'native tabs.url retains raw versus encoded path semantics');
      assert.equal(visit.document.href, expected.serializedUrl);
      assert.equal(visit.document.fixtureUrl, expected.serializedUrl);
      assert.ok(visit.document.id.length > 10); assert.equal(visit.requests.length, 1);
      assert.equal(visit.requests[0].url, expected.serializedUrl); assert.equal(visit.requests[0].id, visit.document.id);
      assert.equal(backslashMarker(visit.requests[0].url), visit.marker);
      allowed.push(visit);
    }
  };
  for (const [phaseIndex, plan] of plans.entries()) {
    const phase = e.phases[phaseIndex]; assert.equal(phase.name, plan.name); assert.equal(phase.target, plan.target);
    assert.equal(phase.positiveTarget, plan.positiveTarget);
    for (const key of ['addTarget', 'addPositive', 'removeTarget', 'removePositive']) {
      assert.equal(phase[key].success, true); assert.equal(phase[key].syncPending, false);
    }
    assert.equal(phase.duplicate.success, false); assert.equal(phase.duplicate.error.code, 'rule_already_exists');
    assert.deepEqual(phase.afterDuplicateFilters, [plan.filter]); assert.deepEqual(phase.afterDuplicateUsage, e.initialUsage);
    assert.deepEqual([...phase.nativeFilters].sort(), [plan.filter, plan.positiveFilter].sort());
    assert.ok(Number.isInteger(phase.targetNativeId)); assert.ok(Number.isInteger(phase.positiveNativeId));
    assert.notEqual(phase.targetNativeId, phase.positiveNativeId);
    assert.equal(phase.preflight.length, cases.length); assert.equal(phase.visits.length, cases.length);
    for (const [index, item] of cases.entries()) {
      const pre = phase.preflight[index], visit = phase.visits[index], positive = item.kind === 'positive';
      receipt(pre, backslashUri(e.port, e.token, plan.name, 'preflight', index, item)); assert.equal(pre.blocked, false);
      receipt(visit, backslashUri(e.port, e.token, plan.name, 'armed', index, item));
      assert.equal(visit.blocked, backslashExpectedBlock(plan, item), 'independent raw/encoded path expectation');
      assert.equal(visit.model.nativeInputUrl, replaceBackslashMarker(pre.tabUrl, pre.marker, visit.marker));
      assert.equal(visit.model.compiled, positive ? plan.positiveFilter : plan.filter);
      assert.equal(visit.model.predicate, visit.blocked);
      assert.equal(visit.model.selectedId, visit.blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null);
      if (!visit.blocked) assert.equal(visit.tabUrl, visit.model.nativeInputUrl);
      else assert.equal(visit.enforcedTarget, positive ? phase.storedPositiveTarget : phase.storedTarget);
    }
    assert.deepEqual(phase.targetRemovedFilters, [plan.positiveFilter]);
    const chosen = cases.findIndex(item => item.kind === plan.kind);
    assert.equal(phase.targetRemovalIndex, chosen);
    receipt(phase.targetRemoval, backslashUri(e.port, e.token, plan.name, 'removed-target', chosen, cases[chosen]));
    assert.equal(phase.targetRemoval.blocked, false); assert.deepEqual(phase.removedFilters, []);
    receipt(phase.positiveRemoval, backslashUri(e.port, e.token, plan.name, 'removed-positive', 11, cases[11]));
    assert.equal(phase.positiveRemoval.blocked, false); assert.deepEqual(phase.afterUsage, e.initialUsage);
  }
  assert.deepEqual(e.finalUsage, e.initialUsage);
  assert.equal(allowed.length + blocked.length, 104); assert.equal(blocked.length, 14);
  assert.equal(new Set(allowed.map(visit => visit.document.id)).size, allowed.length);
  assert.equal(e.requests.length, allowed.length); assert.equal(e.documents.length, allowed.length);
  for (const visit of allowed) {
    assert.equal(e.documents.filter(d => d.id === visit.document.id && d.url === visit.document.fixtureUrl).length, 1);
    assert.equal(e.requests.filter(r => r.url === visit.requests[0].url).length, 1);
  }
  return { attempts: 104, preflights: 48, armed: 48, removalControls: 8, blockedBeforeHttp: 14,
    httpDocuments: 90, duplicateAliasesRejected: 4,
    originalInputDisagreements: e.phases.flatMap(p => p.visits).filter(v => v.model.originalInputPredicate !== v.model.predicate).length };
}

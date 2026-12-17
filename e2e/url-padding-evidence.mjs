import assert from 'node:assert/strict';

const NUL = String.fromCharCode(0), SOH = String.fromCharCode(1), US = String.fromCharCode(31), DEL = String.fromCharCode(127);
export const PADDING_HOST = 'padding145.bd-e2e.test';
export const PADDING_NEGATIVE_HOST = 'negative145.bd-e2e.test';
export const PADDING_POSITIVE_HOST = 'positive145.bd-e2e.test';
export function paddingMatrix(port, token) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  assert.match(token, /^[a-z0-9-]+$/i);
  return [['nul-http', 'plain', NUL + 'http://', 'left', 'left', ''],
    ['soh-https', 'plain', SOH + 'https://', 'left', 'left', ''],
    ['padded-bare', 'plain', US, 'left', 'left', NUL],
    ['raw-inner-soh', 'soh', 'http://', 'le' + SOH + 'ft', 'le%01ft', ''],
    ['encoded-inner-nul', 'nul', '', 'le%00ft', 'le%00ft', '']]
    .map(([name, kind, prefix, leaf, serializedLeaf, suffix]) => {
      const base = `${PADDING_HOST}:${port}/qa145/${token}/${name}/*/`;
      return { name, kind, target: prefix + base + leaf + suffix,
        duplicateTarget: 'http://' + base + serializedLeaf, filter: '||' + base + serializedLeaf,
        positiveTarget: PADDING_POSITIVE_HOST, positiveFilter: '||' + PADDING_POSITIVE_HOST };
    });
}
export const paddingCases = () => [
  { name: 'plain', kind: 'plain', rawLeaf: 'left', serializedLeaf: 'left' },
  { name: 'leading-nul', kind: 'plain', rawLeaf: 'left', serializedLeaf: 'left', style: 'nul' },
  { name: 'leading-soh', kind: 'plain', rawLeaf: 'left', serializedLeaf: 'left', style: 'soh' },
  { name: 'leading-us', kind: 'plain', rawLeaf: 'left', serializedLeaf: 'left', style: 'us' },
  { name: 'trailing-nul', kind: 'plain', rawLeaf: 'left', serializedLeaf: 'left', style: 'trailing-nul' },
  { name: 'mixed-padding', kind: 'plain', rawLeaf: 'left', serializedLeaf: 'left', style: 'mixed' },
  { name: 'raw-soh-path', kind: 'soh', rawLeaf: 'le' + SOH + 'ft', serializedLeaf: 'le%01ft' },
  { name: 'encoded-soh-path', kind: 'soh', rawLeaf: 'le%01ft', serializedLeaf: 'le%01ft' },
  { name: 'raw-nul-path', kind: 'nul', rawLeaf: 'le' + NUL + 'ft', serializedLeaf: 'le%00ft' },
  { name: 'encoded-nul-path', kind: 'nul', rawLeaf: 'le%00ft', serializedLeaf: 'le%00ft' },
  { name: 'double-encoded-soh', kind: 'negative', rawLeaf: 'le%2501ft', serializedLeaf: 'le%2501ft' },
  { name: 'raw-del-path', kind: 'negative', rawLeaf: 'le' + DEL + 'ft', serializedLeaf: 'le%7Fft' },
  { name: 'trailing-del', kind: 'plain', rawLeaf: 'left' + DEL, serializedLeaf: 'left%7F' },
  { name: 'other-host', kind: 'negative', host: PADDING_NEGATIVE_HOST, rawLeaf: 'left', serializedLeaf: 'left' },
  { name: 'query-soh', kind: 'negative', rawLeaf: 'unrelated', serializedLeaf: 'unrelated',
    query: '?decoy=le' + SOH + 'ft', serializedQuery: '?decoy=le%01ft' },
  { name: 'positive', kind: 'positive', host: PADDING_POSITIVE_HOST, rawLeaf: 'left', serializedLeaf: 'left' }
];
export function paddingUri(port, token, phase, mode, index, item) {
  const marker = `${token}-${phase}-${mode}-${index}`, host = item.host || PADDING_HOST;
  const pathname = `/qa145/${token}/${phase}/${marker}/`;
  let inputUrl = `http://${host}:${port}${pathname}${item.rawLeaf}${item.query || ''}`;
  if (item.style === 'nul') inputUrl = NUL + inputUrl;
  if (item.style === 'soh') inputUrl = SOH + inputUrl;
  if (item.style === 'us') inputUrl = US + inputUrl;
  if (item.style === 'trailing-nul') inputUrl += NUL;
  if (item.style === 'mixed') inputUrl = NUL + ' ' + US + inputUrl + SOH + ' ' + NUL;
  // Independent expected serialization: never produced by the production parser.
  return { marker, inputUrl, serializedUrl: `http://${host}:${port}${pathname}${item.serializedLeaf}${item.serializedQuery || ''}` };
}
export const paddingMarker = value => new URL(value).pathname.split('/')[4];
export function replacePaddingMarker(value, before, after) {
  assert.equal(value.split(before).length, 2, 'exactly one captured native path marker');
  return value.replace(before, after);
}
export const paddingExpectedBlock = (plan, item) => item.kind === plan.kind || item.kind === 'positive';
export function requirePaddingEvidence(e) {
  assert.equal(e.scenario, '145');
  const plans = paddingMatrix(e.port, e.token), cases = paddingCases(), allowed = [], blocked = [];
  assert.deepEqual(e.initialFilters, []); assert.equal(e.emptyTarget.success, false);
  assert.deepEqual(e.afterEmptyFilters, []); assert.deepEqual(e.afterEmptyUsage, e.initialUsage);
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
      assert.equal(paddingMarker(visit.requests[0].url), visit.marker);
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
      receipt(pre, paddingUri(e.port, e.token, plan.name, 'preflight', index, item)); assert.equal(pre.blocked, false);
      receipt(visit, paddingUri(e.port, e.token, plan.name, 'armed', index, item));
      assert.equal(visit.blocked, paddingExpectedBlock(plan, item), 'independent raw/encoded path expectation');
      assert.equal(visit.model.nativeInputUrl, replacePaddingMarker(pre.tabUrl, pre.marker, visit.marker));
      assert.equal(visit.model.compiled, positive ? plan.positiveFilter : plan.filter);
      assert.equal(visit.model.predicate, visit.blocked);
      assert.equal(visit.model.selectedId, visit.blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null);
      if (!visit.blocked) assert.equal(visit.tabUrl, visit.model.nativeInputUrl);
      else assert.equal(visit.enforcedTarget, positive ? phase.storedPositiveTarget : phase.storedTarget);
    }
    assert.deepEqual(phase.targetRemovedFilters, [plan.positiveFilter]);
    const chosen = cases.findIndex(item => item.kind === plan.kind);
    assert.equal(phase.targetRemovalIndex, chosen);
    receipt(phase.targetRemoval, paddingUri(e.port, e.token, plan.name, 'removed-target', chosen, cases[chosen]));
    assert.equal(phase.targetRemoval.blocked, false); assert.deepEqual(phase.removedFilters, []);
    receipt(phase.positiveRemoval, paddingUri(e.port, e.token, plan.name, 'removed-positive', cases.length - 1, cases.at(-1)));
    assert.equal(phase.positiveRemoval.blocked, false); assert.deepEqual(phase.afterUsage, e.initialUsage);
  }
  assert.deepEqual(e.finalUsage, e.initialUsage);
  assert.equal(allowed.length + blocked.length, 170); assert.equal(blocked.length, 30);
  assert.equal(new Set(allowed.map(visit => visit.document.id)).size, allowed.length);
  assert.equal(e.requests.length, allowed.length); assert.equal(e.documents.length, allowed.length);
  for (const visit of allowed) {
    assert.equal(e.documents.filter(d => d.id === visit.document.id && d.url === visit.document.fixtureUrl).length, 1);
    assert.equal(e.requests.filter(r => r.url === visit.requests[0].url).length, 1);
  }
  return { attempts: 170, preflights: 80, armed: 80, removalControls: 10, blockedBeforeHttp: blocked.length,
    httpDocuments: 140, duplicateAliasesRejected: 5,
    originalInputDisagreements: e.phases.flatMap(p => p.visits).filter(v => v.model.originalInputPredicate !== v.model.predicate).length };
}

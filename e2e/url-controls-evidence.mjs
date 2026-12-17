import assert from 'node:assert/strict';

export const TAB = String.fromCharCode(9), LF = String.fromCharCode(10), CR = String.fromCharCode(13);
export const CONTROLS_HOST = 'controls144.bd-e2e.test';
export const CONTROLS_NEGATIVE_HOST = 'negative144.bd-e2e.test';
export const CONTROLS_POSITIVE_HOST = 'positive144.bd-e2e.test';
const padding = ' ' + TAB + LF + CR;
export function controlsMatrix(port, token) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  assert.match(token, /^[a-z0-9-]+$/i);
  return [['raw-target', 'strip', 'le' + TAB + 'ft', 'left'],
    ['encoded-tab-target', 'tab', 'le%09ft', 'le%09ft'],
    ['encoded-lf-target', 'lf', 'le%0Aft', 'le%0aft'],
    ['encoded-cr-target', 'cr', 'le%0Dft', 'le%0dft']]
    .map(([name, kind, leaf, alias]) => {
      const base = `${CONTROLS_HOST}:${port}/qa144/${token}/${name}/*/`;
      return { name, kind, target: (kind === 'strip' ? 'ht' + TAB + 'tp://' : '') + base + leaf,
        duplicateTarget: 'http://' + base + alias, filter: '||' + base + (kind === 'strip' ? 'left' : leaf),
        positiveTarget: CONTROLS_POSITIVE_HOST, positiveFilter: '||' + CONTROLS_POSITIVE_HOST };
    });
}
export const controlsCases = () => [
  { name: 'plain', kind: 'strip', rawLeaf: 'left', serializedLeaf: 'left' },
  { name: 'path-tab', kind: 'strip', rawLeaf: 'le' + TAB + 'ft', serializedLeaf: 'left' },
  { name: 'path-lf', kind: 'strip', rawLeaf: 'le' + LF + 'ft', serializedLeaf: 'left' },
  { name: 'path-cr', kind: 'strip', rawLeaf: 'le' + CR + 'ft', serializedLeaf: 'left' },
  { name: 'hostname-tab', kind: 'strip', rawLeaf: 'left', serializedLeaf: 'left', hostStyle: 'tab' },
  { name: 'padded-input', kind: 'strip', rawLeaf: 'left', serializedLeaf: 'left', urlStyle: 'padding' },
  { name: 'encoded-tab', kind: 'tab', rawLeaf: 'le%09ft', serializedLeaf: 'le%09ft' },
  { name: 'encoded-lf-upper', kind: 'lf', rawLeaf: 'le%0Aft', serializedLeaf: 'le%0Aft' },
  { name: 'encoded-lf-lower', kind: 'lf', rawLeaf: 'le%0aft', serializedLeaf: 'le%0aft' },
  { name: 'encoded-cr-upper', kind: 'cr', rawLeaf: 'le%0Dft', serializedLeaf: 'le%0Dft' },
  { name: 'encoded-cr-lower', kind: 'cr', rawLeaf: 'le%0dft', serializedLeaf: 'le%0dft' },
  { name: 'double-encoded-tab', kind: 'negative', rawLeaf: 'le%2509ft', serializedLeaf: 'le%2509ft' },
  { name: 'query-tab', kind: 'negative', rawLeaf: 'unrelated', serializedLeaf: 'unrelated',
    query: '?decoy=le' + TAB + 'ft', serializedQuery: '?decoy=left' },
  { name: 'other-host', kind: 'negative', host: CONTROLS_NEGATIVE_HOST, rawLeaf: 'left', serializedLeaf: 'left' },
  { name: 'scheme-tab', kind: 'strip', rawLeaf: 'left', serializedLeaf: 'left', schemeStyle: 'tab' },
  { name: 'scheme-lf', kind: 'strip', rawLeaf: 'left', serializedLeaf: 'left', schemeStyle: 'lf' },
  { name: 'scheme-cr', kind: 'strip', rawLeaf: 'left', serializedLeaf: 'left', schemeStyle: 'cr' },
  { name: 'positive', kind: 'positive', host: CONTROLS_POSITIVE_HOST, rawLeaf: 'left', serializedLeaf: 'left' }
];
export function controlsUri(port, token, phase, mode, index, item) {
  const marker = `${token}-${phase}-${mode}-${index}`, host = item.host || CONTROLS_HOST;
  const inputHost = item.hostStyle === 'tab' ? 'con' + TAB + 'trols144.bd-e2e.test' : host;
  const path = `/qa144/${token}/${phase}/${marker}/`;
  const scheme = item.schemeStyle ? 'ht' + ({ tab: TAB, lf: LF, cr: CR })[item.schemeStyle] + 'tp:' : 'http:';
  let inputUrl = `${scheme}//${inputHost}:${port}${path}${item.rawLeaf}${item.query || ''}`;
  if (item.urlStyle === 'padding') inputUrl = padding + inputUrl + padding;
  // Corpus expectations are explicit, not produced by the production URL parser.
  return { marker, inputUrl, serializedUrl: `http://${host}:${port}${path}${item.serializedLeaf}${item.serializedQuery || ''}` };
}
export const controlsMarker = value => new URL(value).pathname.split('/')[4];
export function replaceControlsMarker(value, before, after) {
  assert.equal(value.split(before).length, 2, 'exactly one captured native path marker');
  return value.replace(before, after);
}
export const controlsExpectedBlock = (plan, item) => item.kind === plan.kind || item.kind === 'positive';
export function requireControlsEvidence(e) {
  assert.equal(e.scenario, '144');
  const plans = controlsMatrix(e.port, e.token), cases = controlsCases(), allowed = [], blocked = [];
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
      assert.equal(controlsMarker(visit.requests[0].url), visit.marker);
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
      receipt(pre, controlsUri(e.port, e.token, plan.name, 'preflight', index, item)); assert.equal(pre.blocked, false);
      receipt(visit, controlsUri(e.port, e.token, plan.name, 'armed', index, item));
      assert.equal(visit.blocked, controlsExpectedBlock(plan, item), 'independent raw/encoded path expectation');
      assert.equal(visit.model.nativeInputUrl, replaceControlsMarker(pre.tabUrl, pre.marker, visit.marker));
      assert.equal(visit.model.compiled, positive ? plan.positiveFilter : plan.filter);
      assert.equal(visit.model.predicate, visit.blocked);
      assert.equal(visit.model.selectedId, visit.blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null);
      if (!visit.blocked) assert.equal(visit.tabUrl, visit.model.nativeInputUrl);
      else assert.equal(visit.enforcedTarget, positive ? phase.storedPositiveTarget : phase.storedTarget);
    }
    assert.deepEqual(phase.targetRemovedFilters, [plan.positiveFilter]);
    const chosen = cases.findIndex(item => item.kind === plan.kind);
    assert.equal(phase.targetRemovalIndex, chosen);
    receipt(phase.targetRemoval, controlsUri(e.port, e.token, plan.name, 'removed-target', chosen, cases[chosen]));
    assert.equal(phase.targetRemoval.blocked, false); assert.deepEqual(phase.removedFilters, []);
    receipt(phase.positiveRemoval, controlsUri(e.port, e.token, plan.name, 'removed-positive', cases.length - 1, cases.at(-1)));
    assert.equal(phase.positiveRemoval.blocked, false); assert.deepEqual(phase.afterUsage, e.initialUsage);
  }
  assert.deepEqual(e.finalUsage, e.initialUsage);
  assert.equal(allowed.length + blocked.length, 152); assert.equal(blocked.length, 18);
  assert.equal(new Set(allowed.map(visit => visit.document.id)).size, allowed.length);
  assert.equal(e.requests.length, allowed.length); assert.equal(e.documents.length, allowed.length);
  for (const visit of allowed) {
    assert.equal(e.documents.filter(d => d.id === visit.document.id && d.url === visit.document.fixtureUrl).length, 1);
    assert.equal(e.requests.filter(r => r.url === visit.requests[0].url).length, 1);
  }
  return { attempts: 152, preflights: 72, armed: 72, removalControls: 8, blockedBeforeHttp: blocked.length,
    httpDocuments: 134, duplicateAliasesRejected: 4,
    originalInputDisagreements: e.phases.flatMap(p => p.visits).filter(v => v.model.originalInputPredicate !== v.model.predicate).length };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { backslashMatrix, backslashCases, backslashUri, backslashExpectedBlock, replaceBackslashMarker,
  requireBackslashEvidence, BACKSLASH_HOST } from '../e2e/url-backslash-evidence.mjs';
import { ownsBackslashUrl, createBackslashFixture } from '../e2e/url-backslash-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';

test('raw and encoded backslash rules retain declared compiler and matching scope', () => {
  const plans = backslashMatrix(43143, 'unit143'), cases = backslashCases();
  assert.equal(plans.length, 4); assert.equal(cases.length, 12);
  for (const plan of plans) {
    assert.equal(createDnrUrlFilter(plan.target), plan.filter);
    assert.equal(createDnrUrlFilter(plan.duplicateTarget).toLowerCase(), plan.filter.toLowerCase());
    for (const [i, item] of cases.entries()) {
      const visit = backslashUri(43143, 'unit143', plan.name, 'preflight', i, item);
      assert.equal(doesUrlMatchBlockRule(visit.inputUrl, item.kind === 'positive' ? plan.positiveTarget : plan.target), backslashExpectedBlock(plan, item));
    }
  }
});
test('declared backslash serializations agree with URL parsing without deriving the oracle from it', () => {
  for (const plan of backslashMatrix(43143, 'unit143')) for (const [i, item] of backslashCases().entries()) {
    const visit = backslashUri(43143, 'unit143', plan.name, 'preflight', i, item);
    assert.equal(new URL(visit.inputUrl).href, visit.serializedUrl, item.name);
  }
});
test('backslash projection replaces exactly the captured native path marker', () => {
  const url = `http://${BACKSLASH_HOST}:43143/qa143/run/phase/old/left%5Cright`;
  assert.equal(replaceBackslashMarker(url, 'old', 'next'), url.replace('/old/', '/next/'));
  assert.throws(() => replaceBackslashMarker(url, 'absent', 'next'));
  assert.throws(() => replaceBackslashMarker(url + '/old', 'old', 'next'));
});
test('backslash fixture ownership excludes foreign hosts, protocols and path tokens', () => {
  const url = `http://${BACKSLASH_HOST}:43143/qa143/run/phase/old/match`;
  assert.equal(ownsBackslashUrl(new URL(url), 'run'), true);
  assert.equal(ownsBackslashUrl(new URL(url), 'other'), false);
  assert.equal(ownsBackslashUrl(new URL(url.replace('http:', 'https:')), 'run'), false);
  assert.equal(ownsBackslashUrl(new URL(url.replace(BACKSLASH_HOST, 'unowned.bd-e2e.test')), 'run'), false);
});
test('backslash loopback fixture provides real HTTP/DOM identities and restores navigation state', async () => {
  const previous = { previous: true }, e = { worker: {}, navigationFixture: previous };
  const fixture = await createBackslashFixture(e, 'http143');
  try {
    for (const [i, item] of backslashCases().entries()) {
      const visit = backslashUri(fixture.port, 'http143', 'phase', 'fixture', i, item), url = new URL(visit.serializedUrl);
      assert.equal(fixture.owns(new URL(visit.inputUrl)), true);
      assert.equal(fixture.owns(new URL(visit.serializedUrl.replace(String(fixture.port), String(fixture.port + 1)))), false);
      const response = await new Promise((resolve, reject) => {
        get({ hostname: '127.0.0.1', port: fixture.port, path: url.pathname + url.search, headers: { host: url.host } }, res => {
          let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, body })); res.on('error', reject);
        }).on('error', reject);
      });
      assert.equal(response.status, 200); assert.ok(response.body.includes(visit.serializedUrl));
      assert.equal(fixture.requests.at(-1).url, visit.serializedUrl);
    }
    assert.equal(fixture.requests.length, 12); assert.equal(new Set(fixture.documents.map(d => d.id)).size, 12);
    assert.equal((await fetch(`http://127.0.0.1:${fixture.port}/unowned`)).status, 404);
    assert.equal(fixture.requests.length, 12);
  } finally { await fixture.close(); }
  assert.equal(e.navigationFixture, previous);
});
test('backslash Firefox proxy callback stays scoped and restores its prior factory', async () => {
  const previous = () => 'previous HTML', e = { config: { fixtureHtml: previous }, proxy: { port: 43143 }, events: [] };
  const fixture = await createBackslashFixture(e, 'proxy143');
  try {
    const visit = backslashUri(43143, 'proxy143', 'phase', 'fixture', 0, backslashCases()[0]);
    e.events.push({ url: visit.serializedUrl, method: 'GET' });
    assert.ok(e.config.fixtureHtml(new URL(visit.serializedUrl)).includes(visit.marker));
    assert.equal(fixture.requests.length, 1); assert.equal(fixture.documents.length, 1);
    assert.equal(e.config.fixtureHtml(new URL(visit.serializedUrl.replace(':43143', ':43144'))), 'previous HTML');
    assert.equal(e.config.fixtureHtml(new URL('http://unowned.bd-e2e.test/qa143/proxy143/')), 'previous HTML');
  } finally { await fixture.close(); }
  assert.equal(e.config.fixtureHtml, previous);
});

// API-shaped records exercise the acceptance gate, not browser enforcement.
function modelEvidence({ missingSubjects = false, missingPositive = false, blockedNegatives = false, collapseEncoded = false } = {}) {
  const e = { scenario: '143', port: 43143, token: 'model143', blockedPage: 'moz-extension://model143/blocked.html',
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null }, phases: [], documents: [], requests: [] };
  const receipt = (expected, blocked, target) => {
    if (blocked) return { ...expected, blocked: true, document: null, requests: [], enforcedTarget: target,
      controllerUrl: e.blockedPage + '?reason=always&url=' + encodeURIComponent(encodeURIComponent(target)) };
    const id = 'model-backslash-document-' + e.documents.length, tabUrl = expected.serializedUrl;
    const document = { id, href: tabUrl, fixtureUrl: tabUrl }, request = { id, url: tabUrl };
    e.documents.push({ id, url: tabUrl }); e.requests.push(request);
    return { ...expected, blocked: false, controllerUrl: tabUrl, tabUrl, document, requests: [{ ...request }] };
  };
  for (const [phaseIndex, plan] of backslashMatrix(e.port, e.token).entries()) {
    const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget,
      storedTarget: plan.target, storedPositiveTarget: plan.positiveTarget, targetNativeId: 1431 + phaseIndex * 2,
      positiveNativeId: 1432 + phaseIndex * 2, nativeFilters: [plan.filter, plan.positiveFilter],
      addTarget: { success: true, syncPending: false }, addPositive: { success: true, syncPending: false },
      duplicate: { success: false, error: { code: 'rule_already_exists' } }, afterDuplicateFilters: [plan.filter],
      afterDuplicateUsage: structuredClone(e.initialUsage), removeTarget: { success: true, syncPending: false },
      removePositive: { success: true, syncPending: false }, targetRemovedFilters: [plan.positiveFilter],
      removedFilters: [], afterUsage: structuredClone(e.initialUsage), preflight: [], visits: [] };
    const cases = backslashCases();
    for (const [i, item] of cases.entries()) {
      const positive = item.kind === 'positive', expected = backslashExpectedBlock(plan, item);
      let blocked = positive ? !missingPositive : expected ? !missingSubjects : blockedNegatives;
      if (collapseEncoded && ['encoded', 'double-encoded'].includes(item.kind)) blocked = plan.kind === 'normal';
      const pre = receipt(backslashUri(e.port, e.token, plan.name, 'preflight', i, item), false); phase.preflight.push(pre);
      const visit = receipt(backslashUri(e.port, e.token, plan.name, 'armed', i, item), blocked,
        positive ? plan.positiveTarget : plan.target);
      visit.model = { nativeInputUrl: replaceBackslashMarker(pre.tabUrl, pre.marker, visit.marker),
        compiled: positive ? plan.positiveFilter : plan.filter, predicate: blocked, originalInputPredicate: blocked,
        selectedId: blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null };
      phase.visits.push(visit);
    }
    phase.targetRemovalIndex = cases.findIndex(item => item.kind === plan.kind);
    phase.targetRemoval = receipt(backslashUri(e.port, e.token, plan.name, 'removed-target', phase.targetRemovalIndex, cases[phase.targetRemovalIndex]), false);
    phase.positiveRemoval = receipt(backslashUri(e.port, e.token, plan.name, 'removed-positive', 11, cases[11]), false);
    e.phases.push(phase);
  }
  e.finalUsage = structuredClone(e.initialUsage); return e;
}
test('backslash gate accepts all independently classified visits and exact budgets', () => {
  assert.deepEqual(requireBackslashEvidence(modelEvidence()), { attempts: 104, preflights: 48, armed: 48, removalControls: 8,
    blockedBeforeHttp: 14, httpDocuments: 90, duplicateAliasesRejected: 4, originalInputDisagreements: 0 });
});
for (const [name, config] of [['missing subject blocker', { missingSubjects: true }],
  ['missing positive blocker', { missingPositive: true }], ['blocked negative control', { blockedNegatives: true }],
  ['encoded paths collapsed into raw paths', { collapseEncoded: true }]])
  test('mutual predicate agreement cannot hide ' + name, () => assert.throws(() => requireBackslashEvidence(modelEvidence(config))));
for (const [name, change] of [
  ['predicate/native disagreement', e => { e.phases[0].visits[0].model.predicate = false; }],
  ['wrong selector', e => { e.phases[0].visits[0].model.selectedId = e.phases[0].positiveNativeId; }],
  ['wrong native input', e => { e.phases[0].visits[0].model.nativeInputUrl += '-other'; }],
  ['wrong compiled filter', e => { e.phases[0].visits[0].model.compiled += '/other'; }],
  ['missing preflight', e => e.phases[0].preflight.pop()],
  ['missing armed visit', e => e.phases[0].visits.pop()],
  ['HTTP leak before blocking', e => e.phases[0].visits[0].requests.push({})],
  ['raw native backslash', e => { e.phases[0].preflight[1].tabUrl = e.phases[0].preflight[1].inputUrl; }],
  ['raw special URL', e => { e.phases[0].preflight[2].tabUrl = e.phases[0].preflight[2].inputUrl; }],
  ['collapsed repeated separators', e => { e.phases[0].preflight[3].tabUrl = e.phases[0].preflight[3].tabUrl.replace('left//right', 'left/right'); }],
  ['decoded encoded path', e => { e.phases[0].preflight[5].tabUrl = e.phases[0].preflight[5].tabUrl.replace('%5C', '/'); }],
  ['decoded double-encoded path', e => { e.phases[0].preflight[7].tabUrl = e.phases[0].preflight[7].tabUrl.replace('%255C', '%5C'); }],
  ['changed query serialization', e => { e.phases[0].preflight[9].tabUrl += 'other'; }],
  ['changed declared serialization', e => { e.phases[0].preflight[1].serializedUrl += 'other'; }],
  ['wrong HTTP URL', e => { e.phases[0].preflight[0].requests[0].url += 'other'; }],
  ['stale document UUID', e => { e.phases[0].preflight[0].requests[0].id = 'stale'; }],
  ['missing global HTTP receipt', e => e.requests.pop()],
  ['lost budget millisecond', e => { e.phases[0].afterUsage.usageRemaindersMs['21:general']--; }],
  ['wrong blocked reason', e => { e.phases[0].visits[0].controllerUrl = e.phases[0].visits[0].controllerUrl.replace('always', 'daily_limit'); }],
  ['wrong blocked target', e => { e.phases[0].visits[0].enforcedTarget += '-other'; }],
  ['accepted duplicate', e => { e.phases[0].duplicate.success = true; }],
  ['duplicate changed the filter', e => e.phases[0].afterDuplicateFilters.pop()],
  ['duplicate spent a remainder', e => { e.phases[0].afterDuplicateUsage.usageRemaindersMs['21:list-1']--; }],
  ['pending deletion', e => { e.phases[0].removeTarget.syncPending = true; }],
  ['retained native target', e => e.phases[0].targetRemovedFilters.push(e.phases[0].nativeFilters[0])],
  ['missing removal document', e => { e.phases[0].positiveRemoval.document = null; }],
  ['wrong removal control', e => { e.phases[0].targetRemovalIndex = 1; }]
]) test('backslash gate rejects ' + name, () => { const e = modelEvidence(); change(e); assert.throws(() => requireBackslashEvidence(e)); });

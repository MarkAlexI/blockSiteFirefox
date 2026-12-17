import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { paddingMatrix, paddingCases, paddingUri, paddingExpectedBlock, replacePaddingMarker,
  requirePaddingEvidence, PADDING_HOST } from '../e2e/url-padding-evidence.mjs';
import { ownsPaddingUrl, createPaddingFixture } from '../e2e/url-padding-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';

test('raw and encoded padding rules retain declared compiler and matching scope', () => {
  const plans = paddingMatrix(43145, 'unit145'), cases = paddingCases();
  assert.equal(plans.length, 5); assert.equal(cases.length, 16);
  for (const plan of plans) {
    assert.equal(createDnrUrlFilter(plan.target), plan.filter);
    assert.equal(createDnrUrlFilter(plan.duplicateTarget).toLowerCase(), plan.filter.toLowerCase());
    for (const [i, item] of cases.entries()) {
      const visit = paddingUri(43145, 'unit145', plan.name, 'preflight', i, item);
      assert.equal(doesUrlMatchBlockRule(visit.inputUrl, item.kind === 'positive' ? plan.positiveTarget : plan.target), paddingExpectedBlock(plan, item));
    }
  }
});
test('declared padding serializations agree with URL parsing without deriving the oracle from it', () => {
  for (const plan of paddingMatrix(43145, 'unit145')) for (const [i, item] of paddingCases().entries()) {
    const visit = paddingUri(43145, 'unit145', plan.name, 'preflight', i, item);
    assert.equal(new URL(visit.inputUrl).href, visit.serializedUrl, item.name);
  }
});
test('padding projection replaces exactly the captured native path marker', () => {
  const url = `http://${PADDING_HOST}:43145/qa145/run/phase/old/left%5Cright`;
  assert.equal(replacePaddingMarker(url, 'old', 'next'), url.replace('/old/', '/next/'));
  assert.throws(() => replacePaddingMarker(url, 'absent', 'next'));
  assert.throws(() => replacePaddingMarker(url + '/old', 'old', 'next'));
});
test('padding fixture ownership excludes foreign hosts, protocols and path tokens', () => {
  const url = `http://${PADDING_HOST}:43145/qa145/run/phase/old/match`;
  assert.equal(ownsPaddingUrl(new URL(url), 'run'), true);
  assert.equal(ownsPaddingUrl(new URL(url), 'other'), false);
  assert.equal(ownsPaddingUrl(new URL(url.replace('http:', 'https:')), 'run'), false);
  assert.equal(ownsPaddingUrl(new URL(url.replace(PADDING_HOST, 'unowned.bd-e2e.test')), 'run'), false);
});
test('padding loopback fixture provides real HTTP/DOM identities and restores navigation state', async () => {
  const previous = { previous: true }, e = { worker: {}, navigationFixture: previous };
  const fixture = await createPaddingFixture(e, 'http145');
  try {
    for (const [i, item] of paddingCases().entries()) {
      const visit = paddingUri(fixture.port, 'http145', 'phase', 'fixture', i, item), url = new URL(visit.serializedUrl);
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
    assert.equal(fixture.requests.length, 16); assert.equal(new Set(fixture.documents.map(d => d.id)).size, 16);
    assert.equal((await fetch(`http://127.0.0.1:${fixture.port}/unowned`)).status, 404);
    assert.equal(fixture.requests.length, 16);
  } finally { await fixture.close(); }
  assert.equal(e.navigationFixture, previous);
});
test('padding Firefox proxy callback stays scoped and restores its prior factory', async () => {
  const previous = () => 'previous HTML', e = { config: { fixtureHtml: previous }, proxy: { port: 43145 }, events: [] };
  const fixture = await createPaddingFixture(e, 'proxy145');
  try {
    const visit = paddingUri(43145, 'proxy145', 'phase', 'fixture', 0, paddingCases()[0]);
    e.events.push({ url: visit.serializedUrl, method: 'GET' });
    assert.ok(e.config.fixtureHtml(new URL(visit.serializedUrl)).includes(visit.marker));
    assert.equal(fixture.requests.length, 1); assert.equal(fixture.documents.length, 1);
    assert.equal(e.config.fixtureHtml(new URL(visit.serializedUrl.replace(':43145', ':43146'))), 'previous HTML');
    assert.equal(e.config.fixtureHtml(new URL('http://unowned.bd-e2e.test/qa145/proxy145/')), 'previous HTML');
  } finally { await fixture.close(); }
  assert.equal(e.config.fixtureHtml, previous);
});

// API-shaped records exercise the acceptance gate, not browser enforcement.
function modelEvidence({ missingSubjects = false, missingPositive = false, blockedNegatives = false, collapseEncoded = false } = {}) {
  const e = { scenario: '145', port: 43145, token: 'model145', blockedPage: 'moz-extension://model145/blocked.html',
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null }, phases: [], documents: [], requests: [] };
  e.emptyTarget = { success: false }; e.afterEmptyFilters = []; e.afterEmptyUsage = structuredClone(e.initialUsage);
  const receipt = (expected, blocked, target) => {
    if (blocked) return { ...expected, blocked: true, document: null, requests: [], enforcedTarget: target,
      controllerUrl: e.blockedPage + '?reason=always&url=' + encodeURIComponent(encodeURIComponent(target)) };
    const id = 'model-padding-document-' + e.documents.length, tabUrl = expected.serializedUrl;
    const document = { id, href: tabUrl, fixtureUrl: tabUrl }, request = { id, url: tabUrl };
    e.documents.push({ id, url: tabUrl }); e.requests.push(request);
    return { ...expected, blocked: false, controllerUrl: tabUrl, tabUrl, document, requests: [{ ...request }] };
  };
  for (const [phaseIndex, plan] of paddingMatrix(e.port, e.token).entries()) {
    const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget,
      storedTarget: plan.target, storedPositiveTarget: plan.positiveTarget, targetNativeId: 1451 + phaseIndex * 2,
      positiveNativeId: 1452 + phaseIndex * 2, nativeFilters: [plan.filter, plan.positiveFilter],
      addTarget: { success: true, syncPending: false }, addPositive: { success: true, syncPending: false },
      duplicate: { success: false, error: { code: 'rule_already_exists' } }, afterDuplicateFilters: [plan.filter],
      afterDuplicateUsage: structuredClone(e.initialUsage), removeTarget: { success: true, syncPending: false },
      removePositive: { success: true, syncPending: false }, targetRemovedFilters: [plan.positiveFilter],
      removedFilters: [], afterUsage: structuredClone(e.initialUsage), preflight: [], visits: [] };
    const cases = paddingCases();
    for (const [i, item] of cases.entries()) {
      const positive = item.kind === 'positive', expected = paddingExpectedBlock(plan, item);
      let blocked = positive ? !missingPositive : expected ? !missingSubjects : blockedNegatives;
      if (collapseEncoded && ['soh', 'nul'].includes(item.kind)) blocked = plan.kind === 'plain';
      const pre = receipt(paddingUri(e.port, e.token, plan.name, 'preflight', i, item), false); phase.preflight.push(pre);
      const visit = receipt(paddingUri(e.port, e.token, plan.name, 'armed', i, item), blocked,
        positive ? plan.positiveTarget : plan.target);
      visit.model = { nativeInputUrl: replacePaddingMarker(pre.tabUrl, pre.marker, visit.marker),
        compiled: positive ? plan.positiveFilter : plan.filter, predicate: blocked, originalInputPredicate: blocked,
        selectedId: blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null };
      phase.visits.push(visit);
    }
    phase.targetRemovalIndex = cases.findIndex(item => item.kind === plan.kind);
    phase.targetRemoval = receipt(paddingUri(e.port, e.token, plan.name, 'removed-target', phase.targetRemovalIndex, cases[phase.targetRemovalIndex]), false);
    phase.positiveRemoval = receipt(paddingUri(e.port, e.token, plan.name, 'removed-positive', cases.length - 1, cases.at(-1)), false);
    e.phases.push(phase);
  }
  e.finalUsage = structuredClone(e.initialUsage); return e;
}
test('padding gate accepts all independently classified visits and exact budgets', () => {
  assert.deepEqual(requirePaddingEvidence(modelEvidence()), { attempts: 170, preflights: 80, armed: 80, removalControls: 10,
    blockedBeforeHttp: 30, httpDocuments: 140, duplicateAliasesRejected: 5, originalInputDisagreements: 0 });
});
for (const [name, config] of [['missing subject blocker', { missingSubjects: true }],
  ['missing positive blocker', { missingPositive: true }], ['blocked negative control', { blockedNegatives: true }],
  ['encoded padding stripped as literal padding', { collapseEncoded: true }]])
  test('mutual predicate agreement cannot hide ' + name, () => assert.throws(() => requirePaddingEvidence(modelEvidence(config))));
for (const [name, change] of [
  ['predicate/native disagreement', e => { e.phases[0].visits[0].model.predicate = false; }],
  ['wrong selector', e => { e.phases[0].visits[0].model.selectedId = e.phases[0].positiveNativeId; }],
  ['wrong native input', e => { e.phases[0].visits[0].model.nativeInputUrl += '-other'; }],
  ['wrong compiled filter', e => { e.phases[0].visits[0].model.compiled += '/other'; }],
  ['missing preflight', e => e.phases[0].preflight.pop()],
  ['missing armed visit', e => e.phases[0].visits.pop()],
  ['HTTP leak before blocking', e => e.phases[0].visits[0].requests.push({})],
  ['untrimmed NUL', e => { e.phases[0].preflight[1].tabUrl = e.phases[0].preflight[1].inputUrl; }],
  ['untrimmed SOH', e => { e.phases[0].preflight[2].tabUrl = e.phases[0].preflight[2].inputUrl; }],
  ['untrimmed US', e => { e.phases[0].preflight[3].tabUrl = e.phases[0].preflight[3].inputUrl; }],
  ['untrimmed trailing NUL', e => { e.phases[0].preflight[4].tabUrl = e.phases[0].preflight[4].inputUrl; }],
  ['untrimmed mixed padding', e => { e.phases[0].preflight[5].tabUrl = e.phases[0].preflight[5].inputUrl; }],
  ['stripped internal SOH', e => { e.phases[0].preflight[6].tabUrl = e.phases[0].preflight[6].tabUrl.replace('%01', ''); }],
  ['stripped internal NUL', e => { e.phases[0].preflight[8].tabUrl = e.phases[0].preflight[8].tabUrl.replace('%00', ''); }],
  ['stripped internal DEL', e => { e.phases[0].preflight[11].tabUrl = e.phases[0].preflight[11].tabUrl.replace('%7F', ''); }],
  ['decoded double encoding', e => { e.phases[0].preflight[10].tabUrl = e.phases[0].preflight[10].tabUrl.replace('%2501', '%01'); }],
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
  ['wrong removal control', e => { e.phases[0].targetRemovalIndex = 1; }],
  ['accepted padding-only target', e => { e.emptyTarget.success = true; }],
  ['padding-only input installed a filter', e => { e.afterEmptyFilters.push('||'); }],
  ['padding-only input spent a remainder', e => { e.afterEmptyUsage.usageRemaindersMs['21:list-1']--; }]
]) test('padding gate rejects ' + name, () => { const e = modelEvidence(); change(e); assert.throws(() => requirePaddingEvidence(e)); });

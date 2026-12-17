import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { authorityMatrix, authorityCases, authorityUri, authorityExpectedBlock, authorityTransportUrl,
  replaceAuthorityMarker, requireAuthorityEvidence, AUTHORITY_HOST } from '../e2e/url-authority-evidence.mjs';
import { ownsAuthorityUrl, createAuthorityFixture } from '../e2e/url-authority-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';

test('authority targets compile canonical filters and distinguish the actual host from userinfo', () => {
  const plans = authorityMatrix(43142, 'unit142'), cases = authorityCases();
  assert.equal(plans.length, 4); assert.equal(cases.length, 12);
  for (const plan of plans) {
    assert.equal(createDnrUrlFilter(plan.target), plan.filter);
    assert.equal(createDnrUrlFilter(plan.duplicateTarget), plan.filter);
    for (const [i, item] of cases.entries()) {
      const url = authorityUri(43142, 'unit142', plan.name, 'preflight', i, item).inputUrl;
      assert.equal(new URL(url).hostname, item.host);
      assert.equal(doesUrlMatchBlockRule(url, item.kind === 'positive' ? plan.positiveTarget : plan.target), authorityExpectedBlock(plan, item));
    }
  }
});
test('authority projection changes exactly the captured path marker', () => {
  const url = `http://bd142:fixture-only@${AUTHORITY_HOST}:43142/qa142/run/phase/old/match`;
  assert.equal(replaceAuthorityMarker(url, 'old', 'next'), url.replace('/old/', '/next/'));
  assert.throws(() => replaceAuthorityMarker(url, 'absent', 'next'));
  assert.throws(() => replaceAuthorityMarker(url + '/old', 'old', 'next'));
});
test('authority ownership uses actual hostname, protocol and owned path token', () => {
  const url = `http://bd142:fixture-only@${AUTHORITY_HOST}:43142/qa142/run/phase/old/match`;
  assert.equal(ownsAuthorityUrl(new URL(url), 'run'), true);
  assert.equal(ownsAuthorityUrl(new URL(url), 'other'), false);
  assert.equal(ownsAuthorityUrl(new URL(url.replace('http:', 'https:')), 'run'), false);
  assert.equal(ownsAuthorityUrl(new URL(`http://${AUTHORITY_HOST}@unowned.bd-e2e.test:43142/qa142/run/phase/old/match`), 'run'), false);
});
test('authority loopback fixture serves HTTP identities on all owned hosts and restores navigation state', async () => {
  const previous = { previous: true }, e = { worker: {}, navigationFixture: previous };
  const fixture = await createAuthorityFixture(e, 'http142');
  try {
    for (const [index, item] of authorityCases().entries()) {
      const input = authorityUri(fixture.port, 'http142', 'phase', 'fixture', index, item).inputUrl;
      const url = new URL(input);
      assert.equal(fixture.owns(url), true);
      assert.equal(fixture.owns(new URL(input.replace(String(fixture.port), String(fixture.port + 1)))), false);
      const response = await new Promise((resolve, reject) => {
        get({ hostname: '127.0.0.1', port: fixture.port, path: url.pathname + url.search, headers: { host: url.host } }, res => {
          let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, body })); res.on('error', reject);
        }).on('error', reject);
      });
      assert.equal(response.status, 200); assert.ok(response.body.includes(authorityTransportUrl(input)));
      assert.equal(fixture.requests.at(-1).url, authorityTransportUrl(input));
    }
    assert.equal(fixture.requests.length, 12); assert.equal(new Set(fixture.documents.map(d => d.id)).size, 12);
    assert.equal((await fetch(`http://127.0.0.1:${fixture.port}/unowned`)).status, 404);
    assert.equal(fixture.requests.length, 12);
  } finally { await fixture.close(); }
  assert.equal(e.navigationFixture, previous);
});
test('authority Firefox proxy callback remains scoped and restores the prior factory', async () => {
  const previous = () => 'previous HTML', e = { config: { fixtureHtml: previous }, proxy: { port: 43142 }, events: [] };
  const fixture = await createAuthorityFixture(e, 'proxy142');
  try {
    const visit = authorityUri(43142, 'proxy142', 'phase', 'fixture', 0, authorityCases()[0]);
    e.events.push({ url: visit.inputUrl, method: 'GET' });
    assert.ok(e.config.fixtureHtml(new URL(visit.inputUrl)).includes(visit.marker));
    assert.equal(fixture.requests.length, 1); assert.equal(fixture.documents.length, 1);
    assert.equal(e.config.fixtureHtml(new URL(visit.inputUrl.replace(':43142', ':43143'))), 'previous HTML');
    assert.equal(e.config.fixtureHtml(new URL(`http://${AUTHORITY_HOST}@unowned.bd-e2e.test:43142/qa142/proxy142/path`)), 'previous HTML');
  } finally { await fixture.close(); }
  assert.equal(e.config.fixtureHtml, previous);
});

// API-shaped records test only the evidence gate, not browser enforcement.
function modelEvidence({ missingSubjects = false, missingPositive = false, blockedNegatives = false } = {}) {
  const e = { scenario: '142', port: 43142, token: 'model142', blockedPage: 'moz-extension://model142/blocked.html',
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null }, phases: [], documents: [], requests: [] };
  const receipt = (expected, blocked, target) => {
    if (blocked) return { ...expected, blocked: true, document: null, requests: [], enforcedTarget: target,
      controllerUrl: e.blockedPage + '?reason=always&url=' + encodeURIComponent(encodeURIComponent(target)) };
    const id = 'model-authority-document-' + e.documents.length;
    const tabUrl = new URL(expected.inputUrl).href, transportUrl = authorityTransportUrl(expected.inputUrl);
    const document = { id, href: tabUrl, fixtureUrl: transportUrl }, request = { id, url: transportUrl };
    e.documents.push({ id, url: transportUrl }); e.requests.push(request);
    return { ...expected, blocked: false, controllerUrl: tabUrl, tabUrl, document, requests: [{ ...request }] };
  };
  for (const [phaseIndex, plan] of authorityMatrix(e.port, e.token).entries()) {
    const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget,
      storedTarget: plan.target, storedPositiveTarget: plan.positiveTarget, targetNativeId: 1421 + phaseIndex * 2,
      positiveNativeId: 1422 + phaseIndex * 2, nativeFilters: [plan.filter, plan.positiveFilter],
      addTarget: { success: true, syncPending: false }, addPositive: { success: true, syncPending: false },
      duplicate: { success: false, error: { code: 'rule_already_exists' } }, afterDuplicateFilters: [plan.filter],
      afterDuplicateUsage: structuredClone(e.initialUsage), removeTarget: { success: true, syncPending: false },
      removePositive: { success: true, syncPending: false }, targetRemovedFilters: [plan.positiveFilter],
      removedFilters: [], afterUsage: structuredClone(e.initialUsage), preflight: [], visits: [] };
    const cases = authorityCases();
    for (const [index, item] of cases.entries()) {
      const positive = item.kind === 'positive', expectedBlock = authorityExpectedBlock(plan, item);
      const blocked = positive ? !missingPositive : expectedBlock ? !missingSubjects : blockedNegatives;
      const pre = receipt(authorityUri(e.port, e.token, plan.name, 'preflight', index, item), false);
      phase.preflight.push(pre);
      const visit = receipt(authorityUri(e.port, e.token, plan.name, 'armed', index, item), blocked,
        positive ? plan.positiveTarget : plan.target);
      visit.model = { nativeInputUrl: replaceAuthorityMarker(pre.tabUrl, pre.marker, visit.marker),
        compiled: positive ? plan.positiveFilter : plan.filter, predicate: blocked, originalInputPredicate: blocked,
        selectedId: blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null };
      phase.visits.push(visit);
    }
    phase.targetRemoval = receipt(authorityUri(e.port, e.token, plan.name, 'removed-target', 2, cases[2]), false);
    phase.positiveRemoval = receipt(authorityUri(e.port, e.token, plan.name, 'removed-positive', 11, cases[11]), false);
    e.phases.push(phase);
  }
  e.finalUsage = structuredClone(e.initialUsage); return e;
}
test('authority gate accepts all independently classified visits and exact budgets', () => {
  assert.deepEqual(requireAuthorityEvidence(modelEvidence()), { attempts: 104, preflights: 48, armed: 48, removalControls: 8,
    blockedBeforeHttp: 30, httpDocuments: 74, duplicateAliasesRejected: 4, originalInputDisagreements: 0 });
});
test('authority gate permits exact native credential redaction without changing host or path', () => {
  const e = modelEvidence();
  for (const phase of e.phases) {
    const visits = [...phase.preflight, ...phase.visits, phase.targetRemoval, phase.positiveRemoval];
    for (const visit of visits) if (!visit.blocked) {
      visit.tabUrl = authorityTransportUrl(visit.tabUrl); visit.document.href = authorityTransportUrl(visit.document.href);
    }
    for (const [i, visit] of phase.visits.entries())
      visit.model.nativeInputUrl = replaceAuthorityMarker(phase.preflight[i].tabUrl, phase.preflight[i].marker, visit.marker);
  }
  requireAuthorityEvidence(e);
});
for (const [name, config] of [['missing subject blocker', { missingSubjects: true }],
  ['missing positive blocker', { missingPositive: true }], ['blocked unrelated host', { blockedNegatives: true }]])
  test('mutual predicate agreement cannot hide ' + name, () => assert.throws(() => requireAuthorityEvidence(modelEvidence(config))));
for (const [name, change] of [
  ['predicate/native disagreement', e => { e.phases[0].visits[0].model.predicate = false; }],
  ['wrong selector', e => { e.phases[0].visits[0].model.selectedId = e.phases[0].positiveNativeId; }],
  ['wrong native input', e => { e.phases[0].visits[0].model.nativeInputUrl += '-other'; }],
  ['wrong compiled filter', e => { e.phases[0].visits[0].model.compiled += '/other'; }],
  ['missing preflight', e => e.phases[0].preflight.pop()],
  ['missing armed visit', e => e.phases[0].visits.pop()],
  ['HTTP leak before blocking', e => e.phases[0].visits[0].requests.push({})],
  ['wrong native hostname', e => { e.phases[0].preflight[1].tabUrl = e.phases[0].preflight[1].tabUrl.replace(AUTHORITY_HOST, 'unowned.bd-e2e.test'); }],
  ['wrong native credential', e => { e.phases[0].preflight[2].tabUrl = e.phases[0].preflight[2].tabUrl.replace('fixture-only', 'other'); }],
  ['wrong document hostname', e => { e.phases[0].preflight[0].document.href = 'http://unowned.bd-e2e.test/'; }],
  ['wrong HTTP hostname', e => { e.phases[0].preflight[0].requests[0].url = 'http://unowned.bd-e2e.test/'; }],
  ['credentials in an HTTP URL', e => { e.phases[0].preflight[2].document.fixtureUrl = e.phases[0].preflight[2].inputUrl; }],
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
  ['missing removal document', e => { e.phases[0].positiveRemoval.document = null; }]
]) test('authority gate rejects ' + name, () => { const e = modelEvidence(); change(e); assert.throws(() => requireAuthorityEvidence(e)); });

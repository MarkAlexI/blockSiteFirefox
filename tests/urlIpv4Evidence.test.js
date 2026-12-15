import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { ipv4Matrix, ipv4Cases, ipv4Uri, replaceIpv4Marker, requireIpv4Evidence, IPV4_HOST } from '../e2e/url-ipv4-evidence.mjs';
import { ownsIpv4Url, createIpv4Fixture } from '../e2e/url-ipv4-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';

test('seven numeric targets compile to canonical IPv4 filters for all ten URL spellings and controls', () => {
  const plans = ipv4Matrix(43140, 'unit140'), cases = ipv4Cases();
  assert.equal(plans.length, 7); assert.equal(cases.length, 13);
  for (const plan of plans) {
    assert.equal(createDnrUrlFilter(plan.target), plan.filter);
    assert.equal(createDnrUrlFilter(plan.duplicateTarget), plan.filter);
    for (const [i, item] of cases.entries()) {
      const url = ipv4Uri(43140, 'unit140', plan.name, 'preflight', i, item).inputUrl;
      assert.equal(ownsIpv4Url(new URL(url), 'unit140'), true);
      assert.equal(ownsIpv4Url(new URL(url), 'other-run'), false);
      assert.equal(doesUrlMatchBlockRule(url, item.kind === 'positive' ? plan.positiveTarget : plan.target),
        item.kind === 'subject' || item.kind === 'positive');
    }
  }
});
test('numeric projection changes only the captured native path marker', () => {
  const url = 'http://127.0.0.1:43140/qa140/run/hex/old/match';
  assert.equal(replaceIpv4Marker(url, 'old', 'next'), url.replace('/old/', '/next/'));
  assert.throws(() => replaceIpv4Marker(url, 'absent', 'next'));
  assert.throws(() => replaceIpv4Marker(url + '/old', 'old', 'next'));
});
test('the real loopback fixture owns the numeric requests and restores Chromium navigation state', async () => {
  const previous = { previous: true }, e = { worker: {}, navigationFixture: previous };
  const f = await createIpv4Fixture(e, 'http140');
  try {
    for (const [i, item] of ipv4Cases().slice(0, 10).entries()) {
      const visit = ipv4Uri(f.port, 'http140', 'hex', 'fixture', i, item);
      assert.equal(f.owns(new URL(visit.inputUrl)), true);
      assert.equal(f.owns(new URL(visit.inputUrl.replace(String(f.port), String(f.port + 1)))), false);
      const response = await new Promise((resolve, reject) => {
        get(visit.inputUrl, res => {
          let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, body })); res.on('error', reject);
        }).on('error', reject);
      });
      assert.equal(response.status, 200); assert.ok(response.body.includes(visit.marker));
    }
    assert.equal(f.requests.length, 10); assert.equal(f.documents.length, 10);
    assert.equal(new Set(f.documents.map(d => d.id)).size, 10);
    assert.ok(f.requests.every(r => r.transport === 'http-loopback' && new URL(r.url).hostname === IPV4_HOST));
    assert.equal((await fetch(`http://127.0.0.1:${f.port}/unowned`)).status, 404);
    assert.equal(f.requests.length, 10);
  } finally { await f.close(); }
  assert.equal(e.navigationFixture, previous);
});
test('Firefox keeps its existing proxy and restores the previous HTML factory after owned controls', async () => {
  const previous = () => 'previous HTML', e = { config: { fixtureHtml: previous }, events: [] };
  const f = await createIpv4Fixture(e, 'proxy140');
  try {
    const item = ipv4Cases().at(-1), visit = ipv4Uri(f.port, 'proxy140', 'hex', 'fixture', 12, item);
    e.events.push({ url: visit.inputUrl, method: 'GET', transport: 'http-proxy' });
    assert.ok(e.config.fixtureHtml(new URL(visit.inputUrl)).includes(visit.marker));
    assert.equal(f.requests.length, 1); assert.equal(f.documents.length, 1);
    assert.equal(e.config.fixtureHtml(new URL('http://unowned.bd-e2e.test/')), 'previous HTML');
  } finally { await f.close(); }
  assert.equal(e.config.fixtureHtml, previous);
});

// API-shaped records exercise only the acceptance gate, never native behavior.
function modelEvidence({ enforceSubjects = true, enforcePositive = true, blockNegative = false } = {}) {
  const e = { scenario: '140', port: 43140, token: 'model140', blockedPage: 'moz-extension://model140/blocked.html',
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null }, phases: [], documents: [], requests: [] };
  const receipt = (expected, item, blocked, target) => {
    if (blocked) return { ...expected, blocked: true, document: null, requests: [], enforcedTarget: target,
      controllerUrl: e.blockedPage + '?reason=always&url=' + encodeURIComponent(encodeURIComponent(target)) };
    const id = 'model-ipv4-document-' + e.documents.length;
    const host = ['subject', 'path-control'].includes(item.kind) ? IPV4_HOST : item.host;
    const tabUrl = expected.inputUrl.replace(item.host, host), document = { id, href: tabUrl, fixtureUrl: tabUrl };
    const request = { id, url: tabUrl }; e.documents.push({ id, url: tabUrl }); e.requests.push(request);
    return { ...expected, blocked: false, controllerUrl: tabUrl, tabUrl, document, requests: [{ ...request }] };
  };
  for (const [phaseIndex, plan] of ipv4Matrix(e.port, e.token).entries()) {
    const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget,
      storedTarget: plan.target, storedPositiveTarget: plan.positiveTarget, targetNativeId: 1401 + phaseIndex * 2,
      positiveNativeId: 1402 + phaseIndex * 2, nativeFilters: [plan.filter, plan.positiveFilter],
      addTarget: { success: true, syncPending: false }, addPositive: { success: true, syncPending: false },
      duplicate: { success: false, error: { code: 'rule_already_exists' } }, afterDuplicateFilters: [plan.filter],
      afterDuplicateUsage: structuredClone(e.initialUsage),
      removeTarget: { success: true, syncPending: false }, removePositive: { success: true, syncPending: false },
      targetRemovedFilters: [plan.positiveFilter], removedFilters: [], afterUsage: structuredClone(e.initialUsage), preflight: [], visits: [] };
    const cases = ipv4Cases();
    for (const [index, item] of cases.entries()) {
      const positive = item.kind === 'positive', subject = item.kind === 'subject';
      const pre = receipt(ipv4Uri(e.port, e.token, plan.name, 'preflight', index, item), item, false);
      phase.preflight.push(pre);
      const blocked = positive ? enforcePositive : subject ? enforceSubjects : blockNegative;
      const visit = receipt(ipv4Uri(e.port, e.token, plan.name, 'armed', index, item), item, blocked,
        positive ? plan.positiveTarget : plan.target);
      visit.model = { nativeInputUrl: replaceIpv4Marker(pre.tabUrl, pre.marker, visit.marker),
        compiled: positive ? plan.positiveFilter : plan.filter, predicate: blocked, originalInputPredicate: blocked,
        selectedId: blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null };
      phase.visits.push(visit);
    }
    phase.targetRemoval = receipt(ipv4Uri(e.port, e.token, plan.name, 'removed-target', 0, cases[0]), cases[0], false);
    phase.positiveRemoval = receipt(ipv4Uri(e.port, e.token, plan.name, 'removed-positive', cases.length - 1, cases.at(-1)), cases.at(-1), false);
    e.phases.push(phase);
  }
  e.finalUsage = structuredClone(e.initialUsage); return e;
}
test('IPv4 gate accepts all 196 model visits with early blocks, aliases and exact budgets', () => {
  assert.deepEqual(requireIpv4Evidence(modelEvidence()), { attempts: 196, preflights: 91, armed: 91,
    removalControls: 14, blockedBeforeHttp: 77, httpDocuments: 119, duplicateAliasesRejected: 7, originalInputDisagreements: 0 });
});
for (const [name, configuration] of [['missing subject blocker', { enforceSubjects: false }],
  ['missing positive blocker', { enforcePositive: false }], ['blocked negative control', { blockNegative: true }]]) {
  test('matching predicates cannot hide ' + name, () => assert.throws(() => requireIpv4Evidence(modelEvidence(configuration))));
}
for (const [name, change] of [
  ['native/predicate disagreement', e => { e.phases[0].visits[0].model.predicate = false; }],
  ['wrong selector', e => { e.phases[0].visits[0].model.selectedId = e.phases[0].positiveNativeId; }],
  ['wrong native input URL', e => { e.phases[0].visits[0].model.nativeInputUrl += '-other'; }],
  ['wrong compiler result', e => { e.phases[0].visits[0].model.compiled += '/other'; }],
  ['unserialized native host', e => { e.phases[0].preflight[1].tabUrl = e.phases[0].preflight[1].inputUrl; }],
  ['missing preflight', e => e.phases[0].preflight.pop()],
  ['missing armed visit', e => e.phases[0].visits.pop()],
  ['HTTP leak before blocking', e => e.phases[0].visits[0].requests.push({})],
  ['stale document UUID', e => { e.phases[0].preflight[0].requests[0].id = 'stale'; }],
  ['missing global HTTP receipt', e => e.requests.pop()],
  ['lost budget millisecond', e => { e.phases[0].afterUsage.usageRemaindersMs['21:general']--; }],
  ['wrong blocked reason', e => { e.phases[0].visits[0].controllerUrl = e.phases[0].visits[0].controllerUrl.replace('always', 'daily_limit'); }],
  ['wrong enforced target', e => { e.phases[0].visits[0].enforcedTarget += '-other'; }],
  ['accepted duplicate alias', e => { e.phases[0].duplicate.success = true; }],
  ['alias changed the native filter', e => e.phases[0].afterDuplicateFilters.pop()],
  ['alias consumed a budget remainder', e => { e.phases[0].afterDuplicateUsage.usageRemaindersMs['21:list-1']--; }],
  ['pending deletion', e => { e.phases[0].removeTarget.syncPending = true; }],
  ['retained native target', e => e.phases[0].targetRemovedFilters.push(e.phases[0].nativeFilters[0])],
  ['lost final removal document', e => { e.phases[0].positiveRemoval.document = null; }]
]) test('IPv4 gate rejects ' + name, () => { const e = modelEvidence(); change(e); assert.throws(() => requireIpv4Evidence(e)); });

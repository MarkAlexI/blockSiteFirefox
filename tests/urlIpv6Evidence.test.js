import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { ipv6Matrix, ipv6Cases, ipv6Uri, replaceIpv6Marker, requireIpv6Evidence, IPV6_HOST } from '../e2e/url-ipv6-evidence.mjs';
import { ownsIpv6Url, createIpv6Fixture } from '../e2e/url-ipv6-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';

test('five IPv6 targets compile canonical filters for seven URL spellings and controls', () => {
  const plans = ipv6Matrix(43141, 'unit141'), cases = ipv6Cases();
  assert.equal(plans.length, 5); assert.equal(cases.length, 10);
  for (const plan of plans) {
    assert.equal(createDnrUrlFilter(plan.target), plan.filter);
    assert.equal(createDnrUrlFilter(plan.duplicateTarget), plan.filter);
    for (const [i, item] of cases.entries()) {
      const url = ipv6Uri(43141, 'unit141', plan.name, 'preflight', i, item).inputUrl;
      assert.equal(ownsIpv6Url(new URL(url), 'unit141'), true);
      assert.equal(ownsIpv6Url(new URL(url), 'other-run'), false);
      assert.equal(doesUrlMatchBlockRule(url, item.kind === 'positive' ? plan.positiveTarget : plan.target),
        item.kind === 'subject' || item.kind === 'positive');
    }
  }
});
test('numeric projection changes only the captured native path marker', () => {
  const url = 'http://[::1]:43141/qa141/run/hex/old/match';
  assert.equal(replaceIpv6Marker(url, 'old', 'next'), url.replace('/old/', '/next/'));
  assert.throws(() => replaceIpv6Marker(url, 'absent', 'next'));
  assert.throws(() => replaceIpv6Marker(url + '/old', 'old', 'next'));
});
test('the real loopback fixture owns the numeric requests and restores Chromium navigation state', async () => {
  const previous = { previous: true }, e = { worker: {}, navigationFixture: previous };
  const f = await createIpv6Fixture(e, 'http141');
  try {
    for (const [i, item] of ipv6Cases().slice(0, 7).entries()) {
      const visit = ipv6Uri(f.port, 'http141', 'hex', 'fixture', i, item);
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
    assert.equal(f.requests.length, 7); assert.equal(f.documents.length, 7);
    assert.equal(new Set(f.documents.map(d => d.id)).size, 7);
    assert.ok(f.requests.every(r => r.transport === 'http-ipv6' && new URL(r.url).hostname === IPV6_HOST));
    assert.equal((await fetch(`http://127.0.0.1:${f.port}/unowned`)).status, 404);
    assert.equal(f.requests.length, 7);
  } finally { await f.close(); }
  assert.equal(e.navigationFixture, previous);
});
test('Firefox keeps its existing proxy and restores the previous HTML factory after owned controls', async () => {
  const previous = () => 'previous HTML', e = { config: { fixtureHtml: previous }, events: [] };
  const f = await createIpv6Fixture(e, 'proxy141');
  try {
    const item = ipv6Cases().at(-1), visit = ipv6Uri(f.port, 'proxy141', 'hex', 'fixture', 9, item);
    e.events.push({ url: visit.inputUrl, method: 'GET', transport: 'http-proxy' });
    assert.ok(e.config.fixtureHtml(new URL(visit.inputUrl)).includes(visit.marker));
    assert.equal(f.requests.length, 1); assert.equal(f.documents.length, 1);
    assert.equal(e.config.fixtureHtml(new URL('http://unowned.bd-e2e.test/')), 'previous HTML');
  } finally { await f.close(); }
  assert.equal(e.config.fixtureHtml, previous);
});

test('the same owned port serves Chromium DNS controls through the IPv4 listener', async () => {
  const e = { worker: {} }, f = await createIpv6Fixture(e, 'v4control141');
  try {
    const item = ipv6Cases().at(-1), visit = ipv6Uri(f.port, 'v4control141', 'canonical', 'fixture', 9, item);
    const url = new URL(visit.inputUrl);
    const response = await new Promise((resolve, reject) => {
      get(`http://127.0.0.1:${f.port}${url.pathname}`, { headers: { host: url.host } }, res => {
        let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body })); res.on('error', reject);
      }).on('error', reject);
    });
    assert.equal(response.status, 200); assert.ok(response.body.includes(visit.marker));
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].url, visit.inputUrl);
    assert.equal(f.requests[0].transport, 'http-ipv4'); assert.equal(f.requests[0].localFamily, 'IPv4');
  } finally { await f.close(); }
});

// API-shaped records exercise only the acceptance gate, never native behavior.
function modelEvidence({ enforceSubjects = true, enforcePositive = true, blockNegative = false } = {}) {
  const e = { scenario: '141', port: 43141, token: 'model141', blockedPage: 'moz-extension://model141/blocked.html',
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null }, phases: [], documents: [], requests: [] };
  const receipt = (expected, item, blocked, target) => {
    if (blocked) return { ...expected, blocked: true, document: null, requests: [], enforcedTarget: target,
      controllerUrl: e.blockedPage + '?reason=always&url=' + encodeURIComponent(encodeURIComponent(target)) };
    const id = 'model-ipv6-document-' + e.documents.length;
    const host = ['subject', 'path-control'].includes(item.kind) ? IPV6_HOST : item.host;
    const tabUrl = expected.inputUrl.replace(item.host, host), document = { id, href: tabUrl, fixtureUrl: tabUrl };
    const numeric = ['subject', 'path-control'].includes(item.kind);
    const request = { id, url: tabUrl, transport: numeric ? 'http-ipv6' : 'http-proxy',
      ...(numeric ? { localFamily: 'IPv6' } : {}) };
    e.documents.push({ id, url: tabUrl }); e.requests.push(request);
    return { ...expected, blocked: false, controllerUrl: tabUrl, tabUrl, document, requests: [{ ...request }] };
  };
  for (const [phaseIndex, plan] of ipv6Matrix(e.port, e.token).entries()) {
    const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget,
      storedTarget: plan.target, storedPositiveTarget: plan.positiveTarget, targetNativeId: 1411 + phaseIndex * 2,
      positiveNativeId: 1412 + phaseIndex * 2, nativeFilters: [plan.filter, plan.positiveFilter],
      addTarget: { success: true, syncPending: false }, addPositive: { success: true, syncPending: false },
      duplicate: { success: false, error: { code: 'rule_already_exists' } }, afterDuplicateFilters: [plan.filter],
      afterDuplicateUsage: structuredClone(e.initialUsage),
      removeTarget: { success: true, syncPending: false }, removePositive: { success: true, syncPending: false },
      targetRemovedFilters: [plan.positiveFilter], removedFilters: [], afterUsage: structuredClone(e.initialUsage), preflight: [], visits: [] };
    const cases = ipv6Cases();
    for (const [index, item] of cases.entries()) {
      const positive = item.kind === 'positive', subject = item.kind === 'subject';
      const pre = receipt(ipv6Uri(e.port, e.token, plan.name, 'preflight', index, item), item, false);
      phase.preflight.push(pre);
      const blocked = positive ? enforcePositive : subject ? enforceSubjects : blockNegative;
      const visit = receipt(ipv6Uri(e.port, e.token, plan.name, 'armed', index, item), item, blocked,
        positive ? plan.positiveTarget : plan.target);
      visit.model = { nativeInputUrl: replaceIpv6Marker(pre.tabUrl, pre.marker, visit.marker),
        compiled: positive ? plan.positiveFilter : plan.filter, predicate: blocked, originalInputPredicate: blocked,
        selectedId: blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null };
      phase.visits.push(visit);
    }
    phase.targetRemoval = receipt(ipv6Uri(e.port, e.token, plan.name, 'removed-target', 0, cases[0]), cases[0], false);
    phase.positiveRemoval = receipt(ipv6Uri(e.port, e.token, plan.name, 'removed-positive', cases.length - 1, cases.at(-1)), cases.at(-1), false);
    e.phases.push(phase);
  }
  e.finalUsage = structuredClone(e.initialUsage); return e;
}
test('IPv6 gate accepts all 110 model visits with early blocks, aliases and exact budgets', () => {
  assert.deepEqual(requireIpv6Evidence(modelEvidence()), { attempts: 110, preflights: 50, armed: 50,
    removalControls: 10, blockedBeforeHttp: 40, httpDocuments: 70, duplicateAliasesRejected: 5, originalInputDisagreements: 0 });
});
for (const [name, configuration] of [['missing subject blocker', { enforceSubjects: false }],
  ['missing positive blocker', { enforcePositive: false }], ['blocked negative control', { blockNegative: true }]]) {
  test('matching predicates cannot hide ' + name, () => assert.throws(() => requireIpv6Evidence(modelEvidence(configuration))));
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
  ['IPv4 transport for an IPv6 document', e => { e.phases[0].preflight[0].requests[0].transport = 'http-ipv4'; }],
  ['wrong socket family', e => { e.phases[0].preflight[0].requests[0].localFamily = 'IPv4'; }],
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
]) test('IPv6 gate rejects ' + name, () => { const e = modelEvidence(); change(e); assert.throws(() => requireIpv6Evidence(e)); });

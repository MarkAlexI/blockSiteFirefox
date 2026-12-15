import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { boundaryMatrix, boundaryUri, replaceBoundaryMarker, requireBoundaryEvidence } from '../e2e/url-boundary-evidence.mjs';
import { ownsBoundaryUrl, createBoundaryFixture } from '../e2e/url-boundary-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';
import { isBlockedURL } from '../scripts/isBlockedURL.js';

test('boundary inputs keep URL endings intact and compile supported advanced patterns', () => {
  const plans = boundaryMatrix(43139, 'unit139');
  assert.equal(plans.length, 4); assert.equal(plans.flatMap(plan => plan.paths).length, 38);
  for (const plan of plans) {
    assert.equal(createDnrUrlFilter(plan.target), plan.filter);
    assert.equal(isBlockedURL([{ url: plan.target }]), false);
    assert.equal(createDnrUrlFilter(plan.positiveTarget), plan.positiveFilter);
    for (const [i, leaf] of plan.paths.entries()) {
      const url = boundaryUri(43139, 'unit139', plan.name, 'preflight', i, leaf).inputUrl;
      assert.ok(url.endsWith('/' + leaf));
      assert.equal(ownsBoundaryUrl(new URL(url), 'unit139'), true);
      assert.equal(ownsBoundaryUrl(new URL(url), 'other-run'), false);
    }
    assert.equal(doesUrlMatchBlockRule(boundaryUri(43139, 'unit139', plan.name, 'armed', 99, plan.positivePath, true).inputUrl, plan.positiveTarget), true);
    assert.equal(doesUrlMatchBlockRule(boundaryUri(43139, 'unit139', plan.name, 'armed', 100, plan.negativePath).inputUrl, plan.target), false);
  }
  for (const plan of plans.slice(0, 2)) {
    const url = boundaryUri(43139, 'unit139', plan.name, 'armed', 0, 'item').inputUrl;
    assert.equal(doesUrlMatchBlockRule(url, plan.target), true);
    assert.equal(new URL(url).search, ''); assert.equal(new URL(url).hash, '');
  }
});
test('boundary native URL projection replaces only its unique path marker', () => {
  const url = 'http://boundary139.bd-e2e.test:43139/qa139/run/end/old/item?#';
  assert.equal(replaceBoundaryMarker(url, 'old', 'next'), url.replace('/old/', '/next/'));
  assert.throws(() => replaceBoundaryMarker(url, 'missing', 'next'));
  assert.throws(() => replaceBoundaryMarker(url + 'old', 'old', 'next'));
});
test('real boundary HTTP fixture carries ownership in the path and restores the previous transport', async () => {
  const previous = { previous: true }, e = { worker: {}, navigationFixture: previous };
  const fixture = await createBoundaryFixture(e, 'http139');
  try {
    for (const [index, ending] of ['', '?', '#', '?#'].entries()) {
      const input = boundaryUri(fixture.port, 'http139', 'separator-end', 'fixture', index, 'item' + ending);
      assert.equal(fixture.owns(new URL(input.inputUrl)), true);
      assert.equal(fixture.owns(new URL(input.inputUrl.replace(String(fixture.port), String(fixture.port + 1)))), false);
      const local = input.inputUrl.replace('boundary139.bd-e2e.test', '127.0.0.1');
      const response = await new Promise((resolve, reject) => {
        get(local, { headers: { host: `boundary139.bd-e2e.test:${fixture.port}` } }, res => {
          let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, body })); res.on('error', reject);
        }).on('error', reject);
      });
      assert.equal(response.status, 200);
      const html = response.body;
      assert.ok(html.includes('bd-url-id')); assert.ok(html.includes(input.marker));
    }
    assert.equal(fixture.requests.length, 4); assert.equal(fixture.documents.length, 4);
    assert.equal(new Set(fixture.documents.map(document => document.id)).size, 4);
    assert.ok(fixture.requests.every(request => !request.url.includes('#')));
    assert.equal((await fetch(`http://127.0.0.1:${fixture.port}/unowned`)).status, 404);
    assert.equal(fixture.requests.length, 4);
  } finally { await fixture.close(); }
  assert.equal(e.navigationFixture, previous);
});
// API-shaped model records test the result gate; these are not browser evidence.
function modelEvidence({ positive = true, negative = false, zeroEnd = true } = {}) {
  const e = { scenario: '139', port: 43139, token: 'model139', blockedPage: 'moz-extension://model139/blocked.html',
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null }, phases: [], documents: [], requests: [] };
  const receipt = (expected, blocked, target) => {
    if (blocked) return { ...expected, blocked: true, document: null, requests: [], enforcedTarget: target,
      controllerUrl: e.blockedPage + '?reason=always&url=' + encodeURIComponent(encodeURIComponent(target)) };
    const id = 'model-http-document-' + e.documents.length, tabUrl = expected.inputUrl.replace('^', '%5E');
    const fixtureUrl = tabUrl.split('#', 1)[0], document = { id, href: tabUrl, fixtureUrl };
    const request = { id, url: fixtureUrl }; e.documents.push({ id, url: fixtureUrl }); e.requests.push(request);
    return { ...expected, blocked: false, controllerUrl: tabUrl, tabUrl, document, requests: [{ ...request }] };
  };
  for (const [phaseIndex, plan] of boundaryMatrix(e.port, e.token).entries()) {
    const n = plan.paths.length;
    const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget,
      storedTarget: plan.target, storedPositiveTarget: plan.positiveTarget, targetNativeId: 1391 + phaseIndex * 2,
      positiveNativeId: 1392 + phaseIndex * 2, nativeFilters: [plan.filter, plan.positiveFilter],
      addTarget: { success: true, syncPending: false }, addPositive: { success: true, syncPending: false },
      removeTarget: { success: true, syncPending: false }, removePositive: { success: true, syncPending: false },
      targetRemovedFilters: [plan.positiveFilter], removedFilters: [], afterUsage: structuredClone(e.initialUsage), preflight: [], visits: [] };
    const paths = [...plan.paths, plan.positivePath, plan.negativePath];
    for (const [index, leaf] of paths.entries()) {
      const isPositive = index === n;
      const pre = receipt(boundaryUri(e.port, e.token, plan.name, 'preflight', index, leaf, isPositive), false);
      phase.preflight.push(pre);
      const blocked = isPositive ? positive : index === n + 1 ? negative : index === 0 && phaseIndex < 2 ? zeroEnd : index % 3 === 0;
      const visit = receipt(boundaryUri(e.port, e.token, plan.name, 'armed', index, leaf, isPositive), blocked, isPositive ? plan.positiveTarget : plan.target);
      visit.model = { nativeInputUrl: replaceBoundaryMarker(pre.tabUrl, pre.marker, visit.marker),
        compiled: isPositive ? plan.positiveFilter : plan.filter, predicate: blocked, originalInputPredicate: blocked,
        selectedId: blocked ? (isPositive ? phase.positiveNativeId : phase.targetNativeId) : null };
      phase.visits.push(visit);
    }
    const first = phase.visits.slice(0, n).findIndex(visit => visit.blocked); phase.targetRemovalIndex = first < 0 ? 0 : first;
    phase.targetRemoval = receipt(boundaryUri(e.port, e.token, plan.name, 'removed-target', phase.targetRemovalIndex, paths[phase.targetRemovalIndex]), false);
    phase.positiveRemoval = receipt(boundaryUri(e.port, e.token, plan.name, 'removed-positive', n, plan.positivePath, true), false);
    e.phases.push(phase);
  }
  e.finalUsage = structuredClone(e.initialUsage); return e;
}
test('boundary result gate accepts all one hundred model visits', () => assert.equal(requireBoundaryEvidence(modelEvidence()).attempts, 100));
test('matching models cannot hide absent zero-length end-separator enforcement', () => assert.throws(() => requireBoundaryEvidence(modelEvidence({ zeroEnd: false }))));
test('matching models cannot hide an absent independent positive control', () => assert.throws(() => requireBoundaryEvidence(modelEvidence({ positive: false }))));
test('matching models cannot hide blocking of the unrelated-path negative control', () => assert.throws(() => requireBoundaryEvidence(modelEvidence({ negative: true }))));
test('typed URL decisions remain diagnostic while the native tabs.url contract is enforced', () => {
  const e = modelEvidence(); e.phases[2].visits[0].model.originalInputPredicate = !e.phases[2].visits[0].model.predicate;
  assert.equal(requireBoundaryEvidence(e).originalInputDisagreements, 1);
});
for (const [name, change] of [
  ['native/predicate disagreement', e => { e.phases[0].visits[0].model.predicate = false; }],
  ['compiled selector mismatch', e => { e.phases[0].visits[0].model.selectedId = e.phases[0].positiveNativeId; }],
  ['changed native empty delimiter', e => { e.phases[0].visits[1].model.nativeInputUrl = e.phases[0].visits[1].model.nativeInputUrl.slice(0, -1); }],
  ['wrong compiled filter', e => { e.phases[0].visits[0].model.compiled += '/other'; }],
  ['missing preflight', e => e.phases[0].preflight.pop()],
  ['missing native visit', e => e.phases[0].visits.pop()],
  ['HTTP leak before blocking', e => e.phases[0].visits[0].requests.push({})],
  ['stale document identity', e => { e.phases[0].preflight[0].requests[0].id = 'stale'; }],
  ['missing global HTTP receipt', e => e.requests.pop()],
  ['lost millisecond', e => e.phases[0].afterUsage.usageRemaindersMs['21:general']--],
  ['wrong blocked reason', e => { e.phases[0].visits[0].controllerUrl = e.phases[0].visits[0].controllerUrl.replace('always', 'daily_limit'); }],
  ['wrong enforced target', e => { e.phases[0].visits[0].enforcedTarget += '-other'; }],
  ['pending target deletion', e => { e.phases[0].removeTarget.syncPending = true; }],
  ['retained native filter', e => e.phases[0].targetRemovedFilters.push(e.phases[0].nativeFilters[0])],
  ['missing final removal control', e => { e.phases[0].positiveRemoval.document = null; }]
]) test('boundary result gate rejects ' + name, () => { const e = modelEvidence(); change(e); assert.throws(() => requireBoundaryEvidence(e)); });

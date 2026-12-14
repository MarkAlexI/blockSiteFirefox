import test from 'node:test';
import assert from 'node:assert/strict';
import { specialEncodingMatrix, specialEncodingUri, replaceVisitMarker, requireSpecialEncodingEvidence } from '../e2e/url-special-encoding-evidence.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';
import { isBlockedURL } from '../scripts/isBlockedURL.js';

test('special-encoding inputs preserve advanced separators and declare independent positive/negative controls', () => {
  const matrix = specialEncodingMatrix(43138);
  assert.equal(matrix.length, 4); assert.equal(matrix.flatMap(phase => phase.paths).length, 28);
  for (const plan of matrix) {
    assert.equal(createDnrUrlFilter(plan.target), plan.filter);
    assert.equal(isBlockedURL([{ url: plan.target }]), false);
    assert.equal(createDnrUrlFilter(plan.positiveTarget), plan.positiveFilter);
    assert.equal(doesUrlMatchBlockRule(specialEncodingUri(43138, 'unit', plan.name, 'armed', 7, plan.positivePath).inputUrl, plan.positiveTarget), true);
    assert.equal(doesUrlMatchBlockRule(specialEncodingUri(43138, 'unit', plan.name, 'armed', 8, plan.negativePath).inputUrl, plan.target), false);
  }
});
test('native URL projection changes only its unique visit marker without recanonicalizing the URL', () => {
  assert.equal(replaceVisitMarker('http://fixture.test/literal%7C+?qa137=old-marker', 'old-marker', 'new-marker'),
    'http://fixture.test/literal%7C+?qa137=new-marker');
  assert.throws(() => replaceVisitMarker('http://fixture.test/no-marker', 'old-marker', 'new-marker'));
  assert.throws(() => replaceVisitMarker('http://fixture.test/old-marker?qa137=old-marker', 'old-marker', 'new-marker'));
});
// Deliberately API-shaped model data for the oracle; not captured browser results.
function modelEvidence({ positive = true, negative = false } = {}) {
  const e = { scenario: '138', port: 43138, token: 'model138', blockedPage: 'moz-extension://model138/blocked.html',
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null }, phases: [], documents: [], requests: [] };
  const receipt = (expected, blocked, target) => {
    if (blocked) return { ...expected, blocked: true, document: null, requests: [], enforcedTarget: target,
      controllerUrl: e.blockedPage + '?reason=always&url=' + encodeURIComponent(encodeURIComponent(target)) };
    const id = 'model-http-document-' + e.documents.length, tabUrl = expected.inputUrl.replace('|', '%7C');
    const document = { id, href: tabUrl, fixtureUrl: expected.inputUrl };
    const request = { id, url: expected.inputUrl }; e.documents.push({ id, url: document.fixtureUrl }); e.requests.push(request);
    return { ...expected, blocked: false, controllerUrl: tabUrl, tabUrl, document, requests: [{ ...request }] };
  };
  for (const [phaseIndex, plan] of specialEncodingMatrix(e.port).entries()) {
    const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget,
      storedTarget: plan.target, storedPositiveTarget: plan.positiveTarget, targetNativeId: 1381 + phaseIndex * 2,
      positiveNativeId: 1382 + phaseIndex * 2, nativeFilters: [plan.filter, plan.positiveFilter],
      addTarget: { success: true, syncPending: false }, addPositive: { success: true, syncPending: false },
      removeTarget: { success: true, syncPending: false }, removePositive: { success: true, syncPending: false },
      targetRemovedFilters: [plan.positiveFilter], removedFilters: [], afterUsage: structuredClone(e.initialUsage), preflight: [], visits: [] };
    const paths = [...plan.paths, plan.positivePath, plan.negativePath];
    for (const [index, path] of paths.entries()) {
      const pre = receipt(specialEncodingUri(e.port, e.token, plan.name, 'preflight', index, path), false);
      phase.preflight.push(pre);
      const blocked = index === 7 ? positive : index === 8 ? negative : index % 3 === 0;
      const visit = receipt(specialEncodingUri(e.port, e.token, plan.name, 'armed', index, path), blocked, index === 7 ? plan.positiveTarget : plan.target);
      visit.model = { nativeInputUrl: replaceVisitMarker(pre.tabUrl, pre.marker, visit.marker),
        compiled: index === 7 ? plan.positiveFilter : plan.filter, predicate: blocked, originalInputPredicate: blocked,
        selectedId: blocked ? (index === 7 ? phase.positiveNativeId : phase.targetNativeId) : null };
      phase.visits.push(visit);
    }
    const first = phase.visits.slice(0, 7).findIndex(visit => visit.blocked); phase.targetRemovalIndex = first < 0 ? 0 : first;
    phase.targetRemoval = receipt(specialEncodingUri(e.port, e.token, plan.name, 'removed-target', phase.targetRemovalIndex, paths[phase.targetRemovalIndex]), false);
    phase.positiveRemoval = receipt(specialEncodingUri(e.port, e.token, plan.name, 'removed-positive', 7, plan.positivePath), false);
    e.phases.push(phase);
  }
  e.finalUsage = structuredClone(e.initialUsage); return e;
}
test('the differential oracle accepts complete model controls with all eighty observed visits', () => {
  const result = requireSpecialEncodingEvidence(modelEvidence()); assert.equal(result.attempts, 80);
});
test('original typed-URL differences are diagnostic and cannot replace the actual runtime input contract', () => {
  const e = modelEvidence(); e.phases[0].visits[0].model.originalInputPredicate = !e.phases[0].visits[0].model.predicate;
  assert.equal(requireSpecialEncodingEvidence(e).originalInputDisagreements, 1);
});
test('matching model decisions cannot hide a missing native positive control', () => assert.throws(() => requireSpecialEncodingEvidence(modelEvidence({ positive: false }))));
test('matching model decisions cannot hide native blocking of the independent negative control', () => assert.throws(() => requireSpecialEncodingEvidence(modelEvidence({ negative: true }))));
for (const [name, change] of [
  ['predicate/native disagreement', e => { e.phases[0].visits[0].model.predicate = false; }],
  ['compiled selector disagreement', e => { e.phases[0].visits[0].model.selectedId = e.phases[0].positiveNativeId; }],
  ['typed URL substituted for tabs.url', e => { e.phases[0].visits[0].model.nativeInputUrl = e.phases[0].visits[0].inputUrl; }],
  ['missing phase', e => e.phases.pop()],
  ['missing preflight', e => e.phases[0].preflight.pop()],
  ['missing armed observation', e => e.phases[0].visits.pop()],
  ['wrong compiler output', e => { e.phases[0].visits[0].model.compiled += '/other'; }],
  ['HTTP leak before native blocking', e => e.phases[0].visits[0].requests.push({})],
  ['wrong blocked reason', e => { e.phases[0].visits[0].controllerUrl = e.phases[0].visits[0].controllerUrl.replace('always', 'daily_limit'); }],
  ['wrong enforced target', e => { e.phases[0].visits[0].enforcedTarget += '-other'; }],
  ['lost HTTP/DOM identity', e => { e.phases[0].preflight[0].requests[0].id = 'unrelated'; }],
  ['one lost millisecond', e => e.phases[0].afterUsage.usageRemaindersMs['21:general']--],
  ['failed target deletion', e => { e.phases[0].removeTarget.success = false; }],
  ['stale target filter', e => e.phases[0].targetRemovedFilters.push(e.phases[0].nativeFilters[0])],
  ['failed final removal control', e => { e.phases[0].positiveRemoval.document = null; }]
]) test('special-encoding oracle rejects ' + name, () => {
  const e = modelEvidence(); change(e); assert.throws(() => requireSpecialEncodingEvidence(e));
});

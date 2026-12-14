import assert from 'node:assert/strict';
import { DOT_HOST } from './url-canonicalization-evidence.mjs';

export function specialEncodingMatrix(port) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  const variants = (name, raw, encoded, twice) => [raw, raw + '+', raw + '%2B', encoded,
    encoded + '+', encoded + '%2B', twice].map(suffix => '/' + name + suffix);
  return [
    ['literal-pipe', 'literal|^', variants('literal', '|', '%7C', '%257C')],
    ['encoded-pipe', 'literal%7C^', variants('literal', '|', '%7C', '%257C')],
    ['literal-plus', 'plus+^', variants('plus', '+', '%2B', '%252B')],
    ['encoded-plus', 'plus%2B^', variants('plus', '+', '%2B', '%252B')]
  ].map(([name, pattern, paths]) => ({ name, target: `${DOT_HOST}^${port}/${pattern}`,
    filter: `||${DOT_HOST}^${port}/${pattern}`, paths,
    positiveTarget: `${DOT_HOST}:${port}/positive-${name}`, positivePath: `/positive-${name}`,
    positiveFilter: `||${DOT_HOST}:${port}/positive-${name}`, negativePath: `/unrelated-${name}` }));
}
export function specialEncodingUri(port, token, phase, mode, index, path) {
  const marker = `${token}-${phase}-${mode}-${index}`;
  return { marker, inputUrl: `http://${DOT_HOST}:${port}${path}?qa137=${marker}` };
}
export function replaceVisitMarker(nativeUrl, oldMarker, newMarker) {
  assert.equal(nativeUrl.split(oldMarker).length, 2, 'the captured tabs.url contains exactly its own marker');
  return nativeUrl.replace(oldMarker, newMarker);
}
function requireBudgets(usage) {
  for (const [key, value] of [['21:general', 123417], ['21:list-1', 43991]])
    assert.equal(usage.usageSeconds[key] * 1000 + (usage.usageRemaindersMs[key] || 0), value);
  assert.equal(usage.lastSample, null);
}
export function requireSpecialEncodingEvidence(evidence) {
  assert.equal(evidence.scenario, '138');
  const matrix = specialEncodingMatrix(evidence.port), allowed = [], blocked = [];
  requireBudgets(evidence.initialUsage); assert.deepEqual(evidence.initialFilters, []);
  assert.equal(evidence.phases.length, matrix.length);
  const receipt = (visit, expected) => {
    assert.equal(visit.marker, expected.marker); assert.equal(visit.inputUrl, expected.inputUrl);
    assert.equal(typeof visit.blocked, 'boolean');
    if (visit.blocked) {
      assert.deepEqual(visit.requests, []); assert.equal(visit.document, null);
      assert.ok(visit.controllerUrl.startsWith(evidence.blockedPage));
      const url = new URL(visit.controllerUrl); assert.equal(url.searchParams.get('reason'), 'always');
      assert.equal(decodeURIComponent(url.searchParams.get('url')), visit.enforcedTarget);
      blocked.push(visit);
    } else {
      assert.ok(visit.document?.id?.length > 10); assert.equal(visit.requests.length, 1);
      assert.equal(visit.requests[0].id, visit.document.id);
      assert.equal(visit.requests[0].url, visit.document.fixtureUrl);
      assert.ok(visit.tabUrl.includes(visit.marker)); assert.ok(visit.document.href.includes(visit.marker));
      allowed.push(visit);
    }
  };
  for (const [phaseIndex, plan] of matrix.entries()) {
    const phase = evidence.phases[phaseIndex]; assert.equal(phase.name, plan.name);
    assert.equal(phase.target, plan.target); assert.equal(phase.positiveTarget, plan.positiveTarget);
    assert.equal(phase.addTarget.success, true); assert.equal(phase.addTarget.syncPending, false);
    assert.equal(phase.addPositive.success, true); assert.equal(phase.addPositive.syncPending, false);
    assert.deepEqual([...phase.nativeFilters].sort(), [plan.filter, plan.positiveFilter].sort());
    assert.equal(phase.preflight.length, 9); assert.equal(phase.visits.length, 9);
    const paths = [...plan.paths, plan.positivePath, plan.negativePath];
    for (const [index, path] of paths.entries()) {
      const pre = phase.preflight[index], visit = phase.visits[index];
      receipt(pre, specialEncodingUri(evidence.port, evidence.token, plan.name, 'preflight', index, path));
      assert.equal(pre.blocked, false);
      receipt(visit, specialEncodingUri(evidence.port, evidence.token, plan.name, 'armed', index, path));
      const model = visit.model;
      assert.equal(model.nativeInputUrl, replaceVisitMarker(pre.tabUrl, pre.marker, visit.marker));
      assert.equal(model.compiled, index === 7 ? plan.positiveFilter : plan.filter);
      assert.equal(model.predicate, visit.blocked, 'production predicate agrees with actual native enforcement');
      assert.equal(model.selectedId, visit.blocked ? (index === 7 ? phase.positiveNativeId : phase.targetNativeId) : null,
        'compiled native-rule selector agrees with the observed document');
      if (!visit.blocked) assert.equal(visit.tabUrl, model.nativeInputUrl, 'the actual runtime input matches its unarmed native serialization');
      if (visit.blocked) assert.equal(visit.enforcedTarget, index === 7 ? phase.storedPositiveTarget : phase.storedTarget);
      if (index === 7) assert.equal(visit.blocked, true, 'independent native positive control');
      if (index === 8) assert.equal(visit.blocked, false, 'independent unrelated-path negative control');
    }
    assert.equal(phase.removeTarget.success, true); assert.equal(phase.removeTarget.syncPending, false);
    assert.deepEqual(phase.targetRemovedFilters, [plan.positiveFilter]);
    const firstBlocked = phase.visits.slice(0, 7).findIndex(visit => visit.blocked);
    const chosen = firstBlocked < 0 ? 0 : firstBlocked; assert.equal(phase.targetRemovalIndex, chosen);
    receipt(phase.targetRemoval, specialEncodingUri(evidence.port, evidence.token, plan.name, 'removed-target', chosen, paths[chosen]));
    assert.equal(phase.targetRemoval.blocked, false);
    assert.equal(phase.removePositive.success, true); assert.equal(phase.removePositive.syncPending, false);
    assert.deepEqual(phase.removedFilters, []);
    receipt(phase.positiveRemoval, specialEncodingUri(evidence.port, evidence.token, plan.name, 'removed-positive', 7, plan.positivePath));
    assert.equal(phase.positiveRemoval.blocked, false);
    assert.deepEqual(phase.afterUsage, evidence.initialUsage);
  }
  assert.deepEqual(evidence.finalUsage, evidence.initialUsage);
  assert.equal(allowed.length + blocked.length, 80);
  assert.ok(blocked.length >= 4 && blocked.length <= 32);
  assert.equal(new Set(allowed.map(visit => visit.document.id)).size, allowed.length);
  assert.equal(evidence.requests.length, allowed.length); assert.equal(evidence.documents.length, allowed.length);
  return { attempts: 80, blockedBeforeHttp: blocked.length, httpDocuments: allowed.length,
    originalInputDisagreements: evidence.phases.flatMap(phase => phase.visits).filter(visit => visit.model.originalInputPredicate !== visit.model.predicate).length };
}

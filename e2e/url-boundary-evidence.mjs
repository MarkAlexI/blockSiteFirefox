import assert from 'node:assert/strict';

export const BOUNDARY_HOST = 'boundary139.bd-e2e.test';
export const POSITIVE_HOST = 'positive139.bd-e2e.test';
export function boundaryMatrix(port, token) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  assert.match(token, /^[a-z0-9-]+$/i);
  const endings = ['', '?', '?q=1', '#', '#section', '?#', '?q=1#section', '/next', 's', '-tail', '%5E', '^'];
  const carets = ['left^right', 'left%5Eright', 'left%255Eright', 'left/right', 'left+right', 'leftright', 'left_right'];
  return [
    ['separator', 'item^', endings.map(suffix => 'item' + suffix)],
    ['separator-end', 'item^|', endings.map(suffix => 'item' + suffix)],
    ['caret-separator', 'left^right|', carets],
    ['encoded-caret', 'left%5Eright|', carets]
  ].map(([name, pattern, paths]) => {
    const target = `${BOUNDARY_HOST}^${port}/qa139/${token}/${name}/*/${pattern}`;
    return { name, paths, target, filter: '||' + target, positiveTarget: POSITIVE_HOST,
      positiveFilter: '||' + POSITIVE_HOST, positivePath: 'positive', negativePath: 'unrelated' };
  });
}
export function boundaryUri(port, token, phase, mode, index, leaf, positive = false) {
  const marker = `${token}-${phase}-${mode}-${index}`;
  return { marker, inputUrl: `http://${positive ? POSITIVE_HOST : BOUNDARY_HOST}:${port}/qa139/${token}/${phase}/${marker}/${leaf}` };
}
export function replaceBoundaryMarker(nativeUrl, before, after) {
  assert.equal(nativeUrl.split(before).length, 2, 'one unique path marker in captured tabs.url');
  return nativeUrl.replace(before, after);
}
export const boundaryMarker = value => new URL(value).pathname.split('/')[4];
export function requireBoundaryEvidence(e) {
  assert.equal(e.scenario, '139');
  const plans = boundaryMatrix(e.port, e.token), allowed = [], blocked = [];
  assert.deepEqual(e.initialFilters, []);
  for (const [key, milliseconds] of [['21:general', 123417], ['21:list-1', 43991]]) {
    assert.equal(e.initialUsage.usageSeconds[key] * 1000 + (e.initialUsage.usageRemaindersMs[key] || 0), milliseconds);
  }
  assert.equal(e.initialUsage.lastSample, null);
  assert.equal(e.phases.length, plans.length);
  const receipt = (visit, expected) => {
    assert.equal(visit.marker, expected.marker); assert.equal(visit.inputUrl, expected.inputUrl);
    assert.equal(typeof visit.blocked, 'boolean');
    if (visit.blocked) {
      assert.deepEqual(visit.requests, []); assert.equal(visit.document, null);
      assert.ok(visit.controllerUrl.startsWith(e.blockedPage));
      const url = new URL(visit.controllerUrl); assert.equal(url.searchParams.get('reason'), 'always');
      assert.equal(decodeURIComponent(url.searchParams.get('url')), visit.enforcedTarget);
      blocked.push(visit);
    } else {
      assert.ok(visit.document?.id?.length > 10); assert.equal(visit.requests.length, 1);
      assert.equal(visit.requests[0].id, visit.document.id);
      assert.equal(visit.requests[0].url, visit.document.fixtureUrl);
      assert.equal(boundaryMarker(visit.requests[0].url), visit.marker);
      assert.equal(boundaryMarker(visit.tabUrl), visit.marker);
      assert.equal(boundaryMarker(visit.document.href), visit.marker);
      allowed.push(visit);
    }
  };
  for (const [i, plan] of plans.entries()) {
    const phase = e.phases[i], n = plan.paths.length;
    assert.equal(phase.name, plan.name); assert.equal(phase.target, plan.target);
    assert.equal(phase.positiveTarget, plan.positiveTarget);
    for (const key of ['addTarget', 'addPositive', 'removeTarget', 'removePositive']) {
      assert.equal(phase[key].success, true); assert.equal(phase[key].syncPending, false);
    }
    assert.deepEqual([...phase.nativeFilters].sort(), [plan.filter, plan.positiveFilter].sort());
    assert.ok(Number.isInteger(phase.targetNativeId)); assert.ok(Number.isInteger(phase.positiveNativeId));
    assert.notEqual(phase.targetNativeId, phase.positiveNativeId);
    assert.equal(phase.preflight.length, n + 2); assert.equal(phase.visits.length, n + 2);
    const paths = [...plan.paths, plan.positivePath, plan.negativePath];
    for (const [index, path] of paths.entries()) {
      const positive = index === n, pre = phase.preflight[index], visit = phase.visits[index];
      receipt(pre, boundaryUri(e.port, e.token, plan.name, 'preflight', index, path, positive));
      assert.equal(pre.blocked, false);
      receipt(visit, boundaryUri(e.port, e.token, plan.name, 'armed', index, path, positive));
      const model = visit.model;
      assert.equal(model.nativeInputUrl, replaceBoundaryMarker(pre.tabUrl, pre.marker, visit.marker));
      assert.equal(model.compiled, positive ? plan.positiveFilter : plan.filter);
      assert.equal(model.predicate, visit.blocked, 'predicate agrees with native DNR for ' + visit.inputUrl);
      assert.equal(model.selectedId, visit.blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null);
      if (!visit.blocked) assert.equal(visit.tabUrl, model.nativeInputUrl);
      else assert.equal(visit.enforcedTarget, positive ? phase.storedPositiveTarget : phase.storedTarget);
      if (positive) assert.equal(visit.blocked, true, 'independent positive host must block');
      if (index === n + 1) assert.equal(visit.blocked, false, 'independent unrelated path must remain reachable');
      if (index === 0 && i < 2) {
        assert.ok(pre.tabUrl.endsWith('/item'), 'zero-length separator is exercised without query or hash');
        assert.equal(visit.blocked, true, 'final caret must also match the actual end of a URL');
      }
    }
    assert.deepEqual(phase.targetRemovedFilters, [plan.positiveFilter]);
    const first = phase.visits.slice(0, n).findIndex(visit => visit.blocked), chosen = first < 0 ? 0 : first;
    assert.equal(phase.targetRemovalIndex, chosen);
    receipt(phase.targetRemoval, boundaryUri(e.port, e.token, plan.name, 'removed-target', chosen, paths[chosen]));
    assert.equal(phase.targetRemoval.blocked, false);
    assert.deepEqual(phase.removedFilters, []);
    receipt(phase.positiveRemoval, boundaryUri(e.port, e.token, plan.name, 'removed-positive', n, plan.positivePath, true));
    assert.equal(phase.positiveRemoval.blocked, false);
    assert.deepEqual(phase.afterUsage, e.initialUsage);
  }
  assert.deepEqual(e.finalUsage, e.initialUsage);
  assert.equal(allowed.length + blocked.length, 100);
  assert.ok(blocked.length >= 6);
  assert.equal(new Set(allowed.map(visit => visit.document.id)).size, allowed.length);
  assert.equal(e.requests.length, allowed.length); assert.equal(e.documents.length, allowed.length);
  for (const visit of allowed) {
    assert.equal(e.documents.filter(document => document.id === visit.document.id && document.url === visit.document.fixtureUrl).length, 1);
    assert.equal(e.requests.filter(request => request.url === visit.requests[0].url).length, 1);
  }
  return { attempts: 100, preflights: 46, armed: 46, removalControls: 8,
    blockedBeforeHttp: blocked.length, httpDocuments: allowed.length,
    originalInputDisagreements: e.phases.flatMap(phase => phase.visits).filter(visit => visit.model.originalInputPredicate !== visit.model.predicate).length };
}

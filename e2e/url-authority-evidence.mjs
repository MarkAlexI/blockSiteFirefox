import assert from 'node:assert/strict';

export const AUTHORITY_HOST = 'authority142.bd-e2e.test';
export const AUTHORITY_NEGATIVE_HOST = 'negative142.bd-e2e.test';
export const AUTHORITY_PREFIX_HOST = 'x' + AUTHORITY_HOST;
export const AUTHORITY_POSITIVE_HOST = 'positive142.bd-e2e.test';
export function authorityMatrix(port, token) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  assert.match(token, /^[a-z0-9-]+$/i);
  return [['plain-domain', '', false], ['credential-domain', 'bd142:fixture-only@', false],
    ['credential-path', 'bd142:fixture-only@', true], ['repeated-at-path', 'first@second:p%40ss@', true]]
    .map(([name, userinfo, scoped]) => {
      const scope = scoped ? `:${port}/qa142/${token}/${name}/*/match` : '';
      return { name, scoped, target: userinfo ? `http://${userinfo}${AUTHORITY_HOST}${scope}` : AUTHORITY_HOST,
        duplicateTarget: `http://${AUTHORITY_HOST}${scope}`, filter: `||${AUTHORITY_HOST}${scope}`,
        positiveTarget: AUTHORITY_POSITIVE_HOST, positiveFilter: '||' + AUTHORITY_POSITIVE_HOST };
    });
}
export const authorityCases = () => [
  { name: 'plain', host: AUTHORITY_HOST, userinfo: '', kind: 'subject' },
  { name: 'username', host: AUTHORITY_HOST, userinfo: 'bd142@', kind: 'subject' },
  { name: 'password', host: AUTHORITY_HOST, userinfo: 'bd142:fixture-only@', kind: 'subject' },
  { name: 'encoded', host: AUTHORITY_HOST, userinfo: 'first%40second:p%3Ass@', kind: 'subject' },
  { name: 'repeated-at', host: AUTHORITY_HOST, userinfo: 'first@second:p%40ss@', kind: 'subject' },
  { name: 'deceptive-user', host: AUTHORITY_HOST, userinfo: AUTHORITY_NEGATIVE_HOST + ':fixture-only@', kind: 'subject' },
  { name: 'host-in-user', host: AUTHORITY_NEGATIVE_HOST, userinfo: AUTHORITY_HOST + ':fixture-only@', kind: 'host-control' },
  { name: 'host-in-encoded-user', host: AUTHORITY_NEGATIVE_HOST, userinfo: AUTHORITY_HOST + '%40else:fixture-only@', kind: 'host-control' },
  { name: 'host-in-query', host: AUTHORITY_NEGATIVE_HOST, userinfo: '', kind: 'host-control', query: '?decoy=' + AUTHORITY_HOST },
  { name: 'prefix-host', host: AUTHORITY_PREFIX_HOST, userinfo: AUTHORITY_HOST + ':fixture-only@', kind: 'host-control' },
  { name: 'different-path', host: AUTHORITY_HOST, userinfo: 'bd142:fixture-only@', kind: 'path-control', leaf: 'unrelated' },
  { name: 'positive', host: AUTHORITY_POSITIVE_HOST, userinfo: '', kind: 'positive' }
];
export function authorityUri(port, token, phase, mode, index, item) {
  const marker = `${token}-${phase}-${mode}-${index}`;
  return { marker, inputUrl: `http://${item.userinfo}${item.host}:${port}/qa142/${token}/${phase}/${marker}/${item.leaf || 'match'}${item.query || ''}` };
}
export const authorityMarker = value => new URL(value).pathname.split('/')[4];
export function authorityTransportUrl(value) {
  const url = new URL(value); url.username = ''; url.password = ''; return url.href;
}
export function replaceAuthorityMarker(value, before, after) {
  assert.equal(value.split(before).length, 2, 'exactly one captured native path marker');
  return value.replace(before, after);
}
export const authorityExpectedBlock = (plan, item) => ['subject', 'positive'].includes(item.kind) ||
  (item.kind === 'path-control' && !plan.scoped);

// Native APIs can redact userinfo. Accept only its exact serialized form or
// that form with credentials removed; hostname, port, path and query stay exact.
function requireNativeAuthorityUrl(value, input) {
  const serialized = new URL(input).href, transport = authorityTransportUrl(input);
  assert.ok(value === serialized || value === transport, 'native URL preserves the actual authority and path');
}
export function requireAuthorityEvidence(e) {
  assert.equal(e.scenario, '142');
  const plans = authorityMatrix(e.port, e.token), cases = authorityCases(), allowed = [], blocked = [];
  assert.deepEqual(e.initialFilters, []);
  for (const [key, milliseconds] of [['21:general', 123417], ['21:list-1', 43991]])
    assert.equal(e.initialUsage.usageSeconds[key] * 1000 + (e.initialUsage.usageRemaindersMs[key] || 0), milliseconds);
  assert.equal(e.initialUsage.lastSample, null); assert.equal(e.phases.length, plans.length);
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
      const transportUrl = authorityTransportUrl(expected.inputUrl);
      requireNativeAuthorityUrl(visit.tabUrl, expected.inputUrl);
      requireNativeAuthorityUrl(visit.document.href, expected.inputUrl);
      assert.equal(visit.document.fixtureUrl, transportUrl, 'HTTP/DOM receipt belongs to the actual host');
      assert.ok(visit.document.id.length > 10); assert.equal(visit.requests.length, 1);
      assert.equal(visit.requests[0].url, transportUrl); assert.equal(visit.requests[0].id, visit.document.id);
      assert.equal(authorityMarker(visit.requests[0].url), visit.marker);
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
      receipt(pre, authorityUri(e.port, e.token, plan.name, 'preflight', index, item)); assert.equal(pre.blocked, false);
      receipt(visit, authorityUri(e.port, e.token, plan.name, 'armed', index, item));
      assert.equal(visit.blocked, authorityExpectedBlock(plan, item), 'independent actual-host expectation');
      assert.equal(visit.model.nativeInputUrl, replaceAuthorityMarker(pre.tabUrl, pre.marker, visit.marker));
      assert.equal(visit.model.compiled, positive ? plan.positiveFilter : plan.filter);
      assert.equal(visit.model.predicate, visit.blocked);
      assert.equal(visit.model.selectedId, visit.blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null);
      if (!visit.blocked) assert.equal(visit.tabUrl, visit.model.nativeInputUrl);
      else assert.equal(visit.enforcedTarget, positive ? phase.storedPositiveTarget : phase.storedTarget);
    }
    assert.deepEqual(phase.targetRemovedFilters, [plan.positiveFilter]);
    receipt(phase.targetRemoval, authorityUri(e.port, e.token, plan.name, 'removed-target', 2, cases[2]));
    assert.equal(phase.targetRemoval.blocked, false);
    assert.deepEqual(phase.removedFilters, []);
    receipt(phase.positiveRemoval, authorityUri(e.port, e.token, plan.name, 'removed-positive', 11, cases[11]));
    assert.equal(phase.positiveRemoval.blocked, false); assert.deepEqual(phase.afterUsage, e.initialUsage);
  }
  assert.deepEqual(e.finalUsage, e.initialUsage);
  assert.equal(allowed.length + blocked.length, 104); assert.equal(blocked.length, 30);
  assert.equal(new Set(allowed.map(visit => visit.document.id)).size, allowed.length);
  assert.equal(e.requests.length, allowed.length); assert.equal(e.documents.length, allowed.length);
  for (const visit of allowed) {
    assert.equal(e.documents.filter(d => d.id === visit.document.id && d.url === visit.document.fixtureUrl).length, 1);
    assert.equal(e.requests.filter(r => r.url === visit.requests[0].url).length, 1);
  }
  return { attempts: 104, preflights: 48, armed: 48, removalControls: 8, blockedBeforeHttp: 30,
    httpDocuments: 74, duplicateAliasesRejected: 4,
    originalInputDisagreements: e.phases.flatMap(p => p.visits).filter(v => v.model.originalInputPredicate !== v.model.predicate).length };
}

import assert from 'node:assert/strict';

export const IPV6_HOST = '[::1]';
export const IPV6_POSITIVE_HOST = 'positive141.bd-e2e.test';
export const IPV6_NEGATIVE_HOST = 'negative141.bd-e2e.test';
export const ipv6Spellings = Object.freeze([
  '[::1]', '[0:0:0:0:0:0:0:1]', '[0000:0000:0000:0000:0000:0000:0000:0001]',
  '[0:0::1]', '[::0001]', '[0:0:0:0:0:0::1]', '[::0.0.0.1]'
]);
export function ipv6Matrix(port, token) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  assert.match(token, /^[a-z0-9-]+$/i);
  return [['canonical', IPV6_HOST], ['expanded', '[0:0:0:0:0:0:0:1]'],
    ['padded', '[0000:0000:0000:0000:0000:0000:0000:0001]'],
    ['http-expanded', 'http://[0:0:0:0:0:0:0:1]'], ['embedded-v4', '[::0.0.0.1]']]
    .map(([name, inputHost]) => {
      const tail = `:${port}/qa141/${token}/${name}/*/match`;
      return { name, target: inputHost + tail, duplicateTarget: `http://${IPV6_HOST}${tail}`,
        filter: `||${IPV6_HOST}${tail}`, positiveTarget: IPV6_POSITIVE_HOST,
        positiveFilter: '||' + IPV6_POSITIVE_HOST };
    });
}
export const ipv6Cases = () => [
  ...ipv6Spellings.map(host => ({ host, leaf: 'match', kind: 'subject' })),
  { host: IPV6_HOST, leaf: 'unrelated', kind: 'path-control' },
  { host: IPV6_NEGATIVE_HOST, leaf: 'match', kind: 'host-control' },
  { host: IPV6_POSITIVE_HOST, leaf: 'match', kind: 'positive' }
];
export function ipv6Uri(port, token, phase, mode, index, item) {
  const marker = `${token}-${phase}-${mode}-${index}`;
  return { marker, inputUrl: `http://${item.host}:${port}/qa141/${token}/${phase}/${marker}/${item.leaf}` };
}
export const ipv6Marker = value => new URL(value).pathname.split('/')[4];
export function replaceIpv6Marker(nativeUrl, before, after) {
  assert.equal(nativeUrl.split(before).length, 2, 'one unique path marker in captured tabs.url');
  return nativeUrl.replace(before, after);
}

export function requireIpv6Evidence(e) {
  assert.equal(e.scenario, '141');
  const plans = ipv6Matrix(e.port, e.token), cases = ipv6Cases(), allowed = [], blocked = [];
  assert.deepEqual(e.initialFilters, []);
  for (const [key, milliseconds] of [['21:general', 123417], ['21:list-1', 43991]]) {
    assert.equal(e.initialUsage.usageSeconds[key] * 1000 + (e.initialUsage.usageRemaindersMs[key] || 0), milliseconds);
  }
  assert.equal(e.initialUsage.lastSample, null);
  assert.equal(e.phases.length, plans.length);
  const receipt = (visit, expected, item) => {
    assert.equal(visit.marker, expected.marker); assert.equal(visit.inputUrl, expected.inputUrl);
    assert.equal(typeof visit.blocked, 'boolean');
    if (visit.blocked) {
      assert.deepEqual(visit.requests, []); assert.equal(visit.document, null);
      assert.ok(visit.controllerUrl.startsWith(e.blockedPage));
      const url = new URL(visit.controllerUrl); assert.equal(url.searchParams.get('reason'), 'always');
      assert.equal(decodeURIComponent(url.searchParams.get('url')), visit.enforcedTarget);
      blocked.push(visit);
    } else {
      const canonicalHost = ['subject', 'path-control'].includes(item.kind) ? IPV6_HOST : item.host;
      const canonicalUrl = expected.inputUrl.replace(item.host, canonicalHost);
      assert.equal(visit.tabUrl, canonicalUrl, 'native tabs.url canonicalizes numeric host spelling');
      assert.equal(visit.document.href, canonicalUrl);
      assert.ok(visit.document?.id?.length > 10); assert.equal(visit.requests.length, 1);
      if (['subject', 'path-control'].includes(item.kind)) {
        assert.equal(visit.requests[0].transport, 'http-ipv6', 'numeric documents traverse the IPv6 listener');
        assert.equal(visit.requests[0].localFamily, 'IPv6');
      }
      assert.equal(visit.requests[0].id, visit.document.id);
      assert.equal(visit.requests[0].url, visit.document.fixtureUrl);
      assert.equal(visit.document.fixtureUrl, canonicalUrl);
      assert.equal(ipv6Marker(visit.requests[0].url), visit.marker);
      allowed.push(visit);
    }
  };
  for (const [i, plan] of plans.entries()) {
    const phase = e.phases[i];
    assert.equal(phase.name, plan.name); assert.equal(phase.target, plan.target);
    assert.equal(phase.positiveTarget, plan.positiveTarget);
    for (const key of ['addTarget', 'addPositive', 'removeTarget', 'removePositive']) {
      assert.equal(phase[key].success, true); assert.equal(phase[key].syncPending, false);
    }
    assert.equal(phase.duplicate.success, false); assert.equal(phase.duplicate.error.code, 'rule_already_exists');
    assert.deepEqual(phase.afterDuplicateFilters, [plan.filter]);
    assert.deepEqual(phase.afterDuplicateUsage, e.initialUsage);
    assert.deepEqual([...phase.nativeFilters].sort(), [plan.filter, plan.positiveFilter].sort());
    assert.ok(Number.isInteger(phase.targetNativeId)); assert.ok(Number.isInteger(phase.positiveNativeId));
    assert.notEqual(phase.targetNativeId, phase.positiveNativeId);
    assert.equal(phase.preflight.length, cases.length); assert.equal(phase.visits.length, cases.length);
    for (const [index, item] of cases.entries()) {
      const pre = phase.preflight[index], visit = phase.visits[index], positive = item.kind === 'positive';
      receipt(pre, ipv6Uri(e.port, e.token, plan.name, 'preflight', index, item), item);
      assert.equal(pre.blocked, false);
      receipt(visit, ipv6Uri(e.port, e.token, plan.name, 'armed', index, item), item);
      assert.equal(visit.blocked, item.kind === 'subject' || positive, 'independent IPv6 or control expectation');
      const model = visit.model;
      assert.equal(model.nativeInputUrl, replaceIpv6Marker(pre.tabUrl, pre.marker, visit.marker));
      assert.equal(model.compiled, positive ? plan.positiveFilter : plan.filter);
      assert.equal(model.predicate, visit.blocked, 'predicate agrees with native IPv6 DNR');
      assert.equal(model.selectedId, visit.blocked ? (positive ? phase.positiveNativeId : phase.targetNativeId) : null);
      if (!visit.blocked) assert.equal(visit.tabUrl, model.nativeInputUrl);
      else assert.equal(visit.enforcedTarget, positive ? phase.storedPositiveTarget : phase.storedTarget);
    }
    assert.deepEqual(phase.targetRemovedFilters, [plan.positiveFilter]);
    receipt(phase.targetRemoval, ipv6Uri(e.port, e.token, plan.name, 'removed-target', 0, cases[0]), cases[0]);
    assert.equal(phase.targetRemoval.blocked, false);
    assert.deepEqual(phase.removedFilters, []);
    receipt(phase.positiveRemoval, ipv6Uri(e.port, e.token, plan.name, 'removed-positive', cases.length - 1, cases.at(-1)), cases.at(-1));
    assert.equal(phase.positiveRemoval.blocked, false);
    assert.deepEqual(phase.afterUsage, e.initialUsage);
  }
  assert.deepEqual(e.finalUsage, e.initialUsage);
  assert.equal(allowed.length + blocked.length, 110); assert.equal(blocked.length, 40);
  assert.equal(new Set(allowed.map(visit => visit.document.id)).size, allowed.length);
  assert.equal(e.requests.length, allowed.length); assert.equal(e.documents.length, allowed.length);
  for (const visit of allowed) {
    assert.equal(e.documents.filter(document => document.id === visit.document.id && document.url === visit.document.fixtureUrl).length, 1);
    assert.equal(e.requests.filter(request => request.url === visit.requests[0].url).length, 1);
  }
  return { attempts: 110, preflights: 50, armed: 50, removalControls: 10,
    blockedBeforeHttp: blocked.length, httpDocuments: allowed.length,
    duplicateAliasesRejected: e.phases.length,
    originalInputDisagreements: e.phases.flatMap(phase => phase.visits).filter(visit => visit.model.originalInputPredicate !== visit.model.predicate).length };
}

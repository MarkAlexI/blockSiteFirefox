import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { priorityCases, prioritySources } from './dnr-priority-fixture.mjs';
import { priorityRulesetId, priorityRulesPath } from './dnr-priority-runtime.mjs';

export const priorityUsage = Object.freeze({ usageSeconds: { '1239:general': 123, '1239:list-1': 43, '1232:list-1': 60 },
  usageRemaindersMs: { '1239:general': 417, '1239:list-1': 991 } });
export function requirePriorityUsage(value) {
  assert.deepEqual(value.usageSeconds, priorityUsage.usageSeconds); assert.deepEqual(value.usageRemaindersMs, priorityUsage.usageRemaindersMs);
  assert.equal(value.lastSample, null);
}
const ordered = rules => [...rules].sort((a, b) => a.id - b.id);
const omitNull = value => Array.isArray(value) ? value.map(omitNull) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([, field]) => field != null).map(([key, field]) => [key, omitNull(field)])) : value;
const ruleShape = rule => {
  const condition = omitNull(rule.condition);
  // Firefox serializes unused schema members as null. False is the documented
  // default for this one optional flag; non-default fields remain strict.
  if (condition.isUrlFilterCaseSensitive === false) delete condition.isUrlFilterCaseSensitive;
  return { id: rule.id, priority: rule.priority, action: omitNull(rule.action), condition };
};
const withoutHash = value => { const url = new URL(value); url.hash = ''; return url.href; };
export function requireDnrPriorityEvidence(e) {
  assert.equal(e.provenance.permissionsUnchanged, true); assert.equal(e.provenance.manifestOnlyAddsStaticRuleset, true);
  assert.equal(e.provenance.allOtherSourceBytesUnchanged, true);
  assert.equal(e.provenance.sourceWorkerSha256, e.provenance.testWorkerSha256);
  assert.deepEqual(e.provenance.addedFiles, [priorityRulesPath]);
  const definitions = priorityCases(e.origin), ids = definitions.map(item => item.rules.dynamic.id);
  assert.equal(definitions.length, 16); assert.deepEqual(e.definitions, definitions);
  const staticRules = definitions.map(item => item.rules.static);
  assert.equal(e.provenance.staticRulesSha256, createHash('sha256').update(JSON.stringify(staticRules, null, 2) + '\n').digest('hex'));
  assert.deepEqual(e.phases.map(phase => phase.name), ['forward', 'reverse']);
  const base = e.baseline, stats = base.statistics;
  assert.deepEqual(base.dynamic.map(rule => rule.id).sort((a,b) => a-b), [1231,1232]);
  assert.ok(base.enabledStatic.includes(priorityRulesetId));
  assert.deepEqual(e.beforeDocument, e.afterDocument, 'XHR decisions do not replace or reload the control document');
  assert.equal(e.beforeDocument.url, `${e.origin}/h02/control#control%2Ffragment`); assert.ok(e.beforeDocument.token);
  for (const phase of e.phases) {
    assert.deepEqual(phase.order, phase.name === 'forward' ? prioritySources : [...prioritySources].reverse());
    assert.equal(phase.state.minuteAlarm, null, 'only the owned periodic reconcile is paused for manual fixture rules');
    requirePriorityUsage(phase.state.dailyRuleUsage); assert.deepEqual(phase.state.statistics, stats);
    assert.deepEqual(ordered(phase.state.dynamic.filter(rule => ids.includes(rule.id))).map(ruleShape),
      ordered(definitions.map(item => item.rules.dynamic)).map(ruleShape));
    assert.deepEqual(ordered(phase.state.dynamic.filter(rule => !ids.includes(rule.id))), ordered(base.dynamic));
    assert.deepEqual(ordered(phase.state.session.filter(rule => ids.includes(rule.id))).map(ruleShape),
      ordered(definitions.map(item => item.rules.session)).map(ruleShape));
    assert.deepEqual(ordered(phase.state.session.filter(rule => !ids.includes(rule.id))), ordered(base.session));
    assert.deepEqual(phase.state.enabledStatic, [...e.provenance.originalEnabledStatic, priorityRulesetId].sort());
    assert.deepEqual(phase.results.map(result => result.key), definitions.map(item => item.key));
    for (const [index, result] of phase.results.entries()) {
      const entry = definitions[index], hits = e.requests.filter(row => row.phase === phase.name && row.key === entry.key);
      if (entry.expected === 'block') {
        assert.equal(result.response.ok, false); assert.equal(result.response.error.name, 'TypeError'); assert.equal(hits.length, 0);
      } else {
        const value = result.response; assert.equal(value.ok, true); assert.equal(value.status, 200); assert.equal(hits.length, 1);
        assert.equal(value.body.key, entry.key); assert.equal(value.body.token, hits[0].token); assert.ok(value.body.token);
        assert.equal(hits[0].status, 200); assert.equal(hits[0].method, 'GET');
        if (entry.expected === 'allow') {
          assert.equal(value.body.kind, 'probe'); assert.equal(value.body.source, null); assert.equal(hits[0].kind, 'probe');
          assert.equal(withoutHash(value.url), `${entry.target}?order=${phase.name}`);
        } else {
          const source = value.body.source; assert.ok(prioritySources.includes(source));
          if (entry.winner) assert.equal(source, entry.winner);
          else if (/Firefox\//.test(e.beforeDocument.userAgent)) assert.equal(source, 'session', 'documented Firefox equal-priority ruleset precedence');
          assert.equal(value.body.kind, 'landing'); assert.equal(hits[0].kind, 'landing'); assert.equal(hits[0].source, source);
          assert.equal(withoutHash(value.url), withoutHash(entry.rules[source].action.redirect.url));
        }
      }
    }
  }
  for (const state of [base, e.afterCleanup, e.final]) requirePriorityUsage(state.dailyRuleUsage);
  for (const state of [e.afterCleanup, e.final]) {
    assert.deepEqual(ordered(state.dynamic), ordered(base.dynamic)); assert.deepEqual(ordered(state.session), ordered(base.session));
    assert.deepEqual(state.enabledStatic, e.provenance.originalEnabledStatic);
    if (e.minuteBefore) assert.equal(state.minuteAlarm?.periodInMinutes, e.minuteBefore.periodInMinutes);
  }
  assert.deepEqual(e.afterCleanup.statistics, stats);
  assert.deepEqual(e.production.map(item => item.reason), ['always', 'daily_limit']);
  for (const [i, item] of e.production.entries()) {
    const url = new URL(item.url), extension = new URL(e.extensionBaseUrl);
    assert.equal(url.protocol, extension.protocol); assert.equal(url.hostname, extension.hostname);
    assert.equal(url.pathname, '/blocked.html'); assert.equal(url.searchParams.get('reason'), item.reason);
    assert.ok(item.heading); requirePriorityUsage(item.state.dailyRuleUsage);
    assert.equal(item.state.statistics.totalBlocked, stats.totalBlocked + i + 1);
  }
  assert.equal(e.final.statistics.totalBlocked, stats.totalBlocked + 2);
  assert.equal(e.final.statistics.totalRedirects, stats.totalRedirects);
  assert.equal(e.final.statistics.successfulFocusSessions, stats.successfulFocusSessions);
  assert.equal(e.requests.some(row => row.kind === 'production'), false, 'production main-frame DNR precedes HTTP');
  for (const event of e.storageEvents) if (event.type === 'storage:local' && event.value.dailyRuleUsage)
    requirePriorityUsage(event.value.dailyRuleUsage.newValue);
}

import assert from 'node:assert/strict';
import { assertColdReplies } from './cold-message.mjs';

const PERIODIC_ALARMS = [['check_pro_expiry', 1440], ['update_scheduled_rules', 1]];

// Read-only acceptance: missing alarms must not be repaired by the test, and
// an empty getAll() must not pass the timing precondition vacuously.
export function requireStartupPeriodicAlarms(alarms) {
  assert.ok(Array.isArray(alarms), 'native alarm inventory must be observed');
  assert.equal(new Set(alarms.map(alarm => alarm.name)).size, alarms.length, 'unique native alarm names');
  for (const alarm of alarms) assert.ok(Number.isFinite(alarm.scheduledTime), 'native alarm scheduledTime');
  for (const [name, period] of PERIODIC_ALARMS) {
    const alarm = alarms.find(alarm => alarm.name === name);
    assert.ok(alarm, `required periodic alarm: ${name}`);
    assert.equal(alarm.periodInMinutes, period, `periodic alarm period: ${name}`);
  }
}

export function requireStartupGateEvidence(e) {
  assert.deepEqual(e.cases.map(item => item.order), ['messages-first', 'navigation-first', 'same-task']);
  assert.equal(e.provenance.manifestUnchanged, true);
  assert.deepEqual(e.provenance.changes, ['scripts/service_worker.js', 'scripts/h03-startup-gate.js']);
  for (const item of e.cases) {
    for (const snapshot of [item.before, item.held.state, item.final.state]) {
      requireStartupPeriodicAlarms(snapshot.alarms);
      for (const [name] of PERIODIC_ALARMS) assert.equal(
        snapshot.alarms.find(alarm => alarm.name === name).scheduledTime,
        item.before.alarms.find(alarm => alarm.name === name).scheduledTime,
        `cold initialization preserves the existing alarm deadline: ${name}`);
    }
    assert.equal(item.earliestAlarm, Math.min(...item.before.alarms.map(alarm => alarm.scheduledTime)),
      'native alarm timing fence matches the observed inventory');
    assert.equal(item.stopped.state, 'stopped'); assert.equal(item.stopped.contextId, null);
    assert.equal(item.afterNative.state, 'running');
    assert.notEqual(item.afterNative.contextId, item.beforeNative.contextId, 'real new background realm');
    for (const state of [item.stopped, item.afterNative]) {
      assert.equal(state.processId, item.beforeNative.processId); assert.equal(state.profile, item.beforeNative.profile);
    }
    const held = item.held.probe, final = item.final.probe;
    const rule = item.before.dnr.find(rule => rule.id === 22);
    assert.equal(rule?.action?.type, 'redirect');
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    assert.equal(new URL(rule.action.redirect.url).searchParams.get('to'), item.target, 'owned installed native rule');
    const pendingTab = item.held.tabs.find(tab => tab.id === item.tabId);
    assert.equal(pendingTab?.url, rule.action.redirect.url, 'native intermediary awaits its first authorization');
    assert.equal(final.events.some(event => event.kind === 'probe-error'), false);
    const release = final.events.find(event => event.kind === 'released');
    assert.ok(release);
    const reads = held.events.filter(event => event.kind === 'read-held');
    assert.deepEqual([...new Set(reads.map(event => event.area))].sort(), ['local','session','sync'], 'all three real storage areas overlap first actions');
    assert.ok(reads.length && reads.every(event => event.at >= item.stopped.at && event.at < release.at));
    assert.deepEqual(held.tasks.map(({ messages, navigation }) => ({ messages, navigation })),
      item.order === 'same-task' ? [{ messages:5, navigation:true }] :
      item.order === 'messages-first' ? [{ messages:5, navigation:false },{ messages:0, navigation:true }] :
      [{ messages:0, navigation:true },{ messages:5, navigation:false }], 'requested native trigger order');
    const firstRead = Math.min(...reads.map(event => event.at));
    if (item.order === 'messages-first') assert.ok(held.triggerAt <= firstRead && firstRead <= held.navigationAt);
    if (item.order === 'navigation-first') assert.ok(held.navigationAt <= firstRead && firstRead <= held.triggerAt);
    if (item.order === 'same-task') assert.ok(Math.abs(held.triggerAt-held.navigationAt)<100);
    assert.ok(release.at < item.earliestAlarm, 'first actions precede any native alarm');
    assert.deepEqual(held.replies, [], 'no response while needed native storage results are withheld');
    assert.equal(held.events.some(event => event.kind === 'message-reply'), false);
    assert.equal(held.events.some(event => event.kind === 'tab-event' && event.tabId === item.tabId), true,
      'native navigation delivered before storage release');
    assert.equal(held.events.filter(event => event.kind === 'message-event' && event.type === 'record_redirect').length, 1);
    const callbacks = held.events.filter(event => event.kind === 'message-event' && event.coldToken === item.token);
    assert.deepEqual(callbacks.map(event => event.request).sort(), ['pro','rename','schedule','stale-generation','stale-revision'].sort());
    assert.equal(new Set(final.events.map(event => event.realm)).size, 1);
    for (const reply of final.events.filter(event => event.kind === 'message-reply')) assert.ok(reply.at >= release.at);
    assertColdReplies(final, item.before, item.earliestAlarm);
    const replies = final.events.filter(event => event.kind === 'message-reply' && event.coldToken === item.token);
    assert.equal(replies.length, 5, 'one real response to each first message');
    assert.deepEqual(replies.map(event => event.request).sort(), callbacks.map(event => event.request).sort());
    const redirect = final.events.filter(event => event.kind === 'message-reply' && event.type === 'record_redirect');
    assert.equal(redirect.length, 1); assert.deepEqual(redirect[0].response, { success: true, to: item.target });
    for (const key of ['rules','rulesGeneration','ruleRevisions','activeRuleListId','focusSession','credentials','dnr']) {
      assert.deepEqual(item.final.state[key], item.before[key], key + ' restored before native first actions');
    }
    assert.deepEqual(item.final.state.ruleLists, item.before.ruleLists.map(list => list.id === 'list-1' ? { ...list, name:'Cold Study' } : list));
    assert.notEqual(item.final.state.ruleListRevisions['list-1'], item.before.ruleListRevisions['list-1']);
    for (const key of ['general','list-2']) assert.equal(item.final.state.ruleListRevisions[key], item.before.ruleListRevisions[key]);
    for (const state of [item.held.state, item.final.state]) {
      assert.deepEqual(state.dailyRuleUsage.usageSeconds, { '21:general':123, '21:list-1':43 });
      assert.deepEqual(state.dailyRuleUsage.usageRemaindersMs, { '21:general':417, '21:list-1':991 });
      assert.equal(state.dailyRuleUsage.lastSample, null);
    }
    const initial = item.before.statistics;
    for (const key of ['totalRedirects','redirectsToday']) {
      assert.equal(item.held.state.statistics[key], initial[key]);
      assert.equal(item.final.state.statistics[key] - initial[key], 1);
    }
    for (const key of ['totalBlocked','blockedToday','successfulFocusSessions']) assert.equal(item.final.state.statistics[key], initial[key]);
    assert.deepEqual(item.final.chains, {});
    assert.equal(item.final.tabs.find(tab => tab.id === item.tabId)?.url, item.target);
    assert.equal(item.final.tabs.find(tab => tab.id === item.tabId)?.status, 'complete');
    const targetRequests = e.requests.filter(request => request.path === '/h03/landing' && request.url.includes(item.token));
    assert.equal(targetRequests.length, 1); assert.ok(targetRequests[0].at >= release.at);
    assert.ok(item.target.endsWith('#cold%2Ffragment'));
    assert.equal(e.requests.some(request => request.path === '/h03/blocked'), false, 'protected navigation never reaches the server');
    for (const event of item.final.events) if (event.type === 'storage:local' && event.value.dailyRuleUsage) {
      const usage=event.value.dailyRuleUsage.newValue;
      assert.deepEqual(usage.usageSeconds, {'21:general':123,'21:list-1':43});
      assert.deepEqual(usage.usageRemaindersMs, {'21:general':417,'21:list-1':991});
    }
  }
}

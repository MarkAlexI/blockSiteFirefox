import test from 'node:test';
import assert from 'node:assert/strict';
import { requireFocusRestartState, requireFocusRestartCompletion,
  requireFocusOfflineRecovery, requireFocusProcessCycle } from '../e2e/focus-restart-evidence.mjs';

// Constructed reports test acceptance failures. Only a real browser scenario
// can establish native restart, alarm delivery and functional blocking.
function receipt() {
  const before = { at: 1000, processId: 11, profile: '/owned', extensionId: 'owned', baseUrl: 'moz-extension://owned/',
    __bdFocusRestartMarker: 'same-installation', session: { __bdFocusRestartSession: 'same-installation' },
    rules: [{ id: 21 }, { id: 22 }, { id: 23 }], ruleLists: [{ id: 'general' }, { id: 'list-1' }],
    activeRuleListId: 'general', rulesGeneration: 'saved', ruleRevisions: { 21: 'r' },
    ruleListRevisions: { general: 'g', 'list-1': 's' }, pendingDailyUsageRemaps: [],
    dailyRuleUsage: { version: 2, date: '2026-12-12', usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null },
    focusSession: { focusActive: true, focusEndTime: 121000, isHardcore: true, focusMode: 'blacklist' },
    statistics: { successfulFocusSessions: 7 }, dnr: [21, 22, 23].map(id => ({ id, priority: 100,
      condition: { urlFilter: '||rule' + id + '.test', resourceTypes: ['main_frame'] },
      action: { type: 'redirect', redirect: { url: `moz-extension://owned/blocked.html?url=rule${id}.test&reason=focus` } } })),
    alarms: [{ name: 'check_pro_expiry', periodInMinutes: 1440, scheduledTime: 30000 },
      { name: 'update_scheduled_rules', periodInMinutes: 1, scheduledTime: 60000 },
      { name: 'end_focus_session', scheduledTime: 121000 }] };
  const active = { ...structuredClone(before), at: 5000, processId: 22, session: {} };
  const completed = { ...structuredClone(active), at: 121500,
    focusSession: { focusActive: false, focusEndTime: 0, isHardcore: false, focusMode: 'blacklist' },
    statistics: { successfulFocusSessions: 8 }, dnr: structuredClone(active.dnr.filter(rule => rule.id === 23)),
    alarms: structuredClone(active.alarms.slice(0, 2)) };
  completed.dnr[0].action.redirect.url = 'moz-extension://owned/blocked.html?url=rule23.test&reason=always';
  const deliveries = [{ at: 121001, extensionId: before.extensionId,
    alarm: { name: 'end_focus_session', scheduledTime: 121000 } }];
  return { before, active, completed, deliveries };
}

function offlineReceipt() {
  const e = receipt();
  e.completed.at = 123000; e.completed.extensionPages = [];
  e.cycle = { profile: e.before.profile, quitStartedAt: 1100,
    exit: { pid: e.before.processId, absent: true, observedAt: 1500 },
    launch: { restarted: true, processId: e.completed.processId, launchedAt: 122000 } };
  return e;
}

test('offline Firefox recovery requires a real closed deadline interval and one persisted completion without an old alarm', () => {
  const e = offlineReceipt();
  requireFocusOfflineRecovery(e.before, e.completed, e.cycle);
});

for (const [name, mutate] of [
  ['exit at the deadline', e => { e.cycle.exit.observedAt = e.before.focusSession.focusEndTime; }],
  ['early browser launch', e => { e.cycle.launch.launchedAt = e.before.focusSession.focusEndTime + 999; }],
  ['a living old process', e => { e.cycle.exit.absent = false; }],
  ['a different shutdown owner', e => { e.cycle.exit.pid++; }],
  ['a different profile', e => { e.cycle.profile = '/another'; }],
  ['the same native PID', e => { e.completed.processId = e.before.processId; e.cycle.launch.processId = e.before.processId; }],
  ['a mismatched launch PID', e => { e.cycle.launch.processId++; }],
  ['a fresh installation', e => { e.cycle.launch.restarted = false; }],
  ['exit before the quit request', e => { e.cycle.quitStartedAt = e.cycle.exit.observedAt + 1; }],
  ['quit before the active snapshot', e => { e.cycle.quitStartedAt = e.before.at - 1; }],
  ['a snapshot before relaunch', e => { e.completed.at = e.cycle.launch.launchedAt - 1; }],
  ['an extension reader before observation', e => { e.completed.extensionPages.push('moz-extension://owned/index.html'); }],
  ['the old browser session marker', e => { e.completed.session = e.before.session; }],
  ['no saved completion', e => { e.completed.statistics.successfulFocusSessions--; }],
  ['a repeated saved completion', e => { e.completed.statistics.successfulFocusSessions++; }],
  ['inactive budget loss', e => { e.completed.dailyRuleUsage.usageRemaindersMs['21:general'] = 0; }],
  ['restored Focus-only blocking', e => { e.completed.dnr = e.before.dnr; }],
  ['a new completion alarm', e => { e.completed.alarms.push(e.before.alarms[2]); }]
]) test('offline Firefox recovery rejects ' + name, () => {
  const e = offlineReceipt(); mutate(e);
  assert.throws(() => requireFocusOfflineRecovery(e.before, e.completed, e.cycle));
});

test('a second completed Firefox process has its own exit/launch receipt and no extension readers', () => {
  const e = offlineReceipt(), after = { ...structuredClone(e.completed), processId: 33, at: 140000 };
  const cycle = { profile: e.before.profile, quitStartedAt: 124000,
    exit: { pid: 22, absent: true, observedAt: 125000 },
    launch: { restarted: true, processId: 33, launchedAt: 133000 } };
  requireFocusProcessCycle(e.completed, after, cycle);
  requireFocusRestartState(e.before, after, { active: false, restarted: true });
  cycle.launch.launchedAt = cycle.exit.observedAt + 7999;
  assert.throws(() => requireFocusProcessCycle(e.completed, after, cycle));
});

test('manual Focus restart acceptance requires active restoration and one natural completion', () => {
  const e = receipt();
  requireFocusRestartState(e.before, e.active, { active: true, restarted: true });
  requireFocusRestartCompletion(e.before, e.completed, e.deliveries);
});

for (const [name, mutate] of [
  ['same browser process', e => { e.active.processId = e.before.processId; }],
  ['another profile', e => { e.active.profile = '/other'; }],
  ['another extension UUID', e => { e.active.baseUrl = 'moz-extension://other/'; }],
  ['lost durable marker', e => { delete e.active.__bdFocusRestartMarker; }],
  ['surviving old browser session', e => { e.active.session = structuredClone(e.before.session); }],
  ['post-deadline conditional success', e => { e.active.at = e.before.focusSession.focusEndTime + 1; }],
  ['restarted Focus deadline', e => { e.active.focusSession.focusEndTime += 60000; }],
  ['postponed native completion alarm', e => { e.active.alarms[2].scheduledTime += 1000; }],
  ['missing completion alarm', e => { e.active.alarms.pop(); }],
  ['empty alarm inventory', e => { e.active.alarms = []; }],
  ['wrong periodic alarm', e => { e.active.alarms[1].periodInMinutes = 2; }],
  ['unrelated conditional alarm', e => { e.active.alarms.push({ name: 'daily_limit_deadline', scheduledTime: 200000 }); }],
  ['lost Hardcore protection', e => { e.active.focusSession.isHardcore = false; }],
  ['missing Focus DNR', e => { e.active.dnr.shift(); }],
  ['changed native rule action', e => { e.active.dnr[0].action = { type: 'allow' }; }],
  ['lost fractional budget', e => { e.active.dailyRuleUsage.usageRemaindersMs['21:general'] = 0; }],
  ['resumed inactive accounting', e => { e.active.dailyRuleUsage.lastSample = { assignmentKeys: ['21:general'], timestamp: 5000 }; }]
]) test('manual Focus restart rejects ' + name, () => {
  const e = receipt(); mutate(e);
  assert.throws(() => requireFocusRestartState(e.before, e.active, { active: true, restarted: true }));
});

for (const [name, mutate] of [
  ['early completion', e => { e.completed.at = 120000; }],
  ['missing completion count', e => { e.completed.statistics.successfulFocusSessions--; }],
  ['duplicate completion count', e => { e.completed.statistics.successfulFocusSessions++; }],
  ['missing native alarm delivery', e => { e.deliveries = []; }],
  ['duplicate native alarm delivery', e => { e.deliveries.push(e.deliveries[0]); }],
  ['delivery for a new deadline', e => { e.deliveries[0].alarm.scheduledTime += 60000; }],
  ['delivery from another extension', e => { e.deliveries[0].extensionId = 'other'; }],
  ['early manufactured delivery', e => { e.deliveries[0].at = 1; }],
  ['lost Basic protection', e => { e.completed.dnr = []; }],
  ['stale Focus reason on Basic rule', e => { e.completed.dnr[0].action.redirect.url = e.before.dnr[2].action.redirect.url; }],
  ['resurrected completion alarm', e => { e.completed.alarms.push(structuredClone(e.before.alarms[2])); }]
]) test('manual Focus completion rejects ' + name, () => {
  const e = receipt(); mutate(e);
  assert.throws(() => requireFocusRestartCompletion(e.before, e.completed, e.deliveries));
});

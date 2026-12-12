import test from 'node:test';
import assert from 'node:assert/strict';
import { requireFocusRestartState, requireFocusRestartCompletion } from '../e2e/focus-restart-evidence.mjs';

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

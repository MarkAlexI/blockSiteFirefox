import assert from 'node:assert/strict';
import { requireStartupPeriodicAlarms } from './startup-gate-evidence.mjs';

// Marionette browser-chrome observation of the native backends. No extension
// view, getBackgroundPage(), runtime message or alarm creation is involved.
export async function readFocusRestartSnapshot(id) {
  const extension = WebExtensionPolicy.getByID(id)?.extension;
  if (!extension) throw new Error('Persistent Focus extension disappeared');
  const { ExtensionStorageIDB } = ChromeUtils.importESModule('resource://gre/modules/ExtensionStorageIDB.sys.mjs');
  const { ExtensionDNR } = ChromeUtils.importESModule('resource://gre/modules/ExtensionDNR.sys.mjs');
  const { extensionStorageSession } = ChromeUtils.importESModule('resource://gre/modules/ExtensionStorage.sys.mjs');
  const db = await ExtensionStorageIDB.open(ExtensionStorageIDB.getStoragePrincipal(extension), false);
  const local = await db.get(['rules', 'ruleLists', 'activeRuleListId', 'rulesGeneration',
    'ruleRevisions', 'ruleListRevisions', 'dailyRuleUsage', 'pendingDailyUsageRemaps',
    'focusSession', 'statistics', '__bdFocusRestartMarker']);
  const api = extension.apiManager.apis?.get(extension)?.get('alarms');
  const session = Object.fromEntries(Object.entries(extensionStorageSession.get(extension, '__bdFocusRestartSession'))
    .map(([key, value]) => [key, value.deserialize(globalThis, true)]));
  return JSON.parse(JSON.stringify({ ...local, at: Date.now(),
    processId: Services.appinfo.processID,
    profile: Services.dirsvc.get('ProfD', Components.interfaces.nsIFile).path,
    extensionId: extension.id, baseUrl: extension.baseURI.spec,
    session, alarms: api ? [...api.alarms.values()].map(alarm => alarm.data) : null,
    dnr: ExtensionDNR.getRuleManager(extension).getDynamicRules() }));
}

const stableKeys = ['extensionId', 'baseUrl', 'profile', '__bdFocusRestartMarker',
  'rules', 'ruleLists', 'activeRuleListId', 'rulesGeneration', 'ruleRevisions',
  'ruleListRevisions', 'pendingDailyUsageRemaps'];

export function requireFocusRestartState(before, state, { active, restarted = false } = {}) {
  for (const key of stableKeys) assert.deepEqual(state[key], before[key], key + ' survives without reseeding');
  assert.ok(typeof state.__bdFocusRestartMarker === 'string' && state.__bdFocusRestartMarker,
    'durable identity marker is observed');
  assert.ok(Number.isInteger(state.processId) && state.processId > 0);
  if (restarted) {
    assert.notEqual(state.processId, before.processId, 'full browser process replacement');
    assert.deepEqual(state.session, {}, 'new browser session has no old session marker');
  }
  assert.deepEqual(state.dailyRuleUsage, before.dailyRuleUsage, 'exact inactive budgets, remainders and sample survive');
  requireStartupPeriodicAlarms(state.alarms);
  assert.deepEqual(state.alarms.map(alarm => alarm.name).sort(),
    ['check_pro_expiry', 'update_scheduled_rules', ...(active ? ['end_focus_session'] : [])].sort(),
    'complete conditional alarm inventory for this manual session');
  assert.deepEqual(state.dnr.map(rule => rule.id).sort((a, b) => a - b), active ? [21, 22, 23] : [23],
    'Focus-only rules track the session while Basic protection remains');
  const expectedDnr = structuredClone(before.dnr.filter(rule => active || rule.id === 23))
    .sort((a, b) => a.id - b.id);
  if (!active) {
    // Basic rules also use reason=focus while Focus is active. Completion
    // restores their ordinary reason, preserving every other native field.
    const url = new URL(expectedDnr[0].action.redirect.url);
    assert.equal(url.searchParams.get('reason'), 'focus');
    url.searchParams.set('reason', 'always');
    expectedDnr[0].action.redirect.url = url.href;
  }
  assert.deepEqual([...state.dnr].sort((a, b) => a.id - b.id), expectedDnr,
    'native rule conditions and redirect actions match the session phase');
  assert.equal(state.statistics.successfulFocusSessions,
    before.statistics.successfulFocusSessions + (active ? 0 : 1), 'one logical Focus completion');
  if (active) {
    assert.deepEqual(state.focusSession, before.focusSession, 'the original manual Hardcore session survives');
    assert.equal(state.focusSession.focusActive, true);
    assert.equal(state.focusSession.isHardcore, true);
    assert.equal(state.focusSession.focusMode, 'blacklist');
    assert.ok(state.at < before.focusSession.focusEndTime - 10_000,
      'active phase must be observed unconditionally, before the original deadline');
    assert.equal(state.alarms.find(alarm => alarm.name === 'end_focus_session').scheduledTime,
      before.focusSession.focusEndTime, 'completion alarm retains the exact original deadline');
  } else {
    assert.ok(state.at >= before.focusSession.focusEndTime, 'original deadline expires naturally');
    assert.equal(state.focusSession.focusActive, false);
    assert.equal(state.focusSession.isHardcore, false);
    assert.equal(state.focusSession.focusEndTime, 0);
  }
}

export function requireFocusRestartCompletion(before, completed, deliveries) {
  requireFocusRestartState(before, completed, { active: false, restarted: true });
  assert.equal(deliveries.length, 1, 'one genuine native completion alarm after restart');
  assert.equal(deliveries[0].extensionId, before.extensionId);
  assert.deepEqual(deliveries[0].alarm,
    { name: 'end_focus_session', scheduledTime: before.focusSession.focusEndTime });
  assert.ok(Number.isFinite(deliveries[0].at) && deliveries[0].at >= before.focusSession.focusEndTime - 1000,
    'native completion belongs to the original deadline');
}

// Inspect ordinary extension tabs without opening a view or waking the event
// page. The beforeExtensionProbe boundary must precede the first reader.
export function readFocusRestartViews(id) {
  const base = WebExtensionPolicy.getByID(id)?.extension?.baseURI.spec;
  if (!base) throw new Error('Persistent Focus extension disappeared');
  const urls = [];
  for (const browserWindow of Services.wm.getEnumerator('navigator:browser')) {
    for (const browser of browserWindow.gBrowser.browsers) {
      if (browser.currentURI.spec.startsWith(base)) urls.push(browser.currentURI.spec);
    }
  }
  return urls;
}

export function requireFocusProcessCycle(before, restored, cycle) {
  assert.equal(cycle.profile, before.profile);
  assert.equal(restored.profile, cycle.profile);
  assert.equal(cycle.exit.pid, before.processId);
  assert.equal(cycle.exit.absent, true, 'owned Firefox process is absent after normal WebDriver quit');
  assert.ok(before.at <= cycle.quitStartedAt && cycle.quitStartedAt <= cycle.exit.observedAt);
  assert.ok(cycle.launch.restarted === true);
  assert.equal(cycle.launch.processId, restored.processId);
  assert.notEqual(restored.processId, before.processId, 'each restart replaces the browser process');
  assert.ok(cycle.launch.launchedAt - cycle.exit.observedAt >= 8000, 'real fully closed browser interval');
  assert.ok(restored.at >= cycle.launch.launchedAt);
  assert.deepEqual(restored.extensionPages, [], 'no extension reader tab precedes native observation');
}

export function requireFocusOfflineRecovery(before, restored, cycle) {
  requireFocusRestartState(before, before, { active: true });
  requireFocusRestartState(before, restored, { active: false, restarted: true });
  requireFocusProcessCycle(before, restored, cycle);
  assert.ok(cycle.exit.observedAt < before.focusSession.focusEndTime,
    'normal process exit precedes the original deadline');
  assert.ok(cycle.launch.launchedAt >= before.focusSession.focusEndTime + 1000,
    'the original deadline passes while the browser is fully closed');
}

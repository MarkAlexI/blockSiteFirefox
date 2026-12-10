import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { createExtensionApi, withExtensionEnvironment } from './helpers/extensionTestHarness.js';
import { DAILY_LIMIT_SESSION_KEY, getLocalDateKey } from '../rules/dailyLimitManager.js';
import { COLD_SCHEDULE, coldRequests, assertColdReplies, assertColdState } from '../e2e/cold-message.mjs';

const TEST_FIREFOX_ANDROID = true;
let workerImportId = 0;

function createEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    }
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function makeFocusRule(id, listId, { blockURL = null, isWhitelist = false } = {}) {
  return {
    id,
    blockURL: blockURL || `${listId}-${id}.example`,
    redirectURL: '',
    category: isWhitelist ? 'whitelist' : 'social',
    isWhitelist,
    assignments: [{
      listId: isWhitelist ? 'general' : listId,
      disabledByUser: false,
      blockingMode: 'always',
      schedule: null,
      dailyLimit: null
    }]
  };
}

function makeDailyLimitRule(id, listId, { blockURL = null, minutes = 10 } = {}) {
  const rule = makeFocusRule(id, listId, { blockURL });
  rule.assignments[0].blockingMode = 'daily_limit';
  rule.assignments[0].dailyLimit = { minutes };
  return rule;
}

async function sendWorkerMessage(listener, message) {
  // Default calls represent a fresh view; concurrent tests supply their captured revision.
  if (['rules:add', 'rules:addMany', 'rules:update', 'rules:toggle', 'rules:delete', 'rules:removeAssignment'].includes(message.type)) {
    const stored = await chrome.storage.local.get(['rulesGeneration', 'ruleRevisions']);
    message = { ...message, payload: {
      expectedGeneration: stored.rulesGeneration ?? null,
      expectedRevision: stored.ruleRevisions?.[message.payload?.ruleId] ?? null,
      ...message.payload
    } };
  }
  if (['rules:add', 'rules:addMany', 'rules:update'].includes(message.type) &&
      !Object.hasOwn(message.payload || {}, 'expectedListRevisions')) {
    const stored = await chrome.storage.local.get('ruleListRevisions');
    message = { ...message, payload: { ...message.payload, expectedListRevisions: stored.ruleListRevisions || {} } };
  }
  if (message.type === 'rules:toggleCategory') {
    const stored = await chrome.storage.local.get(['activeRuleListId', 'rulesGeneration', 'ruleListRevisions']);
    const listId = message.payload?.listId ?? stored.activeRuleListId ?? 'general';
    message = { ...message, payload: { listId, expectedGeneration: stored.rulesGeneration ?? null,
      expectedListRevision: stored.ruleListRevisions?.[listId] ?? null, ...message.payload } };
  }
  return new Promise((resolve, reject) => {
    if (listener(message, {}, resolve) !== true) {
      reject(new Error('Worker did not keep its response channel open: ' + message.type));
    }
  });
}

async function withWorker(callback, {
  syncChangeDelivery = 'changed-only',
  credentials = {},
  settings = {},
  local = {},
  // Most fixtures model a live browser. Startup controls use {} or null.
  session = { [DAILY_LIMIT_SESSION_KEY]: 1 },
  dnrLimits = {},
  scripting = null,
  supportsWindows = !TEST_FIREFOX_ANDROID,
  waitAfterImport = true,
  prepareApi = null
} = {}) {
  const api = createExtensionApi({
    session,
    sync: {
      settings: { mode: 'normal', debugMode: false, focusSessionSound: false, ...settings },
      credentials: {
        isPro: true,
        licenseKey: 'BD-OLD-KEY',
        installationDate: '2026-08-01T00:00:00.000Z',
        isLegacyUser: false,
        ...credentials
      }
    },
    local: {
      rules: [],
      ruleLists: [
        { id: 'general', name: 'General', disabledCategories: [] },
        { id: 'list-1', name: 'Study', disabledCategories: [] }
      ],
      activeRuleListId: 'list-1',
      dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: {}, lastSample: null },
      focusSession: {
        focusActive: false,
        focusEndTime: 0,
        isHardcore: false,
        focusMode: 'blacklist'
      },
      ...local
    }
  });

  // Compare values structurally. The focused regressions also model Firefox
  // delivering an equal-value sync event immediately or after the DNR drain.
  for (const areaName of ['local', 'sync']) {
    const area = api.storage[areaName];
    const originalSet = area.set.bind(area);
    area.set = async (values, callback) => {
      const previous = structuredClone(area.data);
      await originalSet(values, callback);
      const changes = Object.fromEntries(Object.keys(values)
        .filter(key => (areaName === 'sync' && syncChangeDelivery !== 'changed-only') ||
          !isDeepStrictEqual(previous[key], area.data[key]))
        .map(key => [key, { oldValue: previous[key], newValue: structuredClone(area.data[key]) }]));
      if (Object.keys(changes).length) {
        if (areaName === 'sync' && syncChangeDelivery === 'deferred-written') {
          (api.deferredSyncChanges ??= []).push(() => api.storage.onChanged.emit(changes, areaName));
        } else api.storage.onChanged.emit(changes, areaName);
      }
    };
  }

  api.runtime.onStartup = createEvent();
  api.runtime.onInstalled = createEvent();
  api.runtime.onMessage = createEvent();
  api.tabs.onUpdated = createEvent();
  api.tabs.onActivated = createEvent();
  api.tabs.onCreated = createEvent();
  api.tabs.get = async id => api.tabs.values.find(tab => tab.id === id) || { id };
  api.contextMenuPresent = false;
  api.contextMenuDetails = null;
  api.contextMenus = {
    onClicked: createEvent(),
    remove(_id, callback) {
      api.contextMenuPresent = false;
      api.contextMenuDetails = null;
      callback?.();
    },
    create(details, callback) {
      api.contextMenuPresent = true;
      api.contextMenuDetails = structuredClone(details);
      callback?.();
    }
  };
  api.alarmValues = new Map();
  api.alarms = {
    onAlarm: createEvent(),
    get(name, callback) {
      const alarm = api.alarmValues.get(name);
      callback?.(alarm);
      return Promise.resolve(alarm);
    },
    create(name, details) {
      api.alarmValues.set(name, { name, ...details });
      return Promise.resolve();
    },
    clear(name) {
      api.alarmValues.delete(name);
      return Promise.resolve(true);
    }
  };
  api.permissions = {
    onAdded: createEvent(),
    onRemoved: createEvent(),
    contains: async () => true,
    getAll: async () => ({
      data_collection: ['authenticationInfo', 'technicalAndInteraction']
    })
  };
  api.dynamicRules = [];
  api.dnrUpdates = [];
  api.declarativeNetRequest = {
    ...dnrLimits,
    getDynamicRules: async () => structuredClone(api.dynamicRules),
    updateDynamicRules: async update => {
      api.dnrUpdates.push(structuredClone(update));
      const removed = new Set(update.removeRuleIds || []);
      api.dynamicRules = api.dynamicRules.filter(rule => !removed.has(rule.id));
      api.dynamicRules.push(...structuredClone(update.addRules || []));
    }
  };
  if (scripting) api.scripting = scripting;
  api.notificationsCreated = [];
  api.notifications = {
    create(id, details) {
      api.notificationsCreated.push({ id, details });
    }
  };
  if (supportsWindows) {
    api.windows = {
      WINDOW_ID_NONE: -1,
      onFocusChanged: createEvent()
    };
  }

  let fetchHandler = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ isPro: true })
  });
  api.setFetchHandler = handler => {
    fetchHandler = handler;
  };

  if (prepareApi) await prepareApi(api);

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (...args) => fetchHandler(...args);
  try {
    await withExtensionEnvironment(api, async () => {
      workerImportId += 1;
      await import('../scripts/service_worker.js?workerStateRegression=' + workerImportId);
      assert.equal(api.runtime.onMessage.listeners.length, 1);
      if (!supportsWindows) assert.equal(api.windows, undefined);
      ProManager=(await import('../pro/proManager.js')).ProManager;
      const closeTabsModule = await import('../scripts/closeTabs.js');
      closeTabsMatchingRules = closeTabsModule.closeTabsMatchingRules;
      closeNonWhitelistedTabs = closeTabsModule.closeNonWhitelistedTabs;
      if (waitAfterImport) await new Promise(resolve=>setImmediate(resolve));
      await callback({
        api,
        send: message => sendWorkerMessage(api.runtime.onMessage.listeners[0], message),
        alarm: alarm => api.alarms.onAlarm.listeners[0](alarm),
        startup: () => api.runtime.onStartup.listeners[0]()
      });
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
}

let ProManager;
let closeTabsMatchingRules;
let closeNonWhitelistedTabs;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(predicate,label){for(let i=0;i<1000;i++){if(predicate())return;await tick();}throw new Error(label);}

const startupPeriodicNames = ['check_pro_expiry', 'update_scheduled_rules'];
function observeStartupAlarmCreates(api, calls) {
  const create = api.alarms.create.bind(api.alarms);
  api.alarms.create = async (name, details) => {
    calls.push({ name, ...structuredClone(details) });
    await create(name, details);
    // Native Alarm objects expose scheduledTime, not AlarmCreateInfo.when.
    api.alarmValues.get(name).scheduledTime = details.when ?? Date.now() +
      (details.delayInMinutes ?? details.periodInMinutes) * 60000;
  };
}

function startupBusinessState(api) {
  const local = api.storage.local.data;
  return structuredClone({ rules: local.rules, ruleLists: local.ruleLists,
    rulesGeneration: local.rulesGeneration, ruleRevisions: local.ruleRevisions,
    ruleListRevisions: local.ruleListRevisions, activeRuleListId: local.activeRuleListId,
    focusSession: local.focusSession, dailyRuleUsage: local.dailyRuleUsage,
    statistics: local.statistics, dnr: api.dynamicRules,
    credentials: Object.fromEntries(['isPro', 'licenseKey', 'installationDate', 'isLegacyUser']
      .map(key => [key, api.storage.sync.data.credentials[key]])) });
}

test('startup alarms: cold import shares pending setup with overlapping startup and browser-update events',
  { timeout: 5000 }, async () => {
    const held = createDeferred(), calls = [], reads = [];
    await withWorker(async ({ api, startup }) => {
      const pending = [startup(), startup(), api.runtime.onInstalled.listeners[0]({ reason: 'browser_update' })];
      try {
        await tick();
        assert.deepEqual(reads.sort(), [...startupPeriodicNames].sort(), 'one shared pending native alarm read per name');
        assert.deepEqual(calls, [], 'creation cannot precede the delayed native reads');
      } finally { held.resolve(); }
      await Promise.all(pending);
      assert.deepEqual(calls.map(call => call.name).sort(), [...startupPeriodicNames].sort());
      assert.equal(api.alarmValues.get('check_pro_expiry').periodInMinutes, 1440);
      assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.deepEqual(api.dynamicRules, []);
    }, { waitAfterImport: false, prepareApi(api) {
      observeStartupAlarmCreates(api, calls);
      const get = api.alarms.get.bind(api.alarms);
      api.alarms.get = async (name, callback) => {
        if (startupPeriodicNames.includes(name)) { reads.push(name); await held.promise; }
        return get(name, callback);
      };
    } });
  });

test('startup alarms: repeated real initialization paths preserve active Hardcore Focus, DNR and millisecond budgets',
  { timeout: 5000 }, async () => {
    const calls = [];
    await withWorker(async ({ api, startup, send }) => {
      await startup();
      assert.equal((await send({ type: 'start_focus_session', duration: 10, isHardcore: true })).success, true);
      const before = startupBusinessState(api), alarms = structuredClone([...api.alarmValues]);
      assert.equal(before.focusSession.isHardcore, true);
      assert.ok(before.dnr.some(rule => rule.id === 21), 'active Focus has an actual production DNR rule');
      const initialCreates = calls.length;
      await startup();
      await Promise.all([startup(), startup(), api.runtime.onInstalled.listeners[0]({ reason: 'browser_update' })]);
      assert.deepEqual(startupBusinessState(api), before, 'logical state and statistics remain unchanged');
      assert.deepEqual([...api.alarmValues], alarms, 'all existing periodic and Focus deadlines remain unchanged');
      assert.equal(calls.length, initialCreates, 'initialization does not recreate existing alarms');
    }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(21, 'general')],
      dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:general': 123 },
        usageRemaindersMs: { '21:general': 417 }, lastSample: null } },
      prepareApi(api) { observeStartupAlarmCreates(api, calls); } });
  });

test('startup alarms: a later missing periodic alarm is restored once without shifting the surviving deadline',
  { timeout: 5000 }, async () => {
    const calls = [];
    await withWorker(async ({ api, startup }) => {
      await startup();
      const before = startupBusinessState(api);
      const minute = structuredClone(api.alarmValues.get('update_scheduled_rules'));
      calls.length = 0; api.alarmValues.delete('check_pro_expiry');
      await Promise.all([startup(), startup()]);
      assert.deepEqual(calls.map(call => call.name), ['check_pro_expiry']);
      assert.equal(api.alarmValues.get('check_pro_expiry').periodInMinutes, 1440);
      assert.deepEqual(api.alarmValues.get('update_scheduled_rules'), minute);
      assert.deepEqual(startupBusinessState(api), before);
    }, { prepareApi(api) { observeStartupAlarmCreates(api, calls); } });
  });

test('startup alarms: one rejected cold alarm read leaves its sibling working and is retried on startup',
  { timeout: 5000 }, async () => {
    const calls = []; let fail = true;
    await withWorker(async ({ api, startup }) => {
      await until(() => api.alarmValues.has('update_scheduled_rules'), 'independent minute alarm creation');
      assert.equal(api.alarmValues.has('check_pro_expiry'), false);
      const minute = structuredClone(api.alarmValues.get('update_scheduled_rules'));
      await startup();
      assert.deepEqual(calls.map(call => call.name).sort(), [...startupPeriodicNames].sort());
      assert.deepEqual(api.alarmValues.get('update_scheduled_rules'), minute);
      assert.equal(api.alarmValues.get('check_pro_expiry').periodInMinutes, 1440);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
    }, { prepareApi(api) {
      observeStartupAlarmCreates(api, calls);
      const get = api.alarms.get.bind(api.alarms);
      api.alarms.get = (name, callback) => {
        if (name === 'check_pro_expiry' && fail) { fail = false; return Promise.reject(new Error('controlled alarm read failure')); }
        return get(name, callback);
      };
    } });
  });

function focusStopCounter(api, name) {
  return Object.values(api.storage.local.data.telemetryBuckets || {})
    .reduce((sum, bucket) => sum + (bucket.counters?.[name] || 0), 0);
}
const focusStopConsent = { version: 1, enabled: true, decidedAt: 1 };

test('Focus Stop does not count an inactive session and still clears a stale alarm', async () => {
  await withWorker(async ({ api, send }) => {
    api.alarmValues.set('end_focus_session', { scheduledTime: Date.now() + 60000 });
    assert.deepEqual(await send({ type: 'stop_focus_session' }), { success: true });
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.equal(focusStopCounter(api, 'focus_stopped'), 0);
  }, { local: { telemetryConsent: focusStopConsent } });
});

test('Focus Stop counts one transition across sequential duplicate requests', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
    assert.deepEqual(await send({ type: 'stop_focus_session' }), { success: true });
    assert.deepEqual(await send({ type: 'stop_focus_session' }), { success: true });
    assert.equal(focusStopCounter(api, 'focus_started'), 1);
    assert.equal(focusStopCounter(api, 'focus_stopped'), 1);
  }, { local: { telemetryConsent: focusStopConsent } });
});

test('Focus Stop counts a committed transition once when another Stop overlaps its write',
  { timeout: 5000 }, async () => {
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
      const entered = createDeferred(), release = createDeferred();
      const set = api.storage.local.set.bind(api.storage.local);
      let held = false;
      api.storage.local.set = async values => {
        if (!held && values.focusSession?.focusActive === false) {
          held = true; entered.resolve(); await release.promise;
        }
        return set(values);
      };
      const first = send({ type: 'stop_focus_session' });
      let second;
      try {
        await entered.promise;
        second = send({ type: 'stop_focus_session' });
      } finally { release.resolve(); }
      assert.deepEqual(await first, { success: true, superseded: true });
      assert.deepEqual(await second, { success: true });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.equal(focusStopCounter(api, 'focus_stopped'), 1);
    }, { local: { telemetryConsent: focusStopConsent } });
  });

test('Focus Stop after natural completion does not count the session a second time', async () => {
  await withUsageClock(Date.now(), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      assert.equal((await send({ type: 'start_focus_session', duration: 1 })).success, true);
      const endTime = api.storage.local.data.focusSession.focusEndTime;
      clock.set(endTime + 10);
      await alarm({ name: 'end_focus_session', scheduledTime: endTime });
      assert.equal(focusStopCounter(api, 'focus_completed'), 1);
      assert.deepEqual(await send({ type: 'stop_focus_session' }), { success: true });
      assert.equal(focusStopCounter(api, 'focus_stopped'), 0);
    }, { local: { telemetryConsent: focusStopConsent } });
  });
});

test('Focus Stop while inactive suppresses a scheduled occurrence before its pending alarm', async () => {
  await withUsageClock(new Date(2026, 8, 28, 8, 59).getTime(), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      clock.set(new Date(2026, 8, 28, 9, 20).getTime());
      const stopped = send({ type: 'stop_focus_session' });
      const scheduled = alarm({ name: 'start_scheduled_focus' });
      assert.equal((await stopped).success, true);
      await scheduled;
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00']);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(focusStopCounter(api, 'focus_stopped'), 0);
      assert.equal(focusStopCounter(api, 'focus_started'), 0);
    }, { local: {
      telemetryConsent: focusStopConsent,
      focusSchedule: { version: 1, enabled: true, days: [1, 2, 3, 4, 5], startTime: '09:00',
        durationMinutes: 50, revision: 1, notBefore: 0, handledKeys: [], skippedKeys: [] }
    } });
  });
});

test('Focus Stop succeeds when its optional diagnostics and telemetry writes both reject', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
    const set = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = values => (
      Object.hasOwn(values, 'diagnosticState') || Object.hasOwn(values, 'telemetryBuckets')
        ? Promise.reject(new Error('optional reporting unavailable')) : set(values)
    );
    assert.deepEqual(await send({ type: 'stop_focus_session' }), { success: true });
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
  }, { local: { telemetryConsent: focusStopConsent } });
});

test('Focus Stop returns a controlled core failure when error reporting also rejects', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
    const session = structuredClone(api.storage.local.data.focusSession);
    const set = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = values => (
      ['focusSession', 'diagnosticState', 'telemetryBuckets'].some(key => Object.hasOwn(values, key))
        ? Promise.reject(new Error('storage unavailable')) : set(values)
    );
    assert.deepEqual(await send({ type: 'stop_focus_session' }),
      { success: false, error: 'storage unavailable' });
    assert.deepEqual(api.storage.local.data.focusSession, session);
    assert.equal(api.alarmValues.has('end_focus_session'), true);
  }, { local: { telemetryConsent: focusStopConsent } });
});

test('Focus Stop reports pending native DNR removal and retries it without counting twice', async () => {
  const rule = makeFocusRule(197, 'general'); rule.assignments[0].disabledByUser = true;
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
    assert.ok(api.dynamicRules.some(item => item.id === 197));
    const update = api.declarativeNetRequest.updateDynamicRules;
    api.declarativeNetRequest.updateDynamicRules = async () => { throw new Error('native removal failed'); };
    assert.deepEqual(await send({ type: 'stop_focus_session' }), { success: true, syncPending: true });
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.ok(api.dynamicRules.some(item => item.id === 197));
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.success, false);
    assert.equal(focusStopCounter(api, 'focus_stopped'), 1);

    api.declarativeNetRequest.updateDynamicRules = update;
    assert.deepEqual(await send({ type: 'stop_focus_session' }), { success: true });
    assert.deepEqual(api.dynamicRules, []);
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.success, true);
    assert.equal(focusStopCounter(api, 'focus_stopped'), 1);
  }, { local: { rules: [rule], activeRuleListId: 'general', telemetryConsent: focusStopConsent } });
});

test('Focus Stop finishing a failed DNR removal cannot undo a newer queued Start',
  { timeout: 5000 }, async () => {
    const rule = makeFocusRule(197, 'general'); rule.assignments[0].disabledByUser = true;
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
      const entered = createDeferred(), release = createDeferred();
      const update = api.declarativeNetRequest.updateDynamicRules;
      let held = false;
      api.declarativeNetRequest.updateDynamicRules = async change => {
        if (!held && change.removeRuleIds.includes(197) && !change.addRules.length) {
          held = true; entered.resolve(); await release.promise;
          throw new Error('late native removal failed');
        }
        return update(change);
      };
      const stopping = send({ type: 'stop_focus_session' });
      let starting;
      try {
        await entered.promise;
        starting = send({ type: 'start_focus_session', duration: 45 });
      } finally { release.resolve(); }
      assert.deepEqual(await stopping, { success: true, superseded: true });
      assert.equal((await starting).success, true);
      const session = api.storage.local.data.focusSession;
      assert.equal(session.focusActive, true);
      assert.ok(session.focusEndTime > Date.now() + 44 * 60000);
      assert.equal(api.alarmValues.get('end_focus_session').when, session.focusEndTime);
      assert.ok(api.dynamicRules.some(item => item.id === 197));
      assert.equal(focusStopCounter(api, 'focus_started'), 2);
      assert.equal(focusStopCounter(api, 'focus_stopped'), 1);
    }, { local: { rules: [rule], activeRuleListId: 'general', telemetryConsent: focusStopConsent } });
  });

test('Focus Stop finishes committed cleanup even when a newer queued Start is rejected',
  { timeout: 5000 }, async () => {
    const rule = makeFocusRule(197, 'general'); rule.assignments[0].disabledByUser = true;
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
      const entered = createDeferred(), release = createDeferred();
      const set = api.storage.local.set.bind(api.storage.local);
      let held = false;
      api.storage.local.set = async values => {
        if (!held && values.focusSession?.focusActive === false) {
          held = true; entered.resolve(); await release.promise;
        }
        return set(values);
      };
      const stopping = send({ type: 'stop_focus_session' });
      let starting;
      try {
        await entered.promise;
        starting = send({ type: 'start_focus_session', duration: 45 });
      } finally { release.resolve(); }
      assert.deepEqual(await stopping, { success: true, superseded: true });
      assert.equal((await starting).code, 'pro_required');
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.deepEqual(api.dynamicRules, []);
      assert.equal(focusStopCounter(api, 'focus_stopped'), 1);
    }, {
      credentials: { isPro: false, isLegacyUser: false, licenseKey: null },
      local: { rules: [rule], activeRuleListId: 'general', telemetryConsent: focusStopConsent }
    });
  });
const inactive={focusActive:false,focusEndTime:0,isHardcore:false,focusMode:'blacklist'};
const unchangedVerificationDeliveries = [
  { mode: 'changed-only', label: 'without a replacement storage event', beforeRelease: 0 },
  { mode: 'written', label: 'with a repeated sync event before cleanup completes', beforeRelease: 1 },
  { mode: 'deferred-written', label: 'with a repeated sync event after cleanup completes', beforeRelease: 0 }
];
for (const delivery of unchangedVerificationDeliveries) for (const access of [
  { name: 'Pro', isPro: true, isLegacyUser: false, installationDate: '2026-08-01T00:00:00.000Z' },
  { name: 'Free', isPro: false, isLegacyUser: false, installationDate: '2026-08-01T00:00:00.000Z' },
  { name: 'Legacy', isPro: false, isLegacyUser: true, installationDate: '2024-01-01T00:00:00.000Z' }
]) {
  test(`unchanged ${access.name} verification preserves Daily Limit cleanup ${delivery.label}`,
    { timeout: 5000 }, async () => {
      await withUsageClock(Date.now(), async () => {
        const rule = makeDailyLimitRule(21, 'general', { blockURL: 'deadline.example', minutes: 1 });
        await withWorker(async ({ api, alarm, send }) => {
          let verificationCalls = 0;
          api.setFetchHandler(async () => {
            verificationCalls += 1;
            return { ok: true, status: 200, json: async () => ({ isPro: access.isPro }) };
          });
          api.tabs.values = [
            { id: 10, windowId: 1, active: true, url: 'https://deadline.example/' },
            { id: 11, windowId: 1, active: false, url: 'https://safe.example/' }
          ];
          const ready = createDeferred(), release = createDeferred();
          const query = api.tabs.query.bind(api.tabs);
          let hold = true;
          api.tabs.query = async details => {
            // The API executes first; only completion delivery is delayed.
            const snapshot = await query(details);
            if (hold && Object.keys(details).length === 0 && api.dynamicRules.some(item => item.id === 21)) {
              hold = false; ready.resolve(); await release.promise;
            }
            return snapshot;
          };
          const credentials = structuredClone(api.storage.sync.data.credentials);
          let credentialEvents = 0;
          api.storage.onChanged.addListener((changes, area) => {
            if (area === 'sync' && changes.credentials) {
              assert.deepEqual(changes.credentials.oldValue, changes.credentials.newValue,
                'the repeated event represents unchanged credentials');
              credentialEvents += 1;
            }
          });
          const deadline = alarm({ name: 'daily_limit_deadline' });
          try {
            await ready.promise;
            assert.deepEqual(api.dynamicRules.map(item => item.id), [21]);
            const reply = await send({ type: 'force_sync' });
            assert.equal(reply.success, true, 'license verification succeeds');
            assert.equal(reply.isPro, access.isPro);
            assert.equal(verificationCalls, 1, 'the production verification path executes');
            assert.deepEqual(api.storage.sync.data.credentials, credentials, 'verification writes identical credentials');
            assert.equal(credentialEvents, delivery.beforeRelease, 'the selected delivery order is exercised');
          } finally { release.resolve(); }
          await deadline;
          assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 60);
          assert.deepEqual(api.dynamicRules.map(item => item.id), [21]);
          const removedAtDrainEnd = [...api.removedTabs];
          if (delivery.mode === 'deferred-written') {
            for (const emit of api.deferredSyncChanges.splice(0)) emit();
            await tick(); await tick();
            assert.equal(credentialEvents, 1, 'the repeated event arrives after the DNR drain finishes');
          }
          assert.deepEqual(removedAtDrainEnd, [10], 'cleanup completes before any late replacement event');
          assert.deepEqual(api.removedTabs, [10], 'late delivery neither loses nor repeats native-model cleanup');
        }, { syncChangeDelivery: delivery.mode, credentials: {
          isPro: access.isPro, isLegacyUser: access.isLegacyUser,
          installationDate: access.installationDate, expiryDate: null
        }, local: {
          rules: [rule], activeRuleListId: 'general', lastCheck: Date.now(),
          dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:general': 59 },
            lastSample: { timestamp: Date.now() - 1000, assignmentKeys: ['21:general'] } }
        }, scripting: { executeScript: async () => [{ frameId: 0, result: {
          visibilityState: 'visible', hidden: false, hasFocus: true } }] } });
      });
    });
}

for (const startupPending of [false, true]) {
  test(`first worker messages await state reads${startupPending ? ' while startup is still pending' : ' without a warm-up intent'}`,
    { timeout: 5000 }, async () => {
      const rules = [makeDailyLimitRule(21, 'general'), makeFocusRule(22, 'list-1')];
      const focusSession = { focusActive: true, focusEndTime: Date.now() + 600_000, isHardcore: true, focusMode: 'blacklist' };
      await withWorker(async ({ api, send, startup }) => {
        const startupHeld = createDeferred(), releaseStartup = createDeferred();
        let initializing;
        if (startupPending) {
          const clear = api.alarms.clear.bind(api.alarms);
          let hold = true;
          api.alarms.clear = async name => {
            if (hold && name === 'telemetry_retry') { hold = false; startupHeld.resolve(); await releaseStartup.promise; }
            return clear(name);
          };
          initializing = startup(); await startupHeld.promise;
        }
        const before = { ...structuredClone(api.storage.local.data), dnr: [] };
        const releaseReads = createDeferred(), captured = new Set(), replies = [];
        for (const [areaName, names] of [['local', ['focusSchedule', 'rulesGeneration']], ['sync', ['credentials']]]) {
          const area = api.storage[areaName], original = area.get.bind(area);
          area.get = (keys, callback) => {
            const selected = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
            const held = names.find(name => selected.includes(name));
            if (held) { captured.add(held); return releaseReads.promise.then(() => original(keys, callback)); }
            return original(keys, callback);
          };
        }
        const requests = coldRequests(before, 'controlled-first-burst');
        const triggerAt = Date.now();
        const sent = [];
        const pending = requests.map(request => {
          const sentAt = Date.now(); sent.push({ id: request.id, type: request.message.type, at: sentAt });
          return send(request.message).then(response => {
            replies.push({ id: request.id, sentAt, repliedAt: Date.now(), response, error: null });
          });
        });
        try {
          await until(() => captured.size === 3, 'first messages did not reach all controlled storage waits');
          assert.deepEqual(replies, [], 'no response may report default or stale state before its read completes');
          releaseReads.resolve();
          await Promise.all(pending);
          assertColdReplies({ triggerAt, completedAt: Date.now(), sent, replies, errors: [] }, before, Infinity);
          assertColdState({ ...api.storage.local.data, dnr: [] }, before);
        } finally {
          releaseReads.resolve();
          releaseStartup.resolve();
          await Promise.allSettled(pending);
          if (initializing) await initializing;
        }
      }, { waitAfterImport: false, local: { rules, activeRuleListId: 'general', focusSession,
        rulesGeneration: 'persisted-generation', ruleRevisions: { 21: 'daily-revision', 22: 'study-revision' },
        ruleListRevisions: { general: 'general-revision', 'list-1': 'study-list-revision', 'list-2': 'work-list-revision' },
        ruleLists: [{ id: 'general', name: 'General', disabledCategories: [] },
          { id: 'list-1', name: 'Study', disabledCategories: [] }, { id: 'list-2', name: 'Work', disabledCategories: [] }],
        focusSchedule: COLD_SCHEDULE, pendingDailyUsageRemaps: [],
        dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:general': 840 }, lastSample: null } } });
    });
}
import {createDnrSynchronizer} from '../scripts/dnrSynchronizer.js';
import {createSpaNavigationEnforcer} from '../scripts/spaNavigationEnforcer.js';
test('metadata migration preserves a concurrent successful license activation', {timeout:5000}, async () => {
  await withWorker(async ({api, send}) => {
    delete api.storage.sync.data.credentials.isLegacyUser;
    const captured = createDeferred();
    const release = createDeferred();
    const originalGet = api.storage.sync.get.bind(api.storage.sync);
    const originalMetadata = ProManager.initializeInstallationMetadata;
    let captureNext = false;
    ProManager.initializeInstallationMetadata = async function(...args) {
      captureNext = true;
      return originalMetadata.apply(this, args);
    };
    api.storage.sync.get = async (keys, callback) => {
      const snapshot = await originalGet(keys, callback);
      if (captureNext && Array.isArray(keys) && keys.includes('credentials')) {
        captureNext = false;
        captured.resolve();
        await release.promise;
      }
      return snapshot;
    };
    try {
      const update = api.runtime.onInstalled.listeners[0]({reason:'update'});
      await captured.promise;
      const activationPromise = send({type:'activate_pro_license',licenseKey:'BD-NEW-VALID-KEY'});
      for(let i=0;i<10;i++)await tick();
      release.resolve();
      const [,activation]=await Promise.all([update,activationPromise]);
      assert.equal(activation.success,true);
      assert.equal(api.storage.sync.data.credentials.isPro,true);
      assert.equal(api.storage.sync.data.credentials.licenseKey,'BD-NEW-VALID-KEY');

    } finally {
      release.resolve();
      ProManager.initializeInstallationMetadata = originalMetadata;
      api.storage.sync.get = originalGet;
    }
  }, {credentials:{isPro:false,licenseKey:null},local:{activeRuleListId:'general'}});
});

test('startup usage migration preserves accounting from a concurrent tab event', {timeout:5000}, async () => {
  const rule=makeDailyLimitRule(21,'general',{blockURL:'usage.example',minutes:20});
  await withWorker(async({api,send,startup})=>{
    api.tabs.values=[{id:10,url:'https://usage.example/page',active:true}];
    api.scripting={executeScript:async()=>[{result:{visibilityState:'visible',hidden:false,hasFocus:true}}]};
    const captured=createDeferred();const release=createDeferred();
    const originalGet=api.storage.local.get.bind(api.storage.local);let hold=true;
    api.storage.local.get=async(keys,callback)=>{
      const snapshot=await originalGet(keys,callback);
      if(hold&&keys==='dailyRuleUsage'){
        hold=false;captured.resolve();await release.promise;
      }
      return snapshot;
    };
    const start=startup();await captured.promise;
    const tabEvent=api.tabs.onUpdated.listeners[0](10,{url:'https://usage.example/page'},api.tabs.values[0]);
    for(let i=0;i<10;i++)await tick();
    release.resolve();await Promise.all([start,tabEvent]);
    const after=structuredClone(api.storage.local.data.dailyRuleUsage.usageSeconds);
    assert.ok(after['21:general']>=849,JSON.stringify(after));

  },{local:{activeRuleListId:'general',lastCheck:Date.now(),rules:[rule],dailyRuleUsage:{version:1,date:getLocalDateKey(),usageSeconds:{'21':840},lastSample:{timestamp:Date.now()-10000,ruleId:21}}}});
});

test('a restored tab before onStartup retains spent budget without charging the closed browser interval', async () => {
  const rule = makeDailyLimitRule(21, 'general', { blockURL: 'restore.example', minutes: 3 });
  await withWorker(async ({ api, startup }) => {
    api.tabs.values = [{ id: 10, url: 'https://restore.example/page', active: true }];
    await api.tabs.onUpdated.listeners[0](10, { status: 'complete' }, api.tabs.values[0]);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:general': 40 });
    assert.equal(api.storage.session.data[DAILY_LIMIT_SESSION_KEY], 1);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, ['21:general']);
    assert.ok(api.alarmValues.has('daily_limit_deadline'));
    await startup();
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:general': 40 });
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, ['21:general']);
  }, { session: {}, scripting: { executeScript: async () => [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }] },
    local: { activeRuleListId: 'general', lastCheck: Date.now(), rules: [rule], dailyRuleUsage: { version: 2,
      date: getLocalDateKey(), usageSeconds: { '21:general': 40 }, lastSample: { timestamp: Date.now() - 11128, assignmentKeys: ['21:general'] } } } });
});

test('startup without storage.session clears only the prior foreground segment before migration', async () => {
  const rule = makeDailyLimitRule(21, 'general', { blockURL: 'legacy-restore.example', minutes: 20 });
  await withWorker(async ({ api, startup }) => {
    api.tabs.values = [{ id: 10, url: 'https://legacy-restore.example/page', active: true }];
    await startup();
    assert.equal(api.storage.session, undefined);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:general': 840 });
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, ['21:general']);
    assert.ok(api.alarmValues.has('daily_limit_deadline'));
  }, { session: null, scripting: { executeScript: async () => [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }] },
    local: { activeRuleListId: 'general', lastCheck: Date.now(), rules: [rule], dailyRuleUsage: { version: 1,
      date: getLocalDateKey(), usageSeconds: { '21': 840 }, lastSample: { timestamp: Date.now() - 11128, ruleId: 21 } } } });
});

test('deleting a rule invalidates its pending SPA redirect', {timeout:5000}, async () => {
  await withWorker(async ({api,send}) => {
    api.tabs.values=[{id:10,url:'https://stale.example/page',active:false},{id:11,url:'https://safe.example',active:true}];
    const captured=createDeferred();const release=createDeferred();
    const originalGet=api.tabs.get;
    api.tabs.get=async id=>{
      const snapshot=structuredClone(api.tabs.values.find(tab=>tab.id===id));
      captured.resolve();await release.promise;return snapshot;
    };
    try {
      const navigation=api.tabs.onUpdated.listeners[0](10,{url:'https://stale.example/page'},api.tabs.values[0]);
      await captured.promise;
      assert.equal((await send({type:'rules:delete',payload:{ruleId:21}})).success,true);
      assert.equal(api.storage.local.data.rules.length,0);
      assert.equal(api.dynamicRules.length,0);
      release.resolve();await navigation;
      assert.equal(api.updatedTabs.length,0);

    } finally {release.resolve();api.tabs.get=originalGet;}
  }, {local:{activeRuleListId:'general',rules:[makeFocusRule(21,'general',{blockURL:'stale.example'})]}});
});

test('bulk tab closure preserves a tab that navigated to a safe URL', {timeout:5000}, async () => {
  await withWorker(async ({api})=>{
    api.tabs.values=[{id:10,url:'https://stale.example/page',windowId:1,active:true}];
    const captured=createDeferred();const release=createDeferred();
    const originalCreate=api.tabs.create;
    api.tabs.create=async details=>{captured.resolve();await release.promise;return originalCreate(details);};
    const closure=closeTabsMatchingRules(['stale.example']);
    await captured.promise;
    api.tabs.values[0].url='https://safe.example/important-document';
    release.resolve();await closure;
    assert.deepEqual(api.removedTabs,[]);

  });
});

test('a paid rule commits before the next queued logout writes Free credentials', {timeout:5000}, async () => {
  await withWorker(async ({api,send})=>{
    const captured=createDeferred();const release=createDeferred();
    const originalGet=api.declarativeNetRequest.getDynamicRules;
    let hold=true;
    api.declarativeNetRequest.getDynamicRules=async()=>{
      if(hold){hold=false;captured.resolve();await release.promise;}
      return originalGet();
    };
    const addition=send({type:'rules:add',payload:{blockURL:'paid.example',redirectURL:'',category:'social',assignment:{listId:'general',blockingMode:'daily_limit',dailyLimit:{minutes:10}}}});
    await captured.promise;
    const originalSet=api.storage.sync.set.bind(api.storage.sync);
    api.storage.sync.set=(values,callback)=>{
      if(values.credentials?.isPro===false)assert.equal(api.storage.local.data.rules.length,1,'paid rule must commit before logout');
      return originalSet(values,callback);
    };
    const logoutPromise=send({type:'logout_pro'});
    for(let i=0;i<10;i++)await tick();
    release.resolve();const [added,logout]=await Promise.all([addition,logoutPromise]);
    assert.equal(logout.success,true);
    assert.equal(added.success,true);
    assert.equal(api.storage.local.data.rules[0].assignments[0].blockingMode,'daily_limit');

  },{local:{activeRuleListId:'general'}});
});

test('every DNR caller receives the final tail failure', {timeout:5000}, async()=>{
  let rules=[{id:1,blockURL:'first.example'}];let applied=[];let fail=false;
  const captured=createDeferred();const release=createDeferred();let firstReport=true;
  const synchronizer=createDnrSynchronizer({
    getRules:async()=>structuredClone(rules),getFocusSessionState:async()=>inactive,
    isRuleActiveNow:()=>true,
    createDnrRule:async(id,blockURL)=>({id,priority:1,action:{type:'redirect',redirect:{url:'https://blocked.example/'}},condition:{urlFilter:blockURL,resourceTypes:['main_frame']}}),
    closeTabsMatchingRules:async()=>{},
    declarativeNetRequest:{getDynamicRules:async()=>structuredClone(applied),updateDynamicRules:async patch=>{if(fail)throw new Error('late DNR failure');const ids=new Set(patch.removeRuleIds);applied=applied.filter(rule=>!ids.has(rule.id)).concat(patch.addRules);}},
    logger:{log(){},info(){},warn(){},error(){}},
    onSyncResult:async()=>{if(firstReport){firstReport=false;captured.resolve();await release.promise;}}
  });
  const first=synchronizer.requestSync();await captured.promise;
  rules=[];fail=true;const second=synchronizer.requestSync();
  release.resolve();const [firstResult,secondResult]=await Promise.all([first,second]);
  assert.equal(firstResult.success,false);assert.equal(secondResult.success,false);
  assert.equal((await synchronizer.inspectState()).inSync,false);

});

test('SPA checks never reuse identity across an A-B-A navigation', {timeout:5000}, async()=>{
  const old=createDeferred();const latest=createDeferred();const updates=[];
  let aCalls=0;let url='https://a.example';
  const enforcer=createSpaNavigationEnforcer({tabsApi:{get:async()=>({id:1,url}),update:async(_id,details)=>updates.push(details.url)},resolveNavigation:async observed=>{
    if(observed==='https://b.example')return null;
    aCalls++;return aCalls===1?old.promise:latest.promise;
  }});
  const first=enforcer.enforce(1,'https://a.example');
  url='https://b.example';await enforcer.enforce(1,'https://b.example');
  url='https://a.example';const third=enforcer.enforce(1,'https://a.example');
  old.resolve({redirectUrl:'https://old-blocked.example'});
  assert.equal((await first).status,'superseded');
  latest.resolve(null);await third;
  assert.deepEqual(updates,[]);

});

test('worker import reports a tail DNR failure and restores previous rules', {timeout:5000}, async()=>{
  await withWorker(async({api,send})=>{
    const captured=createDeferred();const release=createDeferred();
    const originalSet=api.storage.local.set.bind(api.storage.local);let hold=true;
    api.storage.local.set=async(values,callback)=>{
      if(hold&&values.diagnosticState?.lastDnrSync?.changed===true){
        hold=false;captured.resolve();await release.promise;
      }
      return originalSet(values,callback);
    };
    api.runtime.onMessage.listeners[0]({type:'reload_rules'},{},()=>{});
    await captured.promise;
    assert.equal(api.dynamicRules.length,1);
    api.declarativeNetRequest.updateDynamicRules=async()=>{throw new Error('import DNR rejected');};
    const importing=send({type:'rules:replaceAll',payload:{rules:[makeFocusRule(22,'general',{blockURL:'new-import.example'})]}});
    await until(()=>api.storage.local.data.rules[0]?.blockURL==='new-import.example','import local commit');
    release.resolve();const response=await importing;
    assert.equal(response.success,false);
    assert.equal(response.error.code,'import_sync_failed');
    assert.equal(api.storage.local.data.rules[0].blockURL,'old-rule.example');
    assert.match(api.dynamicRules[0].condition.urlFilter,/old-rule/);

    await tick();
  },{local:{activeRuleListId:'general',rules:[makeFocusRule(21,'general',{blockURL:'old-rule.example'})]}});
});

test('concurrent rule additions preserve both rules with distinct IDs', {timeout:5000}, async()=>{
  await withWorker(async({api,send})=>{
    const responses=await Promise.all(['one.example','two.example'].map(blockURL=>send({type:'rules:add',payload:{blockURL,redirectURL:'',category:'social',assignment:{listId:'general',blockingMode:'always'}}})));
    assert.ok(responses.every(response=>response.success));
    assert.equal(api.storage.local.data.rules.length,2);
    assert.equal(new Set(api.storage.local.data.rules.map(rule=>rule.id)).size,2);

  },{local:{activeRuleListId:'general'}});
});

test('storage events invalidate SPA decisions made in another extension page', { timeout: 5000 }, async () => {
  await withWorker(async ({ api }) => {
    const url = 'https://stale.example/page';
    api.tabs.values = [{ id: 10, url, active: false }];
    const captured = createDeferred();
    const release = createDeferred();
    api.tabs.get = async id => {
      captured.resolve();
      await release.promise;
      return { id, url };
    };
    const navigation = api.tabs.onUpdated.listeners[0](10, { url }, api.tabs.values[0]);
    await captured.promise;
    await api.storage.local.set({ rules: [] });
    release.resolve();
    await navigation;
    assert.deepEqual(api.updatedTabs, []);
    assert.deepEqual(api.storage.local.data.rules, []);
  }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(21, 'general', { blockURL: 'stale.example' })] } });
});

test('storage changes during DNR work refresh the drain without closing tabs from an old snapshot', { timeout: 5000 }, async () => {
  await withWorker(async ({ api }) => {
    api.tabs.values = [{ id: 10, url: 'https://stale.example/page', active: false }];
    const captured = createDeferred();
    const release = createDeferred();
    const originalGet = api.declarativeNetRequest.getDynamicRules;
    let first = true;
    api.declarativeNetRequest.getDynamicRules = async () => {
      if (first) {
        first = false;
        captured.resolve();
        await release.promise;
      }
      return originalGet();
    };
    api.runtime.onMessage.listeners[0]({ type: 'reload_rules' }, {}, () => {});
    await captured.promise;
    await api.storage.local.set({ rules: [] });
    release.resolve();
    await until(() => api.dnrUpdates.length === 2 && api.storage.local.data.diagnosticState?.lastDnrSync?.success === true, 'fresh DNR drain');
    assert.deepEqual(api.dynamicRules, []);
    assert.deepEqual(api.removedTabs, []);
  }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(21, 'general', { blockURL: 'stale.example' })] } });
});

test('Whitelist batch closure rechecks a tab that navigated to an allowed page', { timeout: 5000 }, async () => {
  await withWorker(async ({ api }) => {
    api.tabs.values = [{ id: 10, url: 'https://blocked.example/page', windowId: 1, active: true }];
    const captured = createDeferred();
    const release = createDeferred();
    const originalCreate = api.tabs.create;
    api.tabs.create = async details => {
      captured.resolve();
      await release.promise;
      return originalCreate(details);
    };
    const closure = closeNonWhitelistedTabs([makeFocusRule(21, 'general', { blockURL: 'allowed.example', isWhitelist: true })]);
    await captured.promise;
    api.tabs.values[0].url = 'https://allowed.example/important-document';
    release.resolve();
    await closure;
    assert.deepEqual(api.removedTabs, []);
  });
});

test('single-tab Whitelist enforcement checks the current URL after awaited rule reads', { timeout: 5000 }, async () => {
  await withWorker(async ({ api }) => {
    const observedUrl = 'https://blocked.example/page';
    api.tabs.values = [{ id: 10, url: observedUrl, active: false }];
    const captured = createDeferred();
    const release = createDeferred();
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let first = true;
    api.storage.local.get = async (keys, callback) => {
      const snapshot = await originalGet(keys);
      if (first && keys === 'rules') {
        first = false;
        captured.resolve();
        await release.promise;
      }
      callback?.(snapshot);
      return snapshot;
    };
    const navigation = api.tabs.onUpdated.listeners[0](10, { url: observedUrl }, api.tabs.values[0]);
    await captured.promise;
    api.tabs.values[0].url = 'https://allowed.example/important-document';
    release.resolve();
    await navigation;
    assert.deepEqual(api.removedTabs, []);
    assert.deepEqual(api.updatedTabs, []);
  }, { local: {
    activeRuleListId: 'general',
    rules: [makeFocusRule(21, 'general', { blockURL: 'allowed.example', isWhitelist: true })],
    focusSession: { focusActive: true, focusEndTime: Date.now() + 600000, isHardcore: false, focusMode: 'whitelist' }
  } });
});

test('a queued paid rule is rejected after logout, while a basic Free rule still succeeds', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    const logout = send({ type: 'logout_pro' });
    const paidRule = send({ type: 'rules:add', payload: {
      blockURL: 'paid.example', redirectURL: '', category: 'social',
      assignment: { listId: 'general', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
    } });
    const [loggedOut, paid] = await Promise.all([logout, paidRule]);
    assert.equal(loggedOut.success, true);
    assert.equal(paid.success, false);
    assert.equal(paid.error.code, 'pro_required');
    assert.deepEqual(api.storage.local.data.rules, []);
    const basic = await send({ type: 'rules:add', payload: { blockURL: 'basic.example', redirectURL: '', category: 'social' } });
    assert.equal(basic.success, true);
    assert.equal(api.storage.local.data.rules.length, 1);
  }, { local: { activeRuleListId: 'general' } });
});

for (const supportsWindows of [true, false]) {
  test(`single-tab Whitelist preserves its last window with windows API ${supportsWindows}`, { timeout: 5000 }, async () => {
    await withWorker(async ({ api }) => {
      const url = 'https://blocked.example/new';
      api.tabs.values = [{ id: 10, url, windowId: 1, active: false }];
      await api.tabs.onUpdated.listeners[0](10, { url }, api.tabs.values[0]);
      assert.deepEqual(api.removedTabs, [10]);
      assert.deepEqual(api.createdTabs, [supportsWindows ? { windowId: 1 } : {}]);
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
    }, { supportsWindows, local: {
      activeRuleListId: 'general', rules: [makeFocusRule(21, 'general', { blockURL: 'allowed.example', isWhitelist: true })],
      focusSession: { focusActive: true, focusEndTime: Date.now() + 600000, isHardcore: false, focusMode: 'whitelist' }
    } });
  });
}

test('single-tab Whitelist preserves a pending OAuth navigation', { timeout: 5000 }, async () => {
  await withWorker(async ({ api }) => {
    const url = 'https://blocked.example/new';
    api.tabs.values = [{ id: 10, url, pendingUrl: 'https://accounts.google.com/o/oauth2/auth', active: false }];
    await api.tabs.onUpdated.listeners[0](10, { url }, api.tabs.values[0]);
    assert.deepEqual(api.removedTabs, []);
    assert.deepEqual(api.updatedTabs, []);
    assert.deepEqual(api.createdTabs, []);
  }, { local: {
    activeRuleListId: 'general', rules: [makeFocusRule(21, 'general', { blockURL: 'allowed.example', isWhitelist: true })],
    focusSession: { focusActive: true, focusEndTime: Date.now() + 600000, isHardcore: false, focusMode: 'whitelist' }
  } });
});

const staleSpaCases = [
  { name: 'disable rule', change: { type: 'rules:toggle', payload: { ruleId: 21, listId: 'general' } },
    check: api => assert.equal(api.storage.local.data.rules[0].assignments[0].disabledByUser, true) },
  { name: 'edit target', change: { type: 'rules:update', payload: { ruleId: 21, assignmentListId: 'general', blockURL: 'new.example' } },
    check: api => assert.equal(api.storage.local.data.rules[0].blockURL, 'new.example'), expectedIds: [21] },
  { name: 'activate another Rule List', change: { type: 'rules:activateList', payload: { listId: 'list-1' } },
    check: api => assert.equal(api.storage.local.data.activeRuleListId, 'list-1') },
  { name: 'disable category', change: { type: 'rules:toggleCategory', payload: { listId: 'general', category: 'social' } },
    check: api => assert.deepEqual(api.storage.local.data.ruleLists[0].disabledCategories, ['social']) },
  { name: 'stop Focus', change: { type: 'stop_focus_session' },
    initial: { activeRuleListId: 'general', rules: [makeFocusRule(21, 'list-1', { blockURL: 'stale.example' })],
      focusSession: { focusActive: true, focusEndTime: Date.now() + 600000, isHardcore: false, focusMode: 'blacklist' } },
    check: api => assert.equal(api.storage.local.data.focusSession.focusActive, false) },
  { name: 'logout from a custom profile', change: { type: 'logout_pro' },
    initial: { activeRuleListId: 'list-1', rules: [makeFocusRule(21, 'list-1', { blockURL: 'stale.example' })] },
    check: api => { assert.equal(api.storage.sync.data.credentials.isPro, false); assert.equal(api.storage.local.data.activeRuleListId, 'general'); } },
  { name: 'increase exhausted daily budget', change: { type: 'rules:update', payload: {
      ruleId: 21, assignmentListId: 'general', assignment: { listId: 'general', blockingMode: 'daily_limit', dailyLimit: { minutes: 20 } } } },
    initial: { activeRuleListId: 'general', rules: [makeDailyLimitRule(21, 'general', { blockURL: 'stale.example' })],
      dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:general': 600 }, lastSample: null } },
    check: api => { assert.equal(api.storage.local.data.rules[0].assignments[0].dailyLimit.minutes, 20);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 600); } }
];
for (const scenario of staleSpaCases) {
  for (const delay of ['rules read', 'tab read']) {
    test(`worker cancels delayed SPA ${delay} when ${scenario.name}`, { timeout: 5000 }, async () => {
      await withWorker(async ({ api, send, alarm }) => {
        const url = 'https://stale.example/page';
        api.tabs.values = [{ id: 10, url, active: false }, { id: 11, url: 'https://safe.example/', active: true }];
        const ready = createDeferred();
        const release = createDeferred();
        const getRules = api.storage.local.get.bind(api.storage.local);
        const getTab = api.tabs.get;
        let first = true;
        if (delay === 'rules read') {
          api.storage.local.get = async (keys, callback) => {
            const snapshot = await getRules(keys);
            if (first && keys === 'rules') { first = false; ready.resolve(); await release.promise; }
            callback?.(snapshot);
            return snapshot;
          };
        } else {
          api.tabs.get = async id => {
            const snapshot = structuredClone(await getTab(id));
            if (first) { first = false; ready.resolve(); await release.promise; }
            return snapshot;
          };
        }
        try {
          const navigation = api.tabs.onUpdated.listeners[0](10, { url }, api.tabs.values[0]);
          await ready.promise;
          const response = await send(scenario.change);
          assert.equal(response.success, true);
          scenario.check(api);
          release.resolve();
          await navigation;
          await alarm({ name: 'update_scheduled_rules' });
          assert.deepEqual(api.updatedTabs, []);
          assert.deepEqual(api.removedTabs, []);
          assert.deepEqual(api.dynamicRules.map(rule => rule.id), scenario.expectedIds || []);
          assert.equal(api.tabs.values[0].url, url);
        } finally { release.resolve(); api.storage.local.get = getRules; api.tabs.get = getTab; }
      }, { local: scenario.initial || { activeRuleListId: 'general', rules: [makeFocusRule(21, 'general', { blockURL: 'stale.example' })] } });
    });
  }
}


test('Daily Limit sample timestamp alone preserves a valid delayed SPA decision', { timeout: 5000 }, async () => {
  await withWorker(async ({ api }) => {
    const url = 'https://stale.example/page';
    api.tabs.values = [{ id: 10, url, active: false }];
    const ready = createDeferred();
    const release = createDeferred();
    api.tabs.get = async id => { ready.resolve(); await release.promise; return { id, url }; };
    const navigation = api.tabs.onUpdated.listeners[0](10, { url }, api.tabs.values[0]);
    await ready.promise;
    await api.storage.local.set({ dailyRuleUsage: { ...api.storage.local.data.dailyRuleUsage,
      lastSample: { timestamp: Date.now() } } });
    release.resolve();
    await navigation;
    assert.equal(api.updatedTabs.length, 1);
    assert.match(api.tabs.values[0].url, /blocked.html/);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
  }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(21, 'general', { blockURL: 'stale.example' })] } });
});

test('a Whitelist cleanup stopped during safety creation preserves the candidate tab', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    const url = 'https://blocked.example/new';
    api.tabs.values = [{ id: 10, url, windowId: 1, active: false }];
    const ready = createDeferred();
    const release = createDeferred();
    const create = api.tabs.create.bind(api.tabs);
    api.tabs.create = async details => { const tab = await create(details); ready.resolve(); await release.promise; return tab; };
    const navigation = api.tabs.onUpdated.listeners[0](10, { url }, api.tabs.values[0]);
    await ready.promise;
    assert.equal((await send({ type: 'stop_focus_session' })).success, true);
    release.resolve();
    await navigation;
    assert.deepEqual(api.removedTabs, []);
    assert.deepEqual(api.dynamicRules, []);
    assert.equal(api.tabs.values[0].url, url);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
  }, { local: { activeRuleListId: 'general', rules: [],
    focusSession: { focusActive: true, focusEndTime: Date.now() + 600000, isHardcore: false, focusMode: 'whitelist' } } });
});

test('a rule disabled during DNR safety creation cancels the old removal and refreshes actual DNR', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    const url = 'https://stale.example/page';
    api.tabs.values = [{ id: 10, url, windowId: 1, active: false }];
    const ready = createDeferred();
    const release = createDeferred();
    const create = api.tabs.create.bind(api.tabs);
    api.tabs.create = async details => { const tab = await create(details); ready.resolve(); await release.promise; return tab; };
    api.runtime.onMessage.listeners[0]({ type: 'reload_rules' }, {}, () => {});
    await ready.promise;
    const toggle = send({ type: 'rules:toggle', payload: { ruleId: 21, listId: 'general' } });
    await until(() => api.storage.local.data.rules[0].assignments[0].disabledByUser === true, 'disabled rule commit');
    release.resolve();
    assert.equal((await toggle).success, true);
    assert.deepEqual(api.removedTabs, []);
    assert.deepEqual(api.dynamicRules, []);
    assert.equal(api.tabs.values[0].url, url);
  }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(21, 'general', { blockURL: 'stale.example' })] } });
});

async function withUsageClock(timestamp, callback) {
  const OriginalDate = globalThis.Date;
  let now = timestamp;
  globalThis.Date = class extends OriginalDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  try { await callback({ set: value => { now = value; } }); }
  finally { globalThis.Date = OriginalDate; }
}

test('a delayed visibility probe cannot restore the old usage key after an assignment split', { timeout: 5000 }, async () => {
  const startedAt = Math.floor(Date.now() / 1000) * 1000;
  await withUsageClock(startedAt, async clock => {
    const rule = makeDailyLimitRule(21, 'list-1', { blockURL: 'usage.example' });
    rule.assignments.push({ ...rule.assignments[0], listId: 'general' });
    const ready = createDeferred();
    const release = createDeferred();
    let first = true;
    const scripting = { executeScript: async () => {
      if (first) { first = false; ready.resolve(); await release.promise; }
      return [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }];
    } };
    await withWorker(async ({ api, send, alarm }) => {
      const tab = { id: 10, url: 'https://usage.example/page', active: true };
      api.tabs.values = [tab];
      const sample = api.tabs.onUpdated.listeners[0](10, { status: 'complete' }, tab);
      await ready.promise;
      const edit = send({ type: 'rules:update', payload: {
        ruleId: 21, assignmentListId: 'list-1', blockURL: 'usage.example', redirectURL: 'https://safe.example/',
        assignment: { listId: 'list-1', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
      } });
      await until(() => api.storage.local.data.rules.some(item => item.id !== 21) &&
        api.storage.local.data.pendingDailyUsageRemaps?.length === 0, 'split usage recovery');
      const newRule = api.storage.local.data.rules.find(item => item.id !== 21);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds[`${newRule.id}:list-1`], 100);
      clock.set(startedAt + 20_000);
      release.resolve();
      const [, response] = await Promise.all([sample, edit]);
      assert.equal(response.success, true);
      assert.equal(response.targetSplit, true);
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds[`${newRule.id}:list-1`], 130);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:list-1'], undefined);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, [`${newRule.id}:list-1`]);
      assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
      assert.deepEqual(api.dynamicRules, []);
    }, { scripting, local: { activeRuleListId: 'list-1', rules: [rule],
      dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:list-1': 100 },
        lastSample: { timestamp: startedAt - 10_000, assignmentKeys: ['21:list-1'] } } } });
  });
});


test('a rule edit during the startup alarm await preserves legacy daily usage until migration', { timeout: 5000 }, async () => {
  const now = Date.now();
  await withWorker(async ({ api, send, startup }) => {
    const ready = createDeferred();
    const release = createDeferred();
    const originalClear = api.alarms.clear.bind(api.alarms);
    let first = true;
    api.alarms.clear = async name => {
      if (first && name === 'telemetry_retry') {
        first = false;
        ready.resolve();
        await release.promise;
      }
      return originalClear(name);
    };
    const starting = startup();
    try {
      await ready.promise;
      const response = await send({ type: 'rules:add', payload: {
        blockURL: 'basic.example', redirectURL: '', category: 'social',
        assignment: { listId: 'general', blockingMode: 'always' }
      } });
      assert.equal(response.success, true);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21'], 840);
    } finally {
      release.resolve();
      await starting;
    }
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 840);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21'], undefined);
    assert.ok(api.dynamicRules.some(rule => rule.id === 21));
  }, { local: { activeRuleListId: 'general', rules: [makeDailyLimitRule(21, 'general')],
    dailyRuleUsage: { version: 1, date: getLocalDateKey(new Date(now)), usageSeconds: { '21': 840 }, lastSample: null } } });
});


for (const delay of ['journal_commit', 'recovery_read', 'recovery_write', 'usage_read_1', 'usage_read_2', 'usage_read_3', 'dnr_read', 'dnr_write', 'retry_read', 'retry_write']) {
  test(`two Options preserve remapped budgets while awaiting ${delay}`, { timeout: 5000 }, async () => {
    const rule = makeDailyLimitRule(21, 'general', { blockURL: 'usage.example' });
    rule.assignments.push({ ...rule.assignments[0], listId: 'list-1' });
    await withWorker(async ({ api, send }) => {
      api.dynamicRules = delay === 'dnr_write' ? [{ id: 999 }] : [];
      const ready = createDeferred();
      const release = createDeferred();
      let held = false;
      let usageReads = 0;
      let recoveryFailed = false;
      const hold = async matches => {
        if (!held && matches) { held = true; ready.resolve(); await release.promise; }
      };
      const originalGet = api.storage.local.get.bind(api.storage.local);
      api.storage.local.get = async (keys, callback) => {
        const snapshot = await originalGet(keys, callback);
        if (keys === 'dailyRuleUsage') usageReads++;
        await hold((delay === 'recovery_read' && Array.isArray(keys) && keys.includes('pendingDailyUsageRemaps') && keys.includes('dailyRuleUsage')) ||
          (delay === `usage_read_${usageReads}` && keys === 'dailyRuleUsage') ||
          (delay === 'retry_read' && recoveryFailed && Array.isArray(keys) && keys.includes('pendingDailyUsageRemaps') && keys.includes('dailyRuleUsage')));
        return snapshot;
      };
      const originalSet = api.storage.local.set.bind(api.storage.local);
      api.storage.local.set = async (values, callback) => {
        const recoveryWrite = values.dailyRuleUsage && values.pendingDailyUsageRemaps?.length === 0;
        if (delay.startsWith('retry_') && recoveryWrite && !recoveryFailed) {
          recoveryFailed = true;
          throw new Error('temporary recovery write failure');
        }
        await hold((delay === 'journal_commit' && values.pendingDailyUsageRemaps?.length > 0) ||
          (delay === 'recovery_write' && recoveryWrite) || (delay === 'retry_write' && recoveryFailed && recoveryWrite));
        return originalSet(values, callback);
      };
      for (const [method, label] of [['getDynamicRules', 'dnr_read'], ['updateDynamicRules', 'dnr_write']]) {
        const original = api.declarativeNetRequest[method].bind(api.declarativeNetRequest);
        api.declarativeNetRequest[method] = async (...args) => { await hold(delay === label); return original(...args); };
      }
      const capturedRevision = api.storage.local.data.ruleRevisions?.[21] ?? null;
      const first = send({ type: 'rules:update', payload: {
        ruleId: 21, assignmentListId: 'list-1', blockURL: 'usage.example', redirectURL: 'https://safe.example/study',
        assignment: { listId: 'list-1', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
      } });
      let second;
      try {
        await Promise.race([ready.promise, first]);
        assert.equal(held, true, `production await was reached: ${delay}`);
        second = send({ type: 'rules:update', payload: {
          ruleId: 21, expectedRevision: capturedRevision, assignmentListId: 'general', blockURL: 'usage.example', redirectURL: 'https://safe.example/work',
          assignment: { listId: 'list-2', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
        } });
        await tick();
      } finally { release.resolve(); }
      const responses = await Promise.all([first, second]);
      assert.equal(responses[0].success, true);
      assert.equal(responses[1].success, false);
      assert.equal(responses[1].error.code, 'rules_state_changed');
      // A user refreshes the remaining rule before submitting the second edit again.
      const retried = await send({ type: 'rules:update', payload: {
        ruleId: 21, assignmentListId: 'general', blockURL: 'usage.example', redirectURL: 'https://safe.example/work',
        assignment: { listId: 'list-2', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
      } });
      assert.equal(retried.success, true);
      const rules = api.storage.local.data.rules;
      assert.equal(rules.length, 2);
      const split = rules.find(item => item.id !== 21);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { [`${split.id}:list-1`]: 100, '21:list-2': 840 });
      assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.deepEqual(api.dynamicRules.map(item => item.id), [21]);
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).searchParams.get('to'), 'https://safe.example/work');
    }, { local: { activeRuleListId: 'list-2', rules: [rule],
      ruleLists: [{ id: 'general', name: 'General', disabledCategories: [] }, { id: 'list-1', name: 'Study', disabledCategories: [] }, { id: 'list-2', name: 'Work', disabledCategories: [] }],
      dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:general': 840, '21:list-1': 100 }, lastSample: null } } });
  });
}


test('a split during startup preserves an exhausted legacy budget in both assignments', { timeout: 5000 }, async () => {
  const rule = makeDailyLimitRule(21, 'general', { blockURL: 'usage.example' });
  rule.assignments.push({ ...rule.assignments[0], listId: 'list-1' });
  await withWorker(async ({ api, send, startup }) => {
    const ready = createDeferred();
    const release = createDeferred();
    const originalClear = api.alarms.clear.bind(api.alarms);
    let first = true;
    api.alarms.clear = async name => {
      if (first && name === 'telemetry_retry') { first = false; ready.resolve(); await release.promise; }
      return originalClear(name);
    };
    const starting = startup();
    let newId;
    try {
      await ready.promise;
      const response = await send({ type: 'rules:update', payload: {
        ruleId: 21, assignmentListId: 'list-1', blockURL: 'usage.example', redirectURL: 'https://safe.example/',
        assignment: { listId: 'list-1', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
      } });
      assert.equal(response.success, true);
      newId = api.storage.local.data.rules.find(item => item.id !== 21).id;
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds[`${newId}:list-1`], 840);
      assert.ok(api.dynamicRules.some(item => item.id === newId));
    } finally { release.resolve(); await starting; }
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:general': 840, [`${newId}:list-1`]: 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [newId]);
  }, { local: { activeRuleListId: 'list-1', rules: [rule],
    dailyRuleUsage: { version: 1, date: getLocalDateKey(), usageSeconds: { '21': 840 }, lastSample: null } } });
});


test('license network verification leaves Free actions available and grants paid access only after commit', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    const ready = createDeferred();
    const release = createDeferred();
    api.setFetchHandler(async () => {
      ready.resolve();
      await release.promise;
      return { ok: true, status: 200, json: async () => ({ isPro: true }) };
    });
    const activation = send({ type: 'activate_pro_license', licenseKey: 'BD-NEW-VALID-KEY' });
    const paidMessage = { type: 'rules:add', payload: {
      blockURL: 'paid.example', redirectURL: '', category: 'social',
      assignment: { listId: 'general', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
    } };
    try {
      await ready.promise;
      let basicResponse;
      const basic = send({ type: 'rules:add', payload: { blockURL: 'basic.example', category: 'social' } })
        .then(response => { basicResponse = response; return response; });
      await until(() => basicResponse, 'Free action during license verification');
      assert.equal((await basic).success, true);
      const paid = await send(paidMessage);
      assert.equal(paid.success, false);
      assert.equal(paid.error.code, 'pro_required');
      assert.equal(api.storage.sync.data.credentials.isPro, false);
    } finally { release.resolve(); }
    assert.equal((await activation).success, true);
    const paid = await send(paidMessage);
    assert.equal(paid.success, true);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-NEW-VALID-KEY');
    assert.equal(api.storage.local.data.rules.length, 2);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
  }, { credentials: { isPro: false, licenseKey: null }, local: { activeRuleListId: 'general' } });
});

test('logout preserves trusted Legacy access for the next queued paid action', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    const responses = await Promise.all([
      send({ type: 'logout_pro' }),
      send({ type: 'rules:add', payload: { blockURL: 'legacy.example', category: 'social',
        assignment: { listId: 'list-1', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } } } })
    ]);
    assert.ok(responses.every(response => response.success), JSON.stringify(responses));
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, null);
    assert.equal(api.storage.sync.data.credentials.installationDate, '2024-01-01T00:00:00.000Z');
    assert.equal(api.storage.local.data.rules[0].assignments[0].blockingMode, 'daily_limit');
    assert.deepEqual(api.dynamicRules, []);
  }, { credentials: { installationDate: '2024-01-01T00:00:00.000Z', isLegacyUser: false } });
});

test('an atomic remap storage failure preserves the old budget and releases the rules queue', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let fail = true;
    api.storage.local.set = async (values, callback) => {
      if (fail && values.pendingDailyUsageRemaps?.length > 0) { fail = false; throw new Error('temporary journal write failure'); }
      return originalSet(values, callback);
    };
    const message = { type: 'rules:update', payload: {
      ruleId: 21, assignmentListId: 'list-1', blockURL: 'usage.example',
      assignment: { listId: 'general', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } }
    } };
    const failed = await send(message);
    assert.equal(failed.success, false);
    assert.equal(api.storage.local.data.rules[0].assignments[0].listId, 'list-1');
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:list-1': 840 });
    const retry = await send(message);
    assert.equal(retry.success, true);
    assert.equal(api.storage.local.data.rules[0].assignments[0].listId, 'general');
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:general': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [21]);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
  }, { local: { activeRuleListId: 'general', rules: [makeDailyLimitRule(21, 'list-1', { blockURL: 'usage.example' })],
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:list-1': 840 }, lastSample: null } } });
});

test('deleting after a recovered remap and importing afterward leave only current usage and DNR', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    const ready = createDeferred();
    const release = createDeferred();
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let first = true;
    api.storage.local.set = async (values, callback) => {
      if (first && values.dailyRuleUsage && values.pendingDailyUsageRemaps?.length === 0) {
        first = false; ready.resolve(); await release.promise;
      }
      return originalSet(values, callback);
    };
    const capturedRevision = api.storage.local.data.ruleRevisions?.[21] ?? null;
    const moving = send({ type: 'rules:update', payload: { ruleId: 21, assignmentListId: 'list-1', blockURL: 'usage.example',
      assignment: { listId: 'general', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } } } });
    let deleting;
    try {
      await ready.promise;
      deleting = send({ type: 'rules:delete', payload: { ruleId: 21, expectedRevision: capturedRevision } });
      await tick();
    } finally { release.resolve(); }
    const responses = await Promise.all([moving, deleting]);
    assert.equal(responses[0].success, true);
    assert.equal(responses[1].success, false);
    assert.equal(responses[1].error.code, 'rules_state_changed');
    // Deletion is resubmitted only after a fresh rule snapshot.
    assert.equal((await send({ type: 'rules:delete', payload: { ruleId: 21 } })).success, true);
    assert.deepEqual(api.storage.local.data.rules, []);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.dynamicRules, []);
    const importing = await send({ type: 'rules:replaceAll', payload: { rules: [makeFocusRule(22, 'general', { blockURL: 'imported.example' })] } });
    assert.equal(importing.success, true);
    assert.equal(api.storage.local.data.rules[0].blockURL, 'imported.example');
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
    assert.match(api.dynamicRules[0].condition.urlFilter, /imported\.example/);
  }, { local: { activeRuleListId: 'general', rules: [makeDailyLimitRule(21, 'list-1', { blockURL: 'usage.example' })],
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:list-1': 840 }, lastSample: null } } });
});

function h1InitialState() {
  return {
    activeRuleListId: 'list-1',
    ruleLists: [
      { id: 'general', name: 'General', disabledCategories: [] },
      { id: 'list-1', name: 'Study', disabledCategories: [] },
      { id: 'list-2', name: 'Work', disabledCategories: [] }
    ],
    rules: [makeDailyLimitRule(21, 'list-1', { blockURL: 'first.example' }), makeDailyLimitRule(31, 'general', { blockURL: 'second.example' })],
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:list-1': 600, '31:general': 600 }, lastSample: null }
  };
}
function h1Move(ruleId, source, target) {
  return { type: 'rules:update', payload: { ruleId, assignmentListId: source,
    assignment: { listId: target, blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } } } };
}
function h1AssertFinal(api, responses) {
  assert.ok(responses.every(response => response.success), JSON.stringify(responses.map(r => ({ success: r.success, error: r.error?.code }))));
  assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:list-2': 600, '31:list-1': 600 });
  assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
  assert.deepEqual(api.storage.local.data.rules.map(rule => [rule.id, rule.assignments[0].listId]), [[21, 'list-2'], [31, 'list-1']]);
  assert.equal(api.storage.sync.data.credentials.isPro, true);
  assert.deepEqual(api.dynamicRules.map(rule => rule.id), [31]);
}

for (const delay of ['journal_read', 'journal_usage_read', 'journal_commit', 'recovery_read', 'recovery_write',
  'dnr_read', 'dnr_write', 'dnr_usage_read', 'prune_usage_read', 'prune_usage_write', 'sample_read',
  'retry_read', 'retry_write', 'failed_retry_pending_read']) {
  test(`H1 actual API awaits preserve unrelated accepted moves at ${delay}`, { timeout: 5000 }, async () => {
    await withWorker(async ({ api, send }) => {
      api.dynamicRules = [{ id: 999 }];
      const ready = createDeferred();const release = createDeferred();let held = false;
      let usageReads = 0;let recoveryReads = 0;let journalReads = 0;let recoveryFailures = 0;
      const hold = async matches => { if (!held && matches) { held = true;ready.resolve();await release.promise; } };
      const get = api.storage.local.get.bind(api.storage.local);
      api.storage.local.get = async (keys, callback) => {
        if (keys === 'dailyRuleUsage') usageReads++;
        if (Array.isArray(keys) && keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) recoveryReads++;
        if (keys === 'pendingDailyUsageRemaps') journalReads++;
        await hold((delay === 'journal_read' && keys === 'pendingDailyUsageRemaps' && journalReads === 1) ||
          (delay === 'journal_usage_read' && keys === 'dailyRuleUsage' && usageReads === 1) ||
          (delay === 'recovery_read' && recoveryReads === 2) ||
          (delay === 'dnr_usage_read' && keys === 'dailyRuleUsage' && usageReads === 2) ||
          (delay === 'prune_usage_read' && keys === 'dailyRuleUsage' && usageReads === 3) ||
          (delay === 'sample_read' && recoveryReads === 3) ||
          (delay === 'retry_read' && recoveryFailures === 1 && Array.isArray(keys) && keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) ||
          (delay === 'failed_retry_pending_read' && recoveryFailures === 2 && keys === 'pendingDailyUsageRemaps'));
        // Hold before get so callback and promise consumers await the same API response.
        return get(keys, callback);
      };
      const set = api.storage.local.set.bind(api.storage.local);
      api.storage.local.set = async (values, callback) => {
        const recoveryWrite = values.dailyRuleUsage && values.pendingDailyUsageRemaps?.length === 0;
        if ((delay.startsWith('retry_') || delay === 'failed_retry_pending_read') && recoveryWrite &&
            recoveryFailures < (delay === 'failed_retry_pending_read' ? 2 : 1)) {
          recoveryFailures++;throw new Error('temporary recovery write failure');
        }
        await hold((delay === 'journal_commit' && values.rules && values.pendingDailyUsageRemaps?.length > 0) ||
          (delay === 'recovery_write' && recoveryWrite) ||
          (delay === 'retry_write' && recoveryFailures === 1 && recoveryWrite) ||
          (delay === 'prune_usage_write' && values.dailyRuleUsage && !Object.hasOwn(values, 'pendingDailyUsageRemaps') && !values.dailyRuleUsage.usageSeconds['99:general']));
        return set(values, callback);
      };
      for (const [method, label] of [['getDynamicRules', 'dnr_read'], ['updateDynamicRules', 'dnr_write']]) {
        const original = api.declarativeNetRequest[method].bind(api.declarativeNetRequest);
        api.declarativeNetRequest[method] = async (...args) => { await hold(delay === label);return original(...args); };
      }
      const first = send(h1Move(21, 'list-1', 'list-2'));let second;
      try {
        await Promise.race([ready.promise, first]);assert.equal(held, true, `actual API await was reached: ${delay}`);
        // Rule 31 is unchanged by the first intent; both views remain valid and both commits must succeed.
        second = send(h1Move(31, 'general', 'list-1'));await tick();
      } finally { release.resolve(); }
      h1AssertFinal(api, await Promise.all([first, second]));
    }, { local: { ...h1InitialState(), dailyRuleUsage: { ...h1InitialState().dailyRuleUsage,
      usageSeconds: { '21:list-1': 600, '31:general': 600, '99:general': 40 } } }, supportsWindows: false });
  });
}

for (const seed of [1, 7, 19, 41, 97, 251]) {
  test(`H1 seeded API latency stress preserves every accepted budget with seed ${seed}`, { timeout: 15000 }, async () => {
    for (let trial = 0;trial < 12;trial++) {
      await withWorker(async ({ api, send }) => {
        let random = seed + trial * 131;let second;let failures = trial % 3;let finished = false;
        const yieldApi = async () => {
          random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
          if (finished) return;
          if (random % 5 === 0) await tick();else if (random % 3 === 0) await Promise.resolve();
        };
        for (const area of [api.storage.local, api.storage.sync]) {
          const get = area.get.bind(area);const set = area.set.bind(area);
          area.get = async (keys, callback) => { await yieldApi();return get(keys, callback); };
          area.set = async (values, callback) => {
            await yieldApi();
            if (area === api.storage.local && failures && values.dailyRuleUsage && values.pendingDailyUsageRemaps?.length === 0) {
              failures--;throw new Error('temporary recovery write failure');
            }
            const result = await set(values, callback);
            if (area === api.storage.local && !second && values.rules?.find(rule => rule.id === 21)?.assignments[0].listId === 'list-2') {
              second = send(h1Move(31, 'general', 'list-1'));
            }
            return result;
          };
        }
        for (const method of ['getDynamicRules', 'updateDynamicRules']) {
          const original = api.declarativeNetRequest[method].bind(api.declarativeNetRequest);
          api.declarativeNetRequest[method] = async (...args) => { await yieldApi();return original(...args); };
        }
        const first = await send(h1Move(21, 'list-1', 'list-2'));
        h1AssertFinal(api, [first, await second]);finished = true;
      }, { local: h1InitialState(), supportsWindows: false });
    }
  });
}

for (const delay of ['recovery_read', 'dnr_usage_read', 'prune_usage_read', 'retry_read', 'retry_write', 'failed_retry_pending_read']) {
  test(`H1 actual API awaits preserve a fresh same-rule move at ${delay}`, { timeout: 5000 }, async () => {
    await withWorker(async ({ api, send }) => {
      const ready = createDeferred();const release = createDeferred();let held = false;let usageReads = 0;let recoveryReads = 0;let failures = 0;
      const get = api.storage.local.get.bind(api.storage.local);const set = api.storage.local.set.bind(api.storage.local);
      api.storage.local.get = async (keys, callback) => {
        if (keys === 'dailyRuleUsage') usageReads++;
        if (Array.isArray(keys) && keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) recoveryReads++;
        const matches = (delay === 'recovery_read' && recoveryReads === 2) ||
          (delay === 'dnr_usage_read' && keys === 'dailyRuleUsage' && usageReads === 2) ||
          (delay === 'prune_usage_read' && keys === 'dailyRuleUsage' && usageReads === 3) ||
          (delay === 'retry_read' && failures === 1 && Array.isArray(keys) && keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) ||
          (delay === 'failed_retry_pending_read' && failures === 2 && keys === 'pendingDailyUsageRemaps');
        if (!held && matches) { held = true;ready.resolve();await release.promise; }
        return get(keys, callback);
      };
      api.storage.local.set = async (values, callback) => {
        const recovery = values.dailyRuleUsage && values.pendingDailyUsageRemaps?.length === 0;
        if ((delay.startsWith('retry_') || delay === 'failed_retry_pending_read') && recovery && failures < (delay === 'failed_retry_pending_read' ? 2 : 1)) {
          failures++;throw new Error('temporary recovery write failure');
        }
        if (!held && delay === 'retry_write' && recovery && failures === 1) { held = true;ready.resolve();await release.promise; }
        return set(values, callback);
      };
      const first = send(h1Move(21, 'list-1', 'list-2'));let second;
      try {
        await Promise.race([ready.promise, first]);assert.equal(held, true);
        assert.equal(api.storage.local.data.rules[0].assignments[0].listId, 'list-2');
        second = send(h1Move(21, 'list-2', 'general'));await tick();
      } finally { release.resolve(); }
      const responses = await Promise.all([first, second]);assert.ok(responses.every(r => r.success));
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '31:general': 600, '21:general': 600 });
      assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
      assert.deepEqual(api.dynamicRules.map(rule => rule.id).sort((a, b) => a - b), [21, 31]);
    }, { local: { ...h1InitialState(), activeRuleListId: 'general' }, supportsWindows: false });
  });
}

for (const change of ['split', 'merge']) {
  for (const failedRecoveryWrites of [0, 1, 2]) {
    test(`H1 latency stress preserves a concurrent ${change} after ${failedRecoveryWrites} recovery failures`, { timeout: 5000 }, async () => {
      const local = h1InitialState();local.activeRuleListId = change === 'split' ? 'general' : 'list-2';
      if (change === 'split') {
        local.rules[1].assignments.push({ ...local.rules[1].assignments[0], listId: 'list-2' });
        local.dailyRuleUsage.usageSeconds['31:list-2'] = 420;
      } else {
        const target = makeDailyLimitRule(41, 'list-1', { blockURL: 'second.example' });target.redirectURL = 'https://safe.example/';
        local.rules.push(target);local.dailyRuleUsage.usageSeconds['41:list-1'] = 420;
      }
      await withWorker(async ({ api, send }) => {
        let second;let failures = failedRecoveryWrites;
        const get = api.storage.local.get.bind(api.storage.local);const set = api.storage.local.set.bind(api.storage.local);
        api.storage.local.get = async (keys, callback) => { await tick();return get(keys, callback); };
        api.storage.local.set = async (values, callback) => {
          await tick();
          if (failures && values.dailyRuleUsage && values.pendingDailyUsageRemaps?.length === 0) { failures--;throw new Error('temporary recovery write failure'); }
          const result = await set(values, callback);
          if (!second && values.rules?.find(rule => rule.id === 21)?.assignments[0].listId === 'list-2') {
            second = send({ ...h1Move(31, 'general', change === 'split' ? 'general' : 'list-2'),
              payload: { ...h1Move(31, 'general', change === 'split' ? 'general' : 'list-2').payload, redirectURL: 'https://safe.example/' } });
          }
          return result;
        };
        const first = await send(h1Move(21, 'list-1', 'list-2'));const responses = [first, await second];assert.ok(responses.every(r => r.success));
        if (change === 'split') {
          const split = api.storage.local.data.rules.find(rule => ![21, 31].includes(rule.id));assert.ok(split);
          assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:list-2': 600, '31:list-2': 420, [`${split.id}:general`]: 600 });
          assert.deepEqual(api.dynamicRules.map(rule => rule.id), [split.id]);
        } else {
          assert.equal(api.storage.local.data.rules.some(rule => rule.id === 31), false);
          assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:list-2': 600, '41:list-1': 420, '41:list-2': 600 });
          assert.deepEqual(api.dynamicRules.map(rule => rule.id), [21, 41]);
        }
        assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
      }, { local, supportsWindows: false });
    });
  }
}

for (const delay of ['migration_read', 'migration_write']) {
  test(`H1 startup migration and queued moves preserve budgets at ${delay}`, { timeout: 5000 }, async () => {
    const local = h1InitialState();local.dailyRuleUsage.version = 1;local.dailyRuleUsage.usageSeconds = { 21: 600, 31: 600 };
    await withWorker(async ({ api, send, startup }) => {
      const ready = createDeferred();const release = createDeferred();let held = false;
      const get = api.storage.local.get.bind(api.storage.local);const set = api.storage.local.set.bind(api.storage.local);
      api.storage.local.get = async (keys, callback) => {
        if (!held && delay === 'migration_read' && keys === 'dailyRuleUsage') { held = true;ready.resolve();await release.promise; }
        return get(keys, callback);
      };
      api.storage.local.set = async (values, callback) => {
        if (!held && delay === 'migration_write' && values.dailyRuleUsage?.usageSeconds['21:list-1'] === 600) { held = true;ready.resolve();await release.promise; }
        return set(values, callback);
      };
      const starting = startup();let first;let second;
      try {
        await Promise.race([ready.promise, starting]);assert.equal(held, true);
        first = send(h1Move(21, 'list-1', 'list-2'));second = send(h1Move(31, 'general', 'list-1'));await tick();
      } finally { release.resolve(); }
      const responses = await Promise.all([first, second]);await starting;h1AssertFinal(api, responses);
      assert.equal(api.storage.local.data.dailyRuleUsage.version, 2);
    }, { local, supportsWindows: false });
  });
}

for (const action of ['clear', 'replace']) {
  test(`H1 pending cleanup cannot restore deleted budgets after queued ${action}`, { timeout: 5000 }, async () => {
    const local = h1InitialState();
    // Import reassigns IDs from 1; retain an existing ID deliberately for this preservation assertion.
    local.rules[0].id = 1;local.dailyRuleUsage.usageSeconds['1:list-1'] = 600;delete local.dailyRuleUsage.usageSeconds['21:list-1'];
    await withWorker(async ({ api, send }) => {
      let second;const set = api.storage.local.set.bind(api.storage.local);
      api.storage.local.set = async (values, callback) => {
        await tick();const result = await set(values, callback);
        if (!second && values.rules?.find(rule => rule.id === 1)?.assignments[0].listId === 'list-2') {
          second = send(action === 'clear' ? { type: 'rules:clear', payload: { expectedGeneration: api.storage.local.data.rulesGeneration ?? null } } : {
            type: 'rules:replaceAll', payload: { rules: [makeDailyLimitRule(1, 'list-2', { blockURL: 'first.example' })],
              ruleLists: h1InitialState().ruleLists, activeRuleListId: 'list-2' }
          });
        }
        return result;
      };
      const first = await send(h1Move(1, 'list-1', 'list-2'));const responses = [first, await second];assert.ok(responses.every(r => r.success));
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, action === 'clear' ? {} : { '1:list-2': 600 });
      assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), action === 'clear' ? [] : [1]);
    }, { local, supportsWindows: false });
  });
}

function recordedWorkerErrors(api) {
  return Object.values(api.storage.local.data.telemetryBuckets || {})
    .flatMap(bucket => bucket.errors || []);
}

const installedTelemetryFixture = {
  settings: { debugMode: true },
  local: {
    is_migrated_to_local: true,
    telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
  }
};

for (const reason of ['install', 'update', 'browser_update']) {
  test(`installed event ${reason}: initialization failure is distinct and never opens the install page`, async () => {
    await withWorker(async ({ api }) => {
      const get = api.storage.local.get.bind(api.storage.local);
      let failures = 0;
      api.storage.local.get = (keys, callback) => {
        if (keys === 'rules' && failures === 0) {
          failures++;
          throw new TypeError('https://private.example/ secret@example.com');
        }
        return get(keys, callback);
      };
      const created = api.createdTabs.length;
      await assert.doesNotReject(() => api.runtime.onInstalled.listeners[0]({ reason }));
      assert.equal(failures, 1, 'the production storage boundary must actually fail');
      assert.equal(api.createdTabs.length, created);
      const errors = recordedWorkerErrors(api).filter(error => error.source === 'worker');
      assert.deepEqual(errors.map(error => [error.code, error.operation, error.errorName, error.count]), [
        ['lifecycle_initialize_failed', reason, 'typeerror', 1]
      ]);
      const failure = api.storage.local.data.diagnosticEvents
        .find(event => event.code === 'lifecycle_initialize_failed');
      assert.equal(failure.details.phase, 'initialize');
      assert.deepEqual(failure.details.completedPhases, []);
      assert.doesNotMatch(JSON.stringify({ errors, failure }), /private\.example|secret@example/);
    }, installedTelemetryFixture);
  });
}

test('installed event: rejected page API waits for settlement and reports after initialization', async () => {
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const entered = createDeferred();
    const completion = createDeferred();
    await until(() => api.dynamicRules.some(rule => rule.id === 21), 'seeded Daily Limit DNR did not apply');
    const beforeDnr = structuredClone(api.dynamicRules);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:list-1'], 840);
    api.tabs.create = () => { entered.resolve(); return completion.promise; };
    let settled = false;
    const event = api.runtime.onInstalled.listeners[0]({ reason: 'install' })
      .then(() => { settled = true; });
    await entered.promise;
    assert.equal(settled, false);
    assert.equal(api.storage.local.data.is_migrated_to_local, true);
    assert.equal(recordedWorkerErrors(api).filter(error => error.source === 'worker').length, 0);
    completion.reject(new TypeError('failed opening https://private.example/'));
    await assert.doesNotReject(() => event);
    assert.equal(settled, true);
    assert.deepEqual(api.dynamicRules, beforeDnr);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:list-1'], 840);
    const errors = recordedWorkerErrors(api).filter(error => error.source === 'worker');
    assert.deepEqual(errors.map(error => [error.code, error.operation, error.errorName, error.count]), [
      ['lifecycle_open_install_page_failed', 'install', 'typeerror', 1]
    ]);
    const failure = api.storage.local.data.diagnosticEvents
      .find(item => item.code === 'lifecycle_open_install_page_failed');
    assert.deepEqual(failure.details.completedPhases, ['initialize', 'permissions', 'install_url']);
    assert.doesNotMatch(JSON.stringify({ errors, failure }), /private\.example/);
  }, {
    ...installedTelemetryFixture,
    local: {
      ...installedTelemetryFixture.local,
      rules: [makeDailyLimitRule(21, 'list-1')],
      dailyRuleUsage: {
        version: 2, date: getLocalDateKey(), usageSeconds: { '21:list-1': 840 }, lastSample: null
      }
    }
  });
});

test('installed event: native permission check failure retains its existing distinct report', async () => {
  await withWorker(async ({ api }) => {
    let checks = 0;
    api.permissions.contains = async () => { checks++; throw new TypeError('permission API failed'); };
    const before = api.createdTabs.length;
    await api.runtime.onInstalled.listeners[0]({ reason: 'install' });
    assert.ok(checks > 0, 'the real permission monitor must call the controlled API');
    const errors = recordedWorkerErrors(api);
    assert.deepEqual(errors.filter(error => error.source === 'permissions')
      .map(error => [error.code, error.operation, error.errorName, error.count]), [
        ['check_failed', 'install', 'typeerror', 1]
      ]);
    assert.equal(errors.filter(error => error.source === 'worker').length, 0);
    assert.equal(api.createdTabs.length, before + 1, 'permission fallback still opens the install page');
  }, installedTelemetryFixture);
});

for (const reason of ['install', 'update']) {
  test(`installed event ${reason}: successful initialization keeps the original page policy`, async () => {
    await withWorker(async ({ api }) => {
      const before = api.createdTabs.length;
      await api.runtime.onInstalled.listeners[0]({ reason });
      assert.equal(api.createdTabs.length, before + (reason === 'install' ? 1 : 0));
      if (reason === 'install') {
        assert.equal(api.createdTabs.at(-1).url, api.runtime.getURL('options/options.html'));
        assert.equal(api.createdTabs.at(-1).active, true);
      }
      assert.equal(recordedWorkerErrors(api).filter(error => error.source === 'worker').length, 0);
    }, installedTelemetryFixture);
  });
}
const installedDailyUsageCases = [
  {
    name: 'a durable remap with an exhausted budget',
    usage: { version: 2, date: getLocalDateKey(), usageSeconds: { '21:list-1': 840 }, lastSample: null },
    pending: [{ oldRuleId: 21, oldListId: 'list-1', newRuleId: 21, newListId: 'general' }],
    expectedUsage: { '21:general': 840 }, expectedDnr: [21]
  },
  {
    name: 'mixed v1 counters with no visible rule migration',
    usage: { version: 1, date: getLocalDateKey(), usageSeconds: { '21': 840, '21:general': 10 }, lastSample: null },
    pending: [], expectedUsage: { '21:general': 840 }, expectedDnr: [21]
  },
  {
    name: 'an expired budget and journal with a persisted blocking rule',
    usage: { version: 2, date: getLocalDateKey(new Date(Date.now() - 86400000)),
      usageSeconds: { '21:list-1': 840 }, lastSample: null },
    pending: [{ oldRuleId: 21, oldListId: 'list-1', newRuleId: 21, newListId: 'general' }],
    expectedUsage: {}, expectedDnr: [], staleDnr: true
  }
];

for (const reason of ['install', 'update']) {
  for (const scenario of installedDailyUsageCases) {
    test('installed event ' + reason + ': canonical rules reconcile DNR after ' + scenario.name, async () => {
      await withWorker(async ({ api }) => {
        if (scenario.staleDnr) {
          const { createDnrRuleFactory } = await import('../rules/dnrRuleFactory.js');
          const factory = createDnrRuleFactory(path => api.runtime.getURL(path));
          api.dynamicRules = [await factory(21, 'installed-daily.example', '', 'daily_limit')];
        }
        const created = api.createdTabs.length;
        const createTab = api.tabs.create.bind(api.tabs);
        api.tabs.create = async details => {
          assert.deepEqual(api.dynamicRules.map(rule => rule.id), scenario.expectedDnr,
            'the install page must observe reconciled blocking rules');
          return createTab(details);
        };
        await api.runtime.onInstalled.listeners[0]({ reason });
        assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, scenario.expectedUsage);
        assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
        assert.deepEqual(api.dynamicRules.map(rule => rule.id), scenario.expectedDnr,
          'lifecycle completion must reconcile actual DNR after internal usage recovery');
        assert.equal(api.createdTabs.length, created + (reason === 'install' ? 1 : 0));
        assert.deepEqual(api.notificationsCreated, [], 'internal recovery is not a user-visible schema migration');
      }, { local: { is_migrated_to_local: true, activeRuleListId: 'general', lastCheck: Date.now(),
        rules: [makeDailyLimitRule(21, 'general', { blockURL: 'installed-daily.example' })],
        pendingDailyUsageRemaps: structuredClone(scenario.pending), dailyRuleUsage: structuredClone(scenario.usage) } });
    });
  }
}


test('native page visibility messages use a restricted content path instead of privileged view messages', async () => {
  await withWorker(async ({ api }) => {
    const listener = api.runtime.onMessage.listeners[0];
    const message = { type: 'daily-limit:visibility', visibilityState: 'visible', observedAt: Date.now() };
    const sender = { id: api.runtime.id, frameId: 0, tab: { id: 11 }, url: 'https://tracked.example/' };
    for (const invalid of [{ ...sender, id: 'another-extension' }, { ...sender, frameId: 1 },
      { ...sender, url: api.runtime.getURL('options/options.html') }, {}]) {
      let response;
      assert.equal(listener(message, invalid, value => { response = value; }), false);
      assert.equal(response.success, false);
      assert.equal(response.code, 'daily_limit_visibility_forbidden');
    }
    const before = structuredClone(api.storage.local.data.dailyRuleUsage);
    const response = await new Promise(resolve => {
      assert.equal(listener(message, sender, resolve), true);
    });
    assert.equal(response.success, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, before, 'an untracked page cannot begin a usage segment');
  });
});


const modeRetentionConfig = (mode, extra = {}) => ({
  listId: 'general', disabledByUser: false, blockingMode: mode,
  schedule: mode === 'schedule'
    ? { version: 2, periods: [{ days: [0, 1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '17:00' }] }
    : null,
  dailyLimit: mode === 'daily_limit' ? { minutes: 10 } : null,
  ...extra
});

function retainedUsageState(seconds = 120) {
  return { version: 2, date: getLocalDateKey(), usageSeconds: { '21:general': seconds }, lastSample: null };
}

function updateRetainedMode(mode, extra = {}) {
  return { type: 'rules:update', payload: { ruleId: 21, assignmentListId: 'general',
    assignment: modeRetentionConfig(mode, extra) } };
}

test('mode round trips retain spent time and enforce the newly selected daily allowance', async () => {
  const rule = makeDailyLimitRule(21, 'general');
  rule.assignments.push({ ...rule.assignments[0], listId: 'list-1' });
  await withWorker(async ({ api, send }) => {
    for (const [mode, extra] of [
      ['always', {}], ['always', { disabledByUser: true }], ['schedule', {}],
      ['daily_limit', { dailyLimit: { minutes: 1 } }],
      ['always', { disabledByUser: true }], ['daily_limit', {}]
    ]) {
      const response = await send(updateRetainedMode(mode, extra));
      assert.equal(response.success, true);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 120,
        `changing to ${mode} must retain the same day's spent time`);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:list-1'], 33);
      if (mode === 'daily_limit') {
        assert.equal(api.dynamicRules.some(item => item.id === 21), extra.dailyLimit?.minutes === 1,
          'a lower allowance is exhausted; increasing it preserves spent time and grants only the difference');
      }
    }
  }, { local: { activeRuleListId: 'general', rules: [rule],
    dailyRuleUsage: { ...retainedUsageState(), usageSeconds: { '21:general': 120, '21:list-1': 33 } } },
    supportsWindows: false });
});

for (const mode of ['always', 'schedule']) {
  for (const phase of ['startup', 'update']) {
    test(`spent time survives ${phase} while the rule uses ${mode}`, async () => {
      const rule = makeFocusRule(21, 'general');
      rule.assignments = [modeRetentionConfig(mode, { disabledByUser: mode === 'always' })];
      await withWorker(async ({ api, send, startup }) => {
        if (phase === 'startup') await startup();
        else await api.runtime.onInstalled.listeners[0]({ reason: 'update', previousVersion: '5.5.5' });
        assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 120);
        assert.equal((await send(updateRetainedMode('daily_limit', { dailyLimit: { minutes: 1 } }))).success, true);
        assert.ok(api.dynamicRules.some(item => item.id === 21), 'the old spent budget still exhausts the limit');
      }, { local: { activeRuleListId: 'general', rules: [rule], dailyRuleUsage: retainedUsageState(),
        lastCheck: Date.now() }, supportsWindows: false });
    });
  }
}

test('mode changes retain elapsed daily time without charging intervals spent in other modes', async () => {
  const start = new Date(2026, 10, 3, 12, 0).getTime();
  await withUsageClock(start, async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      api.tabs.values = [{ id: 11, windowId: 1, active: true, url: 'https://usage.example/' }];
      await alarm({ name: 'update_scheduled_rules' });
      clock.set(start + 30_000);
      assert.equal((await send(updateRetainedMode('always', { disabledByUser: true }))).success, true);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 150);
      clock.set(start + 60_000);
      await alarm({ name: 'update_scheduled_rules' });
      clock.set(start + 90_000);
      assert.equal((await send(updateRetainedMode('schedule'))).success, true);
      clock.set(start + 120_000);
      assert.equal((await send(updateRetainedMode('daily_limit'))).success, true);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 150);
      clock.set(start + 150_000);
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 180);
    }, { local: { activeRuleListId: 'general', rules: [makeDailyLimitRule(21, 'general', { blockURL: 'usage.example' })],
      dailyRuleUsage: retainedUsageState() }, supportsWindows: false,
      scripting: { executeScript: async () => [{ frameId: 0, result: { visibilityState: 'visible', hidden: false, hasFocus: true } }] } });
  });
});

for (const action of ['delete_rule', 'next_day']) {
  test(`dormant spent time is still cleared after ${action}`, async () => {
    const start = new Date(2026, 10, 3, 12, 0).getTime();
    await withUsageClock(start, async clock => {
      const rule = makeFocusRule(21, 'general');rule.assignments[0].disabledByUser = true;
      await withWorker(async ({ api, send, alarm }) => {
        if (action === 'delete_rule') {
          assert.equal((await send({ type: 'rules:delete', payload: { ruleId: 21 } })).success, true);
        } else {
          const nextDay = new Date(start);nextDay.setDate(nextDay.getDate() + 1);
          clock.set(nextDay.getTime());await alarm({ name: 'update_scheduled_rules' });
          assert.equal((await send(updateRetainedMode('daily_limit'))).success, true);
        }
        assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
      }, { local: { activeRuleListId: 'general', rules: [rule], dailyRuleUsage: retainedUsageState() },
        supportsWindows: false });
    });
  });
}


for (const mode of ['always', 'schedule']) {
  test(`a failed ${mode} assignment move keeps dormant spent time recoverable`, async () => {
    const rule = makeFocusRule(21, 'general');
    rule.assignments = [modeRetentionConfig(mode, { disabledByUser: mode === 'always' })];
    await withWorker(async ({ api, send, startup }) => {
      const originalSet = api.storage.local.set.bind(api.storage.local);
      let recoveryFailures = 0;
      api.storage.local.set = async (values, callback) => {
        if (values.dailyRuleUsage?.usageSeconds?.['21:list-1'] === 120) {
          recoveryFailures++;
          throw new Error('usage transfer temporarily unavailable');
        }
        return originalSet(values, callback);
      };
      const moved = await send(updateRetainedMode(mode, { listId: 'list-1', disabledByUser: mode === 'always' }));
      assert.equal(moved.success, true);
      assert.equal(moved.dailyUsageSyncPending, true);
      assert.ok(recoveryFailures > 0);
      assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, [
        { oldRuleId: 21, oldListId: 'general', newRuleId: 21, newListId: 'list-1' }
      ], 'the committed move must preserve a durable recovery journal in every mode');
      api.storage.local.set = originalSet;
      await startup();
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:list-1'], 120);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], undefined);
      assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    }, { local: { activeRuleListId: 'general', rules: [rule], dailyRuleUsage: retainedUsageState(),
      lastCheck: Date.now() }, supportsWindows: false });
  });

  test(`deleting a list moves dormant ${mode} spent time with its surviving rule`, async () => {
    const rule = makeFocusRule(21, 'list-1');
    rule.assignments = [modeRetentionConfig(mode, { listId: 'list-1', disabledByUser: mode === 'always' })];
    await withWorker(async ({ api, send }) => {
      const deleted = await send({ type: 'rules:deleteList', payload: { listId: 'list-1' } });
      assert.equal(deleted.success, true);
      assert.equal(api.storage.local.data.rules[0].assignments[0].listId, 'general');
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 120);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:list-1'], undefined);
    }, { local: { activeRuleListId: 'list-1', rules: [rule],
      dailyRuleUsage: { ...retainedUsageState(), usageSeconds: { '21:list-1': 120 } } },
      supportsWindows: false });
  });
}


for (const action of ['move', 'delete_list']) {
  test(`an unused Always rule ${action} commits once without storing a usage journal`, async () => {
    const rule = makeFocusRule(21, 'list-1');rule.assignments[0].disabledByUser = true;
    await withWorker(async ({ api, send }) => {
      const set = api.storage.local.set.bind(api.storage.local);
      let ruleCommits = 0, journalWrites = 0;
      api.storage.local.set = async (values, callback) => {
        if (values.rules) ruleCommits++;
        if (values.pendingDailyUsageRemaps?.length) journalWrites++;
        return set(values, callback);
      };
      const response = await send(action === 'move'
        ? { type: 'rules:update', payload: { ruleId: 21, assignmentListId: 'list-1',
            assignment: modeRetentionConfig('always', { disabledByUser: true }) } }
        : { type: 'rules:deleteList', payload: { listId: 'list-1' } });
      assert.equal(response.success, true);
      assert.equal(ruleCommits, 1);
      assert.equal(journalWrites, 0, 'no journal is persisted when no spent time needs to move');
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
    }, { local: { activeRuleListId: 'general', rules: [rule] }, supportsWindows: false });
  });
}


test('a failed mode-boundary sample cannot later charge time spent outside Daily Limit', async () => {
  const start = new Date(2026, 10, 3, 12, 0).getTime();
  await withUsageClock(start, async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      api.tabs.values = [{ id: 11, windowId: 1, active: true, url: 'https://usage.example/' }];
      await alarm({ name: 'update_scheduled_rules' });
      const get = api.storage.local.get.bind(api.storage.local);
      let boundaryFailures = 0;
      api.storage.local.get = async (keys, callback) => {
        if (boundaryFailures === 0 && Array.isArray(keys) &&
            keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) {
          boundaryFailures++;
          throw new Error('mode-boundary sample unavailable');
        }
        return get(keys, callback);
      };
      clock.set(start + 30_000);
      assert.equal((await send(updateRetainedMode('always', { disabledByUser: true }))).success, true);
      assert.equal(boundaryFailures, 1);
      clock.set(start + 90_000);
      assert.equal((await send(updateRetainedMode('daily_limit'))).success, true);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 120,
        'the uncertain segment must not become ninety seconds of daily usage');
      clock.set(start + 120_000);
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 150);
    }, { local: { activeRuleListId: 'general', rules: [makeDailyLimitRule(21, 'general', { blockURL: 'usage.example' })],
      dailyRuleUsage: retainedUsageState() }, supportsWindows: false,
      scripting: { executeScript: async () => [{ frameId: 0, result: { visibilityState: 'visible', hidden: false, hasFocus: true } }] } });
  });
});


test('Options health replies only to the owned Options document without reading or changing saved state', async () => {
  await withWorker(async ({ api }) => {
    const listener = api.runtime.onMessage.listeners[0];
    const before = structuredClone(api.storage.local.data);
    for (const [sender, allowed] of [
      [{ id: api.runtime.id, url: api.runtime.getURL('options/options.html'), frameId: 0 }, true],
      [{ id: api.runtime.id, url: api.runtime.getURL('options/options.html'), frameId: 1 }, true],
      [{ id: api.runtime.id, url: api.runtime.getURL('options/options.html') + '?section=rules#rules-table' }, true],
      [{ id: api.runtime.id, url: 'chrome-extension://other/options/options.html' }, false],
      [{ id: api.runtime.id, url: api.runtime.getURL('index.html') }, false],
      [{ id: 'another-extension', url: api.runtime.getURL('options/options.html') }, false],
      [{ id: api.runtime.id, url: 'https://example.com/' }, false],
      [{}, false]
    ]) {
      let response;
      assert.equal(listener({ type: 'rules:health' }, sender, value => { response = value; }), false);
      assert.deepEqual(response, allowed ? { success: true, protocol: 1 }
        : { success: false, code: 'rules_health_forbidden' });
    }
    assert.deepEqual(api.storage.local.data, before);
    assert.deepEqual(api.dynamicRules, []);
  });
});


test('Daily Limit worker restarts visibility accounting after navigation completes', { timeout: 5000 }, async () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  let loading = false;
  await withUsageClock(start, async clock => {
    await withWorker(async ({ api }) => {
      const tab = { id: 10, windowId: 1, active: true, url: 'https://time-a.example/next' };
      api.tabs.values = [tab];
      api.storage.local.data.dailyRuleUsage = { version: 2, date: getLocalDateKey(new Date(start)),
        usageSeconds: { '21:general': 40 },
        lastSample: { timestamp: start, assignmentKeys: ['21:general'] } };
      loading = true; clock.set(start + 1500);
      await api.tabs.onUpdated.listeners[0](10, { url: tab.url }, tab);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, []);
      loading = false; clock.set(start + 2500);
      await api.tabs.onUpdated.listeners[0](10, { status: 'complete' }, tab);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample,
        { timestamp: start + 2500, assignmentKeys: ['21:general'] });
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 41);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageRemaindersMs['21:general'], 500);
      clock.set(start + 3000);
      await api.tabs.onUpdated.listeners[0](10, { status: 'complete' }, tab);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 42);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageRemaindersMs, undefined);
    }, { local: { activeRuleListId: 'general', rules: [makeDailyLimitRule(21, 'general', { blockURL: 'time-a.example' })] },
      scripting: { executeScript: async () => {
        if (loading) throw new Error('Document is still loading');
        return [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }];
      } } });
  });
});

test('combined URL and complete event captures one active accounting boundary before delayed visibility', { timeout: 5000 }, async () => {
  const start = new Date(2026, 10, 28, 12).getTime();
  const captured = createDeferred(), release = createDeferred();
  let armed = false, probes = 0;
  await withUsageClock(start, async clock => {
    await withWorker(async ({ api }) => {
      const a = { id: 10, windowId: 1, active: true, url: 'https://time-a.example/page' };
      const b = { ...a, url: 'https://time-b.example/page' };
      api.tabs.values = [b];
      api.storage.local.data.dailyRuleUsage = { version: 2, date: getLocalDateKey(new Date(start)),
        usageSeconds: { '21:general': 40, '22:general': 35 },
        lastSample: { timestamp: start, assignmentKeys: ['21:general'] } };
      clock.set(start + 1357); armed = true;
      const pending = api.tabs.onUpdated.listeners[0](10, { url: b.url, status: 'complete' }, b);
      try {
        await Promise.race([captured.promise, pending.then(() => { throw Error('expected held visibility probe'); })]);
        clock.set(start + 2901); release.resolve(); await pending;
        const state = api.storage.local.data.dailyRuleUsage;
        assert.equal(probes, 1, 'one native event requests one visibility/accounting sample');
        assert.deepEqual(state.usageSeconds, { '21:general': 41, '22:general': 35 });
        assert.deepEqual(state.usageRemaindersMs, { '21:general': 357 });
        assert.deepEqual(state.lastSample, { timestamp: start + 1357, assignmentKeys: ['22:general'] });
      } finally { release.resolve(); await pending; }
    }, { local: { activeRuleListId: 'general', rules: [
      makeDailyLimitRule(21, 'general', { blockURL: 'time-a.example' }),
      makeDailyLimitRule(22, 'general', { blockURL: 'time-b.example' })
    ] }, scripting: { executeScript: async () => {
      if (armed) { probes++; captured.resolve(); await release.promise; }
      return [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }];
    } } });
  });
});

test('combined URL and complete event from an inactive tab cannot change the foreground budget', { timeout: 5000 }, async () => {
  const start = new Date(2026, 10, 28, 12).getTime();
  let probes = 0;
  await withUsageClock(start, async clock => {
    await withWorker(async ({ api }) => {
      const active = { id: 10, windowId: 1, active: true, url: 'https://time-a.example/page' };
      const inactive = { id: 11, windowId: 1, active: false, url: 'https://time-b.example/page' };
      api.tabs.values = [active, inactive];
      const original = { version: 2, date: getLocalDateKey(new Date(start)),
        usageSeconds: { '21:general': 40, '22:general': 35 },
        usageRemaindersMs: { '21:general': 357 },
        lastSample: { timestamp: start, assignmentKeys: ['21:general'] } };
      api.storage.local.data.dailyRuleUsage = structuredClone(original); probes = 0;
      clock.set(start + 1357);
      await api.tabs.onUpdated.listeners[0](11, { url: inactive.url, status: 'complete' }, inactive);
      assert.equal(probes, 0, 'an inactive navigation does not inspect or replace the foreground segment');
      assert.deepEqual(api.storage.local.data.dailyRuleUsage, original);
    }, { local: { activeRuleListId: 'general', rules: [
      makeDailyLimitRule(21, 'general', { blockURL: 'time-a.example' }),
      makeDailyLimitRule(22, 'general', { blockURL: 'time-b.example' })
    ] }, scripting: { executeScript: async () => {
      probes++; return [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }];
    } } });
  });
});

test('URL accounting stays ahead of a load-complete event while Whitelist inspection waits', { timeout: 5000 }, async () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  await withUsageClock(start, async clock => {
    await withWorker(async ({ api }) => {
      const a = { id: 10, windowId: 1, active: true, url: 'https://time-a.example/page' };
      const b = { ...a, url: 'https://time-b.example/page' };
      api.tabs.values = [a];
      api.storage.local.data.dailyRuleUsage = { version: 2, date: getLocalDateKey(new Date(start)),
        usageSeconds: { '21:general': 40, '22:general': 35 },
        lastSample: { timestamp: start, assignmentKeys: ['21:general'] } };
      const captured = createDeferred(), release = createDeferred();
      const original = api.storage.local.get;
      let hold = true;
      api.storage.local.get = async function(...args) {
        const whitelistRead = hold && new Error().stack.includes('enforceFocusWhitelist');
        if (whitelistRead) hold = false;
        const snapshot = await original.apply(this, args);
        if (whitelistRead) { captured.resolve(); await release.promise; }
        return snapshot;
      };
      try {
        clock.set(start + 208); api.tabs.values = [b];
        const changed = api.tabs.onUpdated.listeners[0](10, { url: b.url }, b);
        await Promise.race([captured.promise, changed.then(() => { throw Error('expected held Whitelist inspection'); })]);
        clock.set(start + 209);
        await api.tabs.onUpdated.listeners[0](10, { status: 'complete' }, b);
        release.resolve(); await changed;
        const state = api.storage.local.data.dailyRuleUsage;
        assert.deepEqual(state.usageSeconds, { '21:general': 40, '22:general': 35 });
        assert.deepEqual(state.usageRemaindersMs, { '21:general': 208, '22:general': 1 });
        assert.deepEqual(state.lastSample, { timestamp: start + 209, assignmentKeys: ['22:general'] });
      } finally { release.resolve(); api.storage.local.get = original; }
    }, { local: { activeRuleListId: 'general', rules: [
      makeDailyLimitRule(21, 'general', { blockURL: 'time-a.example' }),
      makeDailyLimitRule(22, 'general', { blockURL: 'time-b.example' })
    ] }, scripting: { executeScript: async () => [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }] } });
  });
});

test('navigation accounting keeps captured boundaries while an older SPA decision waits', { timeout: 5000 }, async () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  await withUsageClock(start, async clock => {
    await withWorker(async ({ api }) => {
      const a = { id: 10, windowId: 1, active: true, url: 'https://time-a.example/page' };
      const b = { ...a, url: 'https://time-b.example/page' };
      api.tabs.values = [a];
      api.storage.local.data.dailyRuleUsage = { version: 2, date: getLocalDateKey(new Date(start)),
        usageSeconds: { '21:general': 40, '22:general': 35 },
        lastSample: { timestamp: start, assignmentKeys: ['21:general'] } };
      const captured = createDeferred(), release = createDeferred();
      const original = api.storage.local.get;
      let hold = true;
      api.storage.local.get = async function(...args) {
        const snapshot = await original.apply(this, args);
        if (hold && new Error().stack.includes('buildExpectedDnrState')) {
          hold = false; captured.resolve(); await release.promise;
        }
        return snapshot;
      };
      try {
        clock.set(start + 5000); api.tabs.values = [b];
        const older = api.tabs.onUpdated.listeners[0](10, { url: b.url }, b);
        await Promise.race([captured.promise, older.then(() => { throw Error('expected a held production DNR state read'); })]);
        clock.set(start + 10000); api.tabs.values = [a];
        await api.tabs.onUpdated.listeners[0](10, { url: a.url }, a);
        clock.set(start + 15000); release.resolve(); await older;
        clock.set(start + 20000);
        await api.tabs.onUpdated.listeners[0](10, { status: 'complete' }, a);
        assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:general': 55, '22:general': 40 });
        assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, ['21:general']);
      } finally { release.resolve(); api.storage.local.get = original; }
    }, { local: { activeRuleListId: 'general', rules: [
      makeDailyLimitRule(21, 'general', { blockURL: 'time-a.example' }),
      makeDailyLimitRule(22, 'general', { blockURL: 'time-b.example' })
    ] }, scripting: { executeScript: async () => [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }] } });
  });
});

function permissionDiagnosticsErrors(api) {
  return Object.values(api.storage.local.data.telemetryBuckets || {})
    .flatMap(bucket => bucket.errors || []).map(error => error.fingerprint).sort();
}

test('permission diagnostics: manual reports preserve granted, missing and unknown native access', async () => {
  await withWorker(async ({ api, send, startup }) => {
    await startup();
    const lastCheck = structuredClone(api.storage.local.data.diagnosticState.lastPermissionCheck);
    let queries = 0;
    for (const native of [true, false, null]) {
      api.permissions.contains = async () => {
        queries++;
        if (native === null) throw new TypeError('fixture native report query unavailable');
        return native;
      };
      const reply = await send({ type: 'diagnostics:getReport' });
      assert.equal(reply.success, true);
      assert.equal(reply.report.permissions.hostAccess, native);
      assert.deepEqual(reply.report.permissions.lastCheck, lastCheck, 'report leaves historical check intact');
    }
    assert.equal(queries, 3, 'each report performs a fresh native query');
    assert.deepEqual(api.storage.local.data.diagnosticState.lastPermissionCheck, lastCheck);
  }, { supportsWindows: true, local: { is_migrated_to_local: true } });
});

test('permission diagnostics: an unavailable diagnostic store cannot suppress the native query or its own telemetry', async () => {
  await withWorker(async ({ api, alarm, startup }) => {
    await startup();
    const rules = structuredClone(api.storage.local.data.rules);
    const credentials = structuredClone(api.storage.sync.data.credentials);
    const get = api.storage.local.get.bind(api.storage.local);
    let queries = 0;
    api.permissions.contains = async () => { queries++; return true; };
    api.storage.local.get = (keys, callback) => {
      if ((Array.isArray(keys) ? keys : [keys]).includes('diagnosticState')) throw new Error('fixture diagnostics unavailable');
      return get(keys, callback);
    };
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(queries, 1);
    assert.deepEqual(permissionDiagnosticsErrors(api), [
      'permissions:diagnostic_state_read_failed:scheduled_alarm:error',
      'permissions:diagnostic_state_write_failed:scheduled_alarm:error'
    ]);
    assert.deepEqual(api.storage.local.data.rules, rules);
    assert.deepEqual(api.storage.sync.data.credentials, credentials);
  }, { supportsWindows: true, local: { is_migrated_to_local: true, telemetryConsent: focusStopConsent } });
});

test('permission diagnostics: real denial still opens onboarding once during a diagnostic outage', async () => {
  await withWorker(async ({ api, alarm, startup }) => {
    await startup();
    const get = api.storage.local.get.bind(api.storage.local);
    let queries = 0, opened = 0;
    api.permissions.contains = async () => { queries++; return false; };
    api.tabs.query = async () => [];
    api.tabs.create = async details => { opened++; assert.match(details.url, /onboarding\/onboarding.html$/); return { id: 51, ...details }; };
    api.storage.local.get = (keys, callback) => {
      if ((Array.isArray(keys) ? keys : [keys]).some(key => key === 'diagnosticState' || key === 'diagnosticEvents')) throw new Error('fixture diagnostics unavailable');
      return get(keys, callback);
    };
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(queries, 1); assert.equal(opened, 1);
    assert.deepEqual(permissionDiagnosticsErrors(api), [
      'permissions:diagnostic_event_write_failed:scheduled_alarm:error',
      'permissions:diagnostic_state_read_failed:scheduled_alarm:error',
      'permissions:diagnostic_state_write_failed:scheduled_alarm:error',
      'permissions:host_access_missing:scheduled_alarm:permissionerror'
    ]);
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(queries, 2); assert.equal(opened, 1, 'closed onboarding is not replayed on every minute alarm');
  }, { supportsWindows: true, settings: { debugMode: true }, local: { is_migrated_to_local: true, telemetryConsent: focusStopConsent } });
});

test('permission diagnostics: a native API rejection retains its identity through diagnostic failures', async () => {
  await withWorker(async ({ api, alarm, startup }) => {
    await startup();
    const get = api.storage.local.get.bind(api.storage.local);
    api.permissions.contains = async () => { throw new TypeError('fixture primary API failure'); };
    api.storage.local.get = (keys, callback) => {
      if ((Array.isArray(keys) ? keys : [keys]).some(key => key === 'diagnosticState' || key === 'diagnosticEvents')) throw new Error('fixture secondary diagnostic failure');
      return get(keys, callback);
    };
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(permissionDiagnosticsErrors(api), [
      'permissions:check_failed:scheduled_alarm:typeerror',
      'permissions:diagnostic_event_write_failed:scheduled_alarm:error',
      'permissions:diagnostic_state_read_failed:scheduled_alarm:error',
      'permissions:diagnostic_state_write_failed:scheduled_alarm:error'
    ]);
  }, { supportsWindows: true, settings: { debugMode: true }, local: { is_migrated_to_local: true, telemetryConsent: focusStopConsent } });
});

test('permission diagnostics: telemetry storage failure does not become a rejected alarm handler', async () => {
  await withWorker(async ({ api, alarm, startup }) => {
    await startup();
    const get = api.storage.local.get.bind(api.storage.local), log = console.error;
    const errors = []; let telemetryFailures = 0, queries = 0;
    api.permissions.contains = async () => { queries++; return true; };
    api.storage.local.get = (keys, callback) => {
      const names = Array.isArray(keys) ? keys : [keys];
      if (names.includes('diagnosticState')) throw new Error('fixture diagnostic failure');
      if (names.includes('telemetryBuckets')) { telemetryFailures++; throw new Error('fixture telemetry failure'); }
      return get(keys, callback);
    };
    console.error = (...args) => errors.push(args);
    try { await alarm({ name: 'update_scheduled_rules' }); }
    finally { console.error = log; }
    assert.equal(queries, 1); assert.ok(telemetryFailures > 0);
    assert.equal(errors.some(args => args.some(value => String(value).includes('Async handler failed'))), false);
    assert.equal(errors.some(args => args.some(value => String(value).includes('Permission check telemetry could not be persisted'))), true);
  }, { supportsWindows: true, local: { is_migrated_to_local: true, telemetryConsent: focusStopConsent } });
});

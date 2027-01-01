import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createExtensionApi, withExtensionEnvironment } from './helpers/extensionTestHarness.js';
import { getLocalDateKey } from '../rules/dailyLimitManager.js';
import { LICENSE_SYNC_TIMEOUT_MS, MAX_RULES_LIMIT, VERIFY_API_URL } from '../utils/constants.js';
import { getProtectedRequestDomains } from '../utils/protectedDomains.js';
import { createDnrRuleFactory } from '../rules/dnrRuleFactory.js';
import { createBackupDocument, parseBackupText } from '../backup/backupFormat.js';
import { withRulePackTelemetryFlow } from './helpers/rulePackTelemetryFlow.js';

for (const type of ['rules:add', 'rules:update', 'rules:replaceAll']) {
  test(`DNR filter validation rejects ${type} before changing saved rules or browser blockers`, async () => {
    const original = makeFocusRule(1, 'general', { blockURL: 'keep.example' });
    await withWorker(async ({ api, send, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const before = structuredClone({ rules: api.storage.local.data.rules,
        usage: api.storage.local.data.dailyRuleUsage, generation: api.storage.local.data.rulesGeneration,
        dynamic: api.dynamicRules, settings: api.storage.sync.data.settings });
      const invalid = { ...original, blockURL: '*.private.example' };
      const payload = type === 'rules:replaceAll'
        ? { rules: [makeFocusRule(2, 'general', { blockURL: 'valid.example' }), invalid], settings: { mode: 'strict' } }
        : { ruleId: original.id, blockURL: invalid.blockURL, redirectURL: '', category: 'social' };
      const result = await send({ type, payload });
      assert.equal(result.success, false);
      assert.deepEqual(result.error.validationErrors, ['blockurl_invalid']);
      assert.deepEqual({ rules: api.storage.local.data.rules,
        usage: api.storage.local.data.dailyRuleUsage, generation: api.storage.local.data.rulesGeneration,
        dynamic: api.dynamicRules, settings: api.storage.sync.data.settings }, before);
    }, { local: { rules: [original], activeRuleListId: 'general' }, supportsWindows: false });
  });
}

test('worker applies valid additions and removals beside an invalid legacy filter without losing its daily budget', async () => {
  const invalid = { ...makeDailyLimitRule(1, 'general', { minutes: 1 }), blockURL: '' };
  const original = makeFocusRule(2, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const usage = structuredClone(api.storage.local.data.dailyRuleUsage);
    assert.deepEqual(api.storage.local.data.rules, [invalid, original]);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [2]);

    const added = await send({ type: 'rules:add', payload: { blockURL: 'yout', redirectURL: '', category: 'social' } });
    assert.equal(added.success, true);
    assert.equal(added.syncPending, true);
    assert.equal(api.dynamicRules.some(rule => rule.condition.urlFilter === '||yout'), true);
    assert.deepEqual(api.storage.local.data.rules[0], invalid);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);

    assert.equal((await send({ type: 'rules:delete', payload: { ruleId: original.id } })).success, true);
    assert.equal(api.dynamicRules.some(rule => rule.id === original.id), false);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
    const repaired = await send({ type: 'rules:update', payload: { ruleId: invalid.id,
      blockURL: 'repaired.example', redirectURL: '', category: invalid.category, assignment: invalid.assignments[0] } });
    assert.equal(repaired.success, true);
    assert.notEqual(repaired.syncPending, true);
    assert.equal(api.dynamicRules.some(rule => rule.condition.urlFilter === '||repaired.example'), true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
  }, {
    local: { rules: [invalid, original], activeRuleListId: 'general',
      dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:general': 60 } } },
    dnrLimits: { MAX_NUMBER_OF_DYNAMIC_RULES: 3 }, supportsWindows: false,
    configureApi(api) {
      const update = api.declarativeNetRequest.updateDynamicRules;
      api.declarativeNetRequest.updateDynamicRules = async change => {
        // Model the browser's atomic rejection; the production builder must keep invalid filters out.
        if (change.addRules.some(rule => rule.condition.urlFilter.startsWith('||*'))) {
          throw new Error('Invalid native URL filter');
        }
        return update(change);
      };
    }
  });
});

const TEST_FIREFOX_ANDROID = /firefox/i.test(process.cwd());
let workerImportId = 0;

function categoryViewIntent(api, category = 'social', listId = api.storage.local.data.activeRuleListId) {
  return { category, listId, expectedGeneration: api.storage.local.data.rulesGeneration ?? null,
    expectedListRevision: api.storage.local.data.ruleListRevisions?.[listId] ?? null };
}

for (const change of ['rename', 'rename_aba', 'import', 'delete_recreate']) {
  test(`stale intent: category rejects ${change} without touching rules, usage, or browser blockers`, async () => {
    await withWorker(async ({ api, send, sendRaw, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const shown = categoryViewIntent(api);
      if (change.startsWith('rename')) {
        assert.equal((await send({ type: 'rules:renameList', payload: { listId: 'list-1', name: 'Renamed' } })).success, true);
        if (change === 'rename_aba') assert.equal((await send({ type: 'rules:renameList', payload: { listId: 'list-1', name: 'Study' } })).success, true);
      } else if (change === 'import') {
        const stored = api.storage.local.data;
        assert.equal((await send({ type: 'rules:replaceAll', payload: { rules: stored.rules,
          ruleLists: stored.ruleLists, activeRuleListId: stored.activeRuleListId } })).success, true);
      } else {
        assert.equal((await send({ type: 'rules:deleteList', payload: { listId: 'list-1' } })).success, true);
        assert.equal((await send({ type: 'rules:createList', payload: { name: 'Study' } })).success, true);
      }
      const before = listConflictState(api);
      const result = await sendRaw({ type: 'rules:toggleCategory', payload: shown });
      assert.equal(result.success, false);
      assert.equal(result.error.code, 'rules_state_changed');
      assert.deepEqual(listConflictState(api), before);
      const fresh = categoryViewIntent(api, 'social', 'list-1');
      assert.equal((await sendRaw({ type: 'rules:toggleCategory', payload: fresh })).success, true);
    }, { local: { rules: [makeDailyLimitRule(1, 'list-1')] } });
  });
}

test('stale intent: an unrelated profile rename does not invalidate a category click', async () => {
  await withWorker(async ({ api, send, sendRaw, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const shown = categoryViewIntent(api);
    assert.equal((await send({ type: 'rules:createList', payload: { name: 'Personal' } })).success, true);
    assert.equal((await send({ type: 'rules:renameList', payload: { listId: 'list-2', name: 'Leisure' } })).success, true);
    assert.equal((await sendRaw({ type: 'rules:toggleCategory', payload: shown })).success, true);
    assert.deepEqual(api.storage.local.data.ruleLists.find(list => list.id === 'list-1').disabledCategories, ['social']);
  });
});

test('stale intent: category checks its revision after entering the queue behind a pending list write', { timeout: 3000 }, async () => {
  await withWorker(async ({ api, send, sendRaw, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const shown = categoryViewIntent(api);
    const entered = createDeferred(), release = createDeferred();
    const write = api.storage.local.set.bind(api.storage.local);
    let paused = false;
    api.storage.local.set = async values => {
      if (!paused && values.ruleLists) { paused = true; entered.resolve(); await release.promise; }
      return write(values);
    };
    const rename = send({ type: 'rules:renameList', payload: { listId: 'list-1', name: 'Renamed' } });
    let pending;
    try { await entered.promise; pending = sendRaw({ type: 'rules:toggleCategory', payload: shown }); }
    finally { release.resolve(); }
    assert.equal((await rename).success, true);
    const before = listConflictState(api);
    const result = await pending;
    assert.equal(result.error.code, 'rules_state_changed');
    assert.deepEqual(listConflictState(api), before);
  });
});

test('stale intent: category without a displayed profile cannot mutate the worker state', async () => {
  await withWorker(async ({ api, sendRaw, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const before = listConflictState(api);
    const result = await sendRaw({ type: 'rules:toggleCategory', payload: { category: 'social' } });
    assert.equal(result.error.code, 'rules_state_changed');
    assert.deepEqual(listConflictState(api), before);
  });
});

test('stale intent: runtime Skip rejects the same local start after an edit in another window', async () => {
  await withControlledClock(new Date(2026,8,28,8), async () => {
    await withWorker(async ({ api, send }) => {
      const shown = await send({ type: 'focus_schedule_get' });
      const changed = await send({ type: 'focus_schedule_save', config: { ...shown.config, durationMinutes: 60 }, revision: shown.revision });
      assert.equal(changed.success, true);
      assert.equal(changed.next.key, shown.next.key);
      const before = structuredClone(api.storage.local.data.focusSchedule);
      const result = await send({ type: 'focus_schedule_skip', key: shown.next.key, revision: shown.revision, startTime: shown.next.startTime });
      assert.deepEqual(result, { success: false, code: 'schedule_changed' });
      assert.deepEqual(api.storage.local.data.focusSchedule, before);
      assert.equal((await send({ type: 'focus_schedule_skip', key: changed.next.key, revision: changed.revision, startTime: changed.next.startTime })).success, true);
    }, { local: { focusSchedule: scheduledFocusState() } });
  });
});

test('stale intent: a category click keeps its rendered profile after another window selects a different profile', async () => {
  await withWorker(async ({ api, send, sendRaw }) => {
    await alarmForFreshState();
    async function alarmForFreshState() { await api.alarms.onAlarm.listeners[0]({ name: 'update_scheduled_rules' }); }
    const state = await api.storage.local.get(['activeRuleListId', 'rulesGeneration', 'ruleListRevisions']);
    const intent = { category: 'social', listId: state.activeRuleListId,
      expectedGeneration: state.rulesGeneration ?? null,
      expectedListRevision: state.ruleListRevisions?.[state.activeRuleListId] ?? null };
    assert.equal((await send({ type: 'rules:activateList', payload: { listId: 'general' } })).success, true);
    assert.equal((await sendRaw({ type: 'rules:toggleCategory', payload: intent })).success, true);
    assert.deepEqual(api.storage.local.data.ruleLists.find(list => list.id === 'list-1').disabledCategories, ['social']);
    assert.deepEqual(api.storage.local.data.ruleLists.find(list => list.id === 'general').disabledCategories, []);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
  });
});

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

function createPendingTelemetry() {
  const date = new Date().toISOString().slice(0, 10);
  return {
    telemetryConsent: { version: 1, enabled: true, decidedAt: 1 },
    telemetryBuckets: {
      [date]: { date, counters: { rule_created: 1 }, errors: [] }
    }
  };
}

function getTelemetryCounter(api, name) {
  return Object.values(api.storage.local.data.telemetryBuckets || {})
    .reduce((total, bucket) => total + (Number(bucket.counters?.[name]) || 0), 0);
}

async function withMutedErrors(callback) {
  const previous = console.error;
  console.error = () => {};
  try {
    return await callback();
  } finally {
    console.error = previous;
  }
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

function makeScheduledRule(id, listId, {
  blockURL = null,
  days = [1],
  startTime = '22:00',
  endTime = '06:00'
} = {}) {
  const rule = makeFocusRule(id, listId, { blockURL });
  rule.assignments[0].blockingMode = 'schedule';
  rule.assignments[0].schedule = {
    version: 2,
    periods: [{ days, startTime, endTime }]
  };
  return rule;
}

async function withControlledClock(initial, callback) {
  const NativeDate = globalThis.Date;
  let timestamp = initial.getTime();

  class ControlledDate extends NativeDate {
    constructor(...args) {
      if (args.length === 0) super(timestamp);
      else super(...args);
    }

    static now() {
      return timestamp;
    }
  }

  globalThis.Date = ControlledDate;
  try {
    return await callback({
      set(value) { timestamp = value.getTime(); },
      now() { return new NativeDate(timestamp); }
    });
  } finally {
    globalThis.Date = NativeDate;
  }
}

async function sendWorkerMessage(listener, message, sender = {}, bindCurrentSnapshot = true) {
  // Default calls model a freshly read view; race tests supply captured generations or sendRaw.
  if (bindCurrentSnapshot && ['rules:add', 'rules:addMany', 'rules:update', 'rules:toggle', 'rules:delete', 'rules:removeAssignment',
      'rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList'].includes(message.type) &&
      !Object.hasOwn(message.payload || {}, 'expectedGeneration')) {
    const stored = await chrome.storage.local.get('rulesGeneration');
    message = { ...message, payload: { ...message.payload, expectedGeneration: stored.rulesGeneration ?? null } };
  }
  if (bindCurrentSnapshot && ['rules:update', 'rules:toggle', 'rules:delete', 'rules:removeAssignment'].includes(message.type) &&
      !Object.hasOwn(message.payload || {}, 'expectedRevision')) {
    const stored = await chrome.storage.local.get('ruleRevisions');
    message = { ...message, payload: { ...message.payload, expectedRevision: stored.ruleRevisions?.[message.payload?.ruleId] ?? null } };
  }
  if (bindCurrentSnapshot && ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList'].includes(message.type) &&
      !Object.hasOwn(message.payload || {}, 'expectedListRevision')) {
    const stored = await chrome.storage.local.get('ruleListRevisions');
    message = { ...message, payload: { ...message.payload, expectedListRevision: stored.ruleListRevisions?.[message.payload?.listId] ?? null } };
  }
  if (bindCurrentSnapshot && ['rules:add', 'rules:addMany', 'rules:update'].includes(message.type) &&
      !Object.hasOwn(message.payload || {}, 'expectedListRevisions')) {
    const stored = await chrome.storage.local.get('ruleListRevisions');
    message = { ...message, payload: { ...message.payload, expectedListRevisions: stored.ruleListRevisions || {} } };
  }
  if (bindCurrentSnapshot && message.type === 'rules:toggleCategory') {
    const stored = await chrome.storage.local.get(['activeRuleListId', 'rulesGeneration', 'ruleListRevisions']);
    const listId = message.payload?.listId ?? stored.activeRuleListId ?? 'general';
    message = { ...message, payload: { listId, expectedGeneration: stored.rulesGeneration ?? null,
      expectedListRevision: stored.ruleListRevisions?.[listId] ?? null, ...message.payload } };
  }
  return new Promise((resolve, reject) => {
    if (listener(message, sender, resolve) !== true) {
      reject(new Error('Worker did not keep its response channel open: ' + message.type));
    }
  });
}

function countFullTabQueries(api) {
  const originalQuery = api.tabs.query.bind(api.tabs);
  let fullQueries = 0;
  api.tabs.query = (query, callback) => {
    if (Object.keys(query || {}).length === 0) fullQueries += 1;
    return originalQuery(query, callback);
  };
  return () => fullQueries;
}

async function withWorker(callback, {
  credentials = {},
  settings = {},
  local = {},
  dnrLimits = {},
  supportsWindows = !TEST_FIREFOX_ANDROID,
  visibleTabs = false,
  configureApi = null
} = {}) {
  const api = createExtensionApi({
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
      focusSession: {
        focusActive: false,
        focusEndTime: 0,
        isHardcore: false,
        focusMode: 'blacklist'
      },
      ...local
    }
  });

  if (visibleTabs) api.scripting = { executeScript: async () => [{ result: { visibilityState: 'visible', hidden: false, hasFocus: true } }] };

  api.runtime.onStartup = createEvent();
  api.runtime.onInstalled = createEvent();
  api.runtime.onMessage = createEvent();
  api.tabs.onUpdated = createEvent();
  api.tabs.onActivated = createEvent();
  api.tabs.onCreated = createEvent();
  api.tabs.onRemoved = createEvent();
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

  configureApi?.(api);

  const previousFetch = globalThis.fetch;
  globalThis.fetch = (...args) => fetchHandler(...args);
  try {
    await withExtensionEnvironment(api, async () => {
      workerImportId += 1;
      await import('../scripts/service_worker.js?workerRace=' + workerImportId);
      // Let module-load recovery finish before exercising a separate transition.
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(api.runtime.onMessage.listeners.length, 1);
      if (!supportsWindows) assert.equal(api.windows, undefined);
      await callback({
        api,
        send: (message, sender) => sendWorkerMessage(api.runtime.onMessage.listeners[0], message, sender),
        sendRaw: (message, sender) => sendWorkerMessage(api.runtime.onMessage.listeners[0], message, sender, false),
        alarm: alarm => api.alarms.onAlarm.listeners[0](alarm),
        startup: () => api.runtime.onStartup.listeners[0]()
      });
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
}

for (const {name,focusFirst,windowId,verified,expected} of [
  {name:'activation first',focusFirst:false,windowId:7,verified:true,expected:1900},
  {name:'focus first',focusFirst:true,windowId:7,verified:true,expected:1900},
  {name:'unrelated window gain',focusFirst:true,windowId:8,verified:true,expected:0},
  {name:'unverified same-window gain',focusFirst:true,windowId:7,verified:false,expected:0}
]) test('native Daily Limit tab/focus race: '+name, async () => {
  const start = new Date(2026, 10, 14, 12);
  await withControlledClock(start, async clock => {
    await withWorker(async ({ api, alarm }) => {
      const tracked = {id: 11, windowId: 7, active: true, url: 'https://limited.example/start'};
      const keeper = {id: 12, windowId: 7, active: false, url: 'about:blank'};
      api.tabs.values = [tracked, keeper];
      await alarm({name: 'update_scheduled_rules'});
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, ['1:general']);
      const pendingGet = createDeferred();
      const originalGet = api.tabs.get;
      api.tabs.get = id => id === keeper.id ? pendingGet.promise : originalGet(id);
      clock.set(new Date(start.getTime() + 1900));
      tracked.active = false; keeper.active = true;
      if (!verified) api.windows.get = async id => ({id, focused:false});
      const activate = () => api.tabs.onActivated.listeners[0]({tabId: keeper.id, previousTabId: tracked.id, windowId: 7});
      const gain = () => api.windows.onFocusChanged.listeners[0](windowId);
      let activation;
      if (focusFirst) { await gain(); activation = activate(); }
      else { activation = activate(); await gain(); }
      pendingGet.resolve(keeper);
      await activation;
      await new Promise(resolve => setImmediate(resolve));
      const usage = api.storage.local.data.dailyRuleUsage;
      assert.equal(1000 * (usage.usageSeconds['1:general'] || 0) + (usage.usageRemaindersMs?.['1:general'] || 0), expected);
      assert.deepEqual(usage.lastSample.assignmentKeys, []);
      assert.equal(api.alarmValues.has('daily_limit_deadline'), false);
    }, {
      supportsWindows: true, visibleTabs: true,
      local: {rules: [makeDailyLimitRule(1, 'general', {blockURL: 'limited.example', minutes: 10})],
        activeRuleListId: 'general'},
      configureApi(api) {
        api.runtime.getPlatformInfo = async () => ({os: 'linux'});
        api.windows.get = async id => ({id, focused: true});
        api.windows.getAll = async () => [{id: 7, focused: true}];
      }
    });
  });
});

test('Android worker counts visible pages with a Windows API and ignores misleading window-focus events', async () => {
  await withControlledClock(new Date(2026, 10, 14, 12), async clock => {
    let visibility = 'visible', windowReads = 0;
    await withWorker(async ({ api, alarm, send }) => {
      const tab = { id: 11, windowId: 7, active: true, url: 'https://limited.example/start' };
      api.tabs.values = [tab];
      const changed = api.windows.onFocusChanged.listeners[0];
      const pageVisibility = state => send({ type: 'daily-limit:visibility',
        visibilityState: state, observedAt: Date.now() },
      { id: api.runtime.id, frameId: 0, tab, url: tab.url });
      await alarm({ name: 'update_scheduled_rules' });
      clock.set(new Date(2026, 10, 14, 12, 0, 30));await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:general'], 30);

      clock.set(new Date(2026, 10, 14, 12, 0, 40));visibility = 'hidden';
      await changed(api.windows.WINDOW_ID_NONE); // Can precede the page's native hidden event.
      assert.equal((await pageVisibility('hidden')).success, true);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:general'], 40);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, []);
      assert.equal(api.alarmValues.has('daily_limit_deadline'), false);

      const report = (await send({ type: 'diagnostics:getReport' })).report;
      assert.equal(report.dailyLimits.tracker.resolution, 'page_hidden');
      assert.equal(report.dailyLimits.tracker.lastVisibleSample.resolution, 'matched');
      assert.equal(report.dailyLimits.tracker.lastVisibleSample.windowFocusRequired, false);
      assert.equal(report.dailyLimits.tracker.lastVisibleSample.currentUsageSeconds, 30);

      clock.set(new Date(2026, 10, 14, 12, 1, 10));visibility = 'visible';
      await changed(7);assert.equal((await pageVisibility('visible')).success, true);
      clock.set(new Date(2026, 10, 14, 12, 1, 40));await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:general'], 70);
      assert.equal(windowReads, 0, 'Android accounting does not depend on the unreliable Windows API');
    }, {
      supportsWindows: true, visibleTabs: true,
      local: { rules: [makeDailyLimitRule(1, 'general', { blockURL: 'limited.example', minutes: 10 })],
        activeRuleListId: 'general' },
      configureApi(api) {
        api.runtime.getPlatformInfo = async () => ({ os: 'android' });
        api.windows.get = async id => { windowReads++;return { id, focused: false }; };
        api.windows.getAll = async () => { windowReads++;return [{ id: 7, focused: false }]; };
        api.scripting.executeScript = async () => [{ frameId: 0,
          result: { visibilityState: visibility, hidden: visibility === 'hidden', hasFocus: false } }];
      }
    });
  });
});

test('window focus changes invalidate an in-flight Daily Limit read before its queued pause', { timeout: 3000 }, async () => {
  await withControlledClock(new Date(2026, 10, 14, 12), async clock => {
    let focused = true;
    await withWorker(async ({ api, alarm }) => {
      const tab = { id: 11, windowId: 7, active: true, url: 'https://limited.example/start' };
      api.tabs.values = [tab];
      const changed = api.windows.onFocusChanged.listeners[0];
      await changed(7);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, ['1:general']);

      const entered = createDeferred(), release = createDeferred(), writes = [];
      const write = api.storage.local.set.bind(api.storage.local);
      api.storage.local.set = async values => {
        if (values.dailyRuleUsage) writes.push(structuredClone(values.dailyRuleUsage));
        return write(values);
      };
      api.windows.get = async id => {
        const snapshot = { id, focused };
        entered.resolve();await release.promise;
        return snapshot;
      };
      clock.set(new Date(2026, 10, 14, 12, 0, 10));
      const pending = alarm({ name: 'update_scheduled_rules' });
      let paused;
      try {
        await entered.promise;
        focused = false;paused = changed(api.windows.WINDOW_ID_NONE);
      } finally { release.resolve(); }
      await Promise.all([pending, paused]);
      assert.ok(writes.length > 0);
      assert.ok(writes.every(value => value.lastSample?.assignmentKeys.length === 0),
        'a stale focused result must not commit an active segment after the native focus event');
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:general'], 10);
      assert.equal(api.alarmValues.has('daily_limit_deadline'), false);

      focused = true;clock.set(new Date(2026, 10, 14, 12, 0, 40));await changed(7);
      clock.set(new Date(2026, 10, 14, 12, 0, 50));await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:general'], 20);
    }, {
      supportsWindows: true, visibleTabs: true,
      local: { rules: [makeDailyLimitRule(1, 'general', { blockURL: 'limited.example', minutes: 10 })],
        activeRuleListId: 'general' },
      configureApi(api) { api.windows.get = async id => ({ id, focused }); }
    });
  });
});

test('top-level install failures are contained and recorded with a fixed operation', async () => {
  await withWorker(async ({ api }) => {
    api.tabs.create = async () => {
      throw new TypeError('private URL and rule contents must not escape');
    };

    await assert.doesNotReject(() => api.runtime.onInstalled.listeners[0]({ reason: 'install' }));

    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    const lifecycleFailures = errors.filter(error => error.source === 'worker');
    assert.equal(lifecycleFailures.length, 1);
    assert.equal(lifecycleFailures[0].fingerprint,
      'worker:lifecycle_open_install_page_failed:install:typeerror');
    assert.equal(lifecycleFailures[0].count, 1);
    assert.equal(JSON.stringify(errors).includes('private URL'), false);
    assert.equal(JSON.stringify(errors).includes('rule contents'), false);
    assert.deepEqual(api.uninstallUrls, ['https://blockdistraction.com/uninstall.html']);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
  }, {
    local: { telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } },
    supportsWindows: false
  });
});

test('telemetry command failures return controlled responses', async () => {
  await withWorker(async ({ api, send }) => {
    api.storage.local.getError = new Error('telemetry storage unavailable');

    const recordResponse = await send({
      type: 'telemetry:recordError',
      payload: {
        source: 'worker',
        code: 'uncaught_error',
        operation: 'service_worker',
        errorName: 'Error'
      }
    });
    const flushResponse = await send({ type: 'telemetry:flush', force: true });

    assert.deepEqual(recordResponse, {
      success: false,
      error: { code: 'telemetry_record_failed' }
    });
    assert.deepEqual(flushResponse, {
      success: false,
      error: { code: 'telemetry_flush_failed' }
    });
  }, { supportsWindows: false });
});

test('Pro guidance runtime previews without writes and serializes shown/dismiss across clients', async () => {
  await withWorker(async ({ api, send }) => {
    const preview = await send({ type: 'pro_guidance:preview' });
    assert.equal(preview.success,true);
    assert.equal(preview.hasPaidAccess,true);
    assert.equal(preview.tipKey,'protip_backup_transfer');
    assert.equal(api.storage.local.data.proGuidance,undefined);
    const shown = await send({ ...preview, type: 'pro_guidance:shown' });
    assert.equal(shown.success,true);
    assert.equal(api.storage.local.data.proGuidance.tipIndex,0);
    const sameDay = await send({ type: 'pro_guidance:preview' });
    const beforeDismiss = structuredClone(api.storage.local.data.proGuidance);
    await Promise.all([
      send({ ...sameDay, type: 'pro_guidance:shown' }),
      send({ type: 'pro_guidance:dismiss' })
    ]);
    assert.deepEqual(api.storage.local.data.proGuidance,{ ...beforeDismiss, dismissed: true });
    const stale = await send({ ...sameDay, type: 'pro_guidance:shown' });
    assert.equal(stale.stale,true);
    assert.equal(api.storage.local.data.proGuidance.dismissed,true);
  });
});

test('Pro guidance worker rechecks real access after logout and keeps Free state absent', async () => {
  await withWorker(async ({ api, send }) => {
    const preview = await send({ type: 'pro_guidance:preview' });
    await send({ type: 'logout_pro' });
    const stale = await send({ ...preview, type: 'pro_guidance:shown' });
    assert.equal(stale.hasPaidAccess,false);
    await send({ type: 'pro_guidance:dismiss' });
    assert.equal(api.storage.local.data.proGuidance,undefined);
    assert.equal((await send({ type: 'pro_guidance:preview' })).hasPaidAccess,false);
  });
});

test('Pro guidance shares the worker transition queue with an overlapping logout', async () => {
  await withWorker(async ({ api, send }) => {
    const preview = await send({ type: 'pro_guidance:preview' });
    const read = api.storage.local.get.bind(api.storage.local);
    const started = createDeferred();
    const release = createDeferred();
    let paused = false;
    api.storage.local.get = async (...args) => {
      const snapshot = await read(...args);
      if (!paused && args[0]?.includes?.('proGuidance')) {
        paused = true; started.resolve(); await release.promise;
      }
      return snapshot;
    };
    const shown = send({ ...preview, type: 'pro_guidance:shown' });
    await started.promise;
    let loggedOut = false;
    const logout = send({ type: 'logout_pro' }).then(result => { loggedOut = true; return result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loggedOut,false);
    release.resolve();
    await Promise.all([shown,logout]);
    assert.equal(api.storage.sync.data.credentials.isPro,false);
    const history = structuredClone(api.storage.local.data.proGuidance);
    assert.equal(history.tipIndex,0);
    const rejected = await send({ ...preview, type: 'pro_guidance:shown' });
    assert.equal(rejected.hasPaidAccess,false);
    assert.deepEqual(api.storage.local.data.proGuidance,history);
  });
});

for (const [label, claimedStatus] of [
  ['boolean Pro', true],
  ['string Pro', 'true'],
  ['numeric Pro', 1],
  ['forged downgrade', false]
]) {
  test('direct runtime ' + label + ' messages cannot grant Pro or legacy access', async () => {
    await withWorker(async ({ api, send }) => {
      let requests = 0;
      api.setFetchHandler(async () => {
        requests += 1;
        throw new Error('rejected messages must not contact the license server');
      });

      const response = await send({
        type: 'update_pro_status',
        isPro: claimedStatus,
        subscriptionData: {
          licenseKey: 'BD-FORGED-KEY',
          isLegacyUser: true,
          installationDate: '2025-01-01T00:00:00.000Z'
        }
      });

      assert.equal(response.success, false);
      assert.equal(response.code, 'unauthorized_pro_transition');
      assert.equal(requests, 0);
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.storage.sync.data.credentials.isLegacyUser, false);
      assert.equal(api.storage.sync.data.credentials.licenseKey, null);
      assert.equal(api.storage.sync.data.credentials.installationDate, '2026-08-01T00:00:00.000Z');
      assert.equal(api.contextMenuPresent, false);
      assert.equal(api.windows, undefined);

      const paidFocus = await send({
        type: 'start_focus_session',
        duration: 40,
        isHardcore: true,
        focusMode: 'whitelist'
      });
      assert.equal(paidFocus.success, false);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
    }, {
      credentials: { isPro: false, licenseKey: null, isLegacyUser: false },
      local: { activeRuleListId: 'general' },
      supportsWindows: false
    });
  });
}

test('runtime credential requests never expose license credentials', async () => {
  await withWorker(async ({ api, send }) => {
    const response = await send({ type: 'get_pro_credentials' });

    assert.deepEqual(response, {
      success: false,
      error: 'License credentials are not available through runtime messages',
      code: 'credentials_unavailable'
    });
    assert.equal(JSON.stringify(response).includes('BD-PRIVATE-KEY'), false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-PRIVATE-KEY');
  }, {
    credentials: { licenseKey: 'BD-PRIVATE-KEY' },
    supportsWindows: false
  });
});

test('worker verifies and activates licenses without trusting caller or server legacy fields', async () => {
  for (const supportsWindows of [true, false]) {
    await withWorker(async ({ api, send }) => {
      const requests = [];
      api.setFetchHandler(async (url, options) => {
        requests.push({ url, options, body: JSON.parse(options.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            isPro: true,
            email: 'verified@example.com',
            expiryDate: '2027-08-01',
            isLegacyUser: true,
            installationDate: '2025-01-01T00:00:00.000Z'
          })
        };
      });

      const response = await send({
        type: 'activate_pro_license',
        licenseKey: '  BD-WORKER-VERIFIED  ',
        isPro: true,
        isLegacyUser: true,
        installationDate: '2025-01-01T00:00:00.000Z',
        subscriptionData: {
          licenseKey: 'BD-FORGED-KEY',
          isLegacyUser: true,
          installationDate: '2025-01-01T00:00:00.000Z'
        }
      });

      assert.deepEqual(response, { success: true, isPro: true });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, VERIFY_API_URL);
      assert.equal(requests[0].options.method, 'POST');
      assert.equal(requests[0].options.signal instanceof AbortSignal, true);
      assert.deepEqual(requests[0].body, {
        key: 'BD-WORKER-VERIFIED',
        version: api.runtime.getManifest().version
      });
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-WORKER-VERIFIED');
      assert.equal(api.storage.sync.data.credentials.expiryDate, '2027-08-01');
      assert.equal(Object.hasOwn(api.storage.sync.data.credentials, 'subscriptionEmail'), false);
      assert.equal(api.storage.sync.data.credentials.isLegacyUser, false);
      assert.equal(api.storage.sync.data.credentials.installationDate, '2026-08-01T00:00:00.000Z');
      assert.equal(api.contextMenuPresent, true);
      assert.equal(api.windows !== undefined, supportsWindows);

      const logout = await send({
        type: 'logout_pro',
        subscriptionData: {
          isLegacyUser: true,
          installationDate: '2025-01-01T00:00:00.000Z'
        }
      });
      assert.deepEqual(logout, { success: true, isPro: false });
      assert.equal(api.storage.sync.data.credentials.isLegacyUser, false);
      assert.equal(api.storage.sync.data.credentials.installationDate, '2026-08-01T00:00:00.000Z');
      assert.equal(api.contextMenuPresent, false);
    }, {
      credentials: { isPro: false, licenseKey: null, isLegacyUser: false },
      local: { activeRuleListId: 'general' },
      supportsWindows
    });
  }
});

test('worker refuses license activation without native authentication consent', async () => {
  for (const supportsWindows of [true, false]) {
    await withWorker(async ({ api, send }) => {
      api.permissions.getAll = async () => ({
        data_collection: ['technicalAndInteraction']
      });
      let requests = 0;
      api.setFetchHandler(async () => {
        requests += 1;
        throw new Error('a license key must not be transmitted without consent');
      });

      const response = await send({
        type: 'activate_pro_license',
        licenseKey: 'BD-NO-CONSENT'
      });

      assert.deepEqual(response, {
        success: false,
        error: 'License verification consent is required',
        code: 'license_consent_required'
      });
      assert.equal(requests, 0);
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.storage.sync.data.credentials.licenseKey, null);
      assert.equal(api.windows !== undefined, supportsWindows);
    }, {
      credentials: { isPro: false, licenseKey: null },
      local: { activeRuleListId: 'general' },
      supportsWindows
    });
  }
});

test('revoked authentication consent skips Force Sync and preserves existing Pro access', async () => {
  await withWorker(async ({ api, send }) => {
    api.permissions.getAll = async () => ({
      data_collection: ['technicalAndInteraction']
    });
    let requests = 0;
    api.setFetchHandler(async () => {
      requests += 1;
      throw new Error('revoked consent must prevent license traffic');
    });

    const response = await send({ type: 'force_sync' });

    assert.deepEqual(response, {
      success: false,
      isPro: true,
      reason: 'consent_required'
    });
    assert.equal(requests, 0);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.reason, 'consent_required');
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.error, null);
    assert.equal(api.storage.local.data.telemetryBuckets, undefined);
    assert.equal(api.windows, undefined);
  }, { supportsWindows: false });
});

test('older Firefox keeps stored-key verification and sends the extension version', async () => {
  await withWorker(async ({ api, send }) => {
    api.permissions.getAll = async () => ({ permissions: [], origins: [] });
    const requests = [];
    api.setFetchHandler(async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          isPro: true,
          email: 'old-firefox@example.com',
          expiryDate: 'Lifetime'
        })
      };
    });

    const response = await send({ type: 'force_sync' });

    assert.equal(response.success, true);
    assert.equal(response.reason, 'verified');
    assert.equal(response.isPro, true);
    assert.deepEqual(requests, [{
      key: 'BD-OLD-KEY',
      version: api.runtime.getManifest().version
    }]);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.storage.sync.data.credentials.expiryDate, 'Lifetime');
    assert.equal(Object.hasOwn(api.storage.sync.data.credentials, 'subscriptionEmail'), false);
  }, { supportsWindows: false });
});

test('daily license maintenance stays local after authentication consent is revoked', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.permissions.getAll = async () => ({
      data_collection: ['technicalAndInteraction']
    });
    let requests = 0;
    api.setFetchHandler(async () => {
      requests += 1;
      throw new Error('daily verification must respect revoked consent');
    });

    await alarm({ name: 'check_pro_expiry' });

    assert.equal(requests, 0);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.reason, 'consent_required');
    assert.equal(api.contextMenuPresent, true);
    assert.equal(api.windows, undefined);
  }, { supportsWindows: false });
});

test('successful manual activation replaces a stale no-key diagnostic state on a windowless worker', async () => {
  await withWorker(async ({ api, send }) => {
    const activated = await send({
      type: 'activate_pro_license',
      licenseKey: 'BD-DIAGNOSTIC-ACTIVATION'
    });

    assert.deepEqual(activated, { success: true, isPro: true });
    assert.equal(api.windows, undefined);
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.success, true);
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.isPro, true);
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.reason, 'activated');
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.error, null);
    assert.equal(api.storage.local.data.diagnosticState.lastLicenseCheck.timestamp > 1, true);

    const diagnostics = await send({ type: 'diagnostics:getReport' });
    assert.equal(diagnostics.success, true);
    assert.equal(diagnostics.report.license.lastCheck.reason, 'activated');
    assert.equal(diagnostics.report.license.lastCheck.success, true);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: {
      activeRuleListId: 'general',
      diagnosticState: {
        lastLicenseCheck: {
          timestamp: 1,
          success: false,
          isPro: false,
          reason: 'no_key',
          error: null
        }
      }
    },
    supportsWindows: false
  });
});

test('failed activation diagnostics cannot turn committed windowless Pro access into an error', async () => {
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      if (Object.prototype.hasOwnProperty.call(values, 'diagnosticState')) {
        return Promise.reject(new Error('diagnostic storage unavailable'));
      }
      return originalSet(values, callback);
    };

    const activated = await send({
      type: 'activate_pro_license',
      licenseKey: 'BD-DIAGNOSTIC-WRITE-FAILURE'
    });

    assert.deepEqual(activated, { success: true, isPro: true });
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-DIAGNOSTIC-WRITE-FAILURE');
    assert.equal(api.contextMenuPresent, true);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

for (const [label, licenseKey] of [
  ['missing', undefined],
  ['null', null],
  ['numeric', 42],
  ['object', { key: 'BD-FORGED' }],
  ['array', ['BD-FORGED']],
  ['empty', ''],
  ['blank', '   ']
]) {
  test('worker rejects a ' + label + ' activation key before contacting the server', async () => {
    await withWorker(async ({ api, send }) => {
      let requests = 0;
      api.setFetchHandler(async () => {
        requests += 1;
        throw new Error('invalid requests must never reach the server');
      });

      const response = await send({ type: 'activate_pro_license', licenseKey });

      assert.equal(response.success, false);
      assert.equal(response.code, 'invalid_license_request');
      assert.equal(requests, 0);
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.storage.sync.data.credentials.licenseKey, null);
    }, {
      credentials: { isPro: false, licenseKey: null },
      local: { activeRuleListId: 'general' },
      supportsWindows: false
    });
  });
}

for (const status of [408, 409, 429, 500, 503]) {
  test('worker activation HTTP ' + status + ' preserves an existing valid Pro subscription', async () => {
    await withWorker(async ({ api, send }) => {
      api.setFetchHandler(async () => ({
        ok: false,
        status,
        json: async () => ({ error: 'Temporary license verification failure' })
      }));

      const response = await send({
        type: 'activate_pro_license',
        licenseKey: 'BD-CANDIDATE-KEY'
      });

      assert.equal(response.success, false);
      assert.equal(response.code, 'activation_failed');
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
      assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
    }, { supportsWindows: false });
  });
}

for (const status of [400, 401, 403, 404, 422]) {
  test('worker activation HTTP ' + status + ' rejects only the proposed license', async () => {
    await withWorker(async ({ api, send }) => {
      api.setFetchHandler(async () => ({
        ok: false,
        status,
        json: async () => ({ error: 'Subscription rejected' })
      }));

      const response = await send({
        type: 'activate_pro_license',
        licenseKey: 'BD-REJECTED-KEY'
      });

      assert.equal(response.success, false);
      assert.equal(response.code, 'invalid_license');
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    }, { supportsWindows: false });
  });
}

for (const [label, payload] of [
  ['truthy string', { isPro: 'true' }],
  ['numeric status', { isPro: 1 }],
  ['missing status', {}],
  ['null payload', null]
]) {
  test('worker activation rejects a server response with ' + label, async () => {
    await withWorker(async ({ api, send }) => {
      api.setFetchHandler(async () => ({
        ok: true,
        status: 200,
        json: async () => payload
      }));

      const response = await send({
        type: 'activate_pro_license',
        licenseKey: 'BD-AMBIGUOUS-KEY'
      });

      assert.equal(response.success, false);
      assert.equal(response.code, 'activation_failed');
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.storage.sync.data.credentials.licenseKey, null);
    }, {
      credentials: { isPro: false, licenseKey: null },
      local: { activeRuleListId: 'general' },
      supportsWindows: false
    });
  });
}

test('worker activation treats an explicit inactive subscription as an invalid key', async () => {
  await withWorker(async ({ api, send }) => {
    api.setFetchHandler(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ isPro: false, error: 'Subscription expired' })
    }));

    const response = await send({
      type: 'activate_pro_license',
      licenseKey: 'BD-EXPIRED-KEY'
    });

    assert.equal(response.success, false);
    assert.equal(response.code, 'invalid_license');
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
  }, { supportsWindows: false });
});

test('invalid worker activation JSON preserves the current subscription and profile', async () => {
  await withWorker(async ({ api, send }) => {
    api.setFetchHandler(async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('invalid backend response'); }
    }));

    const response = await send({
      type: 'activate_pro_license',
      licenseKey: 'BD-MALFORMED-RESPONSE'
    });

    assert.equal(response.success, false);
    assert.equal(response.code, 'activation_failed');
    assert.match(response.error, /invalid JSON/);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
  }, { supportsWindows: false });
});

test('offline worker activation preserves the current subscription and profile', async () => {
  await withWorker(async ({ api, send }) => {
    api.setFetchHandler(async () => { throw new TypeError('network unavailable'); });

    const response = await send({
      type: 'activate_pro_license',
      licenseKey: 'BD-OFFLINE-CANDIDATE'
    });

    assert.equal(response.success, false);
    assert.equal(response.code, 'activation_failed');
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
  }, { supportsWindows: false });
});

test('worker activation timeout aborts its request and remains retryable', async () => {
  await withWorker(async ({ api, send }) => {
    const requestStarted = createDeferred();
    const previousSetTimeout = globalThis.setTimeout;
    const previousClearTimeout = globalThis.clearTimeout;
    const cleared = [];
    let timeoutCallback = null;

    globalThis.setTimeout = (callback, delay) => {
      if (delay === LICENSE_SYNC_TIMEOUT_MS) timeoutCallback = callback;
      return 71;
    };
    globalThis.clearTimeout = id => { cleared.push(id); };
    api.setFetchHandler((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('request aborted'), { name: 'AbortError' }));
      }, { once: true });
      requestStarted.resolve();
    }));

    try {
      const pending = send({
        type: 'activate_pro_license',
        licenseKey: 'BD-STALLED-CANDIDATE'
      });
      await requestStarted.promise;
      assert.equal(typeof timeoutCallback, 'function');
      timeoutCallback();
      const response = await pending;

      assert.equal(response.success, false);
      assert.equal(response.code, 'activation_failed');
      assert.match(response.error, /timed out/);
      assert.deepEqual(cleared, [71]);
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    } finally {
      globalThis.setTimeout = previousSetTimeout;
      globalThis.clearTimeout = previousClearTimeout;
    }
  }, { supportsWindows: false });
});

test('failed credential reads prevent worker activation before any network request', async () => {
  await withWorker(async ({ api, send }) => {
    let requests = 0;
    api.storage.sync.getError = new Error('credential storage unavailable');
    api.setFetchHandler(async () => {
      requests += 1;
      throw new Error('credential failure must prevent network access');
    });

    const response = await withMutedErrors(() => send({
      type: 'activate_pro_license',
      licenseKey: 'BD-BLOCKED-BY-STORAGE'
    }));

    assert.equal(response.success, false);
    assert.equal(response.code, 'activation_failed');
    assert.equal(requests, 0);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
  }, { supportsWindows: false });
});

test('failed credential persistence cannot turn a verified activation into Pro access', async () => {
  await withWorker(async ({ api, send }) => {
    api.storage.sync.setError = new Error('credential storage is read-only');

    const response = await withMutedErrors(() => send({
      type: 'activate_pro_license',
      licenseKey: 'BD-VERIFIED-BUT-UNSAVED'
    }));

    assert.equal(response.success, false);
    assert.equal(response.code, 'activation_failed');
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, null);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('an activation response received after logout cannot restore the previous Pro session', async () => {
  await withWorker(async ({ api, send }) => {
    const requestStarted = createDeferred();
    const response = createDeferred();
    api.setFetchHandler(async () => {
      requestStarted.resolve();
      return response.promise;
    });

    const activation = send({
      type: 'activate_pro_license',
      licenseKey: 'BD-LATE-ACTIVATION'
    });
    await requestStarted.promise;

    const logout = await send({ type: 'logout_pro' });
    assert.equal(logout.success, true);

    response.resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: true, email: 'late@example.com' })
    });
    const completed = await activation;

    assert.equal(completed.success, false);
    assert.equal(completed.code, 'activation_superseded');
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, null);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.equal(api.contextMenuPresent, false);
  }, { supportsWindows: false });
});

test('logout supersedes activation while its initial credential read is still delayed', async () => {
  await withWorker(async ({ api, send }) => {
    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    const originalGet = api.storage.sync.get.bind(api.storage.sync);
    let held = false;
    let requests = 0;

    api.storage.sync.get = async (...args) => {
      if (!held && Array.isArray(args[0]) && args[0].includes('credentials')) {
        held = true;
        readStarted.resolve();
        await releaseRead.promise;
      }
      return originalGet(...args);
    };
    api.setFetchHandler(async () => {
      requests += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ isPro: true })
      };
    });

    const activation = send({
      type: 'activate_pro_license',
      licenseKey: 'BD-DELAYED-READ'
    });
    await readStarted.promise;
    const logout = await send({ type: 'logout_pro' });
    assert.equal(logout.success, true);

    releaseRead.resolve();
    const completed = await activation;

    assert.equal(completed.success, false);
    assert.equal(completed.code, 'activation_superseded');
    assert.equal(requests, 0);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, null);
    assert.equal(api.contextMenuPresent, false);
  }, { supportsWindows: false });
});

test('a newer verified activation supersedes an older response without exposing either key', async () => {
  await withWorker(async ({ api, send }) => {
    const requests = [];
    const firstStarted = createDeferred();
    const bothStarted = createDeferred();
    api.setFetchHandler(async (_url, options) => {
      const response = createDeferred();
      requests.push({ key: JSON.parse(options.body).key, response });
      if (requests.length === 1) firstStarted.resolve();
      if (requests.length === 2) bothStarted.resolve();
      return response.promise;
    });

    const first = send({ type: 'activate_pro_license', licenseKey: 'BD-FIRST-KEY' });
    await firstStarted.promise;
    const second = send({ type: 'activate_pro_license', licenseKey: 'BD-SECOND-KEY' });
    await bothStarted.promise;

    const latest = requests.find(request => request.key === 'BD-SECOND-KEY');
    latest.response.resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: true, expiryDate: '2028-01-01' })
    });
    const secondResult = await second;

    const older = requests.find(request => request.key === 'BD-FIRST-KEY');
    older.response.resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: true, expiryDate: '2027-01-01' })
    });
    const firstResult = await first;

    assert.deepEqual(secondResult, { success: true, isPro: true });
    assert.equal(firstResult.success, false);
    assert.equal(firstResult.code, 'activation_superseded');
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-SECOND-KEY');
    assert.equal(api.storage.sync.data.credentials.expiryDate, '2028-01-01');
    assert.equal(JSON.stringify(secondResult).includes('BD-SECOND-KEY'), false);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('manual activation takes priority over a later no-key force sync', async () => {
  await withWorker(async ({ api, send }) => {
    const requestStarted = createDeferred();
    const candidateResponse = createDeferred();
    const requestedKeys = [];
    api.setFetchHandler(async (_url, options) => {
      requestedKeys.push(JSON.parse(options.body).key);
      requestStarted.resolve();
      return candidateResponse.promise;
    });

    const activation = send({
      type: 'activate_pro_license',
      licenseKey: 'BD-CANDIDATE-KEY'
    });
    await requestStarted.promise;

    const sync = await send({ type: 'force_sync' });
    assert.equal(sync.success, true);
    assert.equal(sync.isPro, false);
    assert.equal(sync.reason, 'activation_in_progress');
    assert.deepEqual(requestedKeys, ['BD-CANDIDATE-KEY']);

    candidateResponse.resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: true, expiryDate: '2028-02-01' })
    });
    const activated = await activation;

    assert.deepEqual(activated, { success: true, isPro: true });
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-CANDIDATE-KEY');
    assert.equal(api.storage.sync.data.credentials.expiryDate, '2028-02-01');
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('manual activation takes priority over later daily verification of an old key', async () => {
  await withWorker(async ({ api, alarm, send }) => {
    const requestStarted = createDeferred();
    const candidateResponse = createDeferred();
    const requestedKeys = [];
    api.setFetchHandler(async (_url, options) => {
      requestedKeys.push(JSON.parse(options.body).key);
      requestStarted.resolve();
      return candidateResponse.promise;
    });

    const activation = send({
      type: 'activate_pro_license',
      licenseKey: 'BD-REPLACEMENT-KEY'
    });
    await requestStarted.promise;

    await alarm({ name: 'check_pro_expiry' });
    assert.deepEqual(requestedKeys, ['BD-REPLACEMENT-KEY']);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');

    candidateResponse.resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: true, expiryDate: '2028-03-01' })
    });
    const activated = await activation;

    assert.deepEqual(activated, { success: true, isPro: true });
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-REPLACEMENT-KEY');
    assert.equal(api.storage.sync.data.credentials.expiryDate, '2028-03-01');
    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
  }, { supportsWindows: false });
});

test('verified activation and logout preserve genuine legacy access and its active Rule List', async () => {
  await withWorker(async ({ api, send }) => {
    const activated = await send({
      type: 'activate_pro_license',
      licenseKey: 'BD-LEGACY-VERIFIED'
    });
    assert.equal(activated.success, true);
    assert.equal(api.storage.sync.data.credentials.isLegacyUser, true);

    const loggedOut = await send({
      type: 'logout_pro',
      subscriptionData: {
        isLegacyUser: false,
        installationDate: '2026-08-01T00:00:00.000Z'
      }
    });

    assert.equal(loggedOut.success, true);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.sync.data.credentials.isLegacyUser, true);
    assert.equal(api.storage.sync.data.credentials.installationDate, '2025-12-01T00:00:00.000Z');
    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
    assert.equal(api.contextMenuPresent, true);
  }, {
    credentials: {
      isPro: false,
      licenseKey: null,
      isLegacyUser: true,
      installationDate: '2025-12-01T00:00:00.000Z'
    },
    supportsWindows: false
  });
});

test('successful category toggles reach the outgoing telemetry payload exactly once', async () => {
  const privateRule = makeFocusRule(501, 'general', {
    blockURL: 'private-category.example'
  });

  for (const supportsWindows of [true, false]) {
    await withWorker(async ({ api, send }) => {
      const requests = [];
      api.setFetchHandler(async (url, options) => {
        requests.push({ url, options, payload: JSON.parse(options.body) });
        return { ok: true, status: 202, json: async () => ({ ok: true }) };
      });

      const disabled = await send({
        type: 'rules:toggleCategory',
        payload: { category: 'social' }
      });
      assert.equal(disabled.success, true);
      assert.deepEqual(api.storage.local.data.ruleLists[0].disabledCategories, ['social']);
      assert.equal(getTelemetryCounter(api, 'category_toggled'), 1);

      const enabled = await send({
        type: 'rules:toggleCategory',
        payload: { category: 'social' }
      });
      assert.equal(enabled.success, true);
      assert.deepEqual(api.storage.local.data.ruleLists[0].disabledCategories, []);
      assert.equal(getTelemetryCounter(api, 'category_toggled'), 2);

      const flushed = await send({ type: 'telemetry:flush', force: true });
      assert.equal(flushed.success, true);
      assert.equal(flushed.result.success, true);
      assert.equal(flushed.result.sent, true);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, 'https://blockdistraction.com/api/telemetry');
      assert.equal(requests[0].options.method, 'POST');
      assert.deepEqual(requests[0].payload.batches.map(batch => batch.counters), [
        { category_toggled: 2 }
      ]);
      assert.equal(JSON.stringify(requests[0].payload).includes('private-category.example'), false);
      assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
      assert.equal(api.windows !== undefined, supportsWindows);
    }, {
      local: {
        activeRuleListId: 'general',
        rules: [privateRule],
        telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
      },
      supportsWindows
    });
  }
});

test('category toggles without effective consent never create or deliver telemetry', async () => {
  await withWorker(async ({ api, send }) => {
    api.permissions.getAll = async () => ({ data_collection: [] });
    let fetchCalls = 0;
    api.setFetchHandler(async () => {
      fetchCalls += 1;
      return { ok: true, status: 202, json: async () => ({ ok: true }) };
    });

    const toggled = await send({
      type: 'rules:toggleCategory',
      payload: { category: 'social' }
    });
    const flushed = await send({ type: 'telemetry:flush', force: true });

    assert.equal(toggled.success, true);
    assert.deepEqual(api.storage.local.data.ruleLists[0].disabledCategories, ['social']);
    assert.equal(getTelemetryCounter(api, 'category_toggled'), 0);
    assert.deepEqual(flushed.result, {
      success: true,
      sent: false,
      reason: 'disabled'
    });
    assert.equal(fetchCalls, 0);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: false, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('category telemetry follows the correct platform consent source when stored and native decisions disagree', async () => {
  for (const { permissionGranted, storedEnabled, expectedCounter } of [
    {
      permissionGranted: false,
      storedEnabled: true,
      expectedCounter: TEST_FIREFOX_ANDROID ? 0 : 1
    },
    {
      permissionGranted: true,
      storedEnabled: false,
      expectedCounter: TEST_FIREFOX_ANDROID ? 1 : 0
    },
    {
      permissionGranted: null,
      storedEnabled: true,
      expectedCounter: TEST_FIREFOX_ANDROID ? 0 : 1
    }
  ]) {
    await withWorker(async ({ api, send }) => {
      api.permissions.getAll = async () => {
        if (permissionGranted === null) {
          throw new Error('Firefox data-collection permission is unavailable');
        }
        return {
          data_collection: permissionGranted ? ['technicalAndInteraction'] : []
        };
      };
      const requests = [];
      api.setFetchHandler(async (_url, options) => {
        requests.push(JSON.parse(options.body));
        return { ok: true, status: 202, json: async () => ({ ok: true }) };
      });

      const toggled = await send({
        type: 'rules:toggleCategory',
        payload: { category: 'social' }
      });
      assert.equal(toggled.success, true);
      assert.equal(getTelemetryCounter(api, 'category_toggled'), expectedCounter);

      const flushed = await send({ type: 'telemetry:flush', force: true });
      assert.equal(flushed.result.sent, expectedCounter === 1);
      assert.equal(requests.length, expectedCounter);
      if (expectedCounter === 1) {
        assert.equal(requests[0].batches[0].counters.category_toggled, 1);
      } else {
        assert.equal(flushed.result.reason, 'disabled');
      }
      assert.equal(api.windows, undefined);
    }, {
      local: {
        activeRuleListId: 'general',
        telemetryConsent: { version: 1, enabled: storedEnabled, decidedAt: 1 }
      },
      supportsWindows: false
    });
  }
});

test('a rejected Free category toggle cannot increment or deliver a successful-action counter', async () => {
  await withWorker(async ({ api, send }) => {
    let fetchCalls = 0;
    api.setFetchHandler(async () => {
      fetchCalls += 1;
      return { ok: true, status: 202, json: async () => ({ ok: true }) };
    });

    const rejected = await send({
      type: 'rules:toggleCategory',
      payload: { category: 'social' }
    });
    const flushed = await send({ type: 'telemetry:flush', force: true });

    assert.equal(rejected.success, false);
    assert.equal(rejected.error.code, 'pro_required');
    assert.deepEqual(api.storage.local.data.ruleLists[0].disabledCategories, []);
    assert.equal(getTelemetryCounter(api, 'category_toggled'), 0);
    assert.equal(flushed.result.sent, false);
    assert.equal(flushed.result.reason, 'empty');
    assert.equal(fetchCalls, 0);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('failed category telemetry delivery retries its original batch without using the minute watchdog', async () => {
  await withWorker(async ({ api, alarm, send }) => {
    const requests = [];
    api.setFetchHandler(async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return requests.length === 1
        ? { ok: false, status: 503, json: async () => ({ ok: false }) }
        : { ok: true, status: 202, json: async () => ({ ok: true }) };
    });

    const toggled = await send({
      type: 'rules:toggleCategory',
      payload: { category: 'social' }
    });
    assert.equal(toggled.success, true);

    const failed = await send({ type: 'telemetry:flush', force: true });
    assert.equal(failed.result.success, false);
    assert.equal(failed.result.status, 503);
    assert.equal(getTelemetryCounter(api, 'category_toggled'), 1);
    assert.equal(api.alarmValues.has('telemetry_retry'), true);

    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(requests.length, 1);
    assert.equal(getTelemetryCounter(api, 'category_toggled'), 1);

    const retried = await send({ type: 'telemetry:flush', force: true });
    assert.equal(retried.result.success, true);
    assert.equal(retried.result.sent, true);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].batches[0].counters.category_toggled, 1);
    assert.equal(requests[1].batches[0].counters.category_toggled, 1);
    assert.equal(requests[0].batches[0].deliveryId, requests[1].batches[0].deliveryId);
    assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
    assert.equal(api.alarmValues.has('telemetry_retry'), false);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('a category toggle during an in-flight flush remains pending for the next delivery', async () => {
  await withWorker(async ({ api, send }) => {
    const uploadStarted = createDeferred();
    const acceptUpload = createDeferred();
    const requests = [];
    api.setFetchHandler(async (_url, options) => {
      requests.push(JSON.parse(options.body));
      if (requests.length === 1) {
        uploadStarted.resolve();
        return acceptUpload.promise;
      }
      return { ok: true, status: 202, json: async () => ({ ok: true }) };
    });

    const firstToggle = await send({
      type: 'rules:toggleCategory',
      payload: { category: 'social' }
    });
    assert.equal(firstToggle.success, true);

    const firstFlush = send({ type: 'telemetry:flush', force: true });
    await uploadStarted.promise;

    const secondToggle = await send({
      type: 'rules:toggleCategory',
      payload: { category: 'social' }
    });
    assert.equal(secondToggle.success, true);
    assert.equal(getTelemetryCounter(api, 'category_toggled'), 2);

    acceptUpload.resolve({ ok: true, status: 202, json: async () => ({ ok: true }) });
    const firstResult = await firstFlush;
    assert.equal(firstResult.result.success, true);
    assert.equal(getTelemetryCounter(api, 'category_toggled'), 1);

    const secondResult = await send({ type: 'telemetry:flush', force: true });
    assert.equal(secondResult.result.success, true);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map(payload => payload.batches[0].counters), [
      { category_toggled: 1 },
      { category_toggled: 1 }
    ]);
    assert.notEqual(requests[0].batches[0].deliveryId, requests[1].batches[0].deliveryId);
    assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('a rejected category telemetry write cannot undo an already committed category mutation', async () => {
  const rule = makeFocusRule(502, 'general', {
    blockURL: 'committed-category.example'
  });

  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.dynamicRules.map(item => item.id), [502]);

    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => Object.hasOwn(values, 'telemetryBuckets')
      ? Promise.reject(new Error('category telemetry storage unavailable'))
      : originalSet(values, callback);

    const toggled = await send({
      type: 'rules:toggleCategory',
      payload: { category: 'social' }
    });

    assert.equal(toggled.success, true);
    assert.deepEqual(api.storage.local.data.ruleLists[0].disabledCategories, ['social']);
    assert.deepEqual(api.dynamicRules, []);
    assert.equal(getTelemetryCounter(api, 'category_toggled'), 0);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [rule],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('minute watchdog preserves checks without rewriting unchanged inactive storage', async () => {
  await withWorker(async ({ api, alarm }) => {
    let permissionChecks = 0;
    let dnrReads = 0;
    const localWrites = [];
    const originalPermissionCheck = api.permissions.contains;
    const originalDnrRead = api.declarativeNetRequest.getDynamicRules;
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.permissions.contains = async (...args) => {
      permissionChecks++;
      return originalPermissionCheck(...args);
    };
    api.declarativeNetRequest.getDynamicRules = async (...args) => {
      dnrReads++;
      return originalDnrRead(...args);
    };
    api.storage.local.set = (values, callback) => {
      localWrites.push(Object.keys(values));
      return originalSet(values, callback);
    };

    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
    localWrites.length = 0;

    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(localWrites, []);
    assert.equal(permissionChecks, 2);
    assert.equal(dnrReads, 2);
  }, { supportsWindows: false });
});

test('windowless watchdog checks stable active rules without rescanning every open tab', async () => {
  const rule = makeFocusRule(31, 'general', { blockURL: 'blocked.example' });
  await withWorker(async ({ api, alarm }) => {
    api.tabs.values.push({ id: 3, url: 'https://safe.example/' });
    const fullQueries = countFullTabQueries(api);
    let permissionChecks = 0;
    let dnrReads = 0;
    const writes = [];
    const originalPermissionCheck = api.permissions.contains;
    const originalDnrRead = api.declarativeNetRequest.getDynamicRules;
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.permissions.contains = async (...args) => {
      permissionChecks += 1;
      return originalPermissionCheck(...args);
    };
    api.declarativeNetRequest.getDynamicRules = async (...args) => {
      dnrReads += 1;
      return originalDnrRead(...args);
    };
    api.storage.local.set = (values, callback) => {
      writes.push(Object.keys(values));
      return originalSet(values, callback);
    };

    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(fullQueries(), 1);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [31]);
    writes.length = 0;
    permissionChecks = 0;
    dnrReads = 0;

    await alarm({ name: 'update_scheduled_rules' });
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(fullQueries(), 1);
    assert.equal(permissionChecks, 2);
    assert.equal(dnrReads, 2);
    assert.deepEqual(writes, []);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [31]);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules: [rule], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless watchdog repairs missing DNR protection and closes matching existing tabs', async () => {
  const rule = makeFocusRule(32, 'general', { blockURL: 'blocked.example' });
  await withWorker(async ({ api, alarm }) => {
    api.tabs.values.push({ id: 4, url: 'https://safe.example/' });
    const fullQueries = countFullTabQueries(api);
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(fullQueries(), 1);

    api.dynamicRules = [];
    api.tabs.values.push({ id: 5, url: 'https://blocked.example/watch' });
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(fullQueries(), 3);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [32]);
    assert.deepEqual(api.removedTabs, [5]);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules: [rule], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless watchdog protects OAuth and project tabs while blocking matching real sites', async () => {
  const rules = [
    makeFocusRule(81, 'general', { blockURL: 'yout' }),
    makeFocusRule(82, 'general', { blockURL: 'goog' }),
    makeFocusRule(83, 'general', { blockURL: 'block' }),
    makeFocusRule(84, 'general', { blockURL: 'markdigital' })
  ];
  rules[0].redirectURL = 'https://example.org/focus';

  await withWorker(async ({ api, alarm }) => {
    api.tabs.values.push(
      { id: 101, url: 'https://accounts.youtube.com/accounts/SetSID' },
      { id: 102, url: 'https://m.youtube.com/watch?v=1' },
      { id: 103, url: 'https://accounts.google.com/o/oauth2/auth' },
      { id: 104, url: 'https://www.google.com/search?q=test' },
      { id: 105, url: 'https://blockdistraction.com/login.html' },
      { id: 106, url: 'https://blocking.example/' },
      { id: 107, url: 'https://markdigital.cc/' },
      { id: 108, url: 'https://markdigital.com/' }
    );

    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(api.removedTabs, [102, 104, 106, 108]);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [81, 82, 83, 84]);
    for (const browserRule of api.dynamicRules) {
      assert.deepEqual(
        browserRule.condition.excludedRequestDomains,
        [...getProtectedRequestDomains()]
      );
    }
    const customRedirect = new URL(api.dynamicRules[0].action.redirect.url);
    assert.equal(customRedirect.pathname, '/redirect.html');
    assert.equal(customRedirect.searchParams.get('to'), 'https://example.org/focus');
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules, activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless watchdog upgrades old DNR rules without closing the OAuth popup', async () => {
  const rule = makeFocusRule(84, 'general', { blockURL: 'yout' });

  await withWorker(async ({ api, alarm }) => {
    api.tabs.values.push({ id: 111, url: 'https://safe.example/' });
    const fullQueries = countFullTabQueries(api);
    await alarm({ name: 'update_scheduled_rules' });

    const stale = structuredClone(api.dynamicRules[0]);
    delete stale.condition.excludedRequestDomains;
    api.dynamicRules = [stale];
    api.tabs.values.push(
      { id: 112, url: 'https://accounts.youtube.com/accounts/SetSID' },
      { id: 113, url: 'https://youtube.com/watch?v=1' }
    );
    const initialUpdates = api.dnrUpdates.length;

    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(api.dnrUpdates[initialUpdates].removeRuleIds, [84]);
    assert.deepEqual(
      api.dnrUpdates[initialUpdates].addRules[0].condition.excludedRequestDomains,
      [...getProtectedRequestDomains()]
    );
    assert.deepEqual(api.removedTabs, [113]);
    assert.equal(fullQueries(), 3);

    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.dnrUpdates.length, initialUpdates + 1);
    assert.equal(fullQueries(), 3);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules: [rule], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless startup repairs old DNR exclusions before reconciling protected tabs', async () => {
  const rule = makeFocusRule(85, 'general', { blockURL: 'yout' });

  await withWorker(async ({ api, alarm, startup }) => {
    api.tabs.values.push({ id: 121, url: 'https://safe.example/' });
    await alarm({ name: 'update_scheduled_rules' });

    const stale = structuredClone(api.dynamicRules[0]);
    delete stale.condition.excludedRequestDomains;
    api.dynamicRules = [stale];
    api.tabs.values.push(
      { id: 122, url: 'https://accounts.youtube.com/accounts/SetSID' },
      { id: 123, url: 'https://m.youtube.com/watch?v=1' }
    );

    await startup();

    assert.deepEqual(api.removedTabs, [123]);
    assert.deepEqual(
      api.dynamicRules[0].condition.excludedRequestDomains,
      [...getProtectedRequestDomains()]
    );
    assert.equal(api.windows, undefined);
  }, {
    local: {
      rules: [rule],
      activeRuleListId: 'general',
      lastCheck: Date.now()
    },
    supportsWindows: false
  });
});

test('windowless worker rejects direct OAuth targets while allowing the yout shortcut', async () => {
  await withWorker(async ({ api, send }) => {
    for (const blockURL of ['accounts.google.com', 'accounts.youtube.com']) {
      const rejected = await send({
        type: 'rules:add',
        payload: { blockURL, redirectURL: '', category: 'social' }
      });

      assert.equal(rejected.success, false);
      assert.equal(rejected.error.code, 'validation_failed');
      assert.equal(rejected.error.validationErrors.includes('blockurl_restrict'), true);
    }

    const accepted = await send({
      type: 'rules:add',
      payload: { blockURL: 'yout', redirectURL: '', category: 'social' }
    });

    assert.equal(accepted.success, true);
    assert.equal(api.dynamicRules[0].condition.urlFilter, '||yout');
    assert.equal(
      api.dynamicRules[0].condition.excludedRequestDomains.includes('accounts.youtube.com'),
      true
    );
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless watchdog enforces a newly exhausted Daily Limit instead of skipping tab cleanup', async () => {
  const rule = makeDailyLimitRule(33, 'general', {
    blockURL: 'limited.example',
    minutes: 1
  });
  await withWorker(async ({ api, alarm }) => {
    api.tabs.values.push({ id: 6, url: 'https://safe.example/' });
    const fullQueries = countFullTabQueries(api);
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(fullQueries(), 0);
    assert.deepEqual(api.dynamicRules, []);

    api.storage.local.data.dailyRuleUsage = {
      version: 2,
      date: getLocalDateKey(),
      usageSeconds: { '33:general': 60 },
      lastSample: null
    };
    api.tabs.values.push({ id: 7, url: 'https://limited.example/watch' });
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(fullQueries(), 2);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [33]);
    assert.deepEqual(api.removedTabs, [7]);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules: [rule], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless watchdog closes tabs when a previously disabled category becomes active', async () => {
  const rule = makeFocusRule(34, 'general', { blockURL: 'social.example' });
  await withWorker(async ({ api, alarm }) => {
    api.tabs.values.push(
      { id: 8, url: 'https://safe.example/' },
      { id: 9, url: 'https://social.example/feed' }
    );
    const fullQueries = countFullTabQueries(api);
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(fullQueries(), 0);
    assert.deepEqual(api.dynamicRules, []);

    api.storage.local.data.ruleLists[0].disabledCategories = [];
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(fullQueries(), 2);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [34]);
    assert.deepEqual(api.removedTabs, [9]);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      rules: [rule],
      activeRuleListId: 'general',
      ruleLists: [{ id: 'general', name: 'General', disabledCategories: ['social'] }]
    },
    supportsWindows: false
  });
});

test('windowless watchdog enforces a newly selected Rule List before suppressing stable scans', async () => {
  const rule = makeFocusRule(37, 'list-1', { blockURL: 'study.example' });
  await withWorker(async ({ api, alarm }) => {
    api.tabs.values.push(
      { id: 16, url: 'https://safe.example/' },
      { id: 17, url: 'https://study.example/session' }
    );
    const fullQueries = countFullTabQueries(api);
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(fullQueries(), 0);
    assert.deepEqual(api.dynamicRules, []);

    api.storage.local.data.activeRuleListId = 'list-1';
    await alarm({ name: 'update_scheduled_rules' });
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(fullQueries(), 2);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [37]);
    assert.deepEqual(api.removedTabs, [17]);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules: [rule], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless startup still reconciles existing blocked tabs when DNR is already current', async () => {
  const rule = makeFocusRule(35, 'general', { blockURL: 'startup.example' });
  await withWorker(async ({ api, alarm, startup }) => {
    api.tabs.values.push({ id: 10, url: 'https://safe.example/' });
    const fullQueries = countFullTabQueries(api);
    await alarm({ name: 'update_scheduled_rules' });
    const initialQueries = fullQueries();
    api.tabs.values.push({ id: 11, url: 'https://startup.example/page' });

    await startup();

    assert.equal(fullQueries() > initialQueries, true);
    assert.equal(api.removedTabs.includes(11), true);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [35]);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      rules: [rule],
      activeRuleListId: 'general',
      lastCheck: Date.now()
    },
    supportsWindows: false
  });
});

test('windowless Focus startup still closes blocked tabs when active browser rules are unchanged', async () => {
  const rule = makeFocusRule(36, 'general', { blockURL: 'focus.example' });
  await withWorker(async ({ api, alarm, send }) => {
    api.tabs.values.push({ id: 12, url: 'https://safe.example/' });
    const fullQueries = countFullTabQueries(api);
    await alarm({ name: 'update_scheduled_rules' });
    const initialQueries = fullQueries();
    api.tabs.values.push({ id: 13, url: 'https://focus.example/watch' });

    const response = await send({ type: 'start_focus_session', duration: 25 });

    assert.equal(response.success, true);
    assert.equal(fullQueries() > initialQueries, true);
    assert.equal(api.removedTabs.includes(13), true);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [36]);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules: [rule], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless rule creation still immediately reconciles matching existing tabs', async () => {
  await withWorker(async ({ api, send }) => {
    api.tabs.values.push(
      { id: 14, url: 'https://safe.example/' },
      { id: 15, url: 'https://created.example/' }
    );
    const fullQueries = countFullTabQueries(api);

    const response = await send({
      type: 'rules:add',
      payload: {
        blockURL: 'created.example',
        redirectURL: '',
        category: 'social'
      }
    });

    assert.equal(response.success, true);
    assert.equal(fullQueries(), 2);
    assert.deepEqual(api.removedTabs, [15]);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [response.rule.id]);
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless worker imports thousands of inactive rules without exhausting active DNR capacity', async () => {
  await withWorker(async ({ api, send }) => {
    const archived = Array.from({ length: 1_500 }, (_, index) => ({
      blockURL: `archive-${index}.example`,
      redirectURL: '',
      category: 'social',
      listId: 'list-1'
    }));

    const response = await send({
      type: 'rules:replaceAll',
      payload: {
        rules: [
          ...archived,
          { blockURL: 'active.example', redirectURL: '', category: 'social' }
        ],
        ruleLists: [
          { id: 'general', name: 'General', disabledCategories: [] },
          { id: 'list-1', name: 'Archive', disabledCategories: [] }
        ],
        activeRuleListId: 'general'
      }
    });

    assert.equal(response.success, true);
    assert.equal(api.storage.local.data.rules.length, 1_501);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.deepEqual(api.dynamicRules.map(item => item.id), [1_501]);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general' },
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('windowless worker rejects malformed imported rule entries without changing stored state', async () => {
  const original = makeFocusRule(38, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const protectedRules = structuredClone(api.dynamicRules);

    const response = await send({
      type: 'rules:replaceAll',
      payload: {
        rules: [{ blockURL: 'replacement.example', redirectURL: '' }, null],
        settings: { mode: 'strict' }
      }
    });

    assert.equal(response.success, false);
    assert.equal(response.error.code, 'invalid_import');
    assert.match(response.error.message, /rules\[1\] must be an object/);
    assert.deepEqual(api.storage.local.data.rules, [original]);
    assert.equal(api.storage.sync.data.settings.mode, 'normal');
    assert.deepEqual(api.dynamicRules, protectedRules);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules: [original], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless workers reject excess unsafe DNR rules without changing stored or browser rules', async () => {
  await withWorker(async ({ api, send }) => {
    const first = await send({
      type: 'rules:add',
      payload: { blockURL: 'first.example', redirectURL: '', category: 'social' }
    });
    const second = await send({
      type: 'rules:add',
      payload: { blockURL: 'second.example', redirectURL: '', category: 'social' }
    });

    assert.equal(first.success, true);
    assert.equal(second.success, false);
    assert.equal(second.error.code, 'dnr_rule_limit_reached');
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.blockURL), ['first.example']);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [first.rule.id]);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general' },
    dnrLimits: {
      MAX_NUMBER_OF_DYNAMIC_RULES: 10,
      MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1
    },
    supportsWindows: false
  });
});

test('Free users can delete at browser DNR capacity and immediately add a replacement', async () => {
  await withWorker(async ({ api, send }) => {
    const first = await send({
      type: 'rules:add',
      payload: { blockURL: 'first.example', redirectURL: '', category: 'social' }
    });
    const rejected = await send({
      type: 'rules:add',
      payload: { blockURL: 'over-limit.example', redirectURL: '', category: 'social' }
    });
    const deleted = await send({
      type: 'rules:removeAssignment',
      payload: { ruleId: first.rule.id, listId: 'general' }
    });
    const replacement = await send({
      type: 'rules:add',
      payload: { blockURL: 'replacement.example', redirectURL: '', category: 'social' }
    });

    assert.equal(first.success, true);
    assert.equal(rejected.error.code, 'dnr_rule_limit_reached');
    assert.equal(deleted.success, true);
    assert.equal(replacement.success, true);
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.blockURL), ['replacement.example']);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [replacement.rule.id]);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' },
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('nineteen preserved custom-profile rules consume neither Free nor active DNR capacity', async () => {
  const preserved = Array.from({ length: 19 }, (_, index) =>
    makeFocusRule(index + 1, 'list-1', {
      blockURL: `study-${index + 1}.example`
    })
  );
  await withWorker(async ({ api, send }) => {
    const response = await send({
      type: 'rules:add',
      payload: { blockURL: 'free-general.example', redirectURL: '', category: 'social' }
    });

    assert.equal(response.success, true);
    assert.equal(api.storage.local.data.rules.length, 20);
    assert.equal(response.rule.id, 20);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [20]);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general', rules: preserved },
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('windowless diagnostics expose active redirect counts and browser DNR budgets', async () => {
  await withWorker(async ({ api, send }) => {
    const added = await send({
      type: 'rules:add',
      payload: { blockURL: 'diagnostic.example', redirectURL: '', category: 'social' }
    });
    const response = await send({ type: 'diagnostics:getReport' });

    assert.equal(added.success, true);
    assert.equal(response.success, true);
    assert.equal(response.report.dnr.expectedUnsafeCount, 1);
    assert.equal(response.report.dnr.maxDynamicRules, 8);
    assert.equal(response.report.dnr.maxUnsafeDynamicRules, 2);
    assert.equal(response.report.dnr.withinCapacity, true);
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general' },
    dnrLimits: {
      MAX_NUMBER_OF_DYNAMIC_RULES: 8,
      MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 2
    },
    supportsWindows: false
  });
});

test('worker rejects oversized imported profiles before changing sync settings or local state', async () => {
  const original = makeFocusRule(10, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send }) => {
    const response = await send({
      type: 'rules:replaceAll',
      payload: {
        rules: [
          { blockURL: 'one.example', redirectURL: '', listId: 'list-1' },
          { blockURL: 'two.example', redirectURL: '', listId: 'list-1' }
        ],
        ruleLists: [
          { id: 'general', name: 'General', disabledCategories: [] },
          { id: 'list-1', name: 'Study', disabledCategories: [] }
        ],
        activeRuleListId: 'list-1',
        settings: { mode: 'strict' }
      }
    });

    assert.equal(response.success, false);
    assert.equal(response.error.code, 'dnr_rule_limit_reached');
    assert.deepEqual(api.storage.local.data.rules, [original]);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.equal(api.storage.sync.data.settings.mode, 'normal');
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general', rules: [original] },
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('worker aborts an import before changing local rules when sync settings cannot be saved', async () => {
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.sync.set.bind(api.storage.sync);
    api.storage.sync.set = (values, callback) => Object.hasOwn(values, 'settings')
      ? Promise.reject(new Error('sync settings unavailable'))
      : originalSet(values, callback);

    const response = await send({
      type: 'rules:replaceAll',
      payload: {
        rules: [{ blockURL: 'imported.example', redirectURL: '', category: 'social' }],
        settings: { mode: 'strict' }
      }
    });

    assert.equal(response.success, false);
    assert.match(response.error.message, /sync settings unavailable/);
    assert.equal(api.storage.sync.data.settings.mode, 'normal');
    assert.deepEqual(api.storage.local.data.rules || [], []);
    assert.deepEqual(api.dynamicRules, []);
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless workers synchronize committed assignment edits after Daily Limit remap failure', async () => {
  const original = makeFocusRule(21, 'list-1', { blockURL: 'moved.example' });
  await withWorker(async ({ api, send }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let rejectedRemap = false;
    api.storage.local.get = (keys, callback) => {
      if (!rejectedRemap && api.storage.local.data.rules[0].assignments[0].listId === 'general' &&
          Array.isArray(keys) &&
          keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) {
        rejectedRemap = true;
        return Promise.reject(new Error('Daily Limit remap unavailable'));
      }
      return originalGet(keys, callback);
    };

    const response = await send({
      type: 'rules:update',
      payload: {
        ruleId: 21,
        assignmentListId: 'list-1',
        blockURL: 'moved.example',
        redirectURL: '',
        category: 'social',
        assignment: { listId: 'general', blockingMode: 'always' }
      }
    });

    assert.equal(rejectedRemap, true);
    assert.equal(response.success, true);
    assert.equal(response.dailyUsageSyncPending, true);
    assert.equal(api.storage.local.data.rules[0].assignments[0].listId, 'general');
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [21]);
    assert.equal(api.windows, undefined);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], 90);
  }, {
    local: { activeRuleListId: 'general', rules: [original],
      dailyRuleUsage: { version: 2, date: getLocalDateKey(),
        usageSeconds: { '21:list-1': 90 }, lastSample: null } },
    supportsWindows: false
  });
});

test('windowless workers preserve 840 accumulated seconds when journal recovery reads fail', async () => {
  const original = makeDailyLimitRule(21, 'list-1', {
    blockURL: 'moved.example',
    minutes: 10
  });
  const now = new Date();
  await withWorker(async ({ api, alarm, send }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    const originalSet = api.storage.local.set.bind(api.storage.local);
    const localWrites = [];
    let rejectRecovery = true;
    api.storage.local.get = (keys, callback) => {
      if (rejectRecovery && Array.isArray(keys) &&
        keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) {
        return Promise.reject(new Error('temporary Daily Limit recovery read failure'));
      }
      return originalGet(keys, callback);
    };
    api.storage.local.set = (values, callback) => {
      localWrites.push(structuredClone(values));
      return originalSet(values, callback);
    };

    const response = await send({
      type: 'rules:update',
      payload: {
        ruleId: 21,
        assignmentListId: 'list-1',
        blockURL: 'moved.example',
        redirectURL: '',
        category: 'social',
        assignment: {
          listId: 'general',
          blockingMode: 'daily_limit',
          dailyLimit: { minutes: 10 }
        }
      }
    });

    assert.equal(response.success, true);
    assert.equal(response.dailyUsageSyncPending, true);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:list-1'], 840);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['21:general'], undefined);
    assert.equal(api.storage.local.data.pendingDailyUsageRemaps.length, 1);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [21]);
    assert.equal(localWrites.some(write =>
      Array.isArray(write.rules) && Array.isArray(write.pendingDailyUsageRemaps)
    ), true);

    rejectRecovery = false;
    localWrites.length = 0;
    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '21:general': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [21]);
    assert.equal(localWrites.filter(write =>
      Object.hasOwn(write, 'dailyRuleUsage') && Object.hasOwn(write, 'pendingDailyUsageRemaps')
    ).length, 1);

    localWrites.length = 0;
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(localWrites, []);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [original],
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(now),
        usageSeconds: { '21:list-1': 840 },
        lastSample: null
      }
    },
    supportsWindows: false
  });
});

test('windowless workers retain the journal when Daily Limit recovery writes fail', async () => {
  const original = makeDailyLimitRule(22, 'list-1', { blockURL: 'write-failure.example' });
  await withWorker(async ({ api, alarm, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let rejectRecovery = true;
    api.storage.local.set = (values, callback) => {
      if (rejectRecovery && Array.isArray(values.pendingDailyUsageRemaps) &&
        values.pendingDailyUsageRemaps.length === 0) {
        return Promise.reject(new Error('temporary Daily Limit recovery write failure'));
      }
      return originalSet(values, callback);
    };

    const response = await send({
      type: 'rules:update',
      payload: {
        ruleId: 22,
        assignmentListId: 'list-1',
        blockURL: 'write-failure.example',
        redirectURL: '',
        category: 'social',
        assignment: {
          listId: 'general',
          blockingMode: 'daily_limit',
          dailyLimit: { minutes: 10 }
        }
      }
    });

    assert.equal(response.success, true);
    assert.equal(response.dailyUsageSyncPending, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '22:list-1': 840 });
    assert.equal(api.storage.local.data.pendingDailyUsageRemaps.length, 1);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [22]);

    rejectRecovery = false;
    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '22:general': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [22]);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [original],
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(),
        usageSeconds: { '22:list-1': 840 },
        lastSample: null
      }
    },
    supportsWindows: false
  });
});

test('splitting a shared Daily Limit target preserves its accumulated usage and browser block', async () => {
  const original = makeDailyLimitRule(51, 'list-1', {
    blockURL: 'shared.example',
    minutes: 10
  });
  original.assignments.unshift(makeFocusRule(51, 'general').assignments[0]);
  await withWorker(async ({ api, alarm, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let rejectRecovery = true;
    api.storage.local.set = (values, callback) => {
      if (rejectRecovery && Array.isArray(values.pendingDailyUsageRemaps) &&
        values.pendingDailyUsageRemaps.length === 0) {
        return Promise.reject(new Error('split usage recovery is unavailable'));
      }
      return originalSet(values, callback);
    };

    const response = await send({
      type: 'rules:update',
      payload: {
        ruleId: 51,
        assignmentListId: 'list-1',
        blockURL: 'split.example',
        redirectURL: '',
        category: 'social',
        assignment: {
          listId: 'list-1',
          blockingMode: 'daily_limit',
          dailyLimit: { minutes: 10 }
        }
      }
    });

    assert.equal(response.success, true);
    assert.equal(response.targetSplit, true);
    assert.equal(response.dailyUsageSyncPending, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '51:list-1': 840 });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [response.rule.id]);

    rejectRecovery = false;
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { [`${response.rule.id}:list-1`]: 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'list-1',
      rules: [original],
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(),
        usageSeconds: { '51:list-1': 840 },
        lastSample: null
      }
    },
    supportsWindows: false
  });
});

test('merging a Daily Limit target into another rule preserves the old rule usage', async () => {
  const source = makeDailyLimitRule(61, 'list-1', {
    blockURL: 'source.example',
    minutes: 10
  });
  const destination = makeFocusRule(62, 'general', {
    blockURL: 'destination.example'
  });
  await withWorker(async ({ api, alarm, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let rejectRecovery = true;
    api.storage.local.set = (values, callback) => {
      if (rejectRecovery && Array.isArray(values.pendingDailyUsageRemaps) &&
        values.pendingDailyUsageRemaps.length === 0) {
        return Promise.reject(new Error('merged usage recovery is unavailable'));
      }
      return originalSet(values, callback);
    };

    const response = await send({
      type: 'rules:update',
      payload: {
        ruleId: 61,
        assignmentListId: 'list-1',
        blockURL: 'destination.example',
        redirectURL: '',
        category: 'social',
        assignment: {
          listId: 'list-1',
          blockingMode: 'daily_limit',
          dailyLimit: { minutes: 10 }
        }
      }
    });

    assert.equal(response.success, true);
    assert.equal(response.targetMerged, true);
    assert.equal(response.dailyUsageSyncPending, true);
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.id), [62]);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '61:list-1': 840 });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [62]);

    rejectRecovery = false;
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '62:list-1': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'list-1',
      rules: [source, destination],
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(),
        usageSeconds: { '61:list-1': 840 },
        lastSample: null
      }
    },
    supportsWindows: false
  });
});

test('deleting a Rule List journals every surviving assignment remap with its atomic local commit', async () => {
  const rules = [
    makeDailyLimitRule(31, 'list-1', { blockURL: 'one.example' }),
    makeDailyLimitRule(32, 'list-1', { blockURL: 'two.example' }),
    makeFocusRule(33, 'list-1', { blockURL: 'ordinary.example' })
  ];
  await withWorker(async ({ api, alarm, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let rejectRecovery = true;
    let commit = null;
    api.storage.local.set = (values, callback) => {
      if (values.rules && values.ruleLists && values.pendingDailyUsageRemaps) {
        commit = structuredClone(values);
      }
      if (rejectRecovery && Array.isArray(values.pendingDailyUsageRemaps) &&
        values.pendingDailyUsageRemaps.length === 0) {
        return Promise.reject(new Error('Daily Limit usage is temporarily unavailable'));
      }
      return originalSet(values, callback);
    };

    const response = await send({
      type: 'rules:deleteList',
      payload: { listId: 'list-1' }
    });

    assert.equal(response.success, true);
    assert.equal(response.dailyUsageSyncPending, true);
    assert.deepEqual(commit.pendingDailyUsageRemaps.map(remap => remap.oldRuleId), [31, 32, 33]);
    assert.equal(commit.activeRuleListId, 'general');
    assert.deepEqual(api.storage.local.data.ruleLists.map(list => list.id), ['general']);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '31:list-1': 840, '32:list-1': 960, '33:list-1': 15 });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [31, 32, 33]);

    rejectRecovery = false;
    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '31:general': 840, '32:general': 960, '33:general': 15 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'list-1',
      rules,
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(),
        usageSeconds: { '31:list-1': 840, '32:list-1': 960, '33:list-1': 15 },
        lastSample: null
      }
    },
    supportsWindows: false
  });
});

test('windowless startup recovers pending usage before migration cleanup can delete old keys', async () => {
  const moved = makeDailyLimitRule(44, 'general', { blockURL: 'startup.example' });
  await withWorker(async ({ api, startup }) => {
    await startup();

    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '44:general': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [44]);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [moved],
      pendingDailyUsageRemaps: [{
        oldRuleId: 44, oldListId: 'list-1', newRuleId: 44, newListId: 'general'
      }],
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(),
        usageSeconds: { '44:list-1': 840 },
        lastSample: null
      },
      lastCheck: Date.now()
    },
    supportsWindows: false
  });
});

test('a restarted worker recovers pending usage before an unrelated Free-safe rule edit', async () => {
  const moved = makeDailyLimitRule(45, 'general', { blockURL: 'existing-limit.example' });
  await withWorker(async ({ api, send }) => {
    const response = await send({
      type: 'rules:add',
      payload: {
        blockURL: 'ordinary.example',
        redirectURL: '',
        category: 'social'
      }
    });

    assert.equal(response.success, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '45:general': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.equal(api.dynamicRules.some(rule => rule.id === 45), true);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [moved],
      pendingDailyUsageRemaps: [{
        oldRuleId: 45, oldListId: 'list-1', newRuleId: 45, newListId: 'general'
      }],
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(),
        usageSeconds: { '45:list-1': 840 },
        lastSample: null
      }
    },
    supportsWindows: false
  });
});

test('failed startup recovery defers migration cleanup and still blocks an exhausted assignment', async () => {
  const moved = makeDailyLimitRule(46, 'general', { blockURL: 'recover-later.example' });
  await withWorker(async ({ api, alarm, startup }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let rejectRecovery = true;
    api.storage.local.get = (keys, callback) => {
      if (rejectRecovery && Array.isArray(keys) &&
        keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) {
        return Promise.reject(new Error('temporary startup recovery failure'));
      }
      return originalGet(keys, callback);
    };

    await startup();

    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '46:list-1': 840 });
    assert.equal(api.storage.local.data.pendingDailyUsageRemaps.length, 1);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [46]);

    rejectRecovery = false;
    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds,
      { '46:general': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [moved],
      pendingDailyUsageRemaps: [{
        oldRuleId: 46, oldListId: 'list-1', newRuleId: 46, newListId: 'general'
      }],
      dailyRuleUsage: {
        version: 2,
        date: getLocalDateKey(),
        usageSeconds: { '46:list-1': 840 },
        lastSample: null
      },
      lastCheck: Date.now()
    },
    supportsWindows: false
  });
});

test('failed atomic local imports never modify sync settings or existing browser protection', async () => {
  const original = makeFocusRule(10, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const protectedIds = api.dynamicRules.map(rule => rule.id);
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) =>
      Object.hasOwn(values, 'rules') && Object.hasOwn(values, 'ruleLists')
        ? Promise.reject(new Error('atomic local import exceeded storage quota'))
        : originalSet(values, callback);

    const response = await send({
      type: 'rules:replaceAll',
      payload: {
        rules: [{ blockURL: 'replacement.example', redirectURL: '' }],
        settings: { mode: 'strict' }
      }
    });

    assert.equal(response.success, false);
    assert.match(response.error.message, /storage quota/);
    assert.deepEqual(api.storage.local.data.rules, [original]);
    assert.equal(api.storage.sync.data.settings.mode, 'normal');
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), protectedIds);
    assert.equal(api.windows, undefined);
  }, {
    local: { activeRuleListId: 'general', rules: [original] },
    supportsWindows: false
  });
});

test('DNR read and apply failures with identical messages remain distinct and deduplicate by stage', async () => {
  const original = makeFocusRule(1, 'general', { blockURL: 'stage.example' });
  await withWorker(async ({ api, alarm }) => {
    const get = api.declarativeNetRequest.getDynamicRules;
    const update = api.declarativeNetRequest.updateDynamicRules;
    const refuse = async () => { throw new Error('private@example.invalid https://private.invalid/path'); };
    const failures = () => Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []).filter(error => error.source === 'dnr');

    api.declarativeNetRequest.getDynamicRules = refuse;
    await alarm({ name: 'update_scheduled_rules' });
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(failures().length, 1);
    assert.equal(failures()[0].fingerprint, 'dnr:sync_rules_read_failed:update_dynamic_rules:error');
    assert.equal(failures()[0].count, 1);
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.errorStage, 'read_dynamic_rules');

    api.declarativeNetRequest.getDynamicRules = get;
    api.declarativeNetRequest.updateDynamicRules = refuse;
    await alarm({ name: 'update_scheduled_rules' });
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(failures().length, 2);
    assert.equal(failures()[1].fingerprint, 'dnr:sync_apply_failed:update_dynamic_rules:error');
    assert.equal(failures()[1].count, 1);
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.errorStage, 'apply_rules');
    assert.deepEqual(api.dynamicRules, []);
    assert.equal(JSON.stringify(failures()).includes('private'), false);

    api.declarativeNetRequest.updateDynamicRules = update;
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.success, true);
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.errorStage, null);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);

    api.dynamicRules = [];
    api.declarativeNetRequest.updateDynamicRules = refuse;
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(failures()[1].count, 2);
  }, { local: { activeRuleListId: 'general', rules: [original],
    telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
});

test('durable DNR deduplication preserves stage separation after a worker restart', async () => {
  const original = makeFocusRule(1, 'general', { blockURL: 'restart-stage.example' });
  const refuse = async () => { throw new Error('same refusal'); };
  let persisted;
  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.getDynamicRules = refuse;
    await alarm({ name: 'update_scheduled_rules' });
    persisted = structuredClone(api.storage.local.data);
  }, { local: { activeRuleListId: 'general', rules: [original],
    telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });

  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.getDynamicRules = refuse;
    await alarm({ name: 'update_scheduled_rules' });
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []).filter(error => error.source === 'dnr');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].count, 1);
    persisted = structuredClone(api.storage.local.data);
  }, { local: persisted, supportsWindows: false });

  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = refuse;
    await alarm({ name: 'update_scheduled_rules' });
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []).filter(error => error.source === 'dnr');
    assert.deepEqual(errors.map(error => error.code), ['sync_rules_read_failed', 'sync_apply_failed']);
    assert.deepEqual(errors.map(error => error.count), [1, 1]);
  }, { local: persisted, supportsWindows: false });
});

test('DNR stage failures do not create telemetry when consent is disabled', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.permissions.getAll = async () => ({ data_collection: ['authenticationInfo'] });
    const get = api.declarativeNetRequest.getDynamicRules;
    api.declarativeNetRequest.getDynamicRules = async () => { throw new Error('synthetic refusal'); };
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.errorStage, 'read_dynamic_rules');
    assert.deepEqual(api.storage.local.data.telemetryBuckets || {}, {});
    api.declarativeNetRequest.getDynamicRules = get;
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.diagnosticState.dnrSyncHealth.active, false);
    assert.deepEqual(api.storage.local.data.telemetryBuckets || {}, {});
  }, { supportsWindows: false });
});

test('repeated identical DNR quota failures do not rewrite diagnostics or analytics every minute', async () => {
  const original = makeFocusRule(1, 'general', { blockURL: 'quota.example' });
  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };
    const localWrites = [];
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      localWrites.push(Object.keys(values));
      return originalSet(values, callback);
    };

    await alarm({ name: 'update_scheduled_rules' });
    const firstErrors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    assert.equal(firstErrors.length, 1);
    assert.equal(firstErrors[0].fingerprint,
      'dnr:rule_limit_reached:update_dynamic_rules:error');
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.errorCode,
      'dnr_rule_limit_reached');
    localWrites.length = 0;

    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(localWrites, []);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [original],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('an identical quota failure after a windowless worker restart creates no repeated writes', async () => {
  const original = makeFocusRule(1, 'general', { blockURL: 'restart-quota.example' });
  let persistedLocalState;
  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };
    await alarm({ name: 'update_scheduled_rules' });
    persistedLocalState = structuredClone(api.storage.local.data);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [original],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });

  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };
    const originalSet = api.storage.local.set.bind(api.storage.local);
    const writes = [];
    api.storage.local.set = (values, callback) => {
      writes.push(Object.keys(values));
      return originalSet(values, callback);
    };

    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(writes, []);
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].count, 1);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, { local: persistedLocalState, supportsWindows: false });
});

test('a restarted worker records a genuinely different browser DNR failure', async () => {
  const original = makeFocusRule(1, 'general', { blockURL: 'distinct-error.example' });
  let persistedLocalState;
  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };
    await alarm({ name: 'update_scheduled_rules' });
    persistedLocalState = structuredClone(api.storage.local.data);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [original],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });

  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Dynamic quota exceeded after a profile change');
    };

    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.error,
      'Dynamic quota exceeded after a profile change');
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].count, 2);
    assert.equal(api.windows, undefined);
  }, { local: persistedLocalState, supportsWindows: false });
});

test('durable quota deduplication never suppresses a changed expected browser rule count', async () => {
  const rules = [
    makeFocusRule(71, 'general', { blockURL: 'first.example' }),
    makeFocusRule(72, 'general', { blockURL: 'second.example' })
  ];
  let persistedLocalState;
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.capacity.expectedCount, 2);
    persistedLocalState = structuredClone(api.storage.local.data);
  }, {
    local: {
      activeRuleListId: 'general',
      rules,
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });

  persistedLocalState.rules.push(
    makeFocusRule(73, 'general', { blockURL: 'third.example' })
  );
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.capacity.expectedCount, 3);
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    assert.equal(errors[0].count, 2);
    assert.equal(api.windows, undefined);
  }, {
    local: persistedLocalState,
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('a successful retry invalidates durable DNR failure deduplication across later restarts', async () => {
  const first = makeFocusRule(1, 'general', { blockURL: 'recovered.example' });
  let persistedLocalState;
  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };
    await alarm({ name: 'update_scheduled_rules' });
    persistedLocalState = structuredClone(api.storage.local.data);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [first],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });

  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.success, true);
    persistedLocalState = structuredClone(api.storage.local.data);
  }, { local: persistedLocalState, supportsWindows: false });

  await withWorker(async ({ api, alarm }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };
    await alarm({ name: 'update_scheduled_rules' });

    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].count, 2);
    assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.success, false);
    assert.equal(api.windows, undefined);
  }, { local: persistedLocalState, supportsWindows: false });
});

test('a recovered DNR sync clears failure deduplication before a later quota error', async () => {
  const first = makeFocusRule(1, 'general', { blockURL: 'first.example' });
  const second = makeFocusRule(2, 'general', { blockURL: 'second.example' });
  await withWorker(async ({ api, alarm }) => {
    const update = api.declarativeNetRequest.updateDynamicRules;
    let failUpdate = true;
    api.declarativeNetRequest.updateDynamicRules = async value => {
      if (failUpdate) throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
      return update(value);
    };

    await alarm({ name: 'update_scheduled_rules' });
    failUpdate = false;
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);

    api.storage.local.data.rules.push(second);
    failUpdate = true;
    await alarm({ name: 'update_scheduled_rules' });

    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].count, 2);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
  }, {
    local: {
      activeRuleListId: 'general',
      rules: [first],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('DNR quota telemetry survives diagnostic-state storage failures after a committed mutation', async () => {
  await withWorker(async ({ api, send }) => {
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => Object.hasOwn(values, 'diagnosticState')
      ? Promise.reject(new Error('diagnostic state unavailable'))
      : originalSet(values, callback);

    const response = await send({
      type: 'rules:add',
      payload: { blockURL: 'committed.example', redirectURL: '', category: 'social' }
    });

    assert.equal(response.success, true);
    assert.equal(response.syncPending, true);
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.blockURL), ['committed.example']);
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => bucket.errors || []);
    assert.equal(errors[0].fingerprint, 'dnr:rule_limit_reached:update_dynamic_rules:error');
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('a committed rule remains successful when its telemetry write is rejected', async () => {
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      if (Object.hasOwn(values, 'telemetryBuckets')) {
        return Promise.reject(new Error('telemetry storage quota exceeded'));
      }
      return originalSet(values, callback);
    };

    const response = await send({
      type: 'rules:add',
      payload: { blockURL: 'committed.example', redirectURL: '', category: 'social' }
    });

    assert.equal(response.success, true);
    assert.equal(response.rule.blockURL, 'committed.example');
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.id), [response.rule.id]);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [response.rule.id]);
  }, {
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('Daily Limit cleanup failure cannot undo a committed rule or skip its follow-up sample', async () => {
  await withWorker(async ({ api, send }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    const originalQuery = api.tabs.query.bind(api.tabs);
    let dailyReads = 0;
    let activeSamples = 0;
    api.storage.local.get = (keys, callback) => {
      if ((keys === 'dailyRuleUsage' || (dailyReads >= 2 && Array.isArray(keys) && keys.includes('dailyRuleUsage'))) && ++dailyReads === 2) {
        return Promise.reject(new Error('Daily Limit cleanup unavailable'));
      }
      return originalGet(keys, callback);
    };
    api.tabs.query = (query, callback) => {
      if (query?.active === true) activeSamples += 1;
      return originalQuery(query, callback);
    };

    const response = await send({
      type: 'rules:add',
      payload: { blockURL: 'cleanup-failure.example', redirectURL: '', category: 'social' }
    });

    assert.equal(response.success, true);
    assert.equal(activeSamples, 1);
    assert.equal(dailyReads >= 3, true);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [response.rule.id]);
    assert.equal(Object.values(api.storage.local.data.telemetryBuckets)[0].counters.rule_created, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('a failed Daily Limit sample cannot turn a committed rule into a failed mutation', async () => {
  await withWorker(async ({ api, send }) => {
    const originalQuery = api.tabs.query.bind(api.tabs);
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let sampleQueries = 0;
    let sampleReadFailures = 0;
    api.tabs.query = (query, callback) => {
      if (query?.active === true) sampleQueries++;
      return originalQuery(query, callback);
    };
    api.storage.local.get = (keys, callback) => {
      if (sampleQueries > 0 && Array.isArray(keys) &&
          keys.includes('dailyRuleUsage') && keys.includes('pendingDailyUsageRemaps')) {
        sampleReadFailures++;
        return Promise.reject(new Error('Daily Limit sample unavailable'));
      }
      return originalGet(keys, callback);
    };

    const response = await send({
      type: 'rules:add',
      payload: { blockURL: 'sample-failure.example', redirectURL: '', category: 'social' }
    });

    assert.equal(response.success, true);
    assert.equal(sampleQueries, 1);
    assert.equal(sampleReadFailures, 1);
    assert.equal(api.storage.local.data.rules[0].blockURL, 'sample-failure.example');
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [response.rule.id]);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});

test('failed rule mutations still respond when diagnostics and telemetry both reject', async () => {
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    const rejectedWrites = [];
    api.storage.local.set = (values, callback) => {
      for (const key of ['diagnosticEvents', 'telemetryBuckets']) {
        if (Object.hasOwn(values, key)) {
          rejectedWrites.push(key);
          return Promise.reject(new Error(key + ' storage write rejected'));
        }
      }
      return originalSet(values, callback);
    };

    const originalError = console.error;
    console.error = () => {};
    try {
      const response = await send({ type: 'rules:delete', payload: { ruleId: 404 } });
      assert.equal(response.success, false);
      assert.equal(response.error.code, 'rule_not_found');
      assert.deepEqual(new Set(rejectedWrites), new Set(['diagnosticEvents', 'telemetryBuckets']));
    } finally {
      console.error = originalError;
    }
  }, {
    settings: { debugMode: true },
    local: { telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } },
    supportsWindows: false
  });
});

test('expected validation failures keep their original response if diagnostic history cannot be saved', async () => {
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => Object.hasOwn(values, 'diagnosticEvents')
      ? Promise.reject(new Error('diagnostic history unavailable'))
      : originalSet(values, callback);

    const response = await send({
      type: 'rules:add',
      payload: {
        blockURL: 'invalid-redirect.example',
        redirectURL: 'not a valid redirect',
        category: 'social'
      }
    });

    assert.equal(response.success, false);
    assert.equal(response.error.code, 'validation_failed');
    assert.deepEqual(response.error.validationErrors, ['redirect_invalid']);
    assert.equal(api.storage.local.data.telemetryBuckets, undefined);
  }, { settings: { debugMode: true }, supportsWindows: false });
});

test('recent license checks never skip startup Free recovery, Daily Limit sampling, or DNR repair', async () => {
  const recentCheck = Date.now();
  const rules = [
    makeFocusRule(201, 'general', { blockURL: 'general-startup.example' }),
    makeFocusRule(202, 'list-1', { blockURL: 'study-startup.example' })
  ];

  await withWorker(async ({ api, startup }) => {
    const originalQuery = api.tabs.query.bind(api.tabs);
    let licenseRequests = 0;
    let activeSamples = 0;
    let permissionChecks = 0;
    api.setFetchHandler(async () => {
      licenseRequests += 1;
      return { ok: true, status: 200, json: async () => ({ isPro: false }) };
    });
    api.tabs.query = (query, callback) => {
      if (query?.active === true) activeSamples += 1;
      return originalQuery(query, callback);
    };
    api.permissions.contains = async () => {
      permissionChecks += 1;
      return true;
    };

    await startup();

    assert.equal(api.windows, undefined);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.id), [201, 202]);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [201]);
    assert.equal(permissionChecks, 1);
    assert.equal(activeSamples >= 1, true);
    assert.equal(licenseRequests, 0);
    assert.equal(api.storage.local.data.lastCheck, recentCheck);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { rules, activeRuleListId: 'list-1', lastCheck: recentCheck },
    supportsWindows: false
  });
});

test('a throttled Pro startup still replaces stale browser rules without contacting the license server', async () => {
  const recentCheck = Date.now();
  const rules = [makeFocusRule(211, 'general', { blockURL: 'repaired-startup.example' })];
  await withWorker(async ({ api, startup }) => {
    api.dynamicRules = [{
      id: 999,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: 'stale.example', resourceTypes: ['main_frame'] }
    }];
    let licenseRequests = 0;
    api.setFetchHandler(async () => {
      licenseRequests += 1;
      throw new Error('throttled license check must not run');
    });

    await startup();

    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [211]);
    assert.equal(api.dnrUpdates.some(update => update.removeRuleIds.includes(999)), true);
    assert.equal(api.contextMenuPresent, true);
    assert.equal(licenseRequests, 0);
    assert.equal(api.storage.local.data.lastCheck, recentCheck);
  }, { local: { rules, activeRuleListId: 'general', lastCheck: recentCheck }, supportsWindows: false });
});

test('newly restored legacy access cannot be overwritten by an older Free startup snapshot', async () => {
  await withWorker(async ({ api, startup }) => {
    const originalGet = api.storage.sync.get.bind(api.storage.sync);
    let credentialReads = 0;
    api.storage.sync.get = (keys, callback) => {
      if (Array.isArray(keys) && keys.includes('credentials') && ++credentialReads === 3) {
        api.storage.sync.data.credentials.installationDate = '2025-12-01T00:00:00.000Z';
        api.storage.sync.data.credentials.isLegacyUser = true;
      }
      return originalGet(keys, callback);
    };

    await startup();

    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
    assert.equal(api.contextMenuPresent, true);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { lastCheck: Date.now() },
    supportsWindows: false
  });
});

test('missing and expired license timestamps still perform one startup license verification', async () => {
  for (const lastCheck of [undefined, Date.now() - 12 * 60 * 60 * 1000 - 1]) {
    await withWorker(async ({ api, startup }) => {
      let requests = 0;
      api.setFetchHandler(async () => {
        requests += 1;
        return { ok: true, status: 200, json: async () => ({ isPro: true }) };
      });

      await startup();

      assert.equal(requests, 1);
      assert.equal(typeof api.storage.local.data.lastCheck, 'number');
      assert.equal(api.storage.local.data.lastCheck > (lastCheck || 0), true);
      assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    }, {
      local: { activeRuleListId: 'general', ...(lastCheck === undefined ? {} : { lastCheck }) },
      supportsWindows: false
    });
  }
});

test('a failed telemetry retry restoration cannot prevent startup DNR reconciliation', async () => {
  const rules = [makeFocusRule(221, 'general', { blockURL: 'retry-recovery.example' })];
  await withWorker(async ({ api, startup }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let retryReads = 0;
    api.storage.local.get = (keys, callback) => {
      if (Array.isArray(keys) && keys.includes('telemetryDeliveryState')) {
        retryReads += 1;
        return Promise.reject(new Error('telemetry delivery state unavailable'));
      }
      return originalGet(keys, callback);
    };

    await startup();

    assert.equal(retryReads, 1);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [221]);
  }, {
    local: {
      rules,
      activeRuleListId: 'general',
      lastCheck: Date.now(),
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

for (const [linkUrl, expected] of [
  ['https://target.example/chosen/path?query=1#fragment', 'target.example/chosen/path'],
  ['https://target.example/a%2Fb', 'target.example/a%2Fb']
]) test(`cross-origin iframe context menu blocks its link without frame scripting: ${linkUrl}`, async () => {
  let injections = 0, permissionRequests = 0;
  await withWorker(async ({ api }) => {
    const top = { id: 11, windowId: 7, active: true, url: 'https://parent.example/page' };
    api.tabs.values = [top];
    assert.equal(await api.permissions.contains({ origins: ['https://frame.example/*'] }), false);
    await api.contextMenus.onClicked.listeners[0]({
      menuItemId: 'blockDistraction', frameId: 17,
      pageUrl: top.url, frameUrl: 'https://frame.example/embedded', linkUrl,
      selectionText: 'https://unrelated.example/not-the-target'
    }, top);
    const rules = api.storage.local.data.rules;
    assert.equal(rules.length, 1);
    assert.equal(rules[0].blockURL, expected);
    assert.equal(api.dynamicRules.length, 1);
    assert.equal(api.dynamicRules[0].condition.urlFilter, `||${expected}`);
    assert.deepEqual(api.removedTabs, [], 'the parent page remains open');
    assert.equal(injections, 0, 'the production menu action does not inspect the iframe DOM');
    assert.equal(permissionRequests, 0, 'link metadata needs no additional scripting grant');
  }, {
    local: { activeRuleListId: 'general', lastCheck: Date.now() },
    supportsWindows: false, visibleTabs: true,
    configureApi(api) {
      api.permissions.contains = async () => false;
      api.permissions.request = async () => { permissionRequests++;throw new Error('No frame scripting grant'); };
      api.scripting.executeScript = async () => { injections++;throw new Error('Cross-origin frame access denied'); };
    }
  });
});

test('legacy access creates and authorizes the browser context menu without a Pro license', async () => {
  await withWorker(async ({ api, startup }) => {
    await startup();

    assert.equal(api.contextMenuPresent, true);
    assert.deepEqual(api.contextMenuDetails.contexts, TEST_FIREFOX_ANDROID ? ['link'] : ['page', 'link']);

    await api.contextMenus.onClicked.listeners[0]({
      menuItemId: 'blockDistraction',
      linkUrl: 'https://legacy-context.example/allowed'
    }, {});

    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.local.data.rules[0].blockURL, 'legacy-context.example/allowed');
  }, {
    credentials: {
      isPro: false,
      licenseKey: null,
      installationDate: '2025-12-01T00:00:00.000Z'
    },
    local: { activeRuleListId: 'general', lastCheck: Date.now() },
    supportsWindows: false
  });
});

for (const status of [400, 404, 408, 409, 422, 429, 500, 503]) {
  test(`ambiguous license HTTP ${status} preserves Pro credentials, profile, and blocking`, async () => {
    const rule = makeFocusRule(301, 'list-1', { blockURL: 'preserved-study.example' });
    await withWorker(async ({ api, send }) => {
      api.contextMenuPresent = true;
      api.dynamicRules = [{ id: rule.id }];
      api.setFetchHandler(async () => ({
        ok: false,
        status,
        json: async () => ({ error: `License endpoint returned ${status}` })
      }));

      const response = await withMutedErrors(() => send({ type: 'force_sync' }));

      assert.equal(response.success, false);
      assert.equal(response.reason, 'temporary_failure');
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
      assert.equal(api.storage.sync.data.credentials.expiryDate, 'Lifetime');
      assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
      assert.deepEqual(api.dynamicRules.map(item => item.id), [rule.id]);
      assert.equal(api.contextMenuPresent, true);
      assert.equal(api.windows, undefined);
    }, {
      credentials: { expiryDate: 'Lifetime' },
      local: { rules: [rule] },
      supportsWindows: false
    });
  });
}

for (const status of [401, 403]) {
  test(`authoritative license HTTP ${status} downgrades safely and restores General`, async () => {
    const general = makeFocusRule(311, 'general', { blockURL: 'general-kept.example' });
    const study = makeFocusRule(312, 'list-1', { blockURL: 'study-preserved.example' });
    await withWorker(async ({ api, send }) => {
      api.contextMenuPresent = true;
      api.dynamicRules = [{ id: study.id }];
      api.setFetchHandler(async () => ({
        ok: false,
        status,
        json: async () => ({ error: 'Subscription is no longer valid' })
      }));

      const response = await send({ type: 'force_sync' });

      assert.equal(response.success, true);
      assert.equal(response.reason, 'rejected');
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.storage.sync.data.credentials.licenseKey, null);
      assert.equal(api.storage.sync.data.credentials.expiryDate, null);
      assert.equal(api.storage.local.data.activeRuleListId, 'general');
      assert.deepEqual(api.storage.local.data.rules.map(rule => rule.id), [311, 312]);
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [311]);
      assert.equal(api.contextMenuPresent, false);
    }, {
      credentials: { expiryDate: 'Lifetime' },
      local: { rules: [general, study] },
      supportsWindows: false
    });
  });
}

test('an explicit verified non-Pro license response still safely restores Free access', async () => {
  const general = makeFocusRule(321, 'general', { blockURL: 'general.example' });
  const study = makeFocusRule(322, 'list-1', { blockURL: 'study.example' });
  await withWorker(async ({ api, send }) => {
    api.setFetchHandler(async (url, options) => {
      assert.equal(url, VERIFY_API_URL);
      assert.deepEqual(JSON.parse(options.body), {
        key: 'BD-OLD-KEY',
        version: api.runtime.getManifest().version
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({ isPro: false })
      };
    });

    const response = await send({ type: 'force_sync' });

    assert.equal(response.success, true);
    assert.equal(response.reason, 'verified');
    assert.equal(response.isPro, false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [321]);
  }, { local: { rules: [general, study] }, supportsWindows: false });
});

test('malformed license response JSON never clears an active Pro subscription', async () => {
  await withWorker(async ({ api, send }) => {
    api.contextMenuPresent = true;
    api.setFetchHandler(async () => ({
      ok: false,
      status: 403,
      json: async () => { throw new SyntaxError('invalid backend JSON'); }
    }));

    const response = await withMutedErrors(() => send({ type: 'force_sync' }));

    assert.equal(response.success, false);
    assert.equal(response.reason, 'temporary_failure');
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.contextMenuPresent, true);
  }, { supportsWindows: false });
});

test('a malformed successful license response cannot downgrade an active subscriber', async () => {
  await withWorker(async ({ api, send }) => {
    api.setFetchHandler(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ isPro: 'false' })
    }));

    const response = await withMutedErrors(() => send({ type: 'force_sync' }));

    assert.equal(response.success, false);
    assert.equal(response.reason, 'temporary_failure');
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
  }, { supportsWindows: false });
});

test('a timed-out worker license verification preserves its current Pro session', async () => {
  await withWorker(async ({ api, send }) => {
    const requestStarted = createDeferred();
    const previousSetTimeout = globalThis.setTimeout;
    let timeoutCallback = null;
    globalThis.setTimeout = (callback, delay) => {
      if (delay === LICENSE_SYNC_TIMEOUT_MS) timeoutCallback = callback;
      return 1;
    };
    api.setFetchHandler((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('request aborted'), { name: 'AbortError' }));
      }, { once: true });
      requestStarted.resolve();
    }));

    try {
      await withMutedErrors(async () => {
        const pending = send({ type: 'force_sync' });
        await requestStarted.promise;
        assert.equal(typeof timeoutCallback, 'function');
        timeoutCallback();
        const response = await pending;

        assert.equal(response.success, false);
        assert.equal(response.reason, 'temporary_failure');
        assert.match(response.error, /timed out/);
        assert.equal(api.storage.sync.data.credentials.isPro, true);
        assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
      });
    } finally {
      globalThis.setTimeout = previousSetTimeout;
    }
  }, { supportsWindows: false });
});

test('daily license maintenance preserves a genuine legacy context menu without a key', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.contextMenuPresent = true;
    let requests = 0;
    api.setFetchHandler(async () => {
      requests += 1;
      throw new Error('legacy access must not verify an absent license');
    });

    await alarm({ name: 'check_pro_expiry' });

    assert.equal(requests, 0);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.contextMenuPresent, true);
    assert.equal(api.windows, undefined);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
  }, {
    credentials: {
      isPro: false,
      licenseKey: null,
      installationDate: '2025-12-01T00:00:00.000Z'
    },
    supportsWindows: false
  });
});

test('daily license maintenance removes stale paid context menus for genuine Free users', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.contextMenuPresent = true;

    await alarm({ name: 'check_pro_expiry' });

    assert.equal(api.contextMenuPresent, false);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('daily context-menu refresh cannot overtake a concurrent manual Pro logout', async () => {
  await withWorker(async ({ api, alarm, send }) => {
    api.contextMenuPresent = true;
    const refreshStarted = createDeferred();
    const resumeRefresh = createDeferred();
    const originalRemove = api.contextMenus.remove.bind(api.contextMenus);
    let removeCalls = 0;
    api.contextMenus.remove = (id, callback) => {
      if (++removeCalls === 2) {
        refreshStarted.resolve();
        void resumeRefresh.promise.then(() => originalRemove(id, callback));
        return;
      }
      originalRemove(id, callback);
    };

    const maintenance = alarm({ name: 'check_pro_expiry' });
    await refreshStarted.promise;
    let logoutCompleted = false;
    const logout = send({ type: 'logout_pro' }).then(result => {
      logoutCompleted = true;
      return result;
    });

    await new Promise(resolve => setImmediate(resolve));
    assert.equal(logoutCompleted, false);
    resumeRefresh.resolve();
    const [, result] = await Promise.all([maintenance, logout]);

    assert.equal(result.success, true);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, null);
    assert.equal(api.contextMenuPresent, false);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
  }, { supportsWindows: false });
});

test('uninstall URL failure cannot skip daily license verification or telemetry delivery', async () => {
  await withWorker(async ({ api, alarm }) => {
    const requests = [];
    api.runtime.setUninstallURL = () => { throw new Error('uninstall URL unavailable'); };
    api.setFetchHandler(async url => {
      requests.push(url);
      return url.endsWith('/api/telemetry')
        ? { ok: true, status: 202, json: async () => ({ ok: true }) }
        : { ok: true, status: 200, json: async () => ({ isPro: true }) };
    });

    await withMutedErrors(() => alarm({ name: 'check_pro_expiry' }));

    assert.deepEqual(requests.map(url => url.split('/').at(-1)), ['verifyKey', 'telemetry']);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.contextMenuPresent, true);
    assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
  }, { local: createPendingTelemetry(), supportsWindows: false });
});

test('a temporary daily license failure preserves Pro access and still delivers telemetry', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.contextMenuPresent = true;
    const requests = [];
    api.setFetchHandler(async url => {
      requests.push(url);
      if (url.endsWith('/api/verifyKey')) throw new Error('license server unavailable');
      return { ok: true, status: 202, json: async () => ({ ok: true }) };
    });

    await withMutedErrors(() => alarm({ name: 'check_pro_expiry' }));

    assert.deepEqual(requests.map(url => url.split('/').at(-1)), ['verifyKey', 'telemetry']);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.contextMenuPresent, true);
    assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
  }, { local: createPendingTelemetry(), supportsWindows: false });
});

test('a rejected license diagnostic write cannot prevent daily menu refresh and telemetry', async () => {
  await withWorker(async ({ api, alarm }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => Object.hasOwn(values, 'diagnosticState')
      ? Promise.reject(new Error('diagnostic state unavailable'))
      : originalSet(values, callback);
    const requests = [];
    api.setFetchHandler(async url => {
      requests.push(url);
      return url.endsWith('/api/telemetry')
        ? { ok: true, status: 202, json: async () => ({ ok: true }) }
        : { ok: true, status: 200, json: async () => ({ isPro: true }) };
    });

    await withMutedErrors(() => alarm({ name: 'check_pro_expiry' }));

    assert.deepEqual(requests.map(url => url.split('/').at(-1)), ['verifyKey', 'telemetry']);
    assert.equal(api.contextMenuPresent, true);
    assert.equal(api.storage.sync.data.credentials.isPro, true);
  }, { local: createPendingTelemetry(), supportsWindows: false });
});

test('a failed daily context-menu update cannot prevent telemetry delivery', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.contextMenuPresent = true;
    api.contextMenus.remove = () => { throw new Error('context menus unavailable'); };
    const requests = [];
    api.setFetchHandler(async url => {
      requests.push(url);
      return { ok: true, status: 202, json: async () => ({ ok: true }) };
    });

    await withMutedErrors(() => alarm({ name: 'check_pro_expiry' }));

    assert.deepEqual(requests.map(url => url.split('/').at(-1)), ['telemetry']);
    assert.equal(api.contextMenuPresent, true);
    assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { ...createPendingTelemetry(), activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('failed daily entitlement reads preserve the existing legacy menu and still flush', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.contextMenuPresent = true;
    const originalGet = api.storage.sync.get.bind(api.storage.sync);
    let credentialReads = 0;
    api.storage.sync.get = (keys, callback) => {
      if (Array.isArray(keys) && keys.includes('credentials') && ++credentialReads === 2) {
        return Promise.reject(new Error('entitlement snapshot unavailable'));
      }
      return originalGet(keys, callback);
    };
    const requests = [];
    api.setFetchHandler(async url => {
      requests.push(url);
      return { ok: true, status: 202, json: async () => ({ ok: true }) };
    });

    await withMutedErrors(() => alarm({ name: 'check_pro_expiry' }));

    assert.deepEqual(requests.map(url => url.split('/').at(-1)), ['telemetry']);
    assert.equal(api.contextMenuPresent, true);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
  }, {
    credentials: {
      isPro: false,
      licenseKey: null,
      installationDate: '2025-12-01T00:00:00.000Z'
    },
    local: createPendingTelemetry(),
    supportsWindows: false
  });
});

test('telemetry flush rejection cannot reject or undo daily license maintenance', async () => {
  await withWorker(async ({ api, alarm }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    api.storage.local.get = (keys, callback) => {
      if (Array.isArray(keys) && keys.includes('telemetryConsent')) {
        return Promise.reject(new Error('telemetry consent unavailable'));
      }
      return originalGet(keys, callback);
    };

    await withMutedErrors(() => assert.doesNotReject(alarm({ name: 'check_pro_expiry' })));

    assert.equal(api.uninstallUrls.length, 1);
    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.contextMenuPresent, false);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('credential read failures block paid worker actions while Free toggle and deletion remain available', async () => {
  const rules = [makeFocusRule(231, 'general', { blockURL: 'still-removable.example' })];
  await withWorker(async ({ api, send }) => {
    api.storage.sync.getError = new Error('sync storage unavailable');
    const originalError = console.error;
    console.error = () => {};
    try {
      const rejected = await send({ type: 'rules:createList', payload: { name: 'Unauthorized' } });
      assert.equal(rejected.success, false);
      assert.equal(rejected.error.code, 'rules_operation_failed');
      assert.deepEqual(api.storage.local.data.ruleLists.map(list => list.id), ['general', 'list-1']);

      const toggled = await send({
        type: 'rules:toggle',
        payload: { ruleId: 231, listId: 'general' }
      });
      assert.equal(toggled.success, true);
      assert.equal(api.storage.local.data.rules[0].assignments[0].disabledByUser, true);

      const removed = await send({
        type: 'rules:removeAssignment',
        payload: { ruleId: 231, listId: 'general' }
      });
      assert.equal(removed.success, true);
      assert.equal(removed.targetDeleted, true);
      assert.deepEqual(api.storage.local.data.rules, []);
      assert.deepEqual(api.dynamicRules, []);
    } finally {
      console.error = originalError;
    }
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { rules, activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('a license response received after logout cannot restore the old Pro key', async () => {
  await withWorker(async ({ api, send }) => {
    const requestStarted = createDeferred();
    const response = createDeferred();
    api.setFetchHandler(async () => {
      requestStarted.resolve();
      return response.promise;
    });

    const verification = send({ type: 'force_sync' });
    await requestStarted.promise;

    const logout = await send({ type: 'logout_pro' });
    assert.equal(logout.success, true);

    response.resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: true, email: 'old@example.com' })
    });
    await verification;

    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.sync.data.credentials.licenseKey, null);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.equal(api.contextMenuPresent, false);
  });
});

test('rejection of an old license cannot clear a newly activated valid license', async () => {
  await withWorker(async ({ api, send }) => {
    const requestStarted = createDeferred();
    const response = createDeferred();
    api.setFetchHandler(async (_url, options) => {
      if (JSON.parse(options.body).key === 'BD-NEW-KEY') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ isPro: true, expiryDate: '2028-04-01' })
        };
      }
      requestStarted.resolve();
      return response.promise;
    });

    const verification = send({ type: 'force_sync' });
    await requestStarted.promise;

    const activation = await send({
      type: 'activate_pro_license',
      licenseKey: 'BD-NEW-KEY'
    });
    assert.equal(activation.success, true);

    response.resolve({
      ok: false,
      status: 403,
      json: async () => ({ error: 'Old key rejected' })
    });
    await verification;

    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-NEW-KEY');
    assert.equal(api.storage.sync.data.credentials.expiryDate, '2028-04-01');
    assert.equal(api.contextMenuPresent, true);
  });
});

test('an older response for the same license cannot override a newer verification', async () => {
  await withWorker(async ({ api, send }) => {
    const requests = [];
    const bothRequestsStarted = createDeferred();
    api.setFetchHandler(async () => {
      const response = createDeferred();
      requests.push(response);
      if (requests.length === 2) bothRequestsStarted.resolve();
      return response.promise;
    });

    const older = send({ type: 'force_sync' });
    const newer = send({ type: 'force_sync' });
    await bothRequestsStarted.promise;

    requests[1].resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: true, expiryDate: '2028-05-01' })
    });
    await newer;

    requests[0].resolve({
      ok: true,
      status: 200,
      json: async () => ({ isPro: false })
    });
    await older;

    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.storage.sync.data.credentials.expiryDate, '2028-05-01');
  });
});

test('an overlapping downgrade cannot overwrite a newer Pro upgrade or its active list', async () => {
  await withWorker(async ({ api, send }) => {
    const pauseStarted = createDeferred();
    const releasePause = createDeferred();
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let pauseBlocked = false;
    api.storage.local.get = async (...args) => {
      if (!pauseBlocked && (args[0] === 'dailyRuleUsage' || (Array.isArray(args[0]) && args[0].includes('dailyRuleUsage')))) {
        pauseBlocked = true;
        pauseStarted.resolve();
        await releasePause.promise;
      }
      return originalGet(...args);
    };

    const downgrade = send({ type: 'logout_pro' });
    await pauseStarted.promise;

    const activationVerified = createDeferred();
    api.setFetchHandler(async () => {
      activationVerified.resolve();
      return {
        ok: true,
        status: 200,
        json: async () => ({ isPro: true })
      };
    });
    const upgrade = send({
      type: 'activate_pro_license',
      licenseKey: 'BD-RESTORED-KEY'
    });
    await activationVerified.promise;
    await new Promise(resolve => setImmediate(resolve));
    releasePause.resolve();
    await Promise.all([downgrade, upgrade]);

    assert.equal(api.storage.sync.data.credentials.isPro, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-RESTORED-KEY');
    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
    assert.equal(api.contextMenuPresent, true);
  });
});

test('a delayed focus-session start cannot reactivate a session after a newer stop', async () => {
  await withWorker(async ({ api, send }) => {
    const startWriteStarted = createDeferred();
    const releaseStartWrite = createDeferred();
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let blockedStartWrite = false;
    api.storage.local.set = async values => {
      if (!blockedStartWrite && values.focusSession?.focusActive === true) {
        blockedStartWrite = true;
        startWriteStarted.resolve();
        await releaseStartWrite.promise;
      }
      return originalSet(values);
    };

    const started = send({ type: 'start_focus_session', duration: 5 });
    await startWriteStarted.promise;
    const stopped = send({ type: 'stop_focus_session' });
    await new Promise(resolve => setImmediate(resolve));
    releaseStartWrite.resolve();
    await Promise.all([started, stopped]);

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
  });
});

test('a Pro downgrade cannot be overtaken by a paid Focus start whose state write was delayed', async () => {
  await withWorker(async ({ api, send }) => {
    const startWriteStarted = createDeferred();
    const releaseStartWrite = createDeferred();
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let blockedStartWrite = false;
    api.storage.local.set = async values => {
      if (!blockedStartWrite && values.focusSession?.focusActive === true) {
        blockedStartWrite = true;
        startWriteStarted.resolve();
        await releaseStartWrite.promise;
      }
      return originalSet(values);
    };

    const starting = send({
      type: 'start_focus_session',
      duration: 40,
      isHardcore: true,
      focusMode: 'whitelist'
    });
    await startWriteStarted.promise;

    const downgrading = send({ type: 'logout_pro' });
    for (let index = 0; index < 8; index++) {
      await new Promise(resolve => setImmediate(resolve));
    }

    releaseStartWrite.resolve();
    await Promise.all([starting, downgrading]);

    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.focusSession.focusMode, 'blacklist');
    assert.equal(api.storage.local.data.focusSession.isHardcore, false);
  });
});

test('stopping Whitelist Focus cancels its pending initial tab cleanup', async () => {
  const rules = [
    makeFocusRule(91, 'general', { blockURL: 'allowed.example', isWhitelist: true })
  ];

  await withWorker(async ({ api, send }) => {
    api.tabs.values.push({ id: 19, windowId: 1, url: 'https://blocked.example/' });
    const queryStarted = createDeferred();
    const releaseQuery = createDeferred();
    const originalQuery = api.tabs.query.bind(api.tabs);
    let blockedCleanupQuery = false;
    api.tabs.query = async queryInfo => {
      if (!blockedCleanupQuery && Object.keys(queryInfo || {}).length === 0) {
        blockedCleanupQuery = true;
        queryStarted.resolve();
        await releaseQuery.promise;
      }
      return originalQuery(queryInfo);
    };

    const starting = send({
      type: 'start_focus_session',
      duration: 5,
      focusMode: 'whitelist'
    });
    await queryStarted.promise;

    const stopping = send({ type: 'stop_focus_session' });
    await new Promise(resolve => setImmediate(resolve));
    releaseQuery.resolve();
    await Promise.all([starting, stopping]);

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.deepEqual(api.removedTabs, []);
  }, { local: { rules, activeRuleListId: 'general' } });
});

test('a stop request is not lost when a Pro downgrade overlaps Whitelist cleanup', async () => {
  const rules = [
    makeFocusRule(92, 'general', { blockURL: 'allowed.example', isWhitelist: true })
  ];

  await withWorker(async ({ api, send }) => {
    const queryStarted = createDeferred();
    const releaseQuery = createDeferred();
    const originalQuery = api.tabs.query.bind(api.tabs);
    let blockedCleanupQuery = false;
    api.tabs.query = async queryInfo => {
      if (!blockedCleanupQuery && Object.keys(queryInfo || {}).length === 0) {
        blockedCleanupQuery = true;
        queryStarted.resolve();
        await releaseQuery.promise;
      }
      return originalQuery(queryInfo);
    };

    const starting = send({
      type: 'start_focus_session',
      duration: 5,
      isHardcore: false,
      focusMode: 'whitelist'
    });
    await queryStarted.promise;

    const stopping = send({ type: 'stop_focus_session' });
    const downgrading = send({ type: 'logout_pro' });
    for (let index = 0; index < 8; index++) {
      await new Promise(resolve => setImmediate(resolve));
    }

    releaseQuery.resolve();
    await Promise.all([starting, stopping, downgrading]);

    assert.equal(api.storage.sync.data.credentials.isPro, false);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
  }, { local: { rules, activeRuleListId: 'general' } });
});

test('a tab update cannot close a site after Whitelist Focus has stopped', async () => {
  const rules = [
    makeFocusRule(93, 'general', { blockURL: 'allowed.example', isWhitelist: true })
  ];

  await withWorker(async ({ api, send }) => {
    await send({
      type: 'start_focus_session',
      duration: 5,
      focusMode: 'whitelist'
    });

    const rulesReadStarted = createDeferred();
    const releaseRulesRead = createDeferred();
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let blockRulesRead = true;
    api.storage.local.get = (keys, callback) => {
      if (blockRulesRead && keys === 'rules') {
        blockRulesRead = false;
        rulesReadStarted.resolve();
        return releaseRulesRead.promise.then(() => originalGet(keys, callback));
      }
      return originalGet(keys, callback);
    };

    const enforcement = api.tabs.onUpdated.listeners[0](21, {
      url: 'https://blocked.example/'
    }, { id: 21, active: false, url: 'https://blocked.example/' });
    await rulesReadStarted.promise;
    await send({ type: 'stop_focus_session' });
    releaseRulesRead.resolve();
    await enforcement;

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.deepEqual(api.removedTabs, []);
  }, { local: { rules, activeRuleListId: 'general' } });
});

test('a same-document path change applies an active rule without waiting for reload', async () => {
  const rules = [
    makeFocusRule(94, 'general', { blockURL: 'youtube.com/shorts' })
  ];

  await withWorker(async ({ api }) => {
    const url = 'https://www.youtube.com/shorts/example';
    api.tabs.values.push({ id: 94, active: false, url });

    await api.tabs.onUpdated.listeners[0](94, { url }, {
      id: 94,
      active: false,
      url
    });

    assert.equal(api.updatedTabs.length, 1);
    assert.equal(api.updatedTabs[0].tabId, 94);
    const destination = new URL(api.updatedTabs[0].details.url);
    assert.equal(destination.pathname, '/blocked.html');
    assert.equal(destination.searchParams.get('reason'), 'always');
    assert.equal(destination.searchParams.get('url'), 'youtube.com%2Fshorts');
  }, { local: { rules, activeRuleListId: 'general' } });
});

test('release builds do not retain the RC-only SPA diagnostic event', async () => {
  const rules = [
    makeFocusRule(941, 'general', { blockURL: 'youtube.com/shorts' })
  ];

  await withWorker(async ({ api }) => {
    const url = 'https://www.youtube.com/shorts/private-example';
    api.tabs.values.push({ id: 941, active: false, url });

    await api.tabs.onUpdated.listeners[0](941, { url }, {
      id: 941,
      active: false,
      url
    });

    const event = api.storage.local.data.diagnosticEvents?.find(candidate =>
      candidate.source === 'spa_navigation' && candidate.code === 'url_change'
    );
    assert.equal(event, undefined);
  }, {
    settings: { debugMode: true },
    local: { rules, activeRuleListId: 'general' }
  });
});

test('Whitelist Focus remains authoritative over SPA blacklist enforcement', async () => {
  const rules = [
    makeFocusRule(95, 'general', { blockURL: 'youtube.com/shorts' }),
    makeFocusRule(96, 'general', { blockURL: 'youtube.com', isWhitelist: true })
  ];

  await withWorker(async ({ api, send }) => {
    await send({
      type: 'start_focus_session',
      duration: 5,
      focusMode: 'whitelist'
    });

    const url = 'https://www.youtube.com/shorts/example';
    api.tabs.values.push({ id: 95, active: false, url });
    await api.tabs.onUpdated.listeners[0](95, { url }, {
      id: 95,
      active: false,
      url
    });

    assert.deepEqual(api.removedTabs, []);
    assert.deepEqual(api.updatedTabs, []);
  }, { local: { rules, activeRuleListId: 'general' } });
});

test('a stale alarm from an earlier focus session cannot end a newer session', async () => {
  await withWorker(async ({ api, send, alarm }) => {
    await send({ type: 'start_focus_session', duration: 1 });
    const staleEndTime = api.storage.local.data.focusSession.focusEndTime;
    await send({ type: 'stop_focus_session' });
    await send({ type: 'start_focus_session', duration: 10 });
    const currentEndTime = api.storage.local.data.focusSession.focusEndTime;

    await alarm({ name: 'end_focus_session', scheduledTime: staleEndTime });

    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.focusSession.focusEndTime, currentEndTime);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
    assert.equal(api.notificationsCreated.length, 0);
  });
});

test('an alarm delivered after a focus session was stopped is ignored', async () => {
  await withWorker(async ({ api, send, alarm }) => {
    await send({ type: 'start_focus_session', duration: 3 });
    const scheduledTime = api.storage.local.data.focusSession.focusEndTime;
    await send({ type: 'stop_focus_session' });

    await alarm({ name: 'end_focus_session', scheduledTime });

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
    assert.equal(api.notificationsCreated.length, 0);
  });
});

test('windowless minute recovery completes an expired Focus session after a missed alarm', async () => {
  const endTime = Date.now() - 30_000;
  const rules = [
    makeFocusRule(401, 'general', { blockURL: 'general-recovery.example' }),
    makeFocusRule(402, 'list-1', { blockURL: 'study-recovery.example' })
  ];
  await withWorker(async ({ api, alarm }) => {
    api.dynamicRules = [{ id: 401 }, { id: 402 }];
    api.alarmValues.set('end_focus_session', { name: 'end_focus_session', scheduledTime: endTime });

    await alarm({ name: 'update_scheduled_rules' });

    assert.deepEqual(api.storage.local.data.focusSession, {
      focusActive: false,
      focusEndTime: 0,
      isHardcore: false,
      focusMode: 'blacklist'
    });
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [401]);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
    assert.equal(api.notificationsCreated[0].id, 'focus_session_ended');
    const completed = Object.values(api.storage.local.data.telemetryBuckets || {})
      .reduce((total, bucket) => total + (bucket.counters?.focus_completed || 0), 0);
    assert.equal(completed, 1);
    assert.equal(api.windows, undefined);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
  }, {
    local: {
      rules,
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: true,
        focusMode: 'whitelist'
      },
      ...createPendingTelemetry()
    },
    supportsWindows: false
  });
});

test('windowless startup recovers an expired Focus session before final DNR integrity', async () => {
  const endTime = Date.now() - 5_000;
  const rules = [
    makeFocusRule(411, 'general', { blockURL: 'general-startup-recovery.example' }),
    makeFocusRule(412, 'list-1', { blockURL: 'study-startup-recovery.example' })
  ];
  await withWorker(async ({ api, startup }) => {
    api.dynamicRules = [{ id: 411 }, { id: 412 }];

    await startup();

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [411]);
    assert.equal(api.notificationsCreated.length, 1);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      rules,
      activeRuleListId: 'general',
      lastCheck: Date.now(),
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: true,
        focusMode: 'whitelist'
      }
    },
    supportsWindows: false
  });
});

test('minute recovery recreates a missing future Focus completion alarm without ending the session', async () => {
  const endTime = Date.now() + 15 * 60_000;
  await withWorker(async ({ api, alarm }) => {
    assert.equal(api.alarmValues.has('end_focus_session'), false);

    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.alarmValues.get('end_focus_session').when, endTime);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
    assert.equal(api.notificationsCreated.length, 0);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('startup recreates a missing future Focus completion alarm', async () => {
  const endTime = Date.now() + 20 * 60_000;
  await withWorker(async ({ api, startup }) => {
    await startup();

    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.alarmValues.get('end_focus_session').when, endTime);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
  }, {
    local: {
      activeRuleListId: 'general',
      lastCheck: Date.now(),
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('an exact future Focus alarm is not recreated by every minute watchdog', async () => {
  const endTime = Date.now() + 10 * 60_000;
  await withWorker(async ({ api, alarm }) => {
    api.alarmValues.set('end_focus_session', {
      name: 'end_focus_session',
      scheduledTime: endTime
    });
    const originalCreate = api.alarms.create.bind(api.alarms);
    let completionAlarmWrites = 0;
    api.alarms.create = (name, details) => {
      if (name === 'end_focus_session') completionAlarmWrites += 1;
      return originalCreate(name, details);
    };

    await alarm({ name: 'update_scheduled_rules' });
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(completionAlarmWrites, 0);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('minute recovery replaces a stale future Focus completion alarm', async () => {
  const endTime = Date.now() + 12 * 60_000;
  await withWorker(async ({ api, alarm }) => {
    api.alarmValues.set('end_focus_session', {
      name: 'end_focus_session',
      scheduledTime: endTime - 60_000
    });

    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.alarmValues.get('end_focus_session').when, endTime);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('the scheduled Focus alarm completes a valid session through the shared recovery path', async () => {
  const endTime = Date.now() - 10;
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'end_focus_session', scheduledTime: endTime });

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
  }, {
    local: {
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('simultaneous Focus alarm and minute recovery record completion exactly once', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    await Promise.all([
      alarm({ name: 'end_focus_session', scheduledTime: endTime }),
      alarm({ name: 'update_scheduled_rules' })
    ]);

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('a newer Focus start supersedes stale cleanup while still accounting for the expired session', async () => {
  const expiredEndTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm, send }) => {
    const recoveryReadStarted = createDeferred();
    const resumeRecoveryRead = createDeferred();
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let blocked = false;
    api.storage.local.get = (keys, callback) => {
      if (!blocked && Array.isArray(keys) && keys.includes('focusSession')) {
        blocked = true;
        const snapshot = originalGet(keys, callback);
        recoveryReadStarted.resolve();
        return resumeRecoveryRead.promise.then(() => snapshot);
      }
      return originalGet(keys, callback);
    };

    const recovery = alarm({ name: 'update_scheduled_rules' });
    await recoveryReadStarted.promise;
    const starting = send({ type: 'start_focus_session', duration: 5 });
    await new Promise(resolve => setImmediate(resolve));
    resumeRecoveryRead.resolve();
    await Promise.all([recovery, starting]);

    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.focusSession.focusEndTime > Date.now(), true);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
    assert.equal(api.alarmValues.get('end_focus_session').when,
      api.storage.local.data.focusSession.focusEndTime);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: expiredEndTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('a failed expired Focus state write is retried without double-counting completion', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let rejectCompletionWrite = true;
    api.storage.local.set = (values, callback) => {
      if (rejectCompletionWrite && values.focusSession?.focusActive === false) {
        rejectCompletionWrite = false;
        return Promise.reject(new Error('focus state write unavailable'));
      }
      return originalSet(values, callback);
    };

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);

    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('Daily Limit sampling failure cannot prevent expired Focus cleanup', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let failed = false;
    api.storage.local.get = (keys, callback) => {
      if (!failed && keys === 'dailyRuleUsage') {
        failed = true;
        return Promise.reject(new Error('Daily Limit sample unavailable'));
      }
      return originalGet(keys, callback);
    };

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));

    assert.equal(failed, true);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('malformed active Focus state is cleared without recording a successful session', async () => {
  await withWorker(async ({ api, alarm }) => {
    api.dynamicRules = [{ id: 999 }];
    api.alarmValues.set('end_focus_session', {
      name: 'end_focus_session',
      scheduledTime: Date.now() + 60_000
    });

    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
    assert.equal(api.notificationsCreated.length, 0);
    assert.deepEqual(api.dynamicRules, []);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: 'invalid',
        isHardcore: true,
        focusMode: 'whitelist'
      }
    },
    supportsWindows: false
  });
});

test('starting a new Focus session first accounts for an expired previous session', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, send }) => {
    const response = await send({ type: 'start_focus_session', duration: 5 });

    assert.equal(response.success, true);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.focusSession.focusEndTime > Date.now(), true);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

for (const [label, credentials] of [
  ['Free', { isPro: false, licenseKey: null }],
  ['legacy', {
    isPro: false,
    licenseKey: null,
    isLegacyUser: true,
    installationDate: '2025-12-01T00:00:00.000Z'
  }]
]) {
  test(`${label} expired Focus recovery remains available without current Pro access`, async () => {
    const endTime = Date.now() - 1_000;
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });

      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
      assert.equal(api.notificationsCreated.length, 1);
      assert.equal(api.windows, undefined);
    }, {
      credentials,
      local: {
        activeRuleListId: 'general',
        focusSession: {
          focusActive: true,
          focusEndTime: endTime,
          isHardcore: false,
          focusMode: 'blacklist'
        }
      },
      supportsWindows: false
    });
  });
}

test('notification failure cannot roll back an expired Focus completion', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    api.notifications.create = () => { throw new Error('notifications unavailable'); };

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('Focus recovery read failure cannot stop the minute DNR and permission watchdog', async () => {
  await withWorker(async ({ api, alarm }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let rejectedRecoveryRead = false;
    api.storage.local.get = (keys, callback) => {
      if (!rejectedRecoveryRead && Array.isArray(keys) && keys.includes('focusSession')) {
        rejectedRecoveryRead = true;
        return Promise.reject(new Error('focus state unavailable'));
      }
      return originalGet(keys, callback);
    };
    let permissionChecks = 0;
    let dnrReads = 0;
    const originalDnrRead = api.declarativeNetRequest.getDynamicRules;
    api.permissions.contains = async () => {
      permissionChecks += 1;
      return true;
    };
    api.declarativeNetRequest.getDynamicRules = async () => {
      dnrReads += 1;
      return originalDnrRead();
    };

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));

    assert.equal(rejectedRecoveryRead, true);
    assert.equal(permissionChecks, 1);
    assert.equal(dnrReads, 1);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
    assert.equal(api.windows, undefined);
  }, { supportsWindows: false });
});

test('failed Focus alarm recreation keeps the future session and retries next minute', async () => {
  const endTime = Date.now() + 15 * 60_000;
  await withWorker(async ({ api, alarm }) => {
    const originalCreate = api.alarms.create.bind(api.alarms);
    let rejectAlarm = true;
    api.alarms.create = (name, details) => {
      if (name === 'end_focus_session' && rejectAlarm) {
        rejectAlarm = false;
        return Promise.reject(new Error('alarm persistence unavailable'));
      }
      return originalCreate(name, details);
    };

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.alarmValues.has('end_focus_session'), false);

    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.alarmValues.get('end_focus_session').when, endTime);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('Statistics failure after Focus cleanup cannot restore or double-complete the session', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    const originalGet = api.storage.local.get.bind(api.storage.local);
    let rejectStatisticsRead = true;
    api.storage.local.get = (keys, callback) => {
      if (rejectStatisticsRead && Array.isArray(keys) && keys.includes('statistics')) {
        rejectStatisticsRead = false;
        return Promise.reject(new Error('statistics unavailable'));
      }
      return originalGet(keys, callback);
    };

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));
    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics, undefined);
    assert.equal(api.notificationsCreated.length, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('failed Focus diagnostics and telemetry cannot undo completion or Statistics', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      if (Object.hasOwn(values, 'diagnosticEvents') || Object.hasOwn(values, 'telemetryBuckets')) {
        return Promise.reject(new Error('completion reporting unavailable'));
      }
      return originalSet(values, callback);
    };

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
  }, {
    settings: { debugMode: true },
    local: {
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 },
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('minute recovery never ends a future Focus session early, while its matching alarm keeps tolerance', async () => {
  const now = Date.now();
  const endTime = now + 500;
  await withWorker(async ({ api, alarm }) => {
    const previousNow = Date.now;
    Date.now = () => now;
    try {
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
      assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);

      await alarm({ name: 'end_focus_session', scheduledTime: endTime });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    } finally {
      Date.now = previousNow;
    }
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('a stale alarm cannot complete a different expired Focus session, but minute recovery can', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'end_focus_session', scheduledTime: endTime - 60_000 });
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);

    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('completion alarm cleanup failure cannot roll back expired Focus state', async () => {
  const endTime = Date.now() - 1_000;
  await withWorker(async ({ api, alarm }) => {
    api.alarmValues.set('end_focus_session', {
      name: 'end_focus_session',
      scheduledTime: endTime
    });
    const originalClear = api.alarms.clear.bind(api.alarms);
    api.alarms.clear = name => name === 'end_focus_session'
      ? Promise.reject(new Error('alarm cleanup unavailable'))
      : originalClear(name);

    await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
  }, {
    local: {
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('a transient completion DNR failure is repaired by the same minute watchdog', async () => {
  const endTime = Date.now() - 1_000;
  const rule = makeFocusRule(421, 'general', { blockURL: 'post-focus.example' });
  await withWorker(async ({ api, alarm }) => {
    api.dynamicRules = [{ id: 999 }];
    const originalRead = api.declarativeNetRequest.getDynamicRules;
    let rejectFirstRead = true;
    api.declarativeNetRequest.getDynamicRules = async () => {
      if (rejectFirstRead) {
        rejectFirstRead = false;
        throw new Error('DNR state temporarily unavailable');
      }
      return originalRead();
    };

    await alarm({ name: 'update_scheduled_rules' });

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.deepEqual(api.dynamicRules.map(item => item.id), [421]);
  }, {
    local: {
      rules: [rule],
      activeRuleListId: 'general',
      focusSession: {
        focusActive: true,
        focusEndTime: endTime,
        isHardcore: false,
        focusMode: 'blacklist'
      }
    },
    supportsWindows: false
  });
});

test('Pro Focus rejects oversized global DNR activation before changing its session or alarm', async () => {
  const rules = [
    makeFocusRule(81, 'general', { blockURL: 'general.example' }),
    makeFocusRule(82, 'list-1', { blockURL: 'study.example' })
  ];
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [81]);
    const previousSession = structuredClone(api.storage.local.data.focusSession);
    const writes = [];
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      writes.push(Object.keys(values));
      return originalSet(values, callback);
    };

    const response = await send({ type: 'start_focus_session', duration: 5 });

    assert.equal(response.success, false);
    assert.equal(response.code, 'dnr_rule_limit_reached');
    assert.match(response.error, /2\/1/);
    assert.deepEqual(api.storage.local.data.focusSession, previousSession);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [81]);
    assert.deepEqual(writes, []);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules, activeRuleListId: 'general' },
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('legacy Focus rejects the same global DNR overflow without requiring a Pro flag', async () => {
  const rules = [
    makeFocusRule(83, 'general', { blockURL: 'general.example' }),
    makeFocusRule(84, 'list-1', { blockURL: 'study.example' })
  ];
  await withWorker(async ({ api, send }) => {
    const response = await send({ type: 'start_focus_session', duration: 45 });

    assert.equal(response.success, false);
    assert.equal(response.code, 'dnr_rule_limit_reached');
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.equal(api.windows, undefined);
  }, {
    credentials: {
      isPro: false,
      isLegacyUser: true,
      installationDate: '2025-12-01T00:00:00.000Z'
    },
    local: { rules, activeRuleListId: 'general' },
    dnrLimits: { MAX_NUMBER_OF_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('Free Focus starts at browser capacity because preserved paid profiles stay inactive', async () => {
  const rules = [
    makeFocusRule(85, 'general', { blockURL: 'general.example' }),
    makeFocusRule(86, 'list-1', { blockURL: 'study.example' })
  ];
  await withWorker(async ({ api, send }) => {
    const response = await send({ type: 'start_focus_session', duration: 25 });

    assert.equal(response.success, true);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [85]);
    assert.equal(api.alarmValues.has('end_focus_session'), true);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { rules, activeRuleListId: 'list-1' },
    dnrLimits: { MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 1 },
    supportsWindows: false
  });
});

test('Focus rolls back its session and alarm if an unreported browser quota rejects activation', async () => {
  const rules = [
    makeFocusRule(87, 'general', { blockURL: 'general.example' }),
    makeFocusRule(88, 'list-1', { blockURL: 'study.example' })
  ];
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const previousSession = structuredClone(api.storage.local.data.focusSession);
    const originalUpdate = api.declarativeNetRequest.updateDynamicRules;
    api.declarativeNetRequest.updateDynamicRules = async update => {
      if (update.addRules.some(rule => rule.id === 88)) {
        throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
      }
      return originalUpdate(update);
    };

    const response = await send({ type: 'start_focus_session', duration: 5 });

    assert.equal(response.success, false);
    assert.equal(response.code, 'dnr_rule_limit_reached');
    assert.deepEqual(api.storage.local.data.focusSession, previousSession);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [87]);
    const counters = Object.values(api.storage.local.data.telemetryBuckets || {})
      .flatMap(bucket => Object.keys(bucket.counters || {}));
    assert.equal(counters.includes('focus_started'), false);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      rules,
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('Focus failure responses survive rejected diagnostics and analytics writes', async () => {
  const rules = [
    makeFocusRule(94, 'general', { blockURL: 'general.example' }),
    makeFocusRule(95, 'list-1', { blockURL: 'study.example' })
  ];
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      if (Object.hasOwn(values, 'diagnosticState') || Object.hasOwn(values, 'telemetryBuckets')) {
        return Promise.reject(new Error('failure reporting storage is unavailable'));
      }
      return originalSet(values, callback);
    };
    api.declarativeNetRequest.updateDynamicRules = async () => {
      throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
    };

    const response = await send({ type: 'start_focus_session', duration: 5 });

    assert.equal(response.success, false);
    assert.equal(response.code, 'dnr_rule_limit_reached');
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [94]);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      rules,
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('Focus stop failures still respond when diagnostics and analytics both reject', async () => {
  const focusSession = {
    focusActive: true,
    focusEndTime: Date.now() + 10 * 60 * 1000,
    isHardcore: false,
    focusMode: 'blacklist'
  };
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      if (
        Object.hasOwn(values, 'focusSession') ||
        Object.hasOwn(values, 'diagnosticState') ||
        Object.hasOwn(values, 'telemetryBuckets')
      ) {
        return Promise.reject(new Error('storage is unavailable'));
      }
      return originalSet(values, callback);
    };

    const response = await send({ type: 'stop_focus_session' });

    assert.deepEqual(response, { success: false, error: 'storage is unavailable' });
    assert.deepEqual(api.storage.local.data.focusSession, focusSession);
  }, {
    local: {
      focusSession,
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('a failed replacement Focus restores the previously active session and exact alarm', async () => {
  const rules = [makeFocusRule(89, 'general', { blockURL: 'restore.example' })];
  await withWorker(async ({ api, send }) => {
    const started = await send({ type: 'start_focus_session', duration: 30 });
    assert.equal(started.success, true);
    const previousSession = structuredClone(api.storage.local.data.focusSession);
    const previousEndTime = api.alarmValues.get('end_focus_session').when;
    const originalGetDynamicRules = api.declarativeNetRequest.getDynamicRules;
    let rejectNextSync = true;
    api.declarativeNetRequest.getDynamicRules = async () => {
      if (rejectNextSync) {
        rejectNextSync = false;
        throw new Error('browser DNR state is temporarily unavailable');
      }
      return originalGetDynamicRules();
    };

    const response = await send({ type: 'start_focus_session', duration: 45 });

    assert.equal(response.success, false);
    assert.equal(response.code, 'dnr_sync_failed');
    assert.deepEqual(api.storage.local.data.focusSession, previousSession);
    assert.equal(api.alarmValues.get('end_focus_session').when, previousEndTime);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [89]);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules, activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('a newer stop still wins when a rejected Focus synchronization finishes late', async () => {
  const rules = [
    makeFocusRule(90, 'general', { blockURL: 'general.example' }),
    makeFocusRule(91, 'list-1', { blockURL: 'study.example' })
  ];
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const startedUpdate = createDeferred();
    const releaseUpdate = createDeferred();
    const originalUpdate = api.declarativeNetRequest.updateDynamicRules;
    api.declarativeNetRequest.updateDynamicRules = async update => {
      if (update.addRules.some(rule => rule.id === 91)) {
        startedUpdate.resolve();
        await releaseUpdate.promise;
        throw new Error('Exceeded MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES');
      }
      return originalUpdate(update);
    };

    const starting = send({ type: 'start_focus_session', duration: 5 });
    await startedUpdate.promise;
    const stopping = send({ type: 'stop_focus_session' });
    releaseUpdate.resolve();
    await Promise.all([starting, stopping]);

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [90]);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules, activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('the worker remains available when the optional windows API is missing', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal(api.windows, undefined);
    const response = await send({ type: 'start_focus_session', duration: 25 });
    assert.equal(response.success, true);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
  }, { supportsWindows: false });
});

test('Free users can start the standard 25-minute Focus Session', async () => {
  await withWorker(async ({ api, send }) => {
    const before = Date.now();
    const response = await send({ type: 'start_focus_session' });
    const session = api.storage.local.data.focusSession;

    assert.equal(response.success, true);
    assert.equal(session.focusActive, true);
    assert.equal(session.focusMode, 'blacklist');
    assert.equal(session.isHardcore, false);
    assert.equal(session.focusEndTime >= before + 25 * 60 * 1000, true);
    assert.equal(session.focusEndTime <= Date.now() + 25 * 60 * 1000, true);
    assert.equal(api.alarmValues.has('end_focus_session'), true);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' }
  });
});

test('Free Focus rejects custom duration, Hardcore, and Whitelist before changing state', async () => {
  await withWorker(async ({ api, send }) => {
    for (const request of [
      { duration: 1 },
      { duration: 24 },
      { duration: 26 },
      { duration: 240 },
      { duration: 25, isHardcore: true },
      { duration: 25, focusMode: 'whitelist' }
    ]) {
      const response = await send({ type: 'start_focus_session', ...request });
      assert.deepEqual(response, {
        success: false,
        error: 'pro_required',
        code: 'pro_required'
      });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.deepEqual(api.dynamicRules, []);
      assert.equal(api.storage.local.data.telemetryBuckets, undefined);
    }
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { activeRuleListId: 'general' }
  });
});

test('the worker rejects malformed Focus durations, modes, and Hardcore values', async () => {
  await withWorker(async ({ api, send }) => {
    for (const duration of [0, -1, 241, 2.5, '25', Number.NaN, Number.POSITIVE_INFINITY]) {
      const response = await send({ type: 'start_focus_session', duration });
      assert.equal(response.success, false);
      assert.equal(response.code, 'invalid_focus_duration');
    }

    for (const focusMode of ['', 'BLACKLIST', 'other', true]) {
      const response = await send({ type: 'start_focus_session', focusMode });
      assert.equal(response.success, false);
      assert.equal(response.code, 'invalid_focus_mode');
    }

    for (const isHardcore of ['true', 1, {}]) {
      const response = await send({ type: 'start_focus_session', isHardcore });
      assert.equal(response.success, false);
      assert.equal(response.code, 'invalid_focus_hardcore');
    }

    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
  });
});

test('a malformed Focus request cannot supersede a valid session already being started', async () => {
  await withWorker(async ({ api, send }) => {
    const writeStarted = createDeferred();
    const releaseWrite = createDeferred();
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let delayed = false;
    api.storage.local.set = async values => {
      if (!delayed && values.focusSession?.focusActive === true) {
        delayed = true;
        writeStarted.resolve();
        await releaseWrite.promise;
      }
      return originalSet(values);
    };

    const starting = send({ type: 'start_focus_session', duration: 5 });
    await writeStarted.promise;
    const rejected = await send({ type: 'start_focus_session', duration: 0 });
    releaseWrite.resolve();
    const started = await starting;

    assert.equal(rejected.code, 'invalid_focus_duration');
    assert.equal(started.success, true);
    assert.equal(started.superseded, undefined);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
  });
});

test('both Pro and legacy access can start all paid Focus configurations', async () => {
  for (const credentials of [
    { isPro: true, installationDate: '2026-08-01T00:00:00.000Z' },
    {
      isPro: false,
      isLegacyUser: true,
      licenseKey: null,
      installationDate: '2025-12-01T00:00:00.000Z'
    }
  ]) {
    await withWorker(async ({ api, send }) => {
      const response = await send({
        type: 'start_focus_session',
        duration: 240,
        isHardcore: true,
        focusMode: 'whitelist'
      });

      assert.equal(response.success, true);
      assert.equal(api.storage.local.data.focusSession.focusMode, 'whitelist');
      assert.equal(api.storage.local.data.focusSession.isHardcore, true);
    }, { credentials });
  }
});

test('Free worker Focus activates only General even while storage points to Study', async () => {
  const rules = [
    makeFocusRule(101, 'general', { blockURL: 'general.example' }),
    makeFocusRule(102, 'list-1', { blockURL: 'study.example' })
  ];

  await withWorker(async ({ api, send }) => {
    const response = await send({ type: 'start_focus_session', duration: 25 });

    assert.equal(response.success, true);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [101]);
    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.id), [101, 102]);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { rules, activeRuleListId: 'list-1' }
  });
});

test('Pro downgrade unlocks Hardcore Whitelist Focus and keeps only General browser rules', async () => {
  const rules = [
    makeFocusRule(111, 'general', { blockURL: 'general.example' }),
    makeFocusRule(112, 'list-1', { blockURL: 'study.example' })
  ];

  await withWorker(async ({ api, send }) => {
    const started = await send({
      type: 'start_focus_session',
      duration: 40,
      isHardcore: true,
      focusMode: 'whitelist'
    });
    const originalDeadline = api.storage.local.data.focusSession.focusEndTime;
    assert.equal(started.success, true);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [111, 112]);

    const downgraded = await send({ type: 'logout_pro' });

    assert.equal(downgraded.success, true);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.deepEqual(api.storage.local.data.focusSession, {
      focusActive: true,
      focusEndTime: originalDeadline,
      isHardcore: false,
      focusMode: 'blacklist'
    });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [111]);
    assert.deepEqual(api.storage.local.data.rules.map(rule => rule.id), [111, 112]);
    assert.equal(api.alarmValues.has('end_focus_session'), true);
  }, { local: { rules, activeRuleListId: 'list-1' } });
});

test('downgrade resynchronizes active Focus even when General was already selected', async () => {
  const rules = [
    makeFocusRule(121, 'general', { blockURL: 'general.example' }),
    makeFocusRule(122, 'list-1', { blockURL: 'study.example' })
  ];

  await withWorker(async ({ api, send }) => {
    await send({ type: 'start_focus_session', duration: 25 });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [121, 122]);

    await send({ type: 'logout_pro' });

    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [121]);
  }, { local: { rules, activeRuleListId: 'general' } });
});

test('legacy users keep paid Focus settings and custom lists after their Pro flag changes', async () => {
  const rules = [
    makeFocusRule(131, 'general', { blockURL: 'general.example' }),
    makeFocusRule(132, 'list-1', { blockURL: 'study.example' })
  ];

  await withWorker(async ({ api, send }) => {
    await send({
      type: 'start_focus_session',
      duration: 45,
      isHardcore: true,
      focusMode: 'whitelist'
    });
    await send({ type: 'logout_pro' });

    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
    assert.equal(api.storage.local.data.focusSession.focusMode, 'whitelist');
    assert.equal(api.storage.local.data.focusSession.isHardcore, true);
    assert.equal(api.contextMenuPresent, true);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [131, 132]);
  }, {
    credentials: {
      isPro: true,
      isLegacyUser: true,
      installationDate: '2025-12-01T00:00:00.000Z'
    },
    local: { rules, activeRuleListId: 'list-1' }
  });
});

test('worker Whitelist Focus closes lookalike sites and protected-name bypass URLs', async () => {
  const rules = [
    makeFocusRule(141, 'general', { blockURL: 'allowed.example', isWhitelist: true })
  ];

  await withWorker(async ({ api, send }) => {
    api.tabs.values.push(
      { id: 1, url: 'https://allowed.example/' },
      { id: 2, url: 'https://notallowed.example/' },
      { id: 3, url: 'https://evil.example/?next=blockdistraction.com' },
      { id: 4, url: 'https://blockdistraction.com/account.html' }
    );

    const response = await send({
      type: 'start_focus_session',
      duration: 5,
      focusMode: 'whitelist'
    });
    assert.equal(response.success, true);
    assert.deepEqual(api.removedTabs, [2, 3]);

    api.tabs.values.push({ id: 9, active: false, url: 'https://evil.example/?next=allowed.example' });
    await api.tabs.onUpdated.listeners[0](9, {
      url: 'https://evil.example/?next=allowed.example'
    }, { id: 9, active: false, url: 'https://evil.example/?next=allowed.example' });
    assert.deepEqual(api.removedTabs, [2, 3, 9]);
  }, { local: { rules, activeRuleListId: 'general' } });
});

test('windowless worker Whitelist Focus preserves Google and YouTube OAuth popups', async () => {
  const rules = [
    makeFocusRule(143, 'general', { blockURL: 'allowed.example', isWhitelist: true })
  ];

  await withWorker(async ({ api, send }) => {
    api.tabs.values.push(
      { id: 1, url: 'https://allowed.example/' },
      { id: 2, url: 'https://accounts.google.com/o/oauth2/auth' },
      { id: 3, url: 'https://accounts.youtube.com/accounts/SetSID' },
      { id: 4, url: 'https://youtube.com/watch?v=1' },
      { id: 5, url: 'https://accounts.youtube.com.evil.example/' },
      { id: 6, url: 'https://markdigital.cc/' },
      { id: 7, url: 'https://markdigital.com/' }
    );

    const response = await send({
      type: 'start_focus_session',
      duration: 5,
      focusMode: 'whitelist'
    });

    assert.equal(response.success, true);
    assert.deepEqual(api.removedTabs, [4, 5, 7]);

    await api.tabs.onUpdated.listeners[0](9, {
      url: 'https://accounts.google.com/signin/oauth/consent'
    }, {
      id: 9,
      active: false,
      url: 'https://accounts.google.com/signin/oauth/consent'
    });

    assert.deepEqual(api.removedTabs, [4, 5, 7]);
    assert.equal(api.windows, undefined);
  }, {
    local: { rules, activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('windowless minute watchdog activates overnight rules, survives midnight, and expires at the end', async () => {
  const initial = new Date(2026, 7, 3, 21, 59);
  const scheduled = makeScheduledRule(401, 'general', { blockURL: 'night.example' });

  await withControlledClock(initial, async clock => {
    await withWorker(async ({ api, alarm }) => {
      api.tabs.values.push(
        { id: 4011, url: 'https://safe.example/' },
        { id: 4012, url: 'https://night.example/watch' }
      );
      const fullQueries = countFullTabQueries(api);

      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules, []);
      assert.equal(fullQueries(), 0);

      clock.set(new Date(2026, 7, 3, 22, 0));
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [401]);
      assert.deepEqual(api.removedTabs, [4012]);
      assert.equal(fullQueries(), 2);

      for (const now of [
        new Date(2026, 7, 3, 23, 59),
        new Date(2026, 7, 4, 0, 0),
        new Date(2026, 7, 4, 5, 59)
      ]) {
        clock.set(now);
        await alarm({ name: 'update_scheduled_rules' });
        assert.deepEqual(api.dynamicRules.map(rule => rule.id), [401]);
        assert.equal(api.dnrUpdates.length, 1);
        assert.equal(fullQueries(), 2);
      }

      clock.set(new Date(2026, 7, 4, 6, 0));
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules, []);
      assert.equal(api.dnrUpdates.length, 2);
      assert.deepEqual(api.dnrUpdates[1], { removeRuleIds: [401], addRules: [] });
      assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
      assert.equal(api.windows, undefined);
    }, {
      local: { rules: [scheduled], activeRuleListId: 'general' },
      supportsWindows: false
    });
  });
});

test('windowless workers associate early Saturday and Monday with the previous selected weekday', async () => {
  for (const { id, days, initial, expires } of [
    {
      id: 411,
      days: [5],
      initial: new Date(2026, 7, 8, 2, 30),
      expires: new Date(2026, 7, 8, 6, 0)
    },
    {
      id: 412,
      days: [0],
      initial: new Date(2026, 7, 10, 2, 30),
      expires: new Date(2026, 7, 10, 6, 0)
    }
  ]) {
    const scheduled = makeScheduledRule(id, 'general', { days });
    await withControlledClock(initial, async clock => {
      await withWorker(async ({ api, alarm }) => {
        await alarm({ name: 'update_scheduled_rules' });
        assert.deepEqual(api.dynamicRules.map(rule => rule.id), [id]);

        clock.set(expires);
        await alarm({ name: 'update_scheduled_rules' });
        assert.deepEqual(api.dynamicRules, []);
        assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
        assert.equal(api.windows, undefined);
      }, {
        local: { rules: [scheduled], activeRuleListId: 'general' },
        supportsWindows: false
      });
    });
  }
});

test('windowless startup recovers a missed overnight activation and closes existing matching tabs', async () => {
  const initial = new Date(2026, 7, 4, 3, 10);
  const scheduled = makeScheduledRule(421, 'general', { blockURL: 'late-night.example' });

  await withControlledClock(initial, async clock => {
    await withWorker(async ({ api, startup }) => {
      api.tabs.values.push(
        { id: 4211, url: 'https://safe.example/' },
        { id: 4212, url: 'https://late-night.example/video' }
      );

      await startup();

      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [421]);
      assert.equal(api.removedTabs.includes(4212), true);
      assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
      assert.equal(api.windows, undefined);
    }, {
      local: {
        rules: [scheduled],
        activeRuleListId: 'general',
        lastCheck: clock.now().getTime()
      },
      supportsWindows: false
    });
  });
});

test('windowless watchdog recovers an overnight end missed while Firefox Android was sleeping', async () => {
  const initial = new Date(2026, 7, 4, 5, 55);
  const scheduled = makeScheduledRule(431, 'general');

  await withControlledClock(initial, async clock => {
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [431]);

      clock.set(new Date(2026, 7, 4, 11, 40));
      await alarm({ name: 'update_scheduled_rules' });

      assert.deepEqual(api.dynamicRules, []);
      assert.deepEqual(api.dnrUpdates[1], { removeRuleIds: [431], addRules: [] });
      assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
      assert.equal(api.windows, undefined);
    }, {
      local: { rules: [scheduled], activeRuleListId: 'general' },
      supportsWindows: false
    });
  });
});

test('windowless overnight blocking continues to follow only the selected Rule List profile', async () => {
  const initial = new Date(2026, 7, 4, 2, 0);
  const rules = [
    makeScheduledRule(441, 'general', { days: [3], blockURL: 'general-night.example' }),
    makeScheduledRule(442, 'list-1', { days: [1], blockURL: 'study-night.example' })
  ];

  await withControlledClock(initial, async () => {
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [442]);

      api.storage.local.data.activeRuleListId = 'general';
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules, []);
      assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
      assert.equal(api.windows, undefined);
    }, {
      local: { rules, activeRuleListId: 'list-1' },
      supportsWindows: false
    });
  });
});

test('Free worker intents cannot create or introduce paid overnight schedules', async () => {
  const original = makeFocusRule(451, 'general', { blockURL: 'basic.example' });
  const overnight = { days: [1], startTime: '22:00', endTime: '06:00' };

  await withWorker(async ({ api, send }) => {
    const added = await send({
      type: 'rules:add',
      payload: {
        blockURL: 'unauthorized.example',
        assignment: { listId: 'general', blockingMode: 'schedule', schedule: overnight }
      }
    });
    const updated = await send({
      type: 'rules:update',
      payload: {
        ruleId: 451,
        assignmentListId: 'general',
        assignment: { listId: 'general', blockingMode: 'schedule', schedule: overnight }
      }
    });

    assert.equal(added.success, false);
    assert.equal(added.error.code, 'pro_required');
    assert.equal(updated.success, false);
    assert.equal(updated.error.code, 'pro_required');
    assert.deepEqual(api.storage.local.data.rules, [original]);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { rules: [original], activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('former Pro windowless workers can edit, toggle, clean, and delete inherited schedules', async () => {
  const initial = new Date(2026, 7, 4, 2, 0);
  const scheduled = makeScheduledRule(461, 'general', { blockURL: 'inherited.example' });

  await withControlledClock(initial, async () => {
    await withWorker(async ({ api, alarm, send }) => {
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [461]);

      const edited = await send({
        type: 'rules:update',
        payload: {
          ruleId: 461,
          assignmentListId: 'general',
          blockURL: 'renamed-inherited.example',
          assignment: {
            listId: 'general',
            blockingMode: 'schedule',
            schedule: { days: [1], startTime: '22:00', endTime: '06:00' }
          }
        }
      });
      assert.equal(edited.success, true);
      assert.equal(api.storage.local.data.rules[0].blockURL, 'renamed-inherited.example');

      const changed = await send({
        type: 'rules:update',
        payload: {
          ruleId: 461,
          assignmentListId: 'general',
          assignment: {
            listId: 'general',
            blockingMode: 'schedule',
            schedule: { days: [1], startTime: '21:00', endTime: '06:00' }
          }
        }
      });
      assert.equal(changed.success, false);
      assert.equal(changed.error.code, 'pro_required');
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [461]);

      const toggled = await send({
        type: 'rules:toggle',
        payload: { ruleId: 461, listId: 'general' }
      });
      assert.equal(toggled.success, true);
      assert.deepEqual(api.dynamicRules, []);

      const cleaned = await send({
        type: 'rules:update',
        payload: {
          ruleId: 461,
          assignmentListId: 'general',
          assignment: { listId: 'general', blockingMode: 'always', schedule: null }
        }
      });
      assert.equal(cleaned.success, true);
      assert.equal(api.storage.local.data.rules[0].assignments[0].blockingMode, 'always');

      const removed = await send({
        type: 'rules:removeAssignment',
        payload: { ruleId: 461, listId: 'general' }
      });
      assert.equal(removed.success, true);
      assert.equal(removed.targetDeleted, true);
      assert.deepEqual(api.storage.local.data.rules, []);
      assert.deepEqual(api.dynamicRules, []);
      assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
      assert.equal(api.windows, undefined);
    }, {
      credentials: { isPro: false, licenseKey: null },
      local: { rules: [scheduled], activeRuleListId: 'general' },
      supportsWindows: false
    });
  });
});

test('Free worker users can delete an inherited schedule at the exact ten-rule limit and add a basic rule', async () => {
  const rules = [
    makeScheduledRule(471, 'general', { blockURL: 'replace-night.example' }),
    ...Array.from({ length: 9 }, (_, index) =>
      makeFocusRule(472 + index, 'general', { blockURL: `free-${index}.example` })
    )
  ];

  await withWorker(async ({ api, send }) => {
    const removed = await send({
      type: 'rules:removeAssignment',
      payload: { ruleId: 471, listId: 'general' }
    });
    const replacement = await send({
      type: 'rules:add',
      payload: { blockURL: 'replacement.example', redirectURL: '', category: 'social' }
    });

    assert.equal(removed.success, true);
    assert.equal(replacement.success, true);
    assert.equal(api.storage.local.data.rules.length, 10);
    assert.equal(api.storage.local.data.rules.some(rule => rule.blockURL === 'replace-night.example'), false);
    assert.equal(api.storage.local.data.rules.some(rule => rule.blockURL === 'replacement.example'), true);
    assert.equal(api.dynamicRules.length, 10);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: { rules, activeRuleListId: 'general' },
    supportsWindows: false
  });
});

test('Pro and genuine legacy worker intents can create active overnight schedules', async () => {
  const initial = new Date(2026, 7, 4, 1, 30);

  for (const credentials of [
    { isPro: true },
    {
      isPro: false,
      isLegacyUser: true,
      licenseKey: null,
      installationDate: '2025-12-01T00:00:00.000Z'
    }
  ]) {
    await withControlledClock(initial, async () => {
      await withWorker(async ({ api, send }) => {
        const result = await send({
          type: 'rules:add',
          payload: {
            blockURL: 'authorized-night.example',
            assignment: {
              listId: 'general',
              blockingMode: 'schedule',
              schedule: { days: [1], startTime: '22:00', endTime: '06:00' }
            }
          }
        });

        assert.equal(result.success, true);
        assert.equal(api.storage.local.data.rules[0].assignments[0].blockingMode, 'schedule');
        assert.deepEqual(api.dynamicRules.map(rule => rule.id), [result.rule.id]);
        assert.equal(api.windows, undefined);
      }, {
        credentials,
        local: { activeRuleListId: 'general' },
        supportsWindows: false
      });
    });
  }
});

test('product setup telemetry records only authoritative Rule List and Daily Limit outcomes', async () => {
  await withWorker(async ({ api, send }) => {
    const created = await send({ type: 'rules:createList', payload: { name: 'Work' } });
    assert.equal(created.success, true);
    assert.equal(created.ruleListCreated, true);
    assert.equal(getTelemetryCounter(api, 'rule_list_created'), 1);

    const repeated = await send({
      type: 'rules:activateList',
      payload: { listId: created.list.id }
    });
    assert.equal(repeated.success, true);
    assert.equal(repeated.activeRuleListChanged, false);
    assert.equal(getTelemetryCounter(api, 'rule_list_activated'), 0);

    const activated = await send({
      type: 'rules:toggleList',
      payload: { listId: 'general' }
    });
    assert.equal(activated.success, true);
    assert.equal(activated.activeRuleListChanged, true);
    assert.equal(getTelemetryCounter(api, 'rule_list_activated'), 1);

    const added = await send({
      type: 'rules:add',
      payload: {
        blockURL: 'daily.example',
        redirectURL: '',
        category: 'social',
        blockingMode: 'daily_limit',
        dailyLimit: { minutes: 20 }
      }
    });
    assert.equal(added.success, true);
    assert.equal(added.dailyLimitConfigured, true);
    assert.equal(getTelemetryCounter(api, 'daily_limit_configured'), 1);

    const ordinaryEdit = await send({
      type: 'rules:update',
      payload: {
        ruleId: added.rule.id,
        assignmentListId: 'general',
        blockURL: 'daily.example',
        redirectURL: '',
        category: 'entertainment',
        assignment: {
          listId: 'general',
          blockingMode: 'daily_limit',
          schedule: null,
          dailyLimit: { minutes: 20 }
        }
      }
    });
    assert.equal(ordinaryEdit.success, true);
    assert.equal(ordinaryEdit.dailyLimitConfigured, false);
    assert.equal(getTelemetryCounter(api, 'daily_limit_configured'), 1);

    const changedLimit = await send({
      type: 'rules:update',
      payload: {
        ruleId: added.rule.id,
        assignmentListId: 'general',
        blockURL: 'daily.example',
        redirectURL: '',
        category: 'entertainment',
        assignment: {
          listId: 'general',
          blockingMode: 'daily_limit',
          schedule: null,
          dailyLimit: { minutes: 35 }
        }
      }
    });
    assert.equal(changedLimit.success, true);
    assert.equal(changedLimit.dailyLimitConfigured, true);
    assert.equal(getTelemetryCounter(api, 'daily_limit_configured'), 2);
    assert.equal(getTelemetryCounter(api, 'free_rule_limit_reached'), 0);
    assert.equal(api.windows, undefined);
  }, {
    local: {
      activeRuleListId: 'list-1',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('Free rule limit telemetry starts only after the first rejected mutation', async () => {
  const rules = Array.from(
    { length: MAX_RULES_LIMIT - 1 },
    (_, index) => makeFocusRule(index + 1, 'general')
  );

  await withWorker(async ({ api, send }) => {
    const tenth = await send({
      type: 'rules:add',
      payload: { blockURL: 'tenth.example', redirectURL: '', category: 'social' }
    });
    assert.equal(tenth.success, true);
    assert.equal(api.storage.local.data.rules.length, MAX_RULES_LIMIT);
    assert.equal(getTelemetryCounter(api, 'free_rule_limit_reached'), 0);

    const rejected = await send({
      type: 'rules:add',
      payload: { blockURL: 'eleventh.example', redirectURL: '', category: 'social' }
    });
    assert.equal(rejected.success, false);
    assert.equal(rejected.error.code, 'rule_limit_reached');
    assert.equal(api.storage.local.data.rules.length, MAX_RULES_LIMIT);
    assert.equal(getTelemetryCounter(api, 'free_rule_limit_reached'), 1);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: {
      rules,
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

test('a rejected telemetry write cannot replace the Free rule limit response', async () => {
  const rules = Array.from(
    { length: MAX_RULES_LIMIT },
    (_, index) => makeFocusRule(index + 1, 'general')
  );

  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => Object.hasOwn(values, 'telemetryBuckets')
      ? Promise.reject(new Error('telemetry storage unavailable'))
      : originalSet(values, callback);

    const rejected = await send({
      type: 'rules:add',
      payload: { blockURL: 'rejected.example', redirectURL: '', category: 'social' }
    });

    assert.equal(rejected.success, false);
    assert.equal(rejected.error.code, 'rule_limit_reached');
    assert.equal(api.storage.local.data.rules.length, MAX_RULES_LIMIT);
    assert.equal(api.storage.local.data.telemetryBuckets, undefined);
    assert.equal(api.windows, undefined);
  }, {
    credentials: { isPro: false, licenseKey: null },
    local: {
      rules,
      activeRuleListId: 'general',
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }
    },
    supportsWindows: false
  });
});

function scheduledFocusState(extra = {}) {
  return { version: 1, enabled: true, days: [1, 2, 3, 4, 5], startTime: '09:00',
    durationMinutes: 50, revision: 1, notBefore: 0, handledKeys: [], skippedKeys: [], ...extra };
}

for (const change of ['clock', 'timezone']) {
  test(`stale intent: ${change} change inside worker activation cannot start the old scheduled window`, { timeout: 3000 }, async () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'Europe/London';
      await withControlledClock(new Date('2026-09-28T07:00:00Z'), async clock => {
        await withWorker(async ({ api, send, alarm }) => {
          await send({ type: 'focus_schedule_get' });
          const entered = createDeferred(), release = createDeferred();
          const read = api.storage.local.get.bind(api.storage.local);
          let paused = false;
          api.storage.local.get = async (keys, callback) => {
            if (!paused && Array.isArray(keys) && keys.length === 1 && keys[0] === 'focusSession' &&
                api.storage.local.data.focusSchedule.handledKeys.length) {
              paused = true; entered.resolve(); await release.promise;
            }
            return read(keys, callback);
          };
          clock.set(new Date('2026-09-28T08:20:00Z'));
          const pending = alarm({ name: 'start_scheduled_focus' });
          try {
            await entered.promise;
            if (change === 'clock') clock.set(new Date('2026-09-28T07:00:00Z'));
            else process.env.TZ = 'America/New_York';
          } finally { release.resolve(); }
          await pending;
          assert.equal(api.storage.local.data.focusSession.focusActive, false);
          assert.equal(api.alarmValues.has('end_focus_session'), false);
          assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00']);
        }, { local: { focusSchedule: scheduledFocusState(), rules: [makeFocusRule(1,'list-1')] } });
      });
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
  });
}

test('scheduled focus recovers on worker wake, ends on time and does not restart after manual stop', async () => {
  await withControlledClock(new Date(2026,8,28,9,20), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      // Queued after worker-wake recovery, also exercises the public status message.
      await send({ type: 'focus_schedule_save', config: {
        enabled: true, days: [1,2,3,4,5], startTime: '09:00', durationMinutes: 50
      }, revision: 1 });
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
      assert.equal(api.storage.local.data.focusSession.focusEndTime, new Date(2026,8,28,9,50).getTime());
      assert.equal(api.storage.local.data.focusSession.isHardcore, false);
      assert.equal(api.storage.local.data.focusSession.focusMode, 'blacklist');
      assert.ok(api.dynamicRules.length > 0);
      await send({ type: 'stop_focus_session' });
      await alarm({ name: 'start_scheduled_focus' });
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      clock.set(new Date(2026,8,29,9,10));
      await alarm({ name: 'start_scheduled_focus' });
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
      assert.equal(api.storage.local.data.focusSession.focusEndTime, new Date(2026,8,29,9,50).getTime());
      clock.set(new Date(2026,8,29,9,51));
      await alarm({ name: 'end_focus_session' });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
    }, { local: { focusSchedule: scheduledFocusState(), rules: [makeFocusRule(1,'list-1')] } });
  });
});


test('telemetry priority: a failed Focus read cannot replace native Focus protection with inactive rules', async () => {
  const session = { focusActive: true, focusEndTime: Date.now() + 20 * 60_000,
    isHardcore: true, focusMode: 'blacklist' };
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const before = structuredClone(api.dynamicRules);
    assert.ok(before.some(rule => rule.id === 21), 'selected Focus list is protected');
    const read = api.storage.local.get.bind(api.storage.local);
    let rejected = false;
    api.storage.local.get = (keys, callback) => {
      if (!rejected && Array.isArray(keys) && keys.length === 1 && keys[0] === 'focusSession') {
        rejected = true;
        return Promise.reject(new Error('temporary Focus read failure'));
      }
      return read(keys, callback);
    };
    api.runtime.onMessage.listeners[0]({ type: 'reload_rules' }, {}, () => {});
    const settled = () => rejected && (!api.dynamicRules.some(rule => rule.id === 21) ||
      Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(b => b.errors || [])
        .some(error => error.source === 'dnr'));
    const deadline = Date.now() + 2000;
    while (!settled()) {
      assert.ok(Date.now() < deadline, 'Focus read failure was not settled');
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepEqual(api.dynamicRules, before, 'an unknown session cannot disable existing protection');
    assert.deepEqual(api.storage.local.data.focusSession, session);
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.dynamicRules, before, 'a later successful read retains the same protection');
  }, {
    local: { focusSession: session, activeRuleListId: 'list-1',
      rules: [makeFocusRule(20, 'general'), makeDailyLimitRule(21, 'list-1')],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } },
    supportsWindows: false
  });
});


for (const phase of ['state_read', 'alarm_read', 'alarm_create', 'state_write']) {
  test(`telemetry priority: session recovery identifies ${phase} and safely retries`, async () => {
    await withControlledClock(new Date(2026,8,28,8), async clock => {
      const endTime = new Date(2026,8,28,8,30).getTime();
      const session = { focusActive: true, focusEndTime: endTime, isHardcore: true, focusMode: 'blacklist' };
      await withWorker(async ({ api, alarm }) => {
        await alarm({ name: 'update_scheduled_rules' });
        const read = api.storage.local.get.bind(api.storage.local);
        const write = api.storage.local.set.bind(api.storage.local);
        const getAlarm = api.alarms.get.bind(api.alarms);
        const createAlarm = api.alarms.create.bind(api.alarms);
        let failed = false;
        const reject = () => { failed = true; return Promise.reject(new Error('https://private.example/ secret@example.com')); };
        api.storage.local.get = (keys, callback) => !failed && phase === 'state_read' &&
          Array.isArray(keys) && keys.length === 1 && keys[0] === 'focusSession' ? reject() : read(keys, callback);
        api.storage.local.set = (values, callback) => !failed && phase === 'state_write' &&
          values.focusSession?.focusActive === false ? reject() : write(values, callback);
        api.alarms.get = (name, ...args) => !failed && phase === 'alarm_read' && name === 'end_focus_session' ?
          reject() : getAlarm(name, ...args);
        api.alarms.create = (name, ...args) => !failed && phase === 'alarm_create' && name === 'end_focus_session' ?
          reject() : createAlarm(name, ...args);
        if (phase === 'alarm_create') api.alarmValues.delete('end_focus_session');
        if (phase === 'state_write') clock.set(new Date(2026,8,28,8,31));
        await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));
        assert.equal(failed, true);
        assert.deepEqual(api.storage.local.data.focusSession, session, 'failed recovery does not fabricate an inactive state');
        const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(b => b.errors || [])
          .filter(error => error.source === 'focus');
        assert.deepEqual(errors.map(error => [error.code, error.operation]), [[`recovery_${phase}_failed`, 'recover_session']]);
        assert.doesNotMatch(JSON.stringify(errors), /private|secret|example/);
        await alarm({ name: 'update_scheduled_rules' });
        assert.equal(api.storage.local.data.focusSession.focusActive, phase !== 'state_write');
        assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, phase === 'state_write' ? 1 : 0);
      }, { local: { focusSession: session, telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } },
        supportsWindows: false });
    });
  });
}

for (const phase of ['state_read', 'alarm_clear', 'alarm_read', 'alarm_create']) {
  test(`telemetry priority: schedule recovery identifies ${phase} without consuming an occurrence`, async () => {
    await withControlledClock(new Date(2026,8,28,8), async () => {
      await withWorker(async ({ api, alarm }) => {
        await alarm({ name: 'update_scheduled_rules' });
        const before = structuredClone(api.storage.local.data.focusSchedule);
        const read = api.storage.local.get.bind(api.storage.local);
        let failed = false;
        const reject = () => { failed = true; return Promise.reject(new Error('https://private.example/ secret@example.com')); };
        api.storage.local.get = (keys, callback) => !failed && phase === 'state_read' && keys === 'focusSchedule' ?
          reject() : read(keys, callback);
        for (const [name, expected] of [['clear', 'alarm_clear'], ['get', 'alarm_read'], ['create', 'alarm_create']]) {
          const original = api.alarms[name].bind(api.alarms);
          api.alarms[name] = (key, ...args) => !failed && phase === expected && key === 'start_scheduled_focus' ?
            reject() : original(key, ...args);
        }
        if (phase === 'alarm_create') api.alarmValues.delete('start_scheduled_focus');
        await withMutedErrors(() => alarm({ name: 'update_scheduled_rules' }));
        assert.equal(failed, true);
        assert.deepEqual(api.storage.local.data.focusSchedule, before);
        assert.equal(api.storage.local.data.focusSession.focusActive, false);
        const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(b => b.errors || [])
          .filter(error => error.source === 'focus');
        assert.deepEqual(errors.map(error => [error.code, error.operation]), [[`schedule_${phase}_failed`, 'scheduled_alarm']]);
        assert.doesNotMatch(JSON.stringify(errors), /private|secret|example/);
        await alarm({ name: 'update_scheduled_rules' });
        assert.deepEqual(api.storage.local.data.focusSchedule, before);
        if (phase !== 'alarm_clear') assert.equal(api.alarmValues.get('start_scheduled_focus').when,
          new Date(2026,8,28,9).getTime());
      }, { local: { focusSchedule: scheduledFocusState({ enabled: phase !== 'alarm_clear' }),
          telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
    });
  });
}

test('telemetry priority: an unreadable manual session cannot be replaced or consume a scheduled occurrence', async () => {
  await withControlledClock(new Date(2026,8,28,8), async clock => {
    const session = { focusActive: true, focusEndTime: new Date(2026,8,28,10,30).getTime(),
      isHardcore: true, focusMode: 'blacklist' };
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const before = structuredClone(api.dynamicRules);
      clock.set(new Date(2026,8,28,9,20));
      const read = api.storage.local.get.bind(api.storage.local);
      let reads = 0, rejected = false;
      api.storage.local.get = (keys, callback) => {
        if (Array.isArray(keys) && keys.length === 1 && keys[0] === 'focusSession' && ++reads === 2) {
          rejected = true;
          return Promise.reject(new Error('scheduled manual-priority read unavailable'));
        }
        return read(keys, callback);
      };
      await withMutedErrors(() => alarm({ name: 'start_scheduled_focus' }));
      assert.equal(rejected, true);
      assert.deepEqual(api.storage.local.data.focusSession, session, 'manual Hardcore session survives the unknown state');
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, [], 'unknown state cannot claim the occurrence');
      assert.deepEqual(api.dynamicRules, before);
      const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(bucket => bucket.errors || [])
        .filter(error => error.source === 'focus');
      assert.deepEqual(errors.map(error => error.code), ['schedule_session_read_failed']);
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.storage.local.data.focusSession, session);
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00'],
        'retry observes the real manual session and consumes the occurrence without starting Focus');
    }, { local: { focusSchedule: scheduledFocusState(), focusSession: session,
      rules: [makeFocusRule(21, 'list-1')], telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: true });
  });
});


test('telemetry priority: activation snapshot read failure cannot erase the previous session during rollback', async () => {
  const session = { focusActive: true, focusEndTime: Date.now() + 20 * 60_000,
    isHardcore: false, focusMode: 'blacklist' };
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const before = structuredClone(api.dynamicRules);
    const read = api.storage.local.get.bind(api.storage.local);
    const create = api.alarms.create.bind(api.alarms);
    let reads = 0, rejected = false;
    api.storage.local.get = (keys, callback) => {
      if (Array.isArray(keys) && keys.length === 1 && keys[0] === 'focusSession' && ++reads === 2) {
        rejected = true;
        return Promise.reject(new Error('rollback snapshot unavailable'));
      }
      return read(keys, callback);
    };
    api.alarms.create = (name, details) => name === 'end_focus_session' && details.when !== session.focusEndTime ?
      Promise.reject(new Error('new completion alarm unavailable')) : create(name, details);
    const response = await withMutedErrors(() => send({ type: 'start_focus_session', duration: 5 }));
    assert.equal(rejected, true);
    assert.equal(response.success, false);
    assert.deepEqual(api.storage.local.data.focusSession, session, 'unknown rollback state cannot replace the real session');
    assert.equal(api.alarmValues.get('end_focus_session').when, session.focusEndTime);
    assert.deepEqual(api.dynamicRules, before);
  }, { local: { focusSession: session, rules: [makeFocusRule(21, 'list-1')] }, supportsWindows: true });
});

test('telemetry priority: install URL construction failure has its own lifecycle phase', async () => {
  await withWorker(async ({ api }) => {
    const getURL = api.runtime.getURL.bind(api.runtime);
    api.runtime.getURL = path => {
      if (path === 'options/options.html') throw new Error('private@example.com');
      return getURL(path);
    };
    await withMutedErrors(() => api.runtime.onInstalled.listeners[0]({ reason: 'install' }));
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(b => b.errors || [])
      .filter(error => error.source === 'worker');
    assert.deepEqual(errors.map(error => error.code), ['lifecycle_install_url_failed']);
    assert.doesNotMatch(JSON.stringify(errors), /private|example/);
  }, { local: { telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
});

test('telemetry priority: Firefox first install uses the native Options API when direct tab creation is unavailable', async () => {
  await withWorker(async ({ api }) => {
    let opened = 0, tabAttempts = 0;
    api.runtime.openOptionsPage = async () => { opened++; };
    api.tabs.create = async () => { tabAttempts++; throw new Error('tab creation unavailable'); };
    await withMutedErrors(() => api.runtime.onInstalled.listeners[0]({ reason: 'install' }));
    assert.equal(opened, 1);
    assert.equal(tabAttempts, 0);
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(b => b.errors || [])
      .filter(error => error.source === 'worker');
    assert.deepEqual(errors, []);
  }, { local: { telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
});

test('telemetry priority: Firefox Options API rejection falls back once to the packaged tab and preserves failure diagnostics', async () => {
  await withWorker(async ({ api }) => {
    let attempted = 0;
    api.runtime.openOptionsPage = async () => { attempted++; throw new Error('private@example.com'); };
    const before = api.createdTabs.length;
    await withMutedErrors(() => api.runtime.onInstalled.listeners[0]({ reason: 'install' }));
    assert.equal(attempted, 1);
    assert.equal(api.createdTabs.length, before + 1);
    assert.equal(api.createdTabs.at(-1).url, api.runtime.getURL('options/options.html'));
    const diagnostics = api.storage.local.data.diagnosticEvents || [];
    assert.equal(diagnostics.filter(event => event.code === 'install_options_fallback').length, 1);
    assert.doesNotMatch(JSON.stringify(diagnostics), /private@example/);
    const count = attempted;
    await api.runtime.onInstalled.listeners[0]({ reason: 'update' });
    assert.equal(attempted, count, 'updates do not reopen Settings');
  }, { settings: { debugMode: true }, local: {
    telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: true });
});


test('telemetry priority: activation failure is not relabeled by a later scheduled-alarm failure', async () => {
  await withControlledClock(new Date(2026,8,28,8), async clock => {
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      clock.set(new Date(2026,8,28,9,20));
      const update = api.declarativeNetRequest.updateDynamicRules.bind(api.declarativeNetRequest);
      const create = api.alarms.create.bind(api.alarms);
      let failedActivation = false, failedRearm = false;
      api.declarativeNetRequest.updateDynamicRules = change => {
        if (!failedActivation) { failedActivation = true; return Promise.reject(new Error('activation unavailable')); }
        return update(change);
      };
      api.alarms.create = (name, details) => {
        if (name === 'start_scheduled_focus') { failedRearm = true; return Promise.reject(new Error('rearm unavailable')); }
        return create(name, details);
      };
      await withMutedErrors(() => alarm({ name: 'start_scheduled_focus' }));
      assert.equal(failedActivation, true);
      assert.equal(failedRearm, true);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00']);
      const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(b => b.errors || [])
        .filter(error => error.source === 'focus');
      assert.deepEqual(errors.map(error => [error.code, error.operation]), [['schedule_activation_failed', 'scheduled_alarm']]);
    }, { local: { focusSchedule: scheduledFocusState(), rules: [makeFocusRule(21, 'list-1')],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
  });
});

test('scheduled focus never replaces a running manual Hardcore session', async () => {
  await withControlledClock(new Date(2026,8,28,9,20), async () => {
    const session = { focusActive: true, focusEndTime: new Date(2026,8,28,10,30).getTime(), isHardcore: true, focusMode: 'blacklist' };
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'start_scheduled_focus' });
      assert.deepEqual(api.storage.local.data.focusSession, session);
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00']);
    }, { local: { focusSchedule: scheduledFocusState(), focusSession: session } });
  });
});

test('scheduled focus honors runtime skip and does not enable itself for existing users', async () => {
  await withControlledClock(new Date(2026,8,28,8), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      const initial = await send({ type: 'focus_schedule_get' });
      assert.equal(initial.config.enabled, false);
      assert.equal(api.storage.local.data.focusSchedule, undefined);
      const saved = await send({ type: 'focus_schedule_save', config: {
        enabled: true, days: [1], startTime: '09:00', durationMinutes: 50
      }, revision: initial.revision });
      assert.equal(saved.success, true);
      const skipped = await send({ type: 'focus_schedule_skip', key: saved.next.key,
        revision: saved.revision, startTime: saved.next.startTime });
      assert.equal(skipped.success, true);
      clock.set(new Date(2026,8,28,9,20));
      await alarm({ name: 'start_scheduled_focus' });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.focusSchedule.enabled, true);
    });
  });
});

test('scheduled focus is rejected for free users, including forged scheduler options', async () => {
  await withControlledClock(new Date(2026,8,28,9,20), async () => {
    await withWorker(async ({ api, send, alarm }) => {
      await alarm({ name: 'start_scheduled_focus' });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      const config = { enabled: true, days: [1], startTime: '10:00', durationMinutes: 25 };
      assert.equal((await send({ type: 'focus_schedule_save', config, revision: 1 })).code, 'pro_required');
      assert.equal((await send({ type: 'focus_schedule_save', config: { ...config, isPro: true }, revision: 1 })).code, 'invalid_focus_schedule');
    }, { credentials: { isPro: false, isLegacyUser: false, licenseKey: null }, local: { focusSchedule: scheduledFocusState() } });
  });
});

for (const method of ['get', 'create']) {
  test(`scheduled focus starts despite next alarm ${method} failure and later repairs it without restarting`, async () => {
    await withControlledClock(new Date(2026,8,28,8), async clock => {
      await withWorker(async ({ api, alarm }) => {
        await alarm({ name: 'update_scheduled_rules' });
        assert.equal(api.dynamicRules.some(rule => rule.id === 1), false);
        const original = api.alarms[method].bind(api.alarms);
        const write = api.storage.local.set.bind(api.storage.local);
        let starts = 0, failures = 0;
        api.storage.local.set = async values => {
          if (values.focusSession?.focusActive) starts++;
          return write(values);
        };
        api.alarms[method] = (...args) => {
          if (args[0] === 'start_scheduled_focus') {
            failures++;
            return Promise.reject(new Error(`next alarm ${method} failed`));
          }
          return original(...args);
        };
        clock.set(new Date(2026,8,28,9,20));
        await withMutedErrors(() => alarm({ name: 'start_scheduled_focus' }));
        assert.equal(failures, 1);
        assert.equal(api.storage.local.data.focusSession.focusActive, true);
        const endTime = new Date(2026,8,28,9,50).getTime();
        assert.equal(api.storage.local.data.focusSession.focusEndTime, endTime);
        assert.equal(api.alarmValues.get('end_focus_session').when, endTime);
        assert.equal(api.dynamicRules.some(rule => rule.id === 1), true);
        assert.equal(starts, 1);
        assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00']);
        api.alarms[method] = original;
        await alarm({ name: 'update_scheduled_rules' });
        await alarm({ name: 'start_scheduled_focus' });
        assert.equal(starts, 1);
        assert.equal(api.alarmValues.get('start_scheduled_focus').when, new Date(2026,8,29,9).getTime());
        clock.set(new Date(2026,8,28,9,51));
        await alarm({ name: 'end_focus_session', scheduledTime: endTime });
        assert.equal(api.storage.local.data.focusSession.focusActive, false);
        assert.equal(api.dynamicRules.some(rule => rule.id === 1), false);
      }, { local: { activeRuleListId: 'general', focusSchedule: scheduledFocusState(), rules: [makeFocusRule(1,'list-1')] } });
    });
  });
}

test('scheduled focus installs its protection before a delayed next alarm finishes', { timeout: 3000 }, async () => {
  await withControlledClock(new Date(2026,8,28,8), async clock => {
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const entered = createDeferred(), release = createDeferred();
      const create = api.alarms.create.bind(api.alarms);
      api.alarms.create = async (name, options) => {
        if (name === 'start_scheduled_focus') { entered.resolve(); await release.promise; }
        return create(name, options);
      };
      clock.set(new Date(2026,8,28,9,20));
      const pending = alarm({ name: 'start_scheduled_focus' });
      try {
        await entered.promise;
        assert.equal(api.storage.local.data.focusSession.focusActive, true);
        assert.equal(api.storage.local.data.focusSession.focusEndTime, new Date(2026,8,28,9,50).getTime());
        assert.equal(api.dynamicRules.some(rule => rule.id === 1), true);
        assert.ok(api.alarmValues.has('end_focus_session'));
      } finally { release.resolve(); await pending; }
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00']);
    }, { local: { activeRuleListId: 'general', focusSchedule: scheduledFocusState(), rules: [makeFocusRule(1,'list-1')] } });
  });
});


test('scheduled focus rolls back a failed DNR activation and does not retry the same window', async () => {
  await withControlledClock(new Date(2026,8,28,8), async clock => {
    await withWorker(async ({ api, alarm }) => {
      const update = api.declarativeNetRequest.updateDynamicRules;
      let fail = true;
      api.declarativeNetRequest.updateDynamicRules = async details => {
        if (fail) { fail = false; throw new Error('simulated DNR failure'); }
        return update(details);
      };
      clock.set(new Date(2026,8,28,9,20));
      await withMutedErrors(() => alarm({ name: 'start_scheduled_focus' }));
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
    }, { local: { focusSchedule: scheduledFocusState(), rules: [makeFocusRule(1,'list-1')] } });
  });
});

test('scheduled focus rolls back if its completion alarm cannot be created', async () => {
  await withControlledClock(new Date(2026,8,28,8), async clock => {
    await withWorker(async ({ api, alarm }) => {
      const create = api.alarms.create;
      api.alarms.create = async (name, options) => {
        if (name === 'end_focus_session') throw new Error('alarm unavailable');
        return create(name, options);
      };
      clock.set(new Date(2026,8,28,9,20));
      await withMutedErrors(() => alarm({ name: 'start_scheduled_focus' }));
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
    }, { local: { focusSchedule: scheduledFocusState(), rules: [makeFocusRule(1,'list-1')] } });
  });
});

async function withRedirectWorker(callback, { session = false } = {}) {
  await withWorker(async context => {
    const { StatisticsManager } = await import('../pro/statisticsManager.js');
    const originalRecord = StatisticsManager.recordRedirect;
    const records = [];
    StatisticsManager.recordRedirect = async (from, to) => { records.push({ from, to }); };
    try {
      const { api } = context;
      const blockURL = 'example.com/пошук%20?q=a&b=1';
      const target = 'https://destination.example/план?q=a%20b&next=%2Fhome#today';
      const rule = createDnrRuleFactory(path => api.runtime.getURL(path))(7, blockURL, target);
      api.dynamicRules = [rule];
      const sender = { id: api.runtime.id, url: rule.action.redirect.url, frameId: 0, tab: { id: 4 } };
      api.tabs.values = [{ id: 4, url: sender.url }];
      await callback({ ...context, rule, sender, blockURL, target: new URL(target).href, records, StatisticsManager });
    } finally {
      StatisticsManager.recordRedirect = originalRecord;
    }
  }, { configureApi(api) {
    if (session) api.storage.session = createExtensionApi({ session: {} }).storage.session;
  } });
}

test('redirect authorization returns the installed HTTP(S) target with one DNR read and trusted statistics', async () => {
  await withRedirectWorker(async ({ api, send, sender, rule, blockURL, target, records }) => {
    let reads = 0;
    api.declarativeNetRequest.getDynamicRules = async () => { reads += 1; return [rule]; };
    for (const destination of [target, 'http://destination.example:8080/path?q=1#ok']) {
      const url = new URL(rule.action.redirect.url);
      url.searchParams.set('to', destination);
      rule.action.redirect.url = url.href;
      sender.url = url.href;
      api.tabs.values[0].url = sender.url;
      const response = await send({ type: 'record_redirect', from: 'fake.example', to: 'https://phishing.example' }, sender);
      assert.deepEqual(response, { success: true, to: destination });
      await Promise.resolve();
      assert.deepEqual(records.at(-1), { from: blockURL, to: destination });
    }
    assert.equal(reads, 2, 'one native read per redirect');
    assert.equal(records.length, 2);
  });
});

test('redirect authorization rejects forged URLs and sender contexts without statistics', async () => {
  await withRedirectWorker(async ({ api, send, sender, records }) => {
    const changedTarget = new URL(sender.url);
    changedTarget.searchParams.set('to', 'https://phishing.example');
    const changedFrom = new URL(sender.url);
    changedFrom.searchParams.set('from', 'another.example');
    const duplicated = new URL(sender.url);
    duplicated.searchParams.append('to', 'https://phishing.example');
    const senders = [
      {}, { ...sender, id: 'other-extension' }, { ...sender, frameId: 2 },
      { ...sender, url: 'https://outside.example/redirect.html' },
      { ...sender, url: api.runtime.getURL('options/options.html') },
      { ...sender, url: api.runtime.getURL('redirect.html') },
      { ...sender, url: 'not a URL' }, { ...sender, url: changedTarget.href },
      { ...sender, url: changedFrom.href }, { ...sender, url: duplicated.href },
      { ...sender, url: sender.url + '&extra=1' }, { ...sender, url: sender.url + '#changed' }
    ];
    for (const candidate of senders) {
      assert.deepEqual(await send({ type: 'record_redirect', redirectUrl: sender.url, from: 'fake', to: 'https://phishing.example' }, candidate), { success: false });
    }
    assert.deepEqual(records, []);
  });
});

test('redirect authorization uses native active DNR rules rather than stored or removed rules', async () => {
  await withRedirectWorker(async ({ api, send, sender, rule, records }) => {
    api.storage.local.data.rules = [{ id: 7, blockURL: 'example.com', redirectURL: 'https://destination.example', disabledByUser: true }];
    for (const rules of [[], [{ ...rule, action: { type: 'allow' } }], [{ ...rule, condition: { resourceTypes: ['sub_frame'] } }]]) {
      api.dynamicRules = rules;
      assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false });
    }
    assert.deepEqual(records, []);
  });
});

test('redirect authorization rejects unsupported or malformed installed destinations', async () => {
  await withRedirectWorker(async ({ api, send, sender, rule, records }) => {
    for (const to of ['javascript:alert(1)', 'data:text/html,test', 'ftp://example.com/file', 'file:///tmp/page', 'https://', 'destination.example', '']) {
      const url = new URL(sender.url);
      url.searchParams.set('to', to);
      sender.url = url.href;
      rule.action.redirect.url = url.href;
      api.dynamicRules = [rule];
      assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false }, to);
    }
    assert.deepEqual(records, []);
  });
});

test('redirect authorization fails closed when the DNR read fails', async () => {
  await withRedirectWorker(async ({ api, send, sender, records }) => {
    api.declarativeNetRequest.getDynamicRules = async () => { throw new Error('DNR unavailable'); };
    assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false });
    assert.deepEqual(records, []);
  });
});

test('redirect authorization rejects a rule snapshot invalidated during its DNR read', async () => {
  await withRedirectWorker(async ({ api, send, sender, rule, records }) => {
    const read = createDeferred();
    let reads = 0;
    api.declarativeNetRequest.getDynamicRules = () => { reads += 1; return read.promise; };
    const response = send({ type: 'record_redirect' }, sender);
    response.catch(() => {});
    await Promise.resolve();
    assert.equal(reads, 1);
    api.dynamicRules = [];
    api.storage.onChanged.emit({ rules: { oldValue: [{ id: rule.id }], newValue: [] } }, 'local');
    read.resolve([rule]);
    assert.deepEqual(await response, { success: false });
    assert.deepEqual(records, []);
    assert.equal(reads, 1, 'no retry or stale cache');
  });
});

test('redirect authorization replies before a held statistics write and contains statistics failure', async () => {
  await withRedirectWorker(async ({ api, send, sender, target, StatisticsManager }) => {
    const statistics = createDeferred();
    let started = 0;
    StatisticsManager.recordRedirect = () => { started += 1; return statistics.promise; };
    assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: true, to: target });
    await Promise.resolve();
    assert.equal(started, 1, 'statistics started while its write remains pending');
    statistics.reject(new Error('Statistics unavailable'));
    await new Promise(resolve => setImmediate(resolve));
    api.dynamicRules = [];
    assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false });
    assert.equal(started, 1);
  });
});

test('redirect authorization updates real statistics only for an authorized installed rule', async () => {
  await withWorker(async ({ api, send }) => {
    const rule = createDnrRuleFactory(path => api.runtime.getURL(path))(3, 'source.example', 'https://chosen.example/path');
    api.dynamicRules = [rule];
    const sender = { id: api.runtime.id, url: rule.action.redirect.url, frameId: 0, tab: { id: 4 } };
    api.tabs.values = [{ id: 4, url: sender.url }];
    const forged = new URL(sender.url);
    forged.searchParams.set('to', 'https://phishing.example');
    assert.deepEqual(await send({ type: 'record_redirect' }, { ...sender, url: forged.href }), { success: false });
    assert.equal(api.storage.local.data.statistics, undefined);
    assert.deepEqual(await send({ type: 'record_redirect', from: 'fake', to: 'https://phishing.example' }, sender), {
      success: true, to: 'https://chosen.example/path'
    });
    await Promise.resolve();
    const { StatisticsManager } = await import('../pro/statisticsManager.js');
    await StatisticsManager.mutationTail;
    assert.equal(api.storage.local.data.statistics.totalRedirects, 1);
    assert.equal(api.storage.local.data.statistics.redirectsToday, 1);
    api.dynamicRules = [];
    assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false });
    await StatisticsManager.mutationTail;
    assert.equal(api.storage.local.data.statistics.totalRedirects, 1);
  });
});

test('backup restore replaces an existing profile with disabled and scheduled variants and installs only the enabled DNR target', async () => {
  await withControlledClock(new Date(2026, 9, 5, 12, 0, 0), async () => {
    const oldRule = makeDailyLimitRule(90, 'list-1', { blockURL: 'old.example' });
    const assignment = { listId: 'general', disabledByUser: false, blockingMode: 'schedule', schedule: { version: 2, periods: [{ days: [1], startTime: '09:00', endTime: '17:00' }] }, dailyLimit: null };
    const rules = [
      { blockURL: 'restored.example', redirectURL: 'https://chosen.example/', category: 'news', isWhitelist: false, assignments: [{ ...assignment, disabledByUser: true, blockingMode: 'always', schedule: null }] },
      { blockURL: 'restored.example', redirectURL: '', category: 'social', isWhitelist: false, assignments: [assignment] }
    ];
    await withWorker(async ({ api, send }) => {
      const credentials = structuredClone(api.storage.sync.data.credentials);
      api.dynamicRules = [createDnrRuleFactory(path => api.runtime.getURL(path))(90, 'old.example', '')];
      const response = await send({ type: 'rules:replaceAll', payload: {
        rules, settings: { mode: 'normal', showNotifications: false },
        ruleLists: [{ id: 'general', name: 'General', disabledCategories: [] }], activeRuleListId: 'general'
      } });
      assert.equal(response.success, true);
      assert.deepEqual(api.storage.local.data.rules.map(({ id, ...rule }) => rule), rules);
      assert.equal(api.storage.local.data.ruleLists.length, 1);
      assert.equal(api.storage.local.data.activeRuleListId, 'general');
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
      assert.equal(api.dynamicRules.length, 1);
      assert.equal(api.dynamicRules[0].id, 2);
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).pathname, '/blocked.html');
      assert.equal(api.storage.sync.data.settings.passwordHash, 'current-test-hash');
      assert.equal(api.storage.sync.data.settings.enablePassword, true);
      assert.deepEqual(api.storage.sync.data.credentials, credentials);
      const rejected = await send({ type: 'rules:toggle', payload: { ruleId: 1, listId: 'general' } });
      assert.equal(rejected.success, false);
      assert.equal(rejected.error.code, 'rule_already_exists');
      assert.equal(api.dynamicRules[0].id, 2);
      await send({ type: 'rules:toggle', payload: { ruleId: 2, listId: 'general' } });
      assert.equal(api.dynamicRules.length, 0);
      const enabled = await send({ type: 'rules:toggle', payload: { ruleId: 1, listId: 'general' } });
      assert.equal(enabled.success, true);
      assert.equal(api.dynamicRules.length, 1);
      assert.equal(api.dynamicRules[0].id, 1);
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).searchParams.get('to'), 'https://chosen.example/');
    }, {
      settings: { enablePassword: true, passwordHash: 'current-test-hash' },
      local: { rules: [oldRule], dailyRuleUsage: { version: 2, dateKey: '2026-10-05', usageSeconds: { '90:list-1': 60 }, lastSample: null } }
    });
  });
});


test('restored variants worker edits a scheduled target without selecting the disabled redirect', async () => {
  await withControlledClock(new Date(2026, 9, 5, 12, 0, 0), async () => {
    await withWorker(async ({ api, send }) => {
      const enabled = makeScheduledRule(1, 'general', { blockURL: 'restored.example', startTime: '09:00', endTime: '17:00' });
      const disabled = makeFocusRule(2, 'general', { blockURL: 'restored.example' });
      disabled.redirectURL = 'https://chosen.example/';
      disabled.assignments[0].disabledByUser = true;
      const restored = await send({ type: 'rules:replaceAll', payload: { rules: [disabled, enabled] } });
      assert.equal(restored.success, true);
      const before = structuredClone(api.storage.local.data.rules);
      const credentials = structuredClone(api.storage.sync.data.credentials);
      const settings = structuredClone(api.storage.sync.data.settings);
      const payload = {
        ...before[1], ruleId: before[1].id, assignmentListId: 'general',
        assignment: { ...before[1].assignments[0], schedule: { version: 2, periods: [{ days: [1], startTime: '13:00', endTime: '14:00' }] } }
      };
      assert.equal((await send({ type: 'rules:update', payload })).success, true);
      assert.equal(api.dynamicRules.length, 0);
      payload.assignment.schedule.periods[0].startTime = '11:00';
      assert.equal((await send({ type: 'rules:update', payload })).success, true);
      assert.equal(api.dynamicRules.length, 1);
      assert.equal(api.dynamicRules[0].id, before[1].id);
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).pathname, '/blocked.html');
      assert.deepEqual(api.storage.local.data.rules[0], before[0]);
      assert.deepEqual(api.storage.sync.data.credentials, credentials);
      assert.deepEqual(api.storage.sync.data.settings, settings);
    }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
  });
});

test('restored variants worker keeps accumulated Daily Limit usage during an edit beside a disabled target', async () => {
  const enabled = makeDailyLimitRule(42, 'general', { blockURL: 'restored.example', minutes: 10 });
  const disabled = makeFocusRule(41, 'general', { blockURL: 'restored.example' });
  disabled.redirectURL = 'https://chosen.example/';
  disabled.assignments[0].disabledByUser = true;
  await withWorker(async ({ api, send }) => {
    const response = await send({ type: 'rules:update', payload: {
      ...enabled, ruleId: enabled.id, assignmentListId: 'general',
      assignment: { ...enabled.assignments[0], dailyLimit: { minutes: 5 } }
    } });
    assert.equal(response.success, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '42:general': 600 });
    assert.deepEqual(api.storage.local.data.rules[0], disabled);
    assert.equal(api.dynamicRules.length, 1);
    assert.equal(api.dynamicRules[0].id, 42);
    assert.equal(new URL(api.dynamicRules[0].action.redirect.url).pathname, '/blocked.html');
  }, { local: {
    activeRuleListId: 'general', rules: [disabled, enabled],
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '42:general': 600 }, lastSample: null }
  }, supportsWindows: false });
});

test('restored variants worker serializes two enable intents and installs exactly one chosen target', async () => {
  const rules = [makeFocusRule(51, 'general', { blockURL: 'restored.example' }), makeFocusRule(52, 'general', { blockURL: 'restored.example' })];
  for (let index = 0; index < rules.length; index++) {
    rules[index].redirectURL = `https://chosen-${index}.example/`;
    rules[index].assignments[0].disabledByUser = true;
  }
  await withWorker(async ({ api, send }) => {
    const responses = await Promise.all(rules.map(rule => send({ type: 'rules:toggle', payload: { ruleId: rule.id, listId: 'general' } })));
    assert.equal(responses.filter(response => response.success).length, 1);
    assert.equal(responses.find(response => !response.success).error.code, 'rule_already_exists');
    const enabled = api.storage.local.data.rules.filter(rule => !rule.assignments[0].disabledByUser);
    assert.equal(enabled.length, 1);
    assert.equal(api.dynamicRules.length, 1);
    assert.equal(api.dynamicRules[0].id, enabled[0].id);
    assert.equal(new URL(api.dynamicRules[0].action.redirect.url).searchParams.get('to'), enabled[0].redirectURL);
  }, { local: { activeRuleListId: 'general', rules }, supportsWindows: false });
});

test('restored variants worker transfers exhausted usage when a target merges beside a disabled sibling', async () => {
  const source = makeDailyLimitRule(61, 'list-1', { blockURL: 'source.example', minutes: 10 });
  const destination = makeFocusRule(62, 'general', { blockURL: 'destination.example' });
  const disabled = makeFocusRule(63, 'list-1', { blockURL: 'destination.example' });
  disabled.redirectURL = 'https://chosen.example/';
  disabled.assignments[0].disabledByUser = true;
  await withWorker(async ({ api, send }) => {
    const response = await send({ type: 'rules:update', payload: {
      ...source, ruleId: source.id, assignmentListId: 'list-1', blockURL: destination.blockURL,
      assignment: source.assignments[0]
    } });
    assert.equal(response.success, true);
    assert.equal(response.targetMerged, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '62:list-1': 840 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.storage.local.data.rules.find(rule => rule.id === disabled.id), disabled);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [62]);
    assert.equal(new URL(api.dynamicRules[0].action.redirect.url).pathname, '/blocked.html');
  }, { local: {
    activeRuleListId: 'list-1', rules: [source, destination, disabled],
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '61:list-1': 840 }, lastSample: null }
  }, supportsWindows: false });
});


test('list deletion conflict worker rejects enabled collisions with unchanged rules usage settings and DNR', async () => {
  const general = makeFocusRule(21, 'general', { blockURL: 'saved.example' });
  general.redirectURL = 'https://general.example/';
  const moved = makeDailyLimitRule(22, 'list-1', { blockURL: 'saved.example', minutes: 5 });
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:activateList', payload: { listId: 'list-1' } })).success, true);
    const readState = () => structuredClone({ rules: api.storage.local.data.rules, lists: api.storage.local.data.ruleLists, active: api.storage.local.data.activeRuleListId, usage: api.storage.local.data.dailyRuleUsage, settings: api.storage.sync.data.settings, credentials: api.storage.sync.data.credentials, dnr: api.dynamicRules });
    const before = readState();
    const response = await send({ type: 'rules:deleteList', payload: { listId: 'list-1' } });
    assert.equal(response.success, false);
    assert.equal(response.error.code, 'rule_already_exists');
    assert.deepEqual(response.error.conflict, { listId: 'general', blockURL: 'saved.example' });
    assert.deepEqual(readState(), before);
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(bucket => bucket.errors || []);
    assert.deepEqual(errors, []);
    assert.equal(JSON.stringify(api.storage.local.data.telemetryBuckets || {}).includes('saved.example'), false);
  }, { local: {
    activeRuleListId: 'list-1', rules: [general, moved],
    telemetryConsent: { version: 1, enabled: true, decidedAt: 1 },
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '22:list-1': 600 }, lastSample: null }
  }, supportsWindows: false });
});

test('list deletion conflict worker moves an exhausted Daily Limit beside a disabled General target', async () => {
  const general = makeFocusRule(31, 'general', { blockURL: 'saved.example' });
  general.redirectURL = 'https://archived.example/';
  general.assignments[0].disabledByUser = true;
  const moved = makeDailyLimitRule(32, 'list-1', { blockURL: 'saved.example', minutes: 5 });
  await withWorker(async ({ api, send }) => {
    const settings = structuredClone(api.storage.sync.data.settings);
    const credentials = structuredClone(api.storage.sync.data.credentials);
    const response = await send({ type: 'rules:deleteList', payload: { listId: 'list-1' } });
    assert.equal(response.success, true);
    assert.equal(response.removedConflictingTargets, 0);
    assert.equal(api.storage.local.data.rules.length, 2);
    assert.deepEqual(api.storage.local.data.rules[0], general);
    assert.deepEqual(api.storage.local.data.rules[1], { ...moved, assignments: [{ ...moved.assignments[0], listId: 'general' }] });
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '32:general': 600 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.deepEqual(api.storage.local.data.ruleLists.map(list => list.id), ['general']);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [32]);
    assert.equal(new URL(api.dynamicRules[0].action.redirect.url).pathname, '/blocked.html');
    assert.deepEqual(api.storage.sync.data.settings, settings);
    assert.deepEqual(api.storage.sync.data.credentials, credentials);
  }, { local: { activeRuleListId: 'list-1', rules: [general, moved], dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '32:list-1': 600 }, lastSample: null } }, supportsWindows: false });
});

test('list deletion conflict worker preserves pending exhausted usage through recovery and restart', async () => {
  const general = makeFocusRule(41, 'general', { blockURL: 'saved.example' });
  general.redirectURL = 'https://archived.example/';
  general.assignments[0].disabledByUser = true;
  const moved = makeDailyLimitRule(42, 'list-1', { blockURL: 'saved.example', minutes: 5 });
  let persisted;
  await withWorker(async ({ api, send }) => {
    const originalSet = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => {
      if (Array.isArray(values.pendingDailyUsageRemaps) && values.pendingDailyUsageRemaps.length === 0) {
        return Promise.reject(new Error('temporary usage recovery failure'));
      }
      return originalSet(values, callback);
    };
    const response = await send({ type: 'rules:deleteList', payload: { listId: 'list-1' } });
    assert.equal(response.success, true);
    assert.equal(response.dailyUsageSyncPending, true);
    assert.equal(api.storage.local.data.rules.length, 2);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '42:list-1': 600 });
    assert.equal(api.storage.local.data.pendingDailyUsageRemaps.length, 1);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [42]);
    persisted = structuredClone(api.storage.local.data);
  }, { local: { activeRuleListId: 'list-1', rules: [general, moved], dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '42:list-1': 600 }, lastSample: null } }, supportsWindows: false });
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.rules.length, 2);
    assert.deepEqual(api.storage.local.data.rules[0], general);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '42:general': 600 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [42]);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
  }, { local: persisted, supportsWindows: false });
});

test('list deletion conflict worker serializes two list deletions without discarding the second target', async () => {
  const first = makeFocusRule(51, 'list-1', { blockURL: 'saved.example' });
  first.redirectURL = 'https://first.example/';
  const second = makeFocusRule(52, 'list-2', { blockURL: 'saved.example' });
  second.redirectURL = 'https://second.example/';
  await withWorker(async ({ api, send }) => {
    const responses = await Promise.all(['list-1', 'list-2'].map(listId => send({ type: 'rules:deleteList', payload: { listId } })));
    assert.equal(responses.filter(item => item.success).length, 1);
    assert.equal(responses.find(item => !item.success).error.code, 'rule_already_exists');
    assert.equal(api.storage.local.data.rules.length, 2);
    assert.deepEqual(api.storage.local.data.rules.find(rule => rule.id === 52), second);
    assert.deepEqual(api.storage.local.data.ruleLists.map(list => list.id), ['general', 'list-2']);
    assert.equal(api.storage.local.data.activeRuleListId, 'general');
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [51]);
    assert.equal(new URL(api.dynamicRules[0].action.redirect.url).searchParams.get('to'), first.redirectURL);
  }, { local: { activeRuleListId: 'list-1', rules: [first, second], ruleLists: [
    { id: 'general', name: 'General', disabledCategories: [] },
    { id: 'list-1', name: 'Study', disabledCategories: [] },
    { id: 'list-2', name: 'Work', disabledCategories: [] }
  ] }, supportsWindows: false });
});

const WORKER_ROUNDTRIP_LISTS = [
  { id: 'general', name: 'General', disabledCategories: [] },
  { id: 'list-1', name: 'Study', disabledCategories: [] }
];

function workerRoundtripPayload() {
  return {
    rules: [
      { blockURL: 'saved.example', redirectURL: 'https://chosen.example/', category: 'social', listId: 'general', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } },
      { blockURL: 'saved.example', redirectURL: 'https://chosen.example/', category: 'social', listId: 'list-1', blockingMode: 'schedule', schedule: { version: 2, periods: [{ days: [1], startTime: '09:00', endTime: '17:00' }] } }
    ],
    ruleLists: WORKER_ROUNDTRIP_LISTS, activeRuleListId: 'list-1', settings: { mode: 'strict', showNotifications: false }
  };
}

function workerRoundtripSnapshot(api) {
  const local = api.storage.local.data;
  return structuredClone({
    rules: local.rules, lists: local.ruleLists, active: local.activeRuleListId,
    usage: local.dailyRuleUsage, settings: api.storage.sync.data.settings,
    credentials: api.storage.sync.data.credentials, dnr: api.dynamicRules
  });
}

test('backup roundtrip worker migrates legacy rows and restores its own export twice with correct DNR', async () => {
  await withControlledClock(new Date(2026, 9, 5, 12, 0, 0), async () => {
    const payload = workerRoundtripPayload();
    const legacy = payload.rules.map((rule, index) => ({ ...rule, id: 41 + index, isWhitelist: false, disabledByUser: false }));
    legacy.push({ id: 43, blockURL: 'saved.example', redirectURL: 'https://disabled.example/', category: 'news', isWhitelist: false, listId: 'general', disabledByUser: true });
    await withWorker(async ({ api, startup, send }) => {
      await startup();
      assert.equal(api.storage.local.data.rules.length, 3);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '41:general': 600 });
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [42]);
      const exportCurrent = () => createBackupDocument({
        rules: api.storage.local.data.rules, ruleLists: api.storage.local.data.ruleLists,
        activeRuleListId: api.storage.local.data.activeRuleListId, settings: api.storage.sync.data.settings,
        version: '5.3.8', exportDate: '2026-10-05T00:00:00.000Z'
      });
      const backup = exportCurrent();
      assert.equal(backup.rules.length, 3);
      assert.equal(Object.hasOwn(backup, 'dailyRuleUsage'), false);
      const credentials = structuredClone(api.storage.sync.data.credentials);
      const settings = structuredClone(api.storage.sync.data.settings);
      const response = await send({ type: 'rules:replaceAll', payload: parseBackupText(JSON.stringify(backup)) });
      assert.equal(response.success, true);
      const stored = api.storage.local.data.rules;
      assert.equal(stored.length, 2);
      assert.deepEqual(stored.map(rule => rule.id), [1, 2]);
      assert.deepEqual(stored[0].assignments, backup.rules.slice(0, 2).flatMap(rule => rule.assignments));
      assert.equal(stored[1].assignments[0].disabledByUser, true);
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).searchParams.get('to'), 'https://chosen.example/');
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
      assert.deepEqual(api.storage.sync.data.credentials, credentials);
      assert.deepEqual(api.storage.sync.data.settings, settings);
      const normalizedBackup = exportCurrent();
      assert.equal((await send({ type: 'rules:replaceAll', payload: parseBackupText(JSON.stringify(normalizedBackup)) })).success, true);
      assert.deepEqual(exportCurrent(), normalizedBackup);
      assert.equal((await send({ type: 'rules:replaceAll', payload: parseBackupText(JSON.stringify(backup)) })).success, true);
      assert.deepEqual(exportCurrent(), normalizedBackup);
      assert.equal((await send({ type: 'rules:activateList', payload: { listId: 'general' } })).success, true);
      assert.deepEqual(api.dynamicRules, []);
      assert.equal((await send({ type: 'rules:activateList', payload: { listId: 'list-1' } })).success, true);
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
    }, {
      settings: { confirmBeforeDelete: false, showNotifications: true, enablePassword: true, passwordHash: 'current-hash' },
      local: { rules: legacy, ruleLists: WORKER_ROUNDTRIP_LISTS, activeRuleListId: 'list-1', is_migrated_to_local: true, lastCheck: Date.now(), dailyRuleUsage: { version: 1, date: getLocalDateKey(), usageSeconds: { '41': 600 }, lastSample: null } },
      supportsWindows: false
    });
  });
});

test('backup roundtrip worker rejects overlapping and repeated assignments without writes or private telemetry', async () => {
  const original = makeDailyLimitRule(91, 'general', { blockURL: 'keep.example', minutes: 10 });
  await withWorker(async ({ api, alarm, send }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const before = workerRoundtripSnapshot(api);
    const base = { blockURL: 'saved.example', redirectURL: 'https://chosen.example/', category: 'social', isWhitelist: false };
    const assignment = { listId: 'general', disabledByUser: true, blockingMode: 'daily_limit', dailyLimit: { minutes: 10 }, schedule: null };
    const cases = [
      { rules: [{ ...base, assignments: [assignment] }, { ...base, assignments: [{ ...assignment, dailyLimit: { minutes: 20 } }] }], code: 'rule_already_exists' },
      { rules: [{ ...base, assignments: [assignment, { ...assignment, dailyLimit: { minutes: 20 } }] }], code: 'rule_assignment_exists' }
    ];
    for (const input of cases) {
      const response = await send({ type: 'rules:replaceAll', payload: { rules: input.rules, ruleLists: WORKER_ROUNDTRIP_LISTS, activeRuleListId: 'list-1', settings: { mode: 'strict' } } });
      assert.equal(response.success, false);
      assert.equal(response.error.code, input.code);
      assert.deepEqual(workerRoundtripSnapshot(api), before);
    }
    const telemetry = api.storage.local.data.telemetryBuckets || {};
    assert.deepEqual(Object.values(telemetry).flatMap(bucket => bucket.errors || []), []);
    assert.equal(JSON.stringify(telemetry).includes('saved.example'), false);
    assert.equal(JSON.stringify(telemetry).includes('chosen.example'), false);
  }, { local: { rules: [original], activeRuleListId: 'general', dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '91:general': 600 }, lastSample: null }, telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
});

for (const failure of ['dnr', 'local']) {
  test(`backup roundtrip worker restores rules lists settings usage and actual DNR after ${failure} failure`, async () => {
    await withControlledClock(new Date(2026, 9, 5, 12, 0, 0), async () => {
      const original = makeDailyLimitRule(91, 'general', { blockURL: 'keep.example', minutes: 10 });
      await withWorker(async ({ api, alarm, send }) => {
        await alarm({ name: 'update_scheduled_rules' });
        const before = workerRoundtripSnapshot(api);
        let rejected = false;
        if (failure === 'dnr') {
          const originalUpdate = api.declarativeNetRequest.updateDynamicRules;
          api.declarativeNetRequest.updateDynamicRules = async update => {
            if (!rejected) { rejected = true; throw new Error('DNR import unavailable'); }
            return originalUpdate(update);
          };
        } else {
          const originalSet = api.storage.local.set.bind(api.storage.local);
          api.storage.local.set = (values, callback) => {
            if (!rejected && Object.hasOwn(values, 'rules') && Object.hasOwn(values, 'ruleLists')) {
              rejected = true; return Promise.reject(new Error('local import unavailable'));
            }
            return originalSet(values, callback);
          };
        }
        const response = await send({ type: 'rules:replaceAll', payload: workerRoundtripPayload() });
        assert.equal(response.success, false);
        assert.equal(rejected, true);
        if (failure === 'dnr') assert.equal(response.error.code, 'import_sync_failed');
        else assert.match(response.error.message, /local import unavailable/);
        assert.deepEqual(workerRoundtripSnapshot(api), before);
        const retry = await send({ type: 'rules:replaceAll', payload: workerRoundtripPayload() });
        assert.equal(retry.success, true);
        assert.equal(api.storage.local.data.rules.length, 1);
        assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
        assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, {});
        assert.equal(api.storage.sync.data.settings.passwordHash, 'current-hash');
      }, { settings: { confirmBeforeDelete: false, showNotifications: true, enablePassword: true, passwordHash: 'current-hash' }, local: { rules: [original], activeRuleListId: 'general', dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '91:general': 600 }, lastSample: null } }, supportsWindows: false });
    });
  });
}

test('backup roundtrip worker keeps merged Daily Limit budgets independent across lists and restart', async () => {
  await withControlledClock(new Date(2026, 9, 5, 12, 0, 0), async () => {
    let persisted;
    await withWorker(async ({ api, send, alarm }) => {
      const first = { blockURL: 'saved.example', redirectURL: 'https://chosen.example/', category: 'social', listId: 'general', blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } };
      const second = { ...first, listId: 'list-1', dailyLimit: { minutes: 20 } };
      assert.equal((await send({ type: 'rules:replaceAll', payload: { rules: [first, second], ruleLists: WORKER_ROUNDTRIP_LISTS, activeRuleListId: 'general' } })).success, true);
      assert.equal(api.storage.local.data.rules.length, 1);
      await api.storage.local.set({ dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:general': 600, '1:list-1': 300 }, lastSample: null } });
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).pathname, '/redirect.html');
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).searchParams.get('to'), 'https://chosen.example/');
      assert.equal((await send({ type: 'rules:activateList', payload: { listId: 'list-1' } })).success, true);
      assert.deepEqual(api.dynamicRules, []);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '1:general': 600, '1:list-1': 300 });
      await api.storage.local.set({ dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:general': 600, '1:list-1': 1200 }, lastSample: null } });
      await alarm({ name: 'update_scheduled_rules' });
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
      persisted = structuredClone(api.storage.local.data);
    }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
    await withWorker(async ({ api, startup }) => {
      await startup();
      assert.deepEqual(api.storage.local.data.rules, persisted.rules);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '1:general': 600, '1:list-1': 1200 });
      assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
      assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).pathname, '/redirect.html');
      assert.equal(new URL(api.dynamicRules[0].action.redirect.url).searchParams.get('to'), 'https://chosen.example/');
    }, { local: { ...persisted, lastCheck: Date.now() }, supportsWindows: false });
  });
});

function staleOptionsReplacement() {
  return { rules: [makeDailyLimitRule(1, 'general', { blockURL: 'new.example', minutes: 20 })], ruleLists: [{ id: 'general', name: 'General', disabledCategories: [] }], activeRuleListId: 'general' };
}

function staleOptionsState(api) {
  return structuredClone({ rules: api.storage.local.data.rules, lists: api.storage.local.data.ruleLists, active: api.storage.local.data.activeRuleListId,
    generation: api.storage.local.data.rulesGeneration ?? null, usage: api.storage.local.data.dailyRuleUsage,
    settings: api.storage.sync.data.settings, credentials: api.storage.sync.data.credentials, dnr: api.dynamicRules });
}

function staleOptionsIntent(type, rule, generation) {
  return { type, payload: { ruleId: rule.id, listId: 'general', assignmentListId: 'general',
    blockURL: rule.blockURL, redirectURL: rule.redirectURL, category: rule.category,
    assignment: { ...rule.assignments[0], dailyLimit: { minutes: 30 } }, expectedGeneration: generation } };
}

for (const type of ['rules:update', 'rules:toggle', 'rules:delete', 'rules:removeAssignment']) {
  test(`stale options rejects ${type} after import reuses a rule ID`, async () => {
    const old = makeDailyLimitRule(1, 'general', { blockURL: 'old.example', minutes: 10 });
    await withWorker(async ({ api, alarm, send }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const captured = staleOptionsIntent(type, old, api.storage.local.data.rulesGeneration ?? null);
      assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
      assert.equal(api.storage.local.data.rules[0].id, old.id);
      const before = staleOptionsState(api);
      const response = await send(captured);
      assert.equal(response.success, false);
      assert.equal(response.error.code, 'rules_state_changed');
      assert.deepEqual(staleOptionsState(api), before);
    }, { local: { rules: [old], activeRuleListId: 'general', dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:general': 600 }, lastSample: null } }, supportsWindows: false });
  });
}

test('stale options rejects an old edit already queued while import waits on atomic storage', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'old.example', minutes: 10 });
  await withWorker(async ({ api, send }) => {
    const entered = createDeferred();
    const release = createDeferred();
    const originalSet = api.storage.local.set.bind(api.storage.local);
    let gated = false;
    api.storage.local.set = async (values, callback) => {
      if (!gated && Object.hasOwn(values, 'rules') && Object.hasOwn(values, 'ruleLists')) {
        gated = true; entered.resolve(); await release.promise;
      }
      return originalSet(values, callback);
    };
    const captured = staleOptionsIntent('rules:update', old, api.storage.local.data.rulesGeneration ?? null);
    const imported = send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() });
    await entered.promise;
    const pendingEdit = send(captured);
    release.resolve();
    assert.equal((await imported).success, true);
    const response = await pendingEdit;
    assert.equal(response.success, false);
    assert.equal(response.error.code, 'rules_state_changed');
    assert.equal(api.storage.local.data.rules[0].blockURL, 'new.example');
    assert.equal(api.storage.local.data.rules[0].assignments[0].dailyLimit.minutes, 20);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('stale options rejects an old toggle even when import replaces a rule with identical portable settings', async () => {
  const old = makeFocusRule(1, 'general', { blockURL: 'same.example' });
  await withWorker(async ({ api, send }) => {
    const captured = staleOptionsIntent('rules:toggle', old, api.storage.local.data.rulesGeneration ?? null);
    assert.equal((await send({ type: 'rules:replaceAll', payload: { rules: [old] } })).success, true);
    const before = staleOptionsState(api);
    assert.equal((await send(captured)).success, false);
    assert.deepEqual(staleOptionsState(api), before);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

for (const type of ['rules:update', 'rules:toggle', 'rules:delete', 'rules:removeAssignment']) {
  test(`stale options accepts a fresh snapshot for ${type} after import`, async () => {
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
      const current = api.storage.local.data.rules[0];
      const generation = api.storage.local.data.rulesGeneration;
      assert.equal(typeof generation, 'string');
      const response = await send(staleOptionsIntent(type, current, generation));
      assert.equal(response.success, true);
      assert.equal(api.storage.local.data.rulesGeneration, generation);
      if (type === 'rules:update') assert.equal(api.storage.local.data.rules[0].assignments[0].dailyLimit.minutes, 30);
      else if (type === 'rules:toggle') assert.equal(api.storage.local.data.rules[0].assignments[0].disabledByUser, true);
      else assert.deepEqual(api.storage.local.data.rules, []);
    }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
  });
}

test('stale options keeps other views usable after unrelated ordinary rule changes', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    const captured = staleOptionsIntent('rules:toggle', api.storage.local.data.rules[0], api.storage.local.data.rulesGeneration);
    const added = await send({ type: 'rules:add', payload: { blockURL: 'other.example', redirectURL: '', category: 'news' } });
    assert.equal(added.success, true);
    assert.equal((await send({ type: 'rules:update', payload: { ruleId: added.rule.id, blockURL: 'updated-other.example', expectedGeneration: api.storage.local.data.rulesGeneration } })).success, true);
    assert.equal((await send(captured)).success, true);
    assert.equal(api.storage.local.data.rules.find(rule => rule.id === added.rule.id).blockURL, 'updated-other.example');
    assert.equal(api.storage.local.data.rules[0].assignments[0].disabledByUser, true);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});

test('stale options rejects a captured generation after repeating an identical import', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    const captured = staleOptionsIntent('rules:toggle', api.storage.local.data.rules[0], api.storage.local.data.rulesGeneration);
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    assert.notEqual(api.storage.local.data.rulesGeneration, captured.payload.expectedGeneration);
    const before = staleOptionsState(api);
    assert.equal((await send(captured)).success, false);
    assert.deepEqual(staleOptionsState(api), before);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});

test('stale options rejects missing and malformed generations without URL or generation telemetry', async () => {
  await withWorker(async ({ api, send, sendRaw }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    const before = staleOptionsState(api);
    for (const payload of [{ ruleId: 1, listId: 'general' }, { ruleId: 1, listId: 'general', expectedGeneration: 42 }]) {
      const response = await sendRaw({ type: 'rules:toggle', payload });
      assert.equal(response.success, false);
      assert.equal(response.error.code, 'rules_state_changed');
      assert.deepEqual(staleOptionsState(api), before);
    }
    const telemetry = api.storage.local.data.telemetryBuckets || {};
    assert.deepEqual(Object.values(telemetry).flatMap(bucket => bucket.errors || []), []);
    assert.equal(JSON.stringify(telemetry).includes('new.example'), false);
    assert.equal(JSON.stringify(telemetry).includes(before.generation), false);
    const diagnostics = await send({ type: 'diagnostics:getReport' });
    assert.equal(diagnostics.success, true);
    assert.equal(JSON.stringify(diagnostics.report).includes(before.generation), false);

  }, { local: { activeRuleListId: 'general', telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
});

test('stale options DNR import rollback restores the generation and keeps the old view usable', async () => {
  await withWorker(async ({ api, send, alarm }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: { rules: [makeFocusRule(1, 'general', { blockURL: 'keep.example' })] } })).success, true);
    await alarm({ name: 'update_scheduled_rules' });
    const before = staleOptionsState(api);
    const captured = staleOptionsIntent('rules:toggle', before.rules[0], before.generation);
    const update = api.declarativeNetRequest.updateDynamicRules;
    let failed = false;
    api.declarativeNetRequest.updateDynamicRules = async values => {
      if (!failed) { failed = true; throw new Error('DNR import unavailable'); }
      return update(values);
    };
    const response = await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() });
    assert.equal(response.success, false);
    assert.equal(response.error.code, 'import_sync_failed');
    assert.deepEqual(staleOptionsState(api), before);
    assert.equal((await send(captured)).success, true);
    assert.equal(api.storage.local.data.rules[0].blockURL, 'keep.example');
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});

for (const failure of ['local', 'settings']) {
  test(`stale options ${failure} import failure leaves the generation and old view unchanged`, async () => {
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'rules:replaceAll', payload: { rules: [makeFocusRule(1, 'general', { blockURL: 'keep.example' })] } })).success, true);
      const before = staleOptionsState(api);
      const captured = staleOptionsIntent('rules:toggle', before.rules[0], before.generation);
      const area = failure === 'local' ? api.storage.local : api.storage.sync;
      const original = area.set.bind(area);let failed = false;
      area.set = (values, callback) => {
        const isImport = failure === 'local' ? Object.hasOwn(values, 'rules') && Object.hasOwn(values, 'ruleLists') : Object.hasOwn(values, 'settings');
        if (!failed && isImport) { failed = true; return Promise.reject(new Error('import storage unavailable')); }
        return original(values, callback);
      };
      const response = await send({ type: 'rules:replaceAll', payload: { ...staleOptionsReplacement(), settings: { mode: 'strict' } } });
      assert.equal(response.success, false);
      assert.match(response.error.message, /import storage unavailable/);
      assert.deepEqual(staleOptionsState(api), before);
      assert.equal((await send(captured)).success, true);
    }, { settings: { confirmBeforeDelete: false, showNotifications: true, enablePassword: false, passwordHash: null }, local: { activeRuleListId: 'general' }, supportsWindows: false });
  });
}

test('stale options generation survives worker restart and still distinguishes fresh and old views', async () => {
  let persisted;
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    persisted = structuredClone(api.storage.local.data);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
  await withWorker(async ({ api, startup, send }) => {
    await startup();
    const before = staleOptionsState(api);
    assert.equal((await send(staleOptionsIntent('rules:toggle', before.rules[0], null))).success, false);
    assert.deepEqual(staleOptionsState(api), before);
    assert.equal((await send(staleOptionsIntent('rules:toggle', before.rules[0], persisted.rulesGeneration))).success, true);
  }, { local: { ...persisted, lastCheck: Date.now() }, supportsWindows: false });
});

test('stale options clear rotates the generation before an added rule reuses the old ID', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    const captured = staleOptionsIntent('rules:toggle', api.storage.local.data.rules[0], api.storage.local.data.rulesGeneration);
    assert.equal((await send({ type: 'rules:clear', payload: { expectedGeneration: api.storage.local.data.rulesGeneration ?? null } })).success, true);
    const added = await send({ type: 'rules:add', payload: { blockURL: 'after-clear.example', redirectURL: '', category: 'news' } });
    assert.equal(added.success, true);
    assert.equal(added.rule.id, captured.payload.ruleId);
    const before = staleOptionsState(api);
    assert.equal((await send(captured)).success, false);
    assert.deepEqual(staleOptionsState(api), before);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});

test('stale options fails closed when the worker cannot read the generation', async () => {
  const old = makeFocusRule(1, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const before = staleOptionsState(api);
    const get = api.storage.local.get.bind(api.storage.local);
    api.storage.local.get = (keys, callback) => keys === 'rulesGeneration' ? Promise.reject(new Error('generation unavailable')) : get(keys, callback);
    const response = await send(staleOptionsIntent('rules:toggle', old, null));
    assert.equal(response.success, false);
    assert.match(response.error.message, /generation unavailable/);
    assert.deepEqual(staleOptionsState(api), before);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('stale options invalid imports preserve the current generation and fresh commands', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    const before = staleOptionsState(api);
    assert.equal((await send({ type: 'rules:replaceAll', payload: { rules: [null] } })).success, false);
    assert.deepEqual(staleOptionsState(api), before);
    assert.equal((await send(staleOptionsIntent('rules:toggle', before.rules[0], before.generation))).success, true);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});

test('stale options import generates its own local marker and excludes it from portable exports', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: { ...staleOptionsReplacement(), rulesGeneration: 'untrusted-backup-marker' } })).success, true);
    const marker = api.storage.local.data.rulesGeneration;
    assert.equal(typeof marker, 'string');assert.notEqual(marker, 'untrusted-backup-marker');
    const backup = createBackupDocument({ rules: api.storage.local.data.rules, ruleLists: api.storage.local.data.ruleLists, activeRuleListId: api.storage.local.data.activeRuleListId, settings: api.storage.sync.data.settings, version: '5.3.9' });
    assert.equal(JSON.stringify(backup).includes(marker), false);
    assert.equal(Object.hasOwn(backup, 'rulesGeneration'), false);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});

test('stale options allows an edit queued before import and then applies the replacement in order', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'old.example', minutes: 10 });
  await withWorker(async ({ api, send }) => {
    const entered = createDeferred();const release = createDeferred();
    const set = api.storage.local.set.bind(api.storage.local);let gated = false;
    api.storage.local.set = async (values, callback) => {
      if (!gated && Object.hasOwn(values, 'rules') && !Object.hasOwn(values, 'ruleLists')) {
        gated = true;entered.resolve();await release.promise;
      }
      return set(values, callback);
    };
    const edit = send(staleOptionsIntent('rules:update', old, api.storage.local.data.rulesGeneration ?? null));
    await entered.promise;
    const replacement = send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() });
    release.resolve();
    assert.equal((await edit).success, true);
    assert.equal((await replacement).success, true);
    assert.equal(api.storage.local.data.rules[0].blockURL, 'new.example');
    assert.equal(api.storage.local.data.rules[0].assignments[0].dailyLimit.minutes, 20);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

function staleListReplacement(name = 'Imported') {
  return { rules: [makeDailyLimitRule(1, 'list-1', { blockURL: 'new-list.example', minutes: 20 }), makeFocusRule(2, 'general', { blockURL: 'general.example' })],
    ruleLists: [{ id: 'general', name: 'General', disabledCategories: [] }, { id: 'list-1', name, disabledCategories: ['news'] }], activeRuleListId: 'general' };
}

function staleListIntent(type, generation) {
  return { type, payload: { listId: 'list-1', name: 'Old view rename', expectedGeneration: generation } };
}

const staleListInitial = () => ({ rules: [makeDailyLimitRule(1, 'list-1', { blockURL: 'old-list.example', minutes: 10 })],
  ruleLists: [{ id: 'general', name: 'General', disabledCategories: [] }, { id: 'list-1', name: 'Original', disabledCategories: [] }], activeRuleListId: 'general' });

for (const type of ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList']) {
  test(`stale lists rejects ${type} after import reuses a list ID`, async () => {
    await withWorker(async ({ api, send }) => {
      const captured = staleListIntent(type, api.storage.local.data.rulesGeneration ?? null);
      assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
      const before = staleOptionsState(api);
      const response = await send(captured);
      assert.equal(response.success, false);
      assert.equal(response.error.code, 'rules_state_changed');
      assert.deepEqual(staleOptionsState(api), before);
    }, { local: staleListInitial(), supportsWindows: false });
  });

  test(`stale lists checks queued ${type} after import commits`, async () => {
    await withWorker(async ({ api, send }) => {
      const entered = createDeferred(); const release = createDeferred();
      const originalSet = api.storage.local.set.bind(api.storage.local); let gated = false;
      api.storage.local.set = async (values, callback) => {
        if (!gated && Object.hasOwn(values, 'rules') && Object.hasOwn(values, 'ruleLists')) {
          gated = true; entered.resolve(); await release.promise;
        }
        return originalSet(values, callback);
      };
      const captured = staleListIntent(type, api.storage.local.data.rulesGeneration ?? null);
      const replacement = send({ type: 'rules:replaceAll', payload: staleListReplacement() });
      await entered.promise;
      const pending = send(captured);
      release.resolve();
      assert.equal((await replacement).success, true);
      const before = staleOptionsState(api);
      const response = await pending;
      assert.equal(response.success, false);
      assert.equal(response.error.code, 'rules_state_changed');
      assert.deepEqual(staleOptionsState(api), before);
    }, { local: staleListInitial(), supportsWindows: false });
  });
}

test('stale lists rejects an older generation after identical repeated import', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
    const captured = staleListIntent('rules:deleteList', api.storage.local.data.rulesGeneration);
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
    const before = staleOptionsState(api);
    const response = await send(captured);
    assert.equal(response.success, false);
    assert.equal(response.error.code, 'rules_state_changed');
    assert.deepEqual(staleOptionsState(api), before);
  }, { supportsWindows: false });
});

for (const type of ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList']) {
  test(`stale lists accepts a fresh snapshot for ${type}`, async () => {
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
      const generation = api.storage.local.data.rulesGeneration;
      const response = await send(staleListIntent(type, generation));
      assert.equal(response.success, true);
      assert.equal(api.storage.local.data.rulesGeneration, generation);
      if (type === 'rules:renameList') {
        assert.equal(api.storage.local.data.ruleLists[1].name, 'Old view rename');
        assert.equal(api.storage.local.data.activeRuleListId, 'general');
      } else if (type === 'rules:deleteList') {
        assert.equal(api.storage.local.data.ruleLists.some(list => list.id === 'list-1'), false);
        assert.equal(api.storage.local.data.rules[0].assignments[0].listId, 'general');
      } else {
        assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
        assert.deepEqual(api.dynamicRules, []);
      }
    }, { supportsWindows: false });
  });
}

test('stale lists failed DNR import restores the old snapshot and its list command', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement('Original') })).success, true);
    const before = staleOptionsState(api);
    const captured = staleListIntent('rules:renameList', before.generation);
    const update = api.declarativeNetRequest.updateDynamicRules; let failed = false;
    api.declarativeNetRequest.updateDynamicRules = async values => {
      if (!failed) { failed = true; throw new Error('DNR unavailable'); }
      return update(values);
    };
    const result = await send({ type: 'rules:replaceAll', payload: { ...staleListReplacement(), rules: [makeFocusRule(1, 'general', { blockURL: 'replacement.example' })] } });
    assert.equal(result.success, false);
    assert.equal(result.error.code, 'import_sync_failed');
    assert.deepEqual(staleOptionsState(api), before);
    assert.equal((await send(captured)).success, true);
    assert.equal(api.storage.local.data.ruleLists[1].name, 'Old view rename');
  }, { supportsWindows: false });
});

test('stale lists restart rejects the old view and accepts a fresh list selection', async () => {
  let persisted;
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
    persisted = structuredClone(api.storage.local.data);
  }, { supportsWindows: false });
  await withWorker(async ({ api, startup, send }) => {
    await startup();
    const before = staleOptionsState(api);
    const stale = await send(staleListIntent('rules:activateList', null));
    assert.equal(stale.success, false);
    assert.equal(stale.error.code, 'rules_state_changed');
    assert.deepEqual(staleOptionsState(api), before);
    assert.equal((await send(staleListIntent('rules:activateList', persisted.rulesGeneration))).success, true);
    assert.equal(api.storage.local.data.activeRuleListId, 'list-1');
  }, { local: { ...persisted, lastCheck: Date.now() }, supportsWindows: false });
});

test('stale lists generation read failure leaves rules lists usage and DNR unchanged', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
    const before = staleOptionsState(api); const read = api.storage.local.get.bind(api.storage.local);
    api.storage.local.get = async (keys, callback) => {
      if (keys === 'rulesGeneration') throw new Error('generation unavailable');
      return read(keys, callback);
    };
    const response = await send(staleListIntent('rules:deleteList', before.generation));
    assert.equal(response.success, false);
    assert.deepEqual(staleOptionsState(api), before);
  }, { supportsWindows: false });
});

test('stale lists missing malformed or old markers reject without reliability or URL telemetry', async () => {
  await withWorker(async ({ api, send, sendRaw }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
    const before = staleOptionsState(api);
    const counters = structuredClone(api.storage.local.data.telemetryBuckets || {});
    for (const type of ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList']) {
      for (const marker of [{}, { expectedGeneration: 42 }, { expectedGeneration: 'old-marker' }]) {
        const response = await sendRaw({ type, payload: { listId: 'list-1', name: 'Stale', ...marker } });
        assert.equal(response.success, false);
        assert.equal(response.error.code, 'rules_state_changed');
        assert.equal(JSON.stringify(response).includes(before.generation), false);
        assert.deepEqual(staleOptionsState(api), before);
      }
    }
    const telemetry = api.storage.local.data.telemetryBuckets || {};
    assert.deepEqual(telemetry, counters);
    assert.equal(JSON.stringify(telemetry).includes(before.generation), false);
    assert.equal(JSON.stringify(telemetry).includes('new-list.example'), false);
  }, { local: { telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
});

test('stale lists unrelated list creation preserves captured commands and generation', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
    const generation = api.storage.local.data.rulesGeneration;
    const captured = staleListIntent('rules:renameList', generation);
    assert.equal((await send({ type: 'rules:createList', payload: { name: 'Unrelated' } })).success, true);
    assert.equal(api.storage.local.data.rulesGeneration, generation);
    assert.equal((await send(captured)).success, true);
    assert.equal(api.storage.local.data.ruleLists.find(list => list.id === 'list-1').name, 'Old view rename');
    assert.equal(api.storage.local.data.ruleLists.find(list => list.id === 'list-2').name, 'Unrelated');
  }, { supportsWindows: false });
});

test('stale lists rename queued before import commits first and replacement then wins', async () => {
  await withWorker(async ({ api, send }) => {
    const entered = createDeferred(); const release = createDeferred();
    const set = api.storage.local.set.bind(api.storage.local); let gated = false;
    api.storage.local.set = async (values, callback) => {
      if (!gated && Object.hasOwn(values, 'ruleLists') && !Object.hasOwn(values, 'rules')) {
        gated = true; entered.resolve(); await release.promise;
      }
      return set(values, callback);
    };
    const rename = send(staleListIntent('rules:renameList', null));
    await entered.promise;
    const replacement = send({ type: 'rules:replaceAll', payload: staleListReplacement() });
    release.resolve();
    assert.equal((await rename).success, true);
    assert.equal((await replacement).success, true);
    assert.equal(api.storage.local.data.ruleLists[1].name, 'Imported');
    assert.equal(api.storage.local.data.rules[0].blockURL, 'new-list.example');
  }, { local: staleListInitial(), supportsWindows: false });
});

test('stale lists fresh markers preserve Pro requirements and General list locks', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleListReplacement() })).success, true);
    const generation = api.storage.local.data.rulesGeneration;
    for (const type of ['rules:renameList', 'rules:deleteList']) {
      const response = await send({ type, payload: { listId: 'general', name: 'Rename', expectedGeneration: generation } });
      assert.equal(response.success, false); assert.equal(response.error.code, 'rule_list_locked');
    }
    assert.equal((await send({ type: 'logout_pro' })).success, true);
    const before = staleOptionsState(api);
    for (const type of ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList']) {
      const response = await send(staleListIntent(type, generation));
      assert.equal(response.success, false); assert.equal(response.error.code, 'pro_required');
      assert.deepEqual(staleOptionsState(api), before);
    }
  }, { supportsWindows: false });
});

function usageTransitionFixture(kind, now) {
  const source = makeDailyLimitRule(51, 'list-1', { blockURL: 'source-usage.example', minutes: 10 });
  const sibling = makeDailyLimitRule(62, 'general', { blockURL: 'destination-usage.example', minutes: 10 });
  let rules = [source, sibling];
  let targetURL = source.blockURL; let targetListId = 'general';
  const usageSeconds = { '51:list-1': 590, '62:general': 130 };
  if (kind === 'split') {
    source.assignments.unshift(makeDailyLimitRule(51, 'general', { minutes: 10 }).assignments[0]);
    usageSeconds['51:general'] = 210;
    targetURL = 'split-usage.example'; targetListId = 'list-1';
  } else if (kind === 'merge') {
    targetURL = sibling.blockURL; targetListId = 'list-1';
  }
  return { local: { rules, activeRuleListId: targetListId, dailyRuleUsage: { version: 2, date: getLocalDateKey(now), usageSeconds,
    lastSample: { timestamp: now.getTime(), assignmentKeys: ['51:list-1'] } } },
    targetURL, targetListId,
    intent: { type: 'rules:update', payload: { ruleId: 51, assignmentListId: 'list-1', blockURL: targetURL,
      redirectURL: '', category: 'social', assignment: { listId: targetListId, blockingMode: 'daily_limit', dailyLimit: { minutes: 10 } } } } };
}

for (const kind of ['move', 'split', 'merge']) {
  for (const checkpoint of ['foreground_sample', 'minute_recovery']) {
  test(`usage continuity ${kind} preserves new time through ${checkpoint} after failed recovery`, async () => {
    const start = new Date(2026, 9, 3, 12, 0, 0);
    await withControlledClock(start, async clock => {
      const fixture = usageTransitionFixture(kind, start);
      await withWorker(async ({ api, send, alarm }) => {
        const set = api.storage.local.set.bind(api.storage.local); let rejectRecovery = true;
        api.storage.local.set = (values, callback) => {
          if (rejectRecovery && Array.isArray(values.pendingDailyUsageRemaps) && values.pendingDailyUsageRemaps.length === 0)
            return Promise.reject(new Error('temporary journal recovery write failure'));
          return set(values, callback);
        };
        const response = await send(fixture.intent);
        assert.equal(response.success, true);
        assert.equal(response.dailyUsageSyncPending, true);
        assert.equal(api.storage.local.data.pendingDailyUsageRemaps.length, 1);
        rejectRecovery = false;
        const tab = { id: 901, active: true, windowId: 1, url: `https://${fixture.targetURL}/watch` };
        api.tabs.values.push(tab);
        await api.tabs.onUpdated.listeners[0](tab.id, { status: 'complete' }, tab);
        clock.set(new Date(start.getTime() + 20_000));
        await api.tabs.onUpdated.listeners[0](tab.id, { status: 'complete' }, tab);
        const key = `${response.rule.id}:${fixture.targetListId}`;
        if (checkpoint === 'minute_recovery') await alarm({ name: 'update_scheduled_rules' });
        assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds[key], 610);
        assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['51:list-1'], undefined);
        assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['62:general'], 130);
        if (kind === 'split') assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['51:general'], 210);
        assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps, []);
        await alarm({ name: 'update_scheduled_rules' });
        assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds[key], 610);
        assert.deepEqual(api.dynamicRules.map(rule => rule.id), [response.rule.id]);
      }, { local: fixture.local, supportsWindows: false, visibleTabs: true });
    });
  });
}

}

function ruleConflictSnapshot(api, type, ruleId = 1) {
  const rule = structuredClone(api.storage.local.data.rules.find(rule => rule.id === ruleId));
  return { type, payload: { ruleId, listId: 'general', assignmentListId: 'general',
    blockURL: rule.blockURL, redirectURL: rule.redirectURL, category: rule.category,
    assignment: { ...rule.assignments[0], dailyLimit: { minutes: 30 } },
    expectedGeneration: api.storage.local.data.rulesGeneration ?? null,
    expectedRevision: api.storage.local.data.ruleRevisions?.[ruleId] ?? null } };
}

function ruleConflictState(api) {
  return structuredClone({ ...staleOptionsState(api), revisions: api.storage.local.data.ruleRevisions,
    telemetry: api.storage.local.data.telemetryBuckets, pending: api.storage.local.data.pendingDailyUsageRemaps });
}

for (const type of ['rules:update', 'rules:toggle', 'rules:delete', 'rules:removeAssignment']) {
  test(`rule conflict rejects a second Options ${type} after an ordinary edit`, async () => {
    const old = makeDailyLimitRule(1, 'general', { blockURL: 'two-forms.example', minutes: 10 });
    await withWorker(async ({ api, sendRaw }) => {
      const first = ruleConflictSnapshot(api, 'rules:update');
      const second = ruleConflictSnapshot(api, type);
      first.payload.assignment.dailyLimit.minutes = 20;
      assert.equal((await sendRaw(first)).success, true);
      const before = ruleConflictState(api);
      const response = await sendRaw(second);
      assert.equal(response.success, false);
      assert.equal(response.error.code, 'rules_state_changed');
      assert.deepEqual(ruleConflictState(api), before);
      assert.equal(api.storage.local.data.rules[0].assignments[0].dailyLimit.minutes, 20);
      assert.equal((await sendRaw(ruleConflictSnapshot(api, type))).success, true);
    }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
  });

  for (const identical of [false, true]) {
    test(`rule conflict rejects ${type} after delete/add reuses an ID with ${identical ? 'identical' : 'different'} settings`, async () => {
      const old = makeDailyLimitRule(1, 'general', { blockURL: 'deleted.example', minutes: 10 });
      await withWorker(async ({ api, sendRaw, send }) => {
        const captured = ruleConflictSnapshot(api, type);
        assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:delete'))).success, true);
        const added = await send({ type: 'rules:add', payload: { blockURL: identical ? old.blockURL : 'replacement.example',
          redirectURL: '', category: 'social', assignment: old.assignments[0] } });
        assert.equal(added.success, true);
        assert.equal(added.rule.id, old.id);
        assert.equal(api.storage.local.data.rulesGeneration ?? null, captured.payload.expectedGeneration);
        const before = ruleConflictState(api);
        const response = await sendRaw(captured);
        assert.equal(response.success, false);
        assert.equal(response.error.code, 'rules_state_changed');
        assert.deepEqual(ruleConflictState(api), before);
        assert.equal((await sendRaw(ruleConflictSnapshot(api, type))).success, true);
      }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
    });
  }
}

test('rule conflict checks a queued second Options edit after the first atomic commit', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'queued-forms.example' });
  await withWorker(async ({ api, sendRaw }) => {
    const first = ruleConflictSnapshot(api, 'rules:update');
    const second = ruleConflictSnapshot(api, 'rules:update');
    first.payload.assignment.dailyLimit.minutes = 20;
    const entered = createDeferred(); const release = createDeferred();
    const set = api.storage.local.set.bind(api.storage.local);let paused = false;
    api.storage.local.set = async (values, callback) => {
      if (!paused && values.rules) { paused = true; entered.resolve(structuredClone(values)); await release.promise; }
      return set(values, callback);
    };
    const committed = sendRaw(first);const values = await entered.promise;
    assert.equal(values.rules[0].assignments[0].dailyLimit.minutes, 20);
    assert.match(values.ruleRevisions[1], /^[a-f0-9]{32}$/);
    const queued = sendRaw(second);release.resolve();
    assert.equal((await committed).success, true);
    const before = ruleConflictState(api);
    const response = await queued;
    assert.equal(response.success, false);assert.equal(response.error.code, 'rules_state_changed');
    assert.deepEqual(ruleConflictState(api), before);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict retains a captured form through unrelated edits adds and list creation', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'unchanged-form.example' });
  await withWorker(async ({ api, sendRaw, send }) => {
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:update'))).success, true);
    const captured = ruleConflictSnapshot(api, 'rules:toggle');
    const added = await send({ type: 'rules:add', payload: { blockURL: 'other-form.example', redirectURL: '', category: 'news' } });
    assert.equal(added.success, true);
    assert.equal((await send({ type: 'rules:update', payload: { ruleId: added.rule.id, blockURL: 'other-updated.example' } })).success, true);
    assert.equal((await send({ type: 'rules:createList', payload: { name: 'Unrelated list' } })).success, true);
    assert.equal(api.storage.local.data.ruleRevisions[1], captured.payload.expectedRevision);
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict retains a captured form after a no-op save of the same rule', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'same-save.example' });
  await withWorker(async ({ api, sendRaw }) => {
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:update'))).success, true);
    const captured = ruleConflictSnapshot(api, 'rules:toggle');
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:update'))).success, true);
    assert.equal(api.storage.local.data.ruleRevisions[1], captured.payload.expectedRevision);
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict rejects an old form after settings change away and back', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'settings-aba.example' });
  await withWorker(async ({ api, sendRaw }) => {
    const captured = ruleConflictSnapshot(api, 'rules:delete');
    const change = ruleConflictSnapshot(api, 'rules:update');change.payload.blockURL = 'temporary-setting.example';
    assert.equal((await sendRaw(change)).success, true);
    const restore = ruleConflictSnapshot(api, 'rules:update');restore.payload.blockURL = old.blockURL;
    restore.payload.assignment = old.assignments[0];
    assert.equal((await sendRaw(restore)).success, true);
    assert.deepEqual(api.storage.local.data.rules, [old]);
    const before = ruleConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');
    assert.deepEqual(ruleConflictState(api), before);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict persists revisions through background restart after identical delete/add', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'restarted-lifetime.example' });
  let captured, persisted;
  await withWorker(async ({ api, sendRaw, send }) => {
    captured = ruleConflictSnapshot(api, 'rules:delete');
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:delete'))).success, true);
    assert.equal((await send({ type: 'rules:add', payload: { blockURL: old.blockURL, redirectURL: '', category: old.category, assignment: old.assignments[0] } })).success, true);
    persisted = structuredClone(api.storage.local.data);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
  await withWorker(async ({ api, sendRaw }) => {
    const before = ruleConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');
    assert.deepEqual(ruleConflictState(api), before);
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:toggle'))).success, true);
  }, { local: { ...persisted, lastCheck: Date.now() }, supportsWindows: false });
});

test('rule conflict failed rule write preserves the old revision and permits retry', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'failed-save.example' });
  await withWorker(async ({ api, sendRaw }) => {
    const captured = ruleConflictSnapshot(api, 'rules:update');
    const before = staleOptionsState(api);const set = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => { if (values.rules) throw new Error('rule commit unavailable'); return set(values, callback); };
    assert.equal((await sendRaw(captured)).success, false);
    assert.deepEqual(staleOptionsState(api), before);assert.equal(api.storage.local.data.ruleRevisions, undefined);
    api.storage.local.set = set;
    assert.equal((await sendRaw(captured)).success, true);
    assert.match(api.storage.local.data.ruleRevisions[1], /^[a-f0-9]{32}$/);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict snapshot read failure fails closed and does not stall later mutations', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'failed-snapshot.example' });
  await withWorker(async ({ api, sendRaw }) => {
    const captured = ruleConflictSnapshot(api, 'rules:update');const before = staleOptionsState(api);
    const get = api.storage.local.get.bind(api.storage.local);
    api.storage.local.get = (keys, callback) => {
      if (Array.isArray(keys) && keys.includes('ruleRevisions')) {
        api.runtime.lastError = { message: 'rule snapshot unavailable' };
        callback({});api.runtime.lastError = null;return Promise.resolve({});
      }
      return get(keys, callback);
    };
    assert.equal((await sendRaw(captured)).success, false);
    assert.deepEqual(staleOptionsState(api), before);
    api.storage.local.get = get;
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict local commit with pending DNR sync still invalidates the old form', async () => {
  const old = makeFocusRule(1, 'general', { blockURL: 'pending-browser.example' });
  await withWorker(async ({ api, sendRaw, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const captured = ruleConflictSnapshot(api, 'rules:delete');
    const update = api.declarativeNetRequest.updateDynamicRules.bind(api.declarativeNetRequest);
    api.declarativeNetRequest.updateDynamicRules = async () => { throw new Error('browser update unavailable'); };
    const edit = ruleConflictSnapshot(api, 'rules:update');edit.payload.blockURL = 'pending-updated.example';
    const response = await sendRaw(edit);
    assert.equal(response.success, true);assert.equal(response.syncPending, true);
    const before = ruleConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');
    assert.deepEqual(ruleConflictState(api), before);
    api.declarativeNetRequest.updateDynamicRules = update;
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:toggle'))).success, true);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict import DNR rollback restores per-rule revisions and an already captured form', async () => {
  const old = makeFocusRule(1, 'general', { blockURL: 'rollback-revision.example' });
  await withWorker(async ({ api, sendRaw, send }) => {
    const edit = ruleConflictSnapshot(api, 'rules:update');edit.payload.blockURL = 'rollback-updated.example';
    assert.equal((await sendRaw(edit)).success, true);
    const captured = ruleConflictSnapshot(api, 'rules:toggle');const before = ruleConflictState(api);
    const update = api.declarativeNetRequest.updateDynamicRules.bind(api.declarativeNetRequest);let failures = 1;
    api.declarativeNetRequest.updateDynamicRules = async options => { if (failures-- > 0) throw new Error('import browser failure'); return update(options); };
    const response = await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() });
    assert.equal(response.success, false);assert.equal(response.error.code, 'import_sync_failed');
    assert.deepEqual(api.storage.local.data.ruleRevisions, before.revisions);
    assert.deepEqual(api.storage.local.data.rules, before.rules);
    assert.equal(api.storage.local.data.rulesGeneration ?? null, before.generation);
    assert.deepEqual(api.dynamicRules, before.dnr);
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: { rules: [old], activeRuleListId: 'general' }, supportsWindows: false });
});

test('rule conflict rejects omitted malformed or wrong revisions without reporting tokens or mutation telemetry', async () => {
  const old = makeDailyLimitRule(1, 'general', { blockURL: 'private-conflict.example' });
  await withWorker(async ({ api, sendRaw }) => {
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:update'))).success, true);
    const before = ruleConflictState(api);
    for (const revision of [undefined, null, 42, {}, 'wrong-revision']) {
      const message = ruleConflictSnapshot(api, 'rules:delete');
      if (revision === undefined) delete message.payload.expectedRevision;else message.payload.expectedRevision = revision;
      const response = await sendRaw(message);
      assert.equal(response.success, false);assert.equal(response.error.code, 'rules_state_changed');
      assert.equal(JSON.stringify(response).includes(old.blockURL), false);
      assert.equal(JSON.stringify(response).includes(before.revisions[1]), false);
      assert.deepEqual(ruleConflictState(api), before);
    }
    const backup = createBackupDocument({ rules: api.storage.local.data.rules, ruleLists: api.storage.local.data.ruleLists, activeRuleListId: 'general' });
    assert.equal(Object.hasOwn(backup, 'ruleRevisions'), false);
    assert.equal(JSON.stringify(backup).includes(before.revisions[1]), false);
    const diagnostics = await sendRaw({ type: 'diagnostics:getReport' });
    assert.equal(diagnostics.success, true);
    assert.equal(JSON.stringify(diagnostics).includes(before.revisions[1]), false);
  }, { local: { rules: [old], activeRuleListId: 'general', ...createPendingTelemetry() }, supportsWindows: false });
});

for (const transition of ['move', 'split', 'merge']) {
  test(`rule conflict invalidates captured source or destination forms after an assignment ${transition}`, async () => {
    const source = makeDailyLimitRule(1, 'general', { blockURL: 'assignment-source.example' });
    if (transition === 'split') source.assignments.push({ ...source.assignments[0], listId: 'list-1' });
    const destination = makeDailyLimitRule(2, 'list-1', { blockURL: 'assignment-destination.example' });
    const rules = transition === 'merge' ? [source, destination] : [source];
    await withWorker(async ({ api, sendRaw }) => {
      const captured = ruleConflictSnapshot(api, 'rules:delete', transition === 'merge' ? 2 : 1);
      const edit = ruleConflictSnapshot(api, 'rules:update');
      edit.payload.assignment.dailyLimit.minutes = 10;
      if (transition === 'move') edit.payload.assignment.listId = 'list-1';
      else edit.payload.blockURL = transition === 'split' ? 'assignment-split.example' : destination.blockURL;
      assert.equal((await sendRaw(edit)).success, true);
      const before = ruleConflictState(api);
      assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');
      assert.deepEqual(ruleConflictState(api), before);
      assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:delete', captured.payload.ruleId))).success, true);
    }, { local: { rules, activeRuleListId: 'general' }, supportsWindows: false });
  });
}

test('rule conflict list deletion commits moved rule revisions with its Daily Limit journal', async () => {
  const old = makeDailyLimitRule(1, 'list-1', { blockURL: 'delete-list-form.example' });
  await withWorker(async ({ api, send, sendRaw, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const captured = ruleConflictSnapshot(api, 'rules:delete');
    const set = api.storage.local.set.bind(api.storage.local);const commits = [];
    api.storage.local.set = (values, callback) => { if (values.rules) commits.push(structuredClone(values));return set(values, callback); };
    assert.equal((await send({ type: 'rules:deleteList', payload: { listId: 'list-1' } })).success, true);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].rules[0].assignments[0].listId, 'general');
    assert.match(commits[0].ruleRevisions[1], /^[a-f0-9]{32}$/);
    assert.deepEqual(commits[0].pendingDailyUsageRemaps, [{ oldRuleId: 1, oldListId: 'list-1', newRuleId: 1, newListId: 'general' }]);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:general'], 600);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1]);
    const before = ruleConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');
    assert.deepEqual(ruleConflictState(api), before);
    assert.equal((await sendRaw(ruleConflictSnapshot(api, 'rules:toggle'))).success, true);
  }, { local: { rules: [old], dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:list-1': 600 }, lastSample: null } }, supportsWindows: false });
});

function listConflictIntent(api, type, listId = 'list-1') {
  return { type, payload: { listId, name: 'Name from old view',
    expectedGeneration: api.storage.local.data.rulesGeneration ?? null,
    expectedListRevision: api.storage.local.data.ruleListRevisions?.[listId] ?? null } };
}

function listConflictState(api) {
  return structuredClone({ ...ruleConflictState(api), listRevisions: api.storage.local.data.ruleListRevisions });
}

for (const type of ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList']) {
  test(`list conflict rejects a stale ${type} after an ordinary rename`, async () => {
    await withWorker(async ({ api, sendRaw }) => {
      const captured = listConflictIntent(api, type);
      const first = listConflictIntent(api, 'rules:renameList');first.payload.name = 'Renamed in second Options';
      assert.equal((await sendRaw(first)).success, true);
      const before = listConflictState(api);
      const response = await sendRaw(captured);
      assert.equal(response.success, false);assert.equal(response.error.code, 'rules_state_changed');
      assert.deepEqual(listConflictState(api), before);
      assert.equal((await sendRaw(listConflictIntent(api, type))).success, true);
    }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
  });

  for (const identical of [false, true]) {
    test(`list conflict rejects ${type} after delete/create reuses an ID with ${identical ? 'identical' : 'different'} settings`, async () => {
      await withWorker(async ({ api, sendRaw, send }) => {
        const captured = listConflictIntent(api, type);
        assert.equal((await sendRaw(listConflictIntent(api, 'rules:deleteList'))).success, true);
        const added = await send({ type: 'rules:createList', payload: { name: identical ? 'Original' : 'Replacement' } });
        assert.equal(added.success, true);assert.equal(added.list.id, 'list-1');
        assert.equal(api.storage.local.data.rulesGeneration ?? null, captured.payload.expectedGeneration);
        const before = listConflictState(api);
        const response = await sendRaw(captured);
        assert.equal(response.success, false);assert.equal(response.error.code, 'rules_state_changed');
        assert.deepEqual(listConflictState(api), before);
        assert.equal((await sendRaw(listConflictIntent(api, type))).success, true);
      }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
    });
  }
}

for (const type of ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList']) {
  test(`list conflict checks queued ${type} after the first rename commit`, async () => {
    await withWorker(async ({ api, sendRaw }) => {
      const captured = listConflictIntent(api, type);
      const first = listConflictIntent(api, 'rules:renameList');first.payload.name = 'First queued rename';
      const entered = createDeferred();const release = createDeferred();
      const set = api.storage.local.set.bind(api.storage.local);let paused = false;
      api.storage.local.set = async (values, callback) => {
        if (!paused && values.ruleLists) { paused = true;entered.resolve(structuredClone(values));await release.promise; }
        return set(values, callback);
      };
      const committing = sendRaw(first);const values = await entered.promise;
      assert.match(values.ruleListRevisions['list-1'], /^[a-f0-9]{32}$/);
      assert.equal(values.ruleLists[1].name, 'First queued rename');
      const queued = sendRaw(captured);release.resolve();
      assert.equal((await committing).success, true);
      const before = listConflictState(api);const response = await queued;
      assert.equal(response.success, false);assert.equal(response.error.code, 'rules_state_changed');
      assert.deepEqual(listConflictState(api), before);
    }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
  });
}

test('list conflict retains captured actions after other list edits creation and active-only changes', async () => {
  await withWorker(async ({ api, sendRaw, send }) => {
    const seed = listConflictIntent(api, 'rules:renameList');seed.payload.name = 'Current name';
    assert.equal((await sendRaw(seed)).success, true);
    const captured = listConflictIntent(api, 'rules:renameList');
    const other = await send({ type: 'rules:createList', payload: { name: 'Another list' } });assert.equal(other.success, true);
    const editOther = listConflictIntent(api, 'rules:renameList', other.list.id);editOther.payload.name = 'Another renamed';
    assert.equal((await sendRaw(editOther)).success, true);
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:activateList', 'general'))).success, true);
    assert.equal(api.storage.local.data.ruleListRevisions['list-1'], captured.payload.expectedListRevision);
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
});

test('list conflict no-op rename keeps a revision and does not require refreshing another action', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const first = listConflictIntent(api, 'rules:renameList');first.payload.name = 'Same name';
    assert.equal((await sendRaw(first)).success, true);
    const captured = listConflictIntent(api, 'rules:deleteList');
    const identical = listConflictIntent(api, 'rules:renameList');identical.payload.name = '  Same   name  ';
    assert.equal((await sendRaw(identical)).success, true);
    assert.equal(api.storage.local.data.ruleListRevisions['list-1'], captured.payload.expectedListRevision);
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
});

test('list conflict rejects a captured form after rename away and back to identical settings', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const captured = listConflictIntent(api, 'rules:deleteList');const original = structuredClone(api.storage.local.data.ruleLists);
    const away = listConflictIntent(api, 'rules:renameList');away.payload.name = 'Temporary';
    assert.equal((await sendRaw(away)).success, true);
    const back = listConflictIntent(api, 'rules:renameList');back.payload.name = 'Original';
    assert.equal((await sendRaw(back)).success, true);
    assert.deepEqual(api.storage.local.data.ruleLists, original);
    const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
  }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
});

test('list conflict keeps lifetime revisions after a background restart and identical recreation', async () => {
  let captured,persisted;
  await withWorker(async ({ api, sendRaw, send }) => {
    captured = listConflictIntent(api, 'rules:deleteList');
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:deleteList'))).success, true);
    assert.equal((await send({ type: 'rules:createList', payload: { name: 'Original' } })).success, true);
    persisted = structuredClone(api.storage.local.data);
  }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
  await withWorker(async ({ api, sendRaw }) => {
    const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:renameList'))).success, true);
  }, { local: { ...persisted, lastCheck: Date.now() }, supportsWindows: false });
});

test('list conflict failed list write preserves the old snapshot and permits a retry', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const seed = listConflictIntent(api, 'rules:renameList');seed.payload.name = 'Seed name';assert.equal((await sendRaw(seed)).success, true);
    const captured = listConflictIntent(api, 'rules:renameList');const before = listConflictState(api);
    const set = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => { if (values.ruleLists) return Promise.reject(new Error('list write unavailable'));return set(values, callback); };
    assert.equal((await sendRaw(captured)).success, false);
    assert.deepEqual(api.storage.local.data.ruleLists, before.lists);
    assert.deepEqual(api.storage.local.data.ruleListRevisions, before.listRevisions);
    assert.deepEqual(api.dynamicRules, before.dnr);
    api.storage.local.set = set;assert.equal((await sendRaw(captured)).success, true);
  }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
});

test('list conflict snapshot read failure fails closed and releases the mutation queue', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const captured = listConflictIntent(api, 'rules:renameList');const before = listConflictState(api);
    const get = api.storage.local.get.bind(api.storage.local);
    api.storage.local.get = (keys, callback) => {
      if (Array.isArray(keys) && keys.includes('ruleListRevisions')) return Promise.reject(new Error('list snapshot unavailable'));
      return get(keys, callback);
    };
    assert.equal((await sendRaw(captured)).success, false);
    assert.deepEqual(api.storage.local.data.ruleLists, before.lists);assert.deepEqual(api.dynamicRules, before.dnr);
    assert.deepEqual(api.storage.local.data.ruleListRevisions, before.listRevisions);
    api.storage.local.get = get;assert.equal((await sendRaw(captured)).success, true);
  }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
});

test('list conflict failed import DNR restores captured list and rule revisions together', async () => {
  const original = { ...staleListInitial(), activeRuleListId: 'list-1', ruleRevisions: { 1: 'a'.repeat(32) }, rulesGeneration: 'before-import',
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:list-1': 600 }, lastSample: null } };
  await withWorker(async ({ api, sendRaw, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:renameList'))).success, true);
    const captured = listConflictIntent(api, 'rules:deleteList');const before = listConflictState(api);
    const update = api.declarativeNetRequest.updateDynamicRules.bind(api.declarativeNetRequest);let failed = false;
    api.declarativeNetRequest.updateDynamicRules = async values => { if (!failed) { failed = true;throw new Error('import DNR unavailable'); }return update(values); };
    const response = await send({ type: 'rules:replaceAll', payload: { rules: [makeFocusRule(1, 'general', { blockURL: 'replacement-list.example' })] } });
    assert.equal(response.success, false);assert.equal(response.error.code, 'import_sync_failed');
    assert.deepEqual(api.storage.local.data.ruleLists, before.lists);assert.deepEqual(api.storage.local.data.rules, before.rules);
    assert.deepEqual(api.storage.local.data.ruleRevisions, before.revisions);assert.deepEqual(api.storage.local.data.ruleListRevisions, before.listRevisions);
    assert.equal(api.storage.local.data.rulesGeneration, before.generation);assert.deepEqual(api.dynamicRules, before.dnr);
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: original, supportsWindows: false });
});

test('list conflict rejects missing malformed or incorrect markers without private values or telemetry', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:renameList'))).success, true);
    const before = listConflictState(api);
    for (const type of ['rules:renameList', 'rules:activateList', 'rules:toggleList', 'rules:deleteList']) {
      for (const revision of [undefined, null, 42, {}, 'incorrect-marker']) {
        const message = listConflictIntent(api, type);
        if (revision === undefined) delete message.payload.expectedListRevision;else message.payload.expectedListRevision = revision;
        const response = await sendRaw(message);
        assert.equal(response.success, false);assert.equal(response.error.code, 'rules_state_changed');
        assert.equal(JSON.stringify(response).includes(before.listRevisions['list-1']), false);
        assert.equal(JSON.stringify(response).includes('Name from old view'), false);
        assert.deepEqual(listConflictState(api), before);
      }
    }
    const backup = createBackupDocument({ rules: api.storage.local.data.rules, ruleLists: api.storage.local.data.ruleLists, activeRuleListId: api.storage.local.data.activeRuleListId });
    assert.equal(Object.hasOwn(backup, 'ruleListRevisions'), false);assert.equal(JSON.stringify(backup).includes(before.listRevisions['list-1']), false);
    const diagnostics = await sendRaw({ type: 'diagnostics:getReport' });assert.equal(diagnostics.success, true);
    assert.equal(JSON.stringify(diagnostics).includes(before.listRevisions['list-1']), false);
  }, { local: { ...staleListInitial(), ...createPendingTelemetry() }, supportsWindows: false });
});

test('list conflict category changes invalidate old list commands while preserving daily usage', async () => {
  await withWorker(async ({ api, sendRaw, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const captured = listConflictIntent(api, 'rules:deleteList');
    assert.equal((await send({ type: 'rules:toggleCategory', payload: { category: 'social' } })).success, true);
    const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:list-1'], 600);
    assert.deepEqual(api.dynamicRules, []);
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:deleteList'))).success, true);
  }, { local: { ...staleListInitial(), activeRuleListId: 'list-1', dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:list-1': 600 }, lastSample: null } }, supportsWindows: false });
});

test('list conflict deletion commits revisions with rules and journal and prunes deleted metadata', async () => {
  await withWorker(async ({ api, sendRaw, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const seed = listConflictIntent(api, 'rules:renameList');seed.payload.name = 'Original';
    assert.equal((await sendRaw(seed)).success, true);
    const captured = listConflictIntent(api, 'rules:deleteList');
    const set = api.storage.local.set.bind(api.storage.local);const commits = [];
    api.storage.local.set = (values, callback) => { if (values.rules) commits.push(structuredClone(values));return set(values, callback); };
    assert.equal((await sendRaw(captured)).success, true);
    assert.equal(commits.length, 1);
    assert.deepEqual(commits[0].pendingDailyUsageRemaps, [{ oldRuleId: 1, oldListId: 'list-1', newRuleId: 1, newListId: 'general' }]);
    assert.equal(commits[0].rules[0].assignments[0].listId, 'general');
    assert.match(commits[0].ruleRevisions[1], /^[a-f0-9]{32}$/);
    assert.equal(Object.hasOwn(commits[0].ruleListRevisions, 'list-1'), false);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:general'], 600);
    const recreated = await send({ type: 'rules:createList', payload: { name: 'Original' } });assert.equal(recreated.success, true);
    assert.equal(recreated.list.id, 'list-1');
    const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:deleteList'))).success, true);
  }, { local: { ...staleListInitial(), activeRuleListId: 'list-1', dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:list-1': 600 }, lastSample: null } }, supportsWindows: false });
});

test('list conflict import ignores externally supplied revision metadata and keeps it outside backup', async () => {
  await withWorker(async ({ api, sendRaw, send }) => {
    const originalMarker = 'a'.repeat(32);
    api.storage.local.data.ruleListRevisions = { 'list-1': originalMarker };
    const replacement = staleListReplacement();
    replacement.ruleListRevisions = { 'list-1': originalMarker };
    const result = await send({ type: 'rules:replaceAll', payload: replacement });assert.equal(result.success, true);
    const revision = api.storage.local.data.ruleListRevisions['list-1'];assert.match(revision, /^[a-f0-9]{32}$/);assert.notEqual(revision, originalMarker);
    const backup = createBackupDocument({ rules: api.storage.local.data.rules, ruleLists: api.storage.local.data.ruleLists, activeRuleListId: api.storage.local.data.activeRuleListId });
    assert.equal(Object.hasOwn(backup, 'ruleListRevisions'), false);assert.equal(JSON.stringify(backup).includes(revision), false);
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:activateList'))).success, true);
  }, { local: { ...staleListInitial(), rules: [] }, supportsWindows: false });
});

function assignmentContextIntent(api, type, listId = 'list-2') {
  const rule = api.storage.local.data.rules[0];
  return { type, payload: {
    blockURL: type === 'rules:update' ? rule.blockURL : 'new-context.example', redirectURL: '', category: 'social',
    assignment: { listId, blockingMode: 'daily_limit', schedule: null, dailyLimit: { minutes: 10 } },
    ...(type === 'rules:update' ? { ruleId: rule.id, assignmentListId: 'list-1', expectedRevision: api.storage.local.data.ruleRevisions?.[rule.id] ?? null } : {}),
    ...(type === 'rules:addMany' ? { packId: 'shopping', entryIds: ['amazon'], listId } : {}),
    expectedGeneration: api.storage.local.data.rulesGeneration ?? null,
    expectedListRevisions: structuredClone(api.storage.local.data.ruleListRevisions || {})
  } };
}

const assignmentContextInitial = () => ({
  ...staleListInitial(),
  ruleLists: [
    { id: 'general', name: 'General', disabledCategories: [] },
    { id: 'list-1', name: 'Source', disabledCategories: [] },
    { id: 'list-2', name: 'Destination', disabledCategories: [] }
  ], activeRuleListId: 'list-1'
});

for (const type of ['rules:add', 'rules:addMany', 'rules:update']) {
  for (const change of ['rename', 'identical ID reuse', 'bulk replacement']) {
    test(`assignment context rejects ${type} after destination ${change}`, async () => {
      await withWorker(async ({ api, sendRaw, send }) => {
        const captured = assignmentContextIntent(api, type);
        if (change === 'rename') {
          const rename = listConflictIntent(api, 'rules:renameList', 'list-2');rename.payload.name = 'Changed destination';
          assert.equal((await sendRaw(rename)).success, true);
        } else if (change === 'identical ID reuse') {
          assert.equal((await sendRaw(listConflictIntent(api, 'rules:deleteList', 'list-2'))).success, true);
          const created = await send({ type: 'rules:createList', payload: { name: 'Destination' } });
          assert.equal(created.success, true);assert.equal(created.list.id, 'list-2');
        } else {
          const replacement = createBackupDocument({ rules: api.storage.local.data.rules,
            ruleLists: api.storage.local.data.ruleLists, activeRuleListId: api.storage.local.data.activeRuleListId });
          assert.equal((await send({ type: 'rules:replaceAll', payload: replacement })).success, true);
        }
        const before = listConflictState(api);
        const response = await sendRaw(captured);
        assert.equal(response.success, false);
        assert.equal(response.error.code, 'rules_state_changed');
        assert.deepEqual(listConflictState(api), before);
        assert.equal((await sendRaw(assignmentContextIntent(api, type))).success, true);
      }, { local: assignmentContextInitial(), supportsWindows: false });
    });
  }
}

for (const type of ['rules:add', 'rules:addMany', 'rules:update']) {
  test(`assignment context checks queued ${type} after a real destination write`, async () => {
    await withWorker(async ({ api, sendRaw }) => {
      const captured = assignmentContextIntent(api, type);
      const rename = listConflictIntent(api, 'rules:renameList', 'list-2');rename.payload.name = 'Queued destination';
      const entered = createDeferred();const release = createDeferred();
      const set = api.storage.local.set.bind(api.storage.local);let paused = false;
      api.storage.local.set = async (values, callback) => {
        if (!paused && values.ruleLists) { paused = true;entered.resolve();await release.promise; }
        return set(values, callback);
      };
      const committing = sendRaw(rename);await entered.promise;
      const queued = sendRaw(captured);release.resolve();assert.equal((await committing).success, true);
      const before = listConflictState(api);
      assert.equal((await queued).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
      assert.equal((await sendRaw(assignmentContextIntent(api, type))).success, true);
    }, { local: assignmentContextInitial(), supportsWindows: false });
  });

  test(`assignment context preserves ${type} after unrelated list edits and active selection changes`, async () => {
    await withWorker(async ({ api, sendRaw, send }) => {
      const captured = assignmentContextIntent(api, type);
      const created = await send({ type: 'rules:createList', payload: { name: 'Unrelated' } });assert.equal(created.success, true);
      const rename = listConflictIntent(api, 'rules:renameList', created.list.id);rename.payload.name = 'Different';
      assert.equal((await sendRaw(rename)).success, true);
      assert.equal((await sendRaw(listConflictIntent(api, 'rules:activateList', 'general'))).success, true);
      const response = await sendRaw(captured);assert.equal(response.success, true);
      assert.ok(response.rules.some(rule => rule.assignments.some(item => item.listId === 'list-2')));
    }, { local: assignmentContextInitial(), supportsWindows: false });
  });

  test(`assignment context rejects missing and malformed destination markers for ${type}`, async () => {
    await withWorker(async ({ api, sendRaw }) => {
      const rename = listConflictIntent(api, 'rules:renameList', 'list-2');rename.payload.name = 'Fresh marker';
      assert.equal((await sendRaw(rename)).success, true);const before = listConflictState(api);
      for (const marker of [undefined, {}, [], 'incorrect', { 'list-2': 'incorrect' }]) {
        const message = assignmentContextIntent(api, type);message.payload.expectedListRevisions = marker;
        const response = await sendRaw(message);assert.equal(response.error.code, 'rules_state_changed');
        assert.deepEqual(listConflictState(api), before);
        assert.equal(JSON.stringify(response).includes(api.storage.local.data.ruleListRevisions['list-2']), false);
      }
      assert.equal((await sendRaw(assignmentContextIntent(api, type))).success, true);
    }, { local: { ...assignmentContextInitial(), ...createPendingTelemetry() }, supportsWindows: false });
  });
}

test('assignment context rejects source-only metadata changes for an otherwise unchanged rule', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const captured = assignmentContextIntent(api, 'rules:update');
    const rename = listConflictIntent(api, 'rules:renameList', 'list-1');rename.payload.name = 'Changed source';
    assert.equal((await sendRaw(rename)).success, true);
    assert.equal(api.storage.local.data.ruleRevisions?.[1] ?? null, captured.payload.expectedRevision);
    const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
    assert.equal((await sendRaw(assignmentContextIntent(api, 'rules:update'))).success, true);
  }, { local: assignmentContextInitial(), supportsWindows: false });
});

test('assignment context reads fail closed and release the existing mutation queue', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const captured = assignmentContextIntent(api, 'rules:add');const before = listConflictState(api);
    const get = api.storage.local.get.bind(api.storage.local);let failed = false;
    api.storage.local.get = async (keys, callback) => {
      if (!failed && Array.isArray(keys) && keys.includes('ruleListRevisions')) { failed = true;throw new Error('storage unavailable'); }
      return get(keys, callback);
    };
    assert.equal((await sendRaw(captured)).success, false);assert.equal(failed, true);
    // Unexpected storage failures may record the existing coarse reliability error.
    const after = listConflictState(api);
    assert.deepEqual({ ...after, telemetry: before.telemetry }, before);
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: assignmentContextInitial(), supportsWindows: false });
});

test('assignment context keeps legacy null snapshots usable for Free General additions', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const message = assignmentContextIntent(api, 'rules:add', 'general');
    message.payload.assignment = { listId: 'general', blockingMode: 'always', schedule: null, dailyLimit: null };
    assert.equal((await sendRaw(message)).success, true);
  }, { local: assignmentContextInitial(), credentials: { isPro: false }, supportsWindows: false });
});

test('assignment context rejects stale moves without changing an exhausted budget then permits a fresh move', async () => {
  await withWorker(async ({ api, sendRaw, alarm }) => {
    await alarm('ruleScheduleCheck');const captured = assignmentContextIntent(api, 'rules:update');
    const rename = listConflictIntent(api, 'rules:renameList', 'list-2');rename.payload.name = 'New destination';
    assert.equal((await sendRaw(rename)).success, true);const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
    assert.equal((await sendRaw(assignmentContextIntent(api, 'rules:update'))).success, true);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:list-2'], 600);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['1:list-1'], undefined);
    assert.equal(api.storage.local.data.pendingDailyUsageRemaps?.length || 0, 0);
    assert.equal((await api.declarativeNetRequest.getDynamicRules()).length, 0);
    assert.equal((await sendRaw(listConflictIntent(api, 'rules:activateList', 'list-2'))).success, true);
    assert.equal((await api.declarativeNetRequest.getDynamicRules()).length, 1);
  }, { local: { ...assignmentContextInitial(), dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:list-1': 600 }, lastSample: null } }, supportsWindows: false });
});

test('assignment context validates every destination of a full-assignment update', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const captured = assignmentContextIntent(api, 'rules:update');delete captured.payload.assignmentListId;
    captured.payload.assignments = [structuredClone(api.storage.local.data.rules[0].assignments[0]), captured.payload.assignment];
    const rename = listConflictIntent(api, 'rules:renameList', 'list-2');rename.payload.name = 'Changed second target';
    assert.equal((await sendRaw(rename)).success, true);const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
    captured.payload.expectedListRevisions = api.storage.local.data.ruleListRevisions;
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: assignmentContextInitial(), supportsWindows: false });
});


test('assignment context checks removed sources of full-assignment updates', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const captured = assignmentContextIntent(api, 'rules:update');delete captured.payload.assignmentListId;
    captured.payload.assignments = [captured.payload.assignment];
    const rename = listConflictIntent(api, 'rules:renameList', 'list-1');rename.payload.name = 'Removed source changed';
    assert.equal((await sendRaw(rename)).success, true);const before = listConflictState(api);
    assert.equal((await sendRaw(captured)).error.code, 'rules_state_changed');assert.deepEqual(listConflictState(api), before);
    captured.payload.expectedListRevisions = api.storage.local.data.ruleListRevisions;
    assert.equal((await sendRaw(captured)).success, true);
  }, { local: assignmentContextInitial(), supportsWindows: false });
});


test('suspended Pro keeps its key and restores access from a later verified payment without changing stored rules', async () => {
  const general=makeFocusRule(801,'general',{blockURL:'general-recovery.example'});
  const study=makeFocusRule(802,'list-1',{blockURL:'study-recovery.example'});
  const daily=makeDailyLimitRule(803,'list-1',{blockURL:'daily-recovery.example'});
  const whitelist=makeFocusRule(804,'general',{blockURL:'allowed-recovery.example',isWhitelist:true});
  const scheduled=makeFocusRule(805,'list-1',{blockURL:'schedule-recovery.example'});
  scheduled.assignments[0].blockingMode='schedule';
  scheduled.assignments[0].schedule={periods:[{days:[0,1,2,3,4,5,6],startTime:'23:59',endTime:'00:01'}]};
  await withWorker(async ({api,send}) => {
    const rulesBefore=structuredClone(api.storage.local.data.rules);
    const listsBefore=structuredClone(api.storage.local.data.ruleLists);
    let requests=0;
    api.setFetchHandler(async (_url,options) => {
      requests++;
      assert.equal(JSON.parse(options.body).key,'BD-OLD-KEY');
      return {ok:true,status:200,json:async()=>({isPro:requests>1,expiryDate:'2027-01-01'})};
    });
    const suspended=await send({type:'force_sync'});
    assert.equal(suspended.isPro,false);
    assert.equal(api.storage.sync.data.credentials.licenseKey,'BD-OLD-KEY');
    assert.equal(api.storage.sync.data.credentials.expiryDate,null);
    assert.equal(api.storage.local.data.activeRuleListId,'general');
    assert.deepEqual(api.storage.local.data.rules,rulesBefore);
    assert.deepEqual(api.storage.local.data.ruleLists,listsBefore);
    assert.deepEqual(api.dynamicRules.map(rule=>rule.id),[801]);
    const denied=await send({type:'rules:createList',payload:{name:'Unavailable while suspended'}});
    assert.equal(denied.success,false);
    assert.equal(denied.error.code,'pro_required');
    const recovered=await send({type:'force_sync'});
    assert.equal(recovered.isPro,true);
    assert.equal(requests,2);
    assert.equal(api.storage.sync.data.credentials.expiryDate,'2027-01-01');
    assert.equal(api.storage.local.data.activeRuleListId,'general');
    assert.deepEqual(api.storage.local.data.rules,rulesBefore);
    assert.deepEqual(api.storage.local.data.ruleLists,listsBefore);
    assert.equal(api.contextMenuPresent,true);
    const selected=await send({type:'rules:activateList',payload:{listId:'list-1'}});
    assert.equal(selected.success,true);
    assert.equal(api.dynamicRules.some(rule=>rule.id===802),true);
    assert.equal(api.dynamicRules.some(rule=>rule.id===803||rule.id===804),false);
  },{local:{rules:[general,study,daily,whitelist,scheduled]},supportsWindows:false});
});

test('daily maintenance rechecks a suspended key and restores Pro after payment', async () => {
  await withWorker(async ({api,send,alarm}) => {
    let paid=false;
    let requests=0;
    api.setFetchHandler(async () => {requests++;return {ok:true,status:200,json:async()=>({isPro:paid})};});
    await send({type:'force_sync'});
    assert.equal(api.storage.sync.data.credentials.isPro,false);
    paid=true;
    await alarm({name:'check_pro_expiry'});
    assert.equal(requests,2);
    assert.equal(api.storage.sync.data.credentials.isPro,true);
    assert.equal(api.storage.sync.data.credentials.licenseKey,'BD-OLD-KEY');
  },{supportsWindows:false});
});

test('logout after suspension clears the retained key and stops automatic recovery', async () => {
  await withWorker(async ({api,send}) => {
    api.setFetchHandler(async()=>({ok:true,status:200,json:async()=>({isPro:false})}));
    await send({type:'force_sync'});
    assert.equal(api.storage.sync.data.credentials.licenseKey,'BD-OLD-KEY');
    assert.equal((await send({type:'logout_pro'})).success,true);
    api.setFetchHandler(async()=>assert.fail('logged-out keys must never be rechecked'));
    assert.equal((await send({type:'force_sync'})).reason,'no_key');
    assert.equal(api.storage.sync.data.credentials.isPro,false);
    assert.equal(api.storage.sync.data.credentials.licenseKey,null);
  },{supportsWindows:false});
});

test('an explicit invalid-key response clears a suspended key', async () => {
  await withWorker(async ({api,send}) => {
    api.setFetchHandler(async()=>({ok:true,status:200,json:async()=>({isPro:false,licenseValid:false})}));
    const response=await send({type:'force_sync'});
    assert.equal(response.isPro,false);
    assert.equal(api.storage.sync.data.credentials.licenseKey,null);
    api.setFetchHandler(async()=>assert.fail('invalid keys must never be rechecked'));
    assert.equal((await send({type:'force_sync'})).reason,'no_key');
  },{credentials:{isPro:false},supportsWindows:false});
});

test('temporary errors while suspended keep access off and retain the recovery key', async () => {
  await withWorker(async ({api,send}) => {
    api.setFetchHandler(async()=>({ok:true,status:200,json:async()=>({isPro:false})}));
    await send({type:'force_sync'});
    api.setFetchHandler(async()=>({ok:false,status:503,json:async()=>({error:'unavailable'})}));
    const response=await withMutedErrors(()=>send({type:'force_sync'}));
    assert.equal(response.reason,'temporary_failure');
    assert.equal(api.storage.sync.data.credentials.isPro,false);
    assert.equal(api.storage.sync.data.credentials.licenseKey,'BD-OLD-KEY');
  },{supportsWindows:false});
});

test('a delayed recovery response cannot undo logout of a suspended key', async () => {
  await withWorker(async ({api,send}) => {
    const started=createDeferred();const reply=createDeferred();
    api.setFetchHandler(async()=>{started.resolve();return reply.promise;});
    const recovery=send({type:'force_sync'});
    await started.promise;
    await send({type:'logout_pro'});
    reply.resolve({ok:true,status:200,json:async()=>({isPro:true})});
    const response=await recovery;
    assert.equal(response.reason,'superseded');
    assert.equal(api.storage.sync.data.credentials.isPro,false);
    assert.equal(api.storage.sync.data.credentials.licenseKey,null);
  },{credentials:{isPro:false},local:{activeRuleListId:'general'},supportsWindows:false});
});

function recoveryFocusState() {
  return {
    activeRuleListId: 'list-1',
    rules: [makeFocusRule(901, 'general'), makeFocusRule(902, 'list-1'), makeDailyLimitRule(903, 'general')],
    focusSession: { focusActive: true, focusEndTime: Date.now() + 3_600_000, isHardcore: false, focusMode: 'blacklist' },
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '903:general': 600 }, lastSample: null }
  };
}

for (const recovery of ['force_sync', 'alarm']) {
  test(`Pro recovery ${recovery} synchronizes active cross-list Focus before replying without a profile switch`, async () => {
    await withWorker(async ({ api, send, alarm }) => {
      const rules = structuredClone(api.storage.local.data.rules);
      const lists = structuredClone(api.storage.local.data.ruleLists);
      const settings = structuredClone(api.storage.sync.data.settings);
      let paid = false;
      api.setFetchHandler(async () => ({ ok: true, status: 200, json: async () => ({ isPro: paid, licenseValid: true }) }));
      await send({ type: 'force_sync' });
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
      assert.equal(api.storage.local.data.activeRuleListId, 'general');
      assert.equal(api.dynamicRules.some(rule => rule.id === 902), false);
      paid = true;
      if (recovery === 'alarm') await alarm({ name: 'check_pro_expiry' });
      else assert.equal((await send({ type: 'force_sync' })).syncPending, undefined);
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
      assert.equal(api.storage.local.data.activeRuleListId, 'general');
      assert.equal(api.dynamicRules.some(rule => rule.id === 902), true);
      assert.deepEqual(api.storage.local.data.rules, rules);
      assert.deepEqual(api.storage.local.data.ruleLists, lists);
      assert.deepEqual(api.storage.sync.data.settings, settings);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['903:general'], 600);
    }, { local: recoveryFocusState(), settings: { enablePassword: true, passwordHash: 'keep-hash' }, supportsWindows: false });
  });
}

test('Pro recovery reports browser sync failure while retaining verified access and recovers on the next scheduled sync', async () => {
  await withWorker(async ({ api, send, alarm }) => {
    let paid = false;
    api.setFetchHandler(async () => ({ ok: true, status: 200, json: async () => ({ isPro: paid }) }));
    await send({ type: 'force_sync' }); paid = true;
    const update = api.declarativeNetRequest.updateDynamicRules;
    api.declarativeNetRequest.updateDynamicRules = async () => { throw new Error('injected DNR rejection'); };
    const result = await withMutedErrors(() => send({ type: 'force_sync' }));
    assert.equal(result.success, true); assert.equal(result.isPro, true); assert.equal(result.syncPending, true);
    assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
    assert.equal(api.dynamicRules.some(rule => rule.id === 902), false);
    api.declarativeNetRequest.updateDynamicRules = update;
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.dynamicRules.some(rule => rule.id === 902), true);
  }, { local: recoveryFocusState(), supportsWindows: false });
});

test('logout during a real recovery DNR await supersedes the recovery reply and leaves Free blocking installed', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    let paid = false;
    api.setFetchHandler(async () => ({ ok: true, status: 200, json: async () => ({ isPro: paid }) }));
    await send({ type: 'force_sync' }); paid = true;
    const entered = createDeferred(); const release = createDeferred();
    const update = api.declarativeNetRequest.updateDynamicRules; let gated = false;
    api.declarativeNetRequest.updateDynamicRules = async change => {
      if (!gated && change.addRules?.some(rule => rule.id === 902)) {
        gated = true; entered.resolve(); await release.promise;
      }
      return update(change);
    };
    const recovery = send({ type: 'force_sync' });
    try {
      await entered.promise;
      const logout = send({ type: 'logout_pro' });
      release.resolve();
      assert.equal((await recovery).reason, 'superseded');
      assert.equal((await logout).success, true);
      assert.equal(api.storage.sync.data.credentials.licenseKey, null);
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.dynamicRules.some(rule => rule.id === 902), false);
    } finally { release.resolve(); await recovery; }
  }, { local: recoveryFocusState(), supportsWindows: false });
});

function fullAssignmentIntent(api, assignments) {
  const message = assignmentContextIntent(api, 'rules:update');
  delete message.payload.assignmentListId; delete message.payload.assignment;
  message.payload.assignments = assignments;
  return message;
}
const fullBudgetAssignment = listId => ({ listId, blockingMode: 'daily_limit', schedule: null, dailyLimit: { minutes: 10 } });
const fullBudgetState = () => ({ ...assignmentContextInitial(), rules: [makeDailyLimitRule(1, 'list-1')],
  activeRuleListId: 'list-2',
  dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:list-1': 600 }, lastSample: null } });

test('full assignment one-for-one replacement preserves exhausted usage and the destination blocker', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const result = await sendRaw(fullAssignmentIntent(api, [fullBudgetAssignment('list-2')]));
    assert.equal(result.success, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '1:list-2': 600 });
    assert.deepEqual(api.storage.local.data.pendingDailyUsageRemaps || [], []);
    assert.equal(api.dynamicRules.some(rule => rule.id === 1), true);
  }, { local: fullBudgetState(), supportsWindows: false });
});

test('full assignment addition keeps existing spent time and gives the new list an independent budget', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const result = await sendRaw(fullAssignmentIntent(api, [fullBudgetAssignment('list-1'), fullBudgetAssignment('list-2')]));
    assert.equal(result.success, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '1:list-1': 600 });
    assert.equal(api.dynamicRules.some(rule => rule.id === 1), false);
  }, { local: fullBudgetState(), supportsWindows: false });
});

for (const direction of ['split', 'merge']) {
  test(`full assignment ambiguous Daily Limit ${direction} is rejected without changing usage or rules`, async () => {
    const local = fullBudgetState();
    if (direction === 'merge') {
      local.rules[0].assignments.push(fullBudgetAssignment('general'));
      local.dailyRuleUsage.usageSeconds['1:general'] = 300;
    }
    await withWorker(async ({ api, sendRaw }) => {
      const before = listConflictState(api);
      const next = direction === 'split' ? ['general', 'list-2'] : ['list-2'];
      const result = await sendRaw(fullAssignmentIntent(api, next.map(fullBudgetAssignment)));
      assert.equal(result.success, false); assert.equal(result.error.code, 'assignment_move_requires_source');
      assert.deepEqual(listConflictState(api), before);
    }, { local, supportsWindows: false });
  });
}

test('full assignment journal-stage failure leaves exhausted usage and persisted rules intact', async () => {
  await withWorker(async ({ api, sendRaw }) => {
    const before = listConflictState(api);
    const set = api.storage.local.set.bind(api.storage.local);
    api.storage.local.set = (values, callback) => values.rules && values.pendingDailyUsageRemaps
      ? Promise.reject(new Error('injected journal stage failure')) : set(values, callback);
    const result = await withMutedErrors(() => sendRaw(fullAssignmentIntent(api, [fullBudgetAssignment('list-2')])));
    assert.equal(result.success, false);
    const after = listConflictState(api);
    // I/O failure may produce consented error diagnostics; persisted blocking
    // state must remain untouched on both engines.
    delete after.telemetry; delete before.telemetry;
    assert.deepEqual(after, before);
  }, { local: fullBudgetState(), supportsWindows: false });
});

test('a newer license check supersedes recovery while the older browser update is awaited', { timeout: 5000 }, async () => {
  await withWorker(async ({ api, send }) => {
    let paid = false;
    api.setFetchHandler(async () => ({ ok: true, status: 200, json: async () => ({ isPro: paid }) }));
    await send({ type: 'force_sync' }); paid = true;
    const entered = createDeferred(); const release = createDeferred(); const nextRequest = createDeferred();
    const update = api.declarativeNetRequest.updateDynamicRules; let gated = false;
    api.declarativeNetRequest.updateDynamicRules = async change => {
      if (!gated && change.addRules?.some(rule => rule.id === 902)) {
        gated = true; entered.resolve(); await release.promise;
      }
      return update(change);
    };
    const older = send({ type: 'force_sync' });
    try {
      await entered.promise;
      api.setFetchHandler(async () => {
        nextRequest.resolve(); return { ok: true, status: 200, json: async () => ({ isPro: false, licenseValid: true }) };
      });
      const newer = send({ type: 'force_sync' }); await nextRequest.promise;
      release.resolve();
      assert.equal((await older).reason, 'superseded');
      assert.equal((await newer).isPro, false);
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-OLD-KEY');
      assert.equal(api.dynamicRules.some(rule => rule.id === 902), false);
    } finally { release.resolve(); await older; }
  }, { local: recoveryFocusState(), supportsWindows: false });
});

test('full assignment removal prunes only the removed budget and keeps the remaining independent assignment', async () => {
  const local = fullBudgetState();
  local.rules[0].assignments.push(fullBudgetAssignment('list-2'));
  local.dailyRuleUsage.usageSeconds['1:list-2'] = 240;
  await withWorker(async ({ api, sendRaw }) => {
    const result = await sendRaw(fullAssignmentIntent(api, [fullBudgetAssignment('list-2')]));
    assert.equal(result.success, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage.usageSeconds, { '1:list-2': 240 });
    assert.equal(api.dynamicRules.some(rule => rule.id === 1), false);
  }, { local, supportsWindows: false });
});


// WECG #1107: alarm delivery order is implementation-dependent after a long
// device pause. Exercise production listeners with a controlled Date/API model;
// this does not suspend an OS or prove native browser event delivery.
function alarmDeliveryPermutations(values) {
  return values.length === 0 ? [[]] : values.flatMap((value, index) =>
    alarmDeliveryPermutations(values.filter((_, other) => other !== index))
      .map(rest => [value, ...rest]));
}

function alarmDeliverySnapshot(api, writes) {
  return structuredClone({
    focus: api.storage.local.data.focusSession,
    usage: api.storage.local.data.dailyRuleUsage,
    schedule: api.storage.local.data.focusSchedule,
    dnr: api.dynamicRules.map(rule => ({ id: rule.id,
      reason: new URL(rule.action.redirect.url).searchParams.get('reason'),
      types: rule.condition.resourceTypes })).sort((a, b) => a.id - b.id),
    completed: api.storage.local.data.statistics?.successfulFocusSessions ?? 0,
    notifications: api.notificationsCreated.length,
    starts: writes.filter(value => value.focusActive).length,
    completions: writes.filter(value => !value.focusActive).length,
    completionAlarm: api.alarmValues.get('end_focus_session') ?? null,
    scheduleAlarm: api.alarmValues.get('start_scheduled_focus') ?? null,
    deadlineAlarm: api.alarmValues.get('daily_limit_deadline') ?? null
  });
}

const alarmDeliveryOrders = alarmDeliveryPermutations(['finish', 'schedule', 'minute', 'deadline']);
assert.equal(alarmDeliveryOrders.length, 24);
assert.equal(new Set(alarmDeliveryOrders.map(order => order.join(','))).size, 24);
for (const scenario of ['expired', 'current', 'manual']) {
  for (const delivery of ['sequential', 'held-read']) {
    for (const order of alarmDeliveryOrders) {
      test('alarm delivery ' + scenario + ' ' + delivery + ' ' + order.join('>'), { timeout: 3000 }, async () => {
        const beforeSleep = new Date(2026, 8, 28, 8, 55);
        const oldEnd = new Date(2026, 8, 28, 8, 59).getTime();
        const wake = new Date(2026, 8, 28, 9, scenario === 'current' ? 20 : 55);
        const scheduledEnd = new Date(2026, 8, 28, 9, 50).getTime();
        const manualEnd = new Date(2026, 8, 28, 10, 30).getTime();
        const initialFocus = { focusActive: scenario !== 'current',
          focusEndTime: scenario === 'current' ? 0 : scenario === 'manual' ? manualEnd : oldEnd,
          isHardcore: scenario === 'manual', focusMode: 'blacklist' };
        await withControlledClock(beforeSleep, async clock => {
          await withWorker(async ({ api, send, alarm }) => {
            api.tabs.values.push({ id: 71, windowId: 1, active: true,
              url: 'https://general-4.example/' });
            await alarm({ name: 'update_scheduled_rules' });
            await send({ type: 'focus_schedule_get' });
            assert.deepEqual(api.storage.local.data.focusSession, initialFocus,
              'setup has not completed or started Focus before the clock gap');
            assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, []);
            assert.equal(api.storage.local.data.statistics?.successfulFocusSessions ?? 0, 0);
            let expectedUsage = 120;
            if (scenario === 'current') {
              assert.deepEqual(api.storage.local.data.dailyRuleUsage.lastSample.assignmentKeys, ['4:general']);
              clock.set(new Date(beforeSleep.getTime() + 2000));
              await alarm({ name: 'daily_limit_deadline' });
              expectedUsage = 122;
              assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['4:general'], expectedUsage,
                'positive control: real production sampling charges a short visible interval');
            }
            const writes = [];
            const set = api.storage.local.set.bind(api.storage.local);
            api.storage.local.set = async (values, callback) => {
              const result = await set(values, callback);
              if (values.focusSession) writes.push(structuredClone(values.focusSession));
              return result;
            };
            const alarms = {
              finish: { name: 'end_focus_session', scheduledTime: oldEnd },
              schedule: { name: 'start_scheduled_focus', scheduledTime: new Date(2026, 8, 28, 9).getTime() },
              minute: { name: 'update_scheduled_rules', scheduledTime: new Date(2026, 8, 28, 9, 1).getTime(), periodInMinutes: 1 },
              deadline: { name: 'daily_limit_deadline', scheduledTime: new Date(2026, 8, 28, 9, 3).getTime() }
            };
            clock.set(wake);
            if (delivery === 'sequential') {
              for (const name of order) await alarm(alarms[name]);
            } else {
              // Read the real API-model snapshot first, then hold its Promise
              // completion. No invented return values or corrective intent.
              const get = api.storage.local.get.bind(api.storage.local);
              const entered = createDeferred(), release = createDeferred();
              let captured = false, firstFinished = false;
              const pending = [];
              api.storage.local.get = async (keys, callback) => {
                const result = await get(keys, callback);
                if (!captured && (keys === 'focusSession' ||
                    (Array.isArray(keys) && keys.length === 1 && keys[0] === 'focusSession'))) {
                  captured = true;
                  assert.equal(callback, undefined, 'production Focus read uses Promise delivery');
                  entered.resolve(structuredClone(result));
                  await release.promise;
                }
                return result;
              };
              try {
                pending.push(alarm(alarms[order[0]]).finally(() => { firstFinished = true; }));
                const snapshot = await Promise.race([entered.promise,
                  pending[0].then(() => { throw new Error('First alarm completed without the held Focus read'); })]);
                assert.deepEqual(snapshot.focusSession, initialFocus, 'first listener captured the pre-recovery session');
                assert.equal(firstFinished, false);
                for (const name of order.slice(1)) pending.push(alarm(alarms[name]));
                assert.equal(pending.length, 4, 'all listeners dispatched while the first read is pending');
              } finally {
                release.resolve();
                await Promise.allSettled(pending);
                api.storage.local.get = get;
              }
              await Promise.all(pending);
            }
            const focused = scenario !== 'expired';
            const expectedFocus = focused
              ? { focusActive: true, focusEndTime: scenario === 'current' ? scheduledEnd : manualEnd,
                isHardcore: scenario === 'manual', focusMode: 'blacklist' }
              : { focusActive: false, focusEndTime: 0, isHardcore: false, focusMode: 'blacklist' };
            const final = alarmDeliverySnapshot(api, writes);
            assert.deepEqual(final.focus, expectedFocus, 'current time and session decide Focus, not old alarm payload');
            assert.deepEqual(final.usage.usageSeconds, { '3:general': 720, '4:general': expectedUsage },
              'long clock gap adds no sleep usage and loses no durable budget');
            assert.equal(final.usage.date, getLocalDateKey(wake));
            assert.deepEqual(final.usage.lastSample?.assignmentKeys ?? [], focused ? [] : ['4:general']);
            const expectedIds = focused ? [1, 2, 3, 4, 5] : [1, 3];
            assert.deepEqual(final.dnr, expectedIds.map(id => ({ id,
              reason: focused ? 'focus' : id === 1 ? 'always' : 'daily_limit', types: ['main_frame'] })),
              'actual API-model DNR contains exactly the current blocking rules and reasons');
            assert.equal(final.completed, scenario === 'expired' ? 1 : 0);
            assert.equal(final.notifications, scenario === 'expired' ? 1 : 0);
            assert.equal(final.starts, scenario === 'current' ? 1 : 0);
            assert.equal(final.completions, scenario === 'expired' ? 1 : 0);
            assert.deepEqual(final.schedule.handledKeys, scenario === 'current' ? ['2026-09-28@09:00'] : []);
            assert.equal(final.schedule.revision, 1);
            assert.equal(final.schedule.enabled, true);
            assert.equal(final.scheduleAlarm.when, new Date(2026, 8, 29, 9).getTime());
            assert.equal(final.completionAlarm?.when ?? null, focused ? expectedFocus.focusEndTime : null);
            assert.equal(final.deadlineAlarm?.when ?? null, focused ? null : wake.getTime() + (600 - expectedUsage) * 1000);

            // Duplicate every already-delivered event in reverse order. Compare
            // all observed effects, including claims, writes and completion counts.
            for (const name of [...order].reverse()) await alarm(alarms[name]);
            assert.deepEqual(alarmDeliverySnapshot(api, writes), final,
              'repeat delivery is idempotent without a final repair/sync call');
            if (!focused) {
              clock.set(new Date(wake.getTime() + 2000));
              await alarm(alarms.deadline);
              assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['4:general'], expectedUsage + 2,
                'positive control: resumed foreground accounting charges only the new short segment');
            }
          }, { supportsWindows: true, visibleTabs: true, local: {
            activeRuleListId: 'general', focusSession: initialFocus,
            focusSchedule: scheduledFocusState(),
            rules: [makeFocusRule(1, 'general'),
              makeScheduledRule(2, 'general', { startTime: '09:00', endTime: '09:30' }),
              makeDailyLimitRule(3, 'general'), makeDailyLimitRule(4, 'general'),
              makeFocusRule(5, 'list-1')],
            dailyRuleUsage: { version: 2, date: getLocalDateKey(beforeSleep),
              usageSeconds: { '3:general': 720, '4:general': 120 }, lastSample: null }
          } });
        });
      });
    }
  }
}

test('bulk clear rejects the generation confirmed before another window imports and preserves the new rules', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    const confirmed = api.storage.local.data.rulesGeneration;
    assert.equal((await send({ type: 'rules:replaceAll', payload: staleOptionsReplacement() })).success, true);
    const current = staleOptionsState(api);
    assert.notEqual(current.generation, confirmed);
    const stale = await send({ type: 'rules:clear', payload: { expectedGeneration: confirmed } });
    assert.equal(stale.success, false); assert.equal(stale.error.code, 'rules_state_changed');
    assert.deepEqual(staleOptionsState(api), current);
    const fresh = await send({ type: 'rules:clear', payload: { expectedGeneration: current.generation } });
    assert.equal(fresh.success, true); assert.deepEqual(api.storage.local.data.rules, []);
    assert.notEqual(api.storage.local.data.rulesGeneration, current.generation);
  }, { local: { activeRuleListId: 'general' }, supportsWindows: false });
});


// Sound platform calls below are controlled API models; native playback is
// covered separately by browser scenario 68.
async function withSoundWorker(callback, { enabled = true, endTime = Date.now() - 1000, notificationsFail = false } = {}) {
  const { audioFixture } = await import('./helpers/soundFixture.js');
  const { playFocusChime } = await import('../utils/soundPlayer.js');
  const audio = audioFixture();
  const prior = globalThis.AudioContext; globalThis.AudioContext = audio.AudioContext;
  try {
    await withWorker(async context => {
      const { api } = context;
      let creates = 0, closes = 0;
      api.runtime.getContexts = async () => [];
      api.offscreen = { async createDocument() { creates++; }, async closeDocument() { closes++; } };
      api.runtime.sendMessage = async message => {
        if (message.target === 'sound-offscreen') return playFocusChime({ AudioContextCtor: audio.AudioContext });
        return { success: true };
      };
      if (notificationsFail) api.notifications.create = async () => { throw new Error('notification rejected'); };
      await callback({ ...context, audio, creates: () => creates, closes: () => closes });
    }, { settings: { focusSessionSound: enabled }, local: { activeRuleListId: 'general', focusSession: {
      focusActive: true, focusEndTime: endTime, isHardcore: false, focusMode: 'blacklist'
    } }, supportsWindows: false });
  } finally {
    if (prior === undefined) delete globalThis.AudioContext; else globalThis.AudioContext = prior;
  }
}
async function settleSound() { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); }

for (const enabled of [true, false]) test(`Focus sound ${enabled}: duplicate completion and minute alarms play at most once after durable recovery`, async () => {
  await withSoundWorker(async ({ api, alarm, audio, closes }) => {
    await alarm({ name: 'update_scheduled_rules' });
    await settleSound();
    await alarm({ name: 'update_scheduled_rules' });
    await settleSound();
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assert.equal(api.notificationsCreated.length, 1);
    assert.equal(audio.contexts.length, enabled ? 1 : 0);
    assert.ok(audio.contexts.every(context => context.closed === 1));
    const details = api.notificationsCreated[0].details;
    if (TEST_FIREFOX_ANDROID) assert.equal(Object.hasOwn(details, 'silent'), false);
    else { assert.equal(details.silent, true); assert.equal(closes(), enabled ? 1 : 0); }
  }, { enabled });
});

test('Focus sound: stale startup recovery retains visual notification without a late chime', async () => {
  await withSoundWorker(async ({ api, alarm, audio }) => {
    await alarm({ name: 'update_scheduled_rules' }); await settleSound();
    assert.equal(api.notificationsCreated.length, 1); assert.equal(audio.contexts.length, 0);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
  }, { endTime: Date.now() - 120_000 });
});

test('Focus sound: asynchronous notification rejection does not prevent playback or completion', async () => {
  await withSoundWorker(async ({ api, alarm, audio }) => {
    await withMutedErrors(async () => { await alarm({ name: 'update_scheduled_rules' }); await settleSound(); });
    assert.equal(audio.contexts.length, 1); assert.equal(audio.contexts[0].closed, 1);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
  }, { notificationsFail: true });
});

test('Focus sound: manual Stop stays silent and Options-only preview preserves the preference', async () => {
  await withSoundWorker(async ({ api, send, audio }) => {
    assert.equal((await send({ type: 'stop_focus_session' })).success, true); await settleSound();
    assert.equal(audio.contexts.length, 0);
    const listener = api.runtime.onMessage.listeners[0];
    for (const sender of [{}, { id: api.runtime.id, url: 'https://example.test/' }]) {
      let response; assert.equal(listener({ type: 'sound:preview' }, sender, r => { response = r; }), false);
      assert.equal(response.code, 'sound_preview_forbidden');
    }
    const response = await send({ type: 'sound:preview' }, { id: api.runtime.id, url: api.runtime.getURL('options/options.html') });
    assert.equal(response.success, true); assert.equal(audio.contexts.length, 1);
    assert.equal(api.storage.sync.data.settings.focusSessionSound, false);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
  }, { enabled: false, endTime: Date.now() + 120_000 });
});


test('runtime Undo restores the skipped native alarm once and rejects an old restore after reskip', async () => {
  await withControlledClock(new Date(2026,8,28,8), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      const initial = await send({ type: 'focus_schedule_get' });
      const saved = await send({ type: 'focus_schedule_save', config: {
        enabled: true, days: [1], startTime: '09:00', durationMinutes: 50
      }, revision: initial.revision });
      assert.equal(saved.success, true);
      const skipped = await send({ type: 'focus_schedule_skip', key: saved.next.key,
        revision: saved.revision, startTime: saved.next.startTime });
      assert.equal(skipped.success, true);
      assert.deepEqual(skipped.restorable, saved.next);
      const input = { type: 'focus_schedule_restore', key: skipped.restorable.key,
        revision: skipped.revision, startTime: skipped.restorable.startTime };
      const restored = await send(input);
      assert.equal(restored.success, true);
      assert.deepEqual(restored.next, saved.next);
      assert.deepEqual(api.storage.local.data.focusSchedule.skippedKeys, []);
      const reskipped = await send({ type: 'focus_schedule_skip', key: restored.next.key,
        revision: restored.revision, startTime: restored.next.startTime });
      const before = structuredClone(api.storage.local.data.focusSchedule);
      assert.deepEqual(await send(input), { success: false, code: 'schedule_changed' });
      assert.deepEqual(api.storage.local.data.focusSchedule, before);
      const fresh = await send({ type: 'focus_schedule_restore', key: reskipped.restorable.key,
        revision: reskipped.revision, startTime: reskipped.restorable.startTime });
      assert.equal(fresh.success, true);
      clock.set(new Date(2026,8,28,9,20));
      await alarm({ name: 'start_scheduled_focus' });
      const end = api.storage.local.data.focusSession.focusEndTime;
      assert.equal(end, saved.next.endTime);
      await alarm({ name: 'start_scheduled_focus' });
      assert.equal(api.storage.local.data.focusSession.focusEndTime, end);
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, [saved.next.key]);
    });
  });
});

// Fault the real worker's API dependencies; observe native-listener promises,
// durable retry snapshots and existing alarm deadlines, without global replays.
const settlePromiseBoundary = () => new Promise(resolve => setImmediate(resolve));
const workerBoundaryErrors = api => Object.values(api.storage.local.data.telemetryBuckets || {})
  .flatMap(bucket => bucket.errors || []).filter(error => error.code === 'async_handler_failed');

for (const failedName of ['check_pro_expiry', 'update_scheduled_rules']) {
  for (const stage of ['lookup', 'creation']) {
    for (const failure of ['sync', 'async']) {
      test(`promise boundary: ${failedName} ${stage} ${failure} failure is contained and the other alarm survives`, async () => {
        const refusal = new Error('private alarm refusal https://private.invalid/ secret@example.invalid');
        const rejected = Promise.reject(refusal);rejected.catch(() => {});
        let fail = true;
        await withMutedErrors(() => withWorker(async ({ api, startup }) => {
          await settlePromiseBoundary();
          const errors = workerBoundaryErrors(api);
          assert.equal(errors.length, 1);
          assert.equal(errors[0].operation, 'startup');
          assert.equal(errors[0].count, 1);
          assert.equal(JSON.stringify(errors).includes('private'), false);
          const other = failedName === 'check_pro_expiry' ? 'update_scheduled_rules' : 'check_pro_expiry';
          const retained = structuredClone(api.alarmValues.get(other));
          assert.ok(retained, 'independent alarm creation must complete after the other failure');
          assert.equal(api.alarmValues.has(failedName), false);
          fail = false;
          await startup();
          assert.equal(api.alarmValues.has(failedName), true, 'a later lifecycle pass can retry setup');
          assert.deepEqual(api.alarmValues.get(other), retained, 'the existing independent alarm is preserved');
        }, { local: createPendingTelemetry(), configureApi(api) {
          const method = stage === 'lookup' ? 'get' : 'create';
          const original = api.alarms[method].bind(api.alarms);
          api.alarms[method] = (name, ...args) => {
            if (fail && name === failedName) {
              if (failure === 'sync') throw refusal;
              return rejected;
            }
            return original(name, ...args);
          };
        } }));
      });
    }
  }
}

test('promise boundary: a Promise-only alarm lookup and overlapping startup share one setup', async () => {
  const gates = new Map(['check_pro_expiry','update_scheduled_rules'].map(name => [name, createDeferred()]));
  const lookups = [], creates = [];
  await withWorker(async ({ api, startup }) => {
    let first, second;
    try {
      first = startup();second = startup();
      await settlePromiseBoundary();
      assert.deepEqual(lookups.slice().sort(), [...gates.keys()].sort());
      assert.equal(api.runtime.onMessage.listeners.length, 1, 'setup never delays message listener registration');
    } finally {
      for (const gate of gates.values()) gate.resolve(undefined);
      await Promise.all([first, second].filter(Boolean));
      await settlePromiseBoundary();
    }
    assert.deepEqual(creates.slice().sort(), [...gates.keys()].sort());
    assert.equal(api.alarmValues.get('check_pro_expiry').periodInMinutes, 1440);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
  }, { configureApi(api) {
    const create = api.alarms.create.bind(api.alarms);
    api.alarms.get = name => { lookups.push(name);return gates.get(name)?.promise ?? Promise.resolve(); };
    api.alarms.create = (name, details) => { creates.push(name);return create(name, details); };
  } });
});

test('promise boundary: existing periodic alarms retain their exact deadlines on import and startup', async () => {
  const expected = [
    { name: 'check_pro_expiry', scheduledTime: Date.now() + 120000, periodInMinutes: 1440 },
    { name: 'update_scheduled_rules', scheduledTime: Date.now() + 30000, periodInMinutes: 1 }
  ];
  let periodicWrites = 0;
  await withWorker(async ({ api, startup }) => {
    await startup();
    assert.equal(periodicWrites, 0);
    for (const alarm of expected) assert.deepEqual(api.alarmValues.get(alarm.name), alarm);
  }, { configureApi(api) {
    for (const alarm of expected) api.alarmValues.set(alarm.name, structuredClone(alarm));
    const create = api.alarms.create.bind(api.alarms);
    api.alarms.create = (name, details) => {
      if (expected.some(alarm => alarm.name === name)) periodicWrites++;
      return create(name, details);
    };
  } });
});

test('promise boundary: callback-only alarm lookups still initialize both periodic alarms', async () => {
  await withWorker(async ({ api, startup }) => {
    await startup();
    assert.equal(api.alarmValues.get('check_pro_expiry').periodInMinutes, 1440);
    assert.equal(api.alarmValues.get('update_scheduled_rules').periodInMinutes, 1);
  }, { configureApi(api) {
    api.alarms.get = (name, callback) => { callback?.(api.alarmValues.get(name)); };
  } });
});

test('promise boundary: telemetry flush waits for asynchronous retry alarm creation', async () => {
  await withWorker(async ({ api, send }) => {
    const entered = createDeferred(), release = createDeferred();
    const create = api.alarms.create.bind(api.alarms);
    api.alarms.create = (name, details) => {
      if (name !== 'telemetry_retry') return create(name, details);
      entered.resolve();return release.promise.then(() => create(name, details));
    };
    api.setFetchHandler(async () => ({ ok: false, status: 503, json: async () => ({ ok: false }) }));
    let settled = false;
    const flush = send({ type: 'telemetry:flush', force: true }).then(value => { settled = true;return value; });
    try {
      await entered.promise;await settlePromiseBoundary();
      assert.equal(settled, false, 'completion must include retry alarm settlement');
    } finally { release.resolve();await flush; }
    assert.equal(api.alarmValues.has('telemetry_retry'), true);
    assert.equal(getTelemetryCounter(api, 'rule_created'), 1);
  }, { local: createPendingTelemetry() });
});

test('promise boundary: rejected retry creation preserves the original delivery snapshot for a later attempt', async () => {
  await withWorker(async ({ api, send }) => {
    const requests = [];
    const rejected = Promise.reject(new Error('retry creation unavailable'));rejected.catch(() => {});
    const create = api.alarms.create.bind(api.alarms);
    api.alarms.create = (name, details) => name === 'telemetry_retry' ? rejected : create(name, details);
    api.setFetchHandler(async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: false, status: 503, json: async () => ({ ok: false }) };
    });
    const result = await send({ type: 'telemetry:flush', force: true });
    await settlePromiseBoundary();
    assert.equal(result.result.success, false);
    assert.equal(getTelemetryCounter(api, 'rule_created'), 1);
    assert.equal(api.alarmValues.has('telemetry_retry'), false);
    api.alarms.create = create;
    api.setFetchHandler(async (_url, options) => {
      requests.push(JSON.parse(options.body));return { ok: true, status: 202, json: async () => ({ ok: true }) };
    });
    assert.equal((await send({ type: 'telemetry:flush', force: true })).result.success, true);
    assert.deepEqual(requests[1].batches, requests[0].batches, 'no batch regeneration or replay of user operations');
    assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
  }, { local: createPendingTelemetry() });
});

test('promise boundary: consent revocation cannot be followed by a late retry alarm resurrection', async () => {
  await withWorker(async ({ api, send }) => {
    const entered = createDeferred(), release = createDeferred();
    const create = api.alarms.create.bind(api.alarms);
    let requests = 0;
    api.alarms.create = (name, details) => {
      if (name !== 'telemetry_retry') return create(name, details);
      entered.resolve();return release.promise.then(() => create(name, details));
    };
    api.setFetchHandler(async () => { requests++;return { ok: false, status: 503, json: async () => ({ ok: false }) }; });
    const flush = send({ type: 'telemetry:flush', force: true });
    let revoke;
    try {
      await entered.promise;
      // Firefox's native permission is authoritative; model its actual revocation.
      api.permissions.getAll = async () => ({ data_collection: [] });
      revoke = send({ type: 'telemetry:setConsent', enabled: false });
      await settlePromiseBoundary();
    } finally { release.resolve();await Promise.all([flush, revoke].filter(Boolean));await settlePromiseBoundary(); }
    assert.equal(api.storage.local.data.telemetryConsent.enabled, false);
    assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
    assert.equal(api.alarmValues.has('telemetry_retry'), false);
    assert.equal(requests, 1);
  }, { local: createPendingTelemetry() });
});

test('promise boundary: a rejected retry alarm handler is classified and leaves Focus and budgets intact', async () => {
  await withMutedErrors(() => withWorker(async ({ api, alarm, send }) => {
    await settlePromiseBoundary();
    const focus = structuredClone(api.storage.local.data.focusSession);
    const usage = structuredClone(api.storage.local.data.dailyRuleUsage);
    const get = api.storage.local.get.bind(api.storage.local);
    let fail = true, requests = 0;
    api.setFetchHandler(async () => { requests++;return { ok: true, status: 202, json: async () => ({ ok: true }) }; });
    api.storage.local.get = (keys, ...args) => {
      if (fail && (Array.isArray(keys) ? keys : [keys]).includes('telemetryConsent')) {
        fail = false;return Promise.reject(new Error('consent storage unavailable'));
      }
      return get(keys, ...args);
    };
    try { await assert.doesNotReject(() => alarm({ name: 'telemetry_retry' })); }
    finally { api.storage.local.get = get; }
    assert.equal(fail, false);
    assert.equal(requests, 0, 'a failed event is not replayed');
    assert.deepEqual(api.storage.local.data.focusSession, focus);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
    assert.equal(workerBoundaryErrors(api).at(-1)?.operation, 'scheduled_alarm');
    assert.equal((await send({ type: 'focus_schedule_get' })).success, true);
  }, { local: createPendingTelemetry() }));
});

for (const [event, operation] of [['onAdded','permission_added'],['onRemoved','permission_removed']]) {
  test(`promise boundary: ${event} contains telemetry persistence failure without replacing actual host access`, async () => {
    await withMutedErrors(() => withWorker(async ({ api }) => {
      await settlePromiseBoundary();
      const get = api.storage.local.get.bind(api.storage.local);
      const previousErrors = workerBoundaryErrors(api).length;
      const recorded = [], originalError = console.error;
      console.error = (...args) => recorded.push(args);
      let fail = true;
      api.permissions.contains = async () => { throw new Error('host permission API unavailable'); };
      api.storage.local.get = (keys, ...args) => {
        if (fail && (Array.isArray(keys) ? keys : [keys]).includes('telemetryConsent')) {
          fail = false;return Promise.reject(new Error('consent storage temporarily unavailable'));
        }
        return get(keys, ...args);
      };
      try { await assert.doesNotReject(() => api.permissions[event].listeners[0]({ origins: ['*://*/*'] })); }
      finally { api.storage.local.get = get; console.error = originalError; }
      assert.equal(fail, false, 'the injected storage refusal must be exercised');
      const code = event === 'onAdded' ? 'check_failed' : 'host_access_missing';
      assert.equal(workerBoundaryErrors(api).length, previousErrors, 'reporting cannot become a generic worker failure');
      assert.equal(recorded.some(args => args.some(value => String(value).includes(`Permission check telemetry could not be persisted (${operation}/${code})`))), true);
      assert.equal(api.storage.local.data.diagnosticState.lastPermissionCheck.hostAccess, event === 'onAdded' ? null : false);
    }, { local: createPendingTelemetry() }));
  });
}


function rulePackFlowCounters(payload) {
  const result = {};
  for (const batch of payload.batches) {
    for (const [name, count] of Object.entries(batch.counters)) {
      if (name.startsWith('rule_pack_')) result[name] = (result[name] || 0) + count;
    }
  }
  return result;
}

function captureRulePackDelivery(api, status = 202) {
  const requests = [];
  api.setFetchHandler(async (url, options) => {
    assert.equal(url, 'https://blockdistraction.com/api/telemetry');
    assert.equal(options.method, 'POST');
    assert.notEqual(options.credentials, 'include');
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
    requests.push(JSON.parse(options.body));
    return { ok: status < 400, status, json: async () => ({ ok: status < 400 }) };
  });
  return requests;
}

test('Rule Pack telemetry flow: real UI and worker serialize imports and duplicate-only attempts without private rule data', async () => {
  await withWorker(async context => {
    const { api, send } = context;
    const requests = captureRulePackDelivery(api);
    await withRulePackTelemetryFlow(context, async flow => {
      await flow.open();
      await flow.add();
      const committed = structuredClone(api.storage.local.data.rules);
      assert.deepEqual(committed.map(rule => rule.blockURL).sort(), ['vimeo.com', 'youtube.com']);
      await flow.add();
      assert.deepEqual(api.storage.local.data.rules, committed);
      assert.equal((await send({ type: 'telemetry:flush', force: true })).result.success, true);
      assert.equal(requests.length, 1);
      const payload = requests[0];
      assert.deepEqual(Object.keys(payload).sort(), ['batches', 'context', 'schemaVersion', 'sentAt']);
      assert.equal(payload.schemaVersion, 3);
      assert.deepEqual(Object.keys(payload.context).sort(), [
        'access', 'browser', 'browserMajor', 'extensionVersion', 'installationAge', 'locale', 'os', 'platform'
      ]);
      assert.deepEqual(rulePackFlowCounters(payload), {
        rule_pack_dialog_opened: 1, rule_pack_attempt_video: 2, rule_pack_imported: 1,
        rule_pack_rules_added: 2, rule_pack_duplicates_skipped: 2, rule_pack_no_change: 1
      });
      for (const batch of payload.batches) {
        assert.deepEqual(Object.keys(batch).sort(), ['counters', 'date', 'deliveryId', 'errors']);
        assert.match(batch.deliveryId, /^[0-9a-f-]{36}$/i);
        assert.deepEqual(batch.errors, []);
      }
      for (const privateValue of ['youtube.com', 'vimeo.com', 'BD-PRIVATE-TELEMETRY-KEY', 'private-profile-name']) {
        assert.equal(JSON.stringify(payload).includes(privateValue), false);
      }
      assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
    });
  }, { credentials: { licenseKey: 'BD-PRIVATE-TELEMETRY-KEY' }, local: {
    activeRuleListId: 'general', telemetryConsent: { version: 1, enabled: true, decidedAt: 1 },
    ruleLists: [{ id: 'general', name: 'private-profile-name', disabledCategories: [] }]
  } });
});

test('Rule Pack telemetry flow: opt-out keeps working rules without recording or sending their counters', async () => {
  await withWorker(async context => {
    const { api, send } = context;
    const requests = captureRulePackDelivery(api);
    await withRulePackTelemetryFlow(context, async flow => {
      await flow.open();
      await flow.add();
      assert.equal(api.storage.local.data.rules.length, 2);
      assert.deepEqual(api.storage.local.data.telemetryBuckets || {}, {});
      const reply = await send({ type: 'telemetry:flush', force: true });
      assert.equal(reply.result.reason, 'disabled');
      assert.equal(requests.length, 0);
    });
  }, { local: {
    activeRuleListId: 'general', telemetryConsent: { version: 1, enabled: false, decidedAt: 1 }
  }, configureApi(api) { api.permissions.getAll = async () => ({ data_collection: [] }); } });
});

test('Rule Pack telemetry flow: an existing target assignment and a whitelist conflict retain distinct counts through HTTP', async () => {
  await withWorker(async context => {
    const { api, send } = context;
    const requests = captureRulePackDelivery(api);
    await withRulePackTelemetryFlow(context, async flow => {
      await flow.open();
      await flow.add();
      assert.equal(api.storage.local.data.rules.length, 2, 'no new target for an assignment or a whitelist conflict');
      assert.deepEqual(api.storage.local.data.rules.find(rule => rule.id === 21).assignments.map(a => a.listId).sort(),
        ['general', 'list-1']);
      assert.equal(api.storage.local.data.rules.find(rule => rule.id === 22).isWhitelist, true);
      assert.equal((await send({ type: 'telemetry:flush', force: true })).result.success, true);
      assert.equal(requests.length, 1);
      assert.deepEqual(rulePackFlowCounters(requests[0]), {
        rule_pack_dialog_opened: 1, rule_pack_attempt_video: 1, rule_pack_imported: 1,
        rule_pack_assignments_added: 1, rule_pack_conflicts: 1
      });
    });
  }, { local: {
    activeRuleListId: 'general', telemetryConsent: { version: 1, enabled: true, decidedAt: 1 }, rules: [
      { id: 21, blockURL: 'youtube.com', redirectURL: '', category: 'entertainment', isWhitelist: false,
        assignments: [{ listId: 'list-1', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] },
      { id: 22, blockURL: 'vimeo.com', redirectURL: '', category: 'entertainment', isWhitelist: true,
        assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] }
    ]
  } });
});

test('Rule Pack telemetry flow: failed delivery retries the same snapshot and revocation discards later UI counters', async () => {
  await withWorker(async context => {
    const { api, send } = context;
    const failed = captureRulePackDelivery(api, 503);
    await withRulePackTelemetryFlow(context, async flow => {
      await flow.open();
      await flow.add();
      const committed = structuredClone(api.storage.local.data.rules);
      assert.equal((await send({ type: 'telemetry:flush', force: true })).result.success, false);
      assert.equal(failed.length, 1);
      const recovered = captureRulePackDelivery(api);
      assert.equal((await send({ type: 'telemetry:flush', force: true })).result.success, true);
      assert.equal(recovered.length, 1);
      assert.deepEqual(recovered[0].batches, failed[0].batches, 'retry preserves deliveryId and counter values');
      assert.deepEqual(recovered[0].context, failed[0].context);
      assert.deepEqual(api.storage.local.data.rules, committed, 'delivery does not replay the mutation');
      api.permissions.getAll = async () => ({ data_collection: [] });
      assert.equal((await send({ type: 'telemetry:setConsent', enabled: false })).consent.enabled, false);
      flow.ui.close();
      await flow.open(['twitch']);
      await flow.add();
      assert.equal(api.storage.local.data.rules.length, 3);
      assert.deepEqual(api.storage.local.data.telemetryBuckets, {});
      assert.equal((await send({ type: 'telemetry:flush', force: true })).result.reason, 'disabled');
      assert.equal(recovered.length, 1);
    });
  }, { local: { activeRuleListId: 'general', telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } } });
});


test('URL safety: Whitelist Focus enforces web navigations containing browser-page names', async () => {
  await withWorker(async ({ api }) => {
    await new Promise(resolve => setImmediate(resolve));
    api.storage.local.data.focusSession = {
      focusActive: true, focusEndTime: Date.now() + 600000, isHardcore: false, focusMode: 'whitelist'
    };
    for (const [url, closed] of [
      ['https://unlisted.test/ordinary', true],
      ['https://unlisted.test/chrome-extension://open', true],
      ['https://unlisted.test/moz-extension://open', true],
      ['https://unlisted.test//newtab/page', true],
      ['https://newtab.unlisted.test/', true],
      ['https://allowed.test/ordinary', false],
      ['about:blank', false],
      [api.runtime.getURL('options/options.html'), false]
    ]) {
      api.removedTabs.length = 0;
      api.tabs.values = [
        { id: 1, windowId: 7, url },
        { id: 2, windowId: 7, url: 'https://allowed.test/' }
      ];
      await api.tabs.onUpdated.listeners[0](1, { url, status: 'complete' }, api.tabs.values[0]);
      assert.deepEqual(api.removedTabs, closed ? [1] : [], url);
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
    }
  }, { local: {
    activeRuleListId: 'general',
    rules: [makeFocusRule(71, 'general', { blockURL: 'allowed.test', isWhitelist: true })]
  } });
});

test('URL safety: starting Whitelist Focus closes existing false-privileged web tabs and preserves allowed and internal tabs', async () => {
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [
      { id: 1, windowId: 7, url: 'https://unlisted.test/chrome-extension://open' },
      { id: 2, windowId: 7, url: 'https://unlisted.test//newtab/page' },
      { id: 3, windowId: 7, url: 'https://newtab.unlisted.test/' },
      { id: 4, windowId: 7, url: 'https://allowed.test/' },
      { id: 5, windowId: 7, url: 'about:blank' }
    ];
    const result = await send({ type: 'start_focus_session', duration: 5, focusMode: 'whitelist' });
    assert.equal(result.success, true);
    assert.deepEqual([...api.removedTabs].sort((a, b) => a - b), [1, 2, 3]);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.focusSession.focusMode, 'whitelist');
  }, { local: {
    activeRuleListId: 'general',
    rules: [makeFocusRule(71, 'general', { blockURL: 'allowed.test', isWhitelist: true })]
  } });
});

for (const path of ['/a%2Fb', '/a%252Fb', '/a%3Fb', '/100%', '/a%20b']) {
  test(`URL safety: the context-menu worker handler preserves the link path ${path}`, async () => {
    await withWorker(async ({ api }) => {
      await api.contextMenus.onClicked.listeners[0]({
        menuItemId: 'blockDistraction', linkUrl: `https://encoded.test${path}`
      }, {});
      const stored = api.storage.local.data.rules;
      assert.equal(stored.length, 1);
      assert.equal(stored[0].blockURL, `encoded.test${path}`);
      assert.equal(api.dynamicRules.length, 1);
      assert.equal(api.dynamicRules[0].condition.urlFilter, `||encoded.test${path}`);
      assert.equal(api.dynamicRules[0].priority, 100);
      assert.equal(stored[0].assignments[0].listId, 'general');
    }, { local: { activeRuleListId: 'general', lastCheck: Date.now() } });
  });
}


test('URL ports: the context-menu worker retains the link port and encoded path', async () => {
  await withWorker(async ({ api }) => {
    await api.contextMenus.onClicked.listeners[0]({
      menuItemId: 'blockDistraction', linkUrl: 'https://example.test:8080/a%2Fb'
    }, {});
    assert.equal(api.storage.local.data.rules[0].blockURL, 'example.test:8080/a%2Fb');
    assert.equal(api.dynamicRules[0].condition.urlFilter, '||example.test:8080/a%2Fb');
  }, { local: { activeRuleListId: 'general', lastCheck: Date.now() } });
});


test('URL wildcards: Focus does not close web tabs for an invalid saved match-all filter', async () => {
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [
      { id: 11, url: 'https://safe.example/page', active: true },
      { id: 12, url: 'about:blank', active: false }
    ];
    const result = await send({ type: 'start_focus_session', duration: 5 });
    assert.equal(result.success, false);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.deepEqual(api.removedTabs, []);
    assert.deepEqual(api.dynamicRules, []);
  }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(1, 'general', { blockURL: '*' })] }, supportsWindows: false });
});


test('URL wildcards: Focus activates a wildcard Daily Limit target and closes only matching tabs', async () => {
  const rule = makeDailyLimitRule(1, 'general', { blockURL: 'example.test/feed*/watch', minutes: 10 });
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [
      { id: 11, url: 'https://example.test/feeds/one/watch', active: false },
      { id: 12, url: 'https://example.test/feeds/one/read', active: true }
    ];
    const result = await send({ type: 'start_focus_session', duration: 5 });
    assert.equal(result.success, true);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.deepEqual(api.removedTabs, [11]);
    assert.equal(api.dynamicRules[0].condition.urlFilter, '||example.test/feed*/watch');
  }, { local: { activeRuleListId: 'general', rules: [rule] }, supportsWindows: false });
});


test('URL anchors: Focus closes only tabs selected by the composed anchored target', async () => {
  const pattern = 'example.test^p:*:end^|';
  const rule = makeDailyLimitRule(1, 'general', { blockURL: pattern, minutes: 10 });
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [
      { id: 11, url: 'https://example.test/p:one:end', active: false },
      { id: 12, url: 'https://example.test/p:one:end/more', active: true }
    ];
    const result = await send({ type: 'start_focus_session', duration: 5 });
    assert.equal(result.success, true);
    assert.deepEqual(api.removedTabs, [11]);
    assert.equal(api.dynamicRules[0].condition.urlFilter, `||${pattern}`);
  }, { local: { activeRuleListId: 'general', rules: [rule] }, supportsWindows: false });
});


for (const type of ['rules:add', 'rules:update', 'rules:replaceAll']) {
  test('Empty targets: worker rejects ' + type + ' before changing saved rules or native blockers', async () => {
    const original = makeFocusRule(1, 'general', { blockURL: 'keep.example' });
    await withWorker(async ({ api, send, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const snapshot = () => structuredClone({ rules: api.storage.local.data.rules,
        usage: api.storage.local.data.dailyRuleUsage, generation: api.storage.local.data.rulesGeneration,
        dynamic: api.dynamicRules, settings: api.storage.sync.data.settings });
      const before = snapshot();
      const invalid = { ...original, blockURL: 'https://www./' };
      const payload = type === 'rules:replaceAll'
        ? { rules: [makeFocusRule(2, 'general', { blockURL: 'valid.example' }), invalid], settings: { mode: 'strict' } }
        : { ruleId: original.id, blockURL: invalid.blockURL, redirectURL: '', category: 'social' };
      const result = await send({ type, payload });
      assert.equal(result.success, false);
      assert.deepEqual(result.error.validationErrors, ['blockurl_invalid']);
      assert.deepEqual(snapshot(), before);
    }, { local: { rules: [original], activeRuleListId: 'general' }, supportsWindows: false });
  });
}

test('Empty targets: legacy repair preserves the spent Daily Limit and unrelated rule changes', async () => {
  const invalid = makeDailyLimitRule(1, 'general', { blockURL: 'www.', minutes: 1 });
  const valid = makeFocusRule(2, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const usage = structuredClone(api.storage.local.data.dailyRuleUsage);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [2]);
    const added = await send({ type: 'rules:add', payload: { blockURL: 'yout', redirectURL: '', category: 'social' } });
    assert.equal(added.success, true);
    assert.equal(added.syncPending, true);
    assert.deepEqual(api.storage.local.data.rules[0], invalid);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
    assert.equal(api.dynamicRules.some(rule => rule.condition.urlFilter === '||yout'), true);
    assert.equal((await send({ type: 'rules:delete', payload: { ruleId: valid.id } })).success, true);
    assert.equal(api.dynamicRules.some(rule => rule.id === valid.id), false);
    const repaired = await send({ type: 'rules:update', payload: { ruleId: invalid.id,
      blockURL: 'repaired.example', redirectURL: '', category: invalid.category, assignment: invalid.assignments[0] } });
    assert.equal(repaired.success, true);
    assert.notEqual(repaired.syncPending, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
    assert.equal(api.dynamicRules.some(rule => rule.condition.urlFilter === '||repaired.example'), true);
  }, { local: { rules: [invalid, valid], activeRuleListId: 'general',
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:general': 60 } } },
    supportsWindows: false });
});

test('Empty targets: Focus rejects a collapsed saved target without closing unrelated tabs', async () => {
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [{ id: 11, url: 'https://safe.example/page', active: true }];
    const result = await send({ type: 'start_focus_session', duration: 5 });
    assert.equal(result.success, false);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.deepEqual(api.removedTabs, []);
    assert.deepEqual(api.dynamicRules, []);
  }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(1, 'general', { blockURL: 'www.' })] },
    supportsWindows: false });
});


test('Target types: valid edits and repair preserve a corrupted target and its spent budget', async () => {
  const invalid = makeDailyLimitRule(1, 'general', { blockURL: ['broken'], minutes: 1 });
  const valid = makeFocusRule(2, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const usage = structuredClone(api.storage.local.data.dailyRuleUsage);
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [2]);
    const added = await send({ type: 'rules:add', payload: { blockURL: 'yout', redirectURL: '', category: 'social' } });
    assert.equal(added.success, true);
    assert.equal(added.syncPending, true);
    assert.deepEqual(api.storage.local.data.rules[0], invalid);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
    assert.equal((await send({ type: 'rules:delete', payload: { ruleId: valid.id } })).success, true);
    assert.equal(api.dynamicRules.some(rule => rule.id === valid.id), false);
    const repaired = await send({ type: 'rules:update', payload: { ruleId: invalid.id,
      blockURL: 'broken.example', redirectURL: '', category: invalid.category, assignment: invalid.assignments[0] } });
    assert.equal(repaired.success, true);
    assert.notEqual(repaired.syncPending, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
    assert.equal(api.dynamicRules.some(rule => rule.condition.urlFilter === '||broken.example'), true);
  }, { local: { rules: [invalid, valid], activeRuleListId: 'general',
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:general': 60 } } },
    supportsWindows: false });
});

test('Target types: Focus reports an invalid JSON target without closing unrelated tabs', async () => {
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [{ id: 11, url: 'https://safe.example/page', active: true }];
    const result = await send({ type: 'start_focus_session', duration: 5 });
    assert.equal(result.success, false);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.deepEqual(api.removedTabs, []);
  }, { local: { activeRuleListId: 'general',
    rules: [makeFocusRule(1, 'general', { blockURL: { toString: null } })] }, supportsWindows: false });
});


test('Redirect types: valid mutations and redirect repair preserve the spent Daily Limit', async () => {
  const malformed = { ...makeDailyLimitRule(1, 'general', { blockURL: 'redirect.example', minutes: 1 }),
    redirectURL: ['https://unexpected.example/'] };
  const valid = makeFocusRule(2, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.dynamicRules.map(rule => rule.id), [1, 2]);
    const target = new URL(api.dynamicRules.find(rule => rule.id === 1).action.redirect.url);
    assert.equal(target.pathname, '/blocked.html');
    assert.equal(target.searchParams.get('reason'), 'daily_limit');
    const usage = structuredClone(api.storage.local.data.dailyRuleUsage);
    const added = await send({ type: 'rules:add', payload: { blockURL: 'yout', redirectURL: '', category: 'social' } });
    assert.equal(added.success, true);
    assert.notEqual(added.syncPending, true);
    assert.deepEqual(api.storage.local.data.rules[0], malformed);
    assert.equal((await send({ type: 'rules:delete', payload: { ruleId: valid.id } })).success, true);
    assert.equal(api.dynamicRules.some(rule => rule.id === valid.id), false);
    const repaired = await send({ type: 'rules:update', payload: { ruleId: malformed.id, blockURL: malformed.blockURL,
      redirectURL: 'https://safe.example/target', category: malformed.category, assignment: malformed.assignments[0] } });
    assert.equal(repaired.success, true);
    assert.notEqual(repaired.syncPending, true);
    assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
    assert.equal(new URL(api.dynamicRules.find(rule => rule.id === 1).action.redirect.url)
      .searchParams.get('to'), 'https://safe.example/target');
  }, { local: { rules: [malformed, valid], activeRuleListId: 'general',
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '1:general': 60 } } },
    supportsWindows: false });
});

test('Redirect types: Focus closes matching tabs with a blocked-page fallback for a malformed destination', async () => {
  const rule = { ...makeDailyLimitRule(1, 'general', { blockURL: 'redirect.example', minutes: 10 }),
    redirectURL: ['https://unexpected.example/'] };
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [
      { id: 11, url: 'https://redirect.example/page', active: false },
      { id: 12, url: 'https://safe.example/page', active: true }
    ];
    const result = await send({ type: 'start_focus_session', duration: 5 });
    assert.equal(result.success, true);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.deepEqual(api.removedTabs, [11]);
    const target = new URL(api.dynamicRules[0].action.redirect.url);
    assert.equal(target.pathname, '/blocked.html');
    assert.equal(target.searchParams.get('reason'), 'focus');
    assert.deepEqual(api.storage.local.data.rules[0], rule);
  }, { local: { activeRuleListId: 'general', rules: [rule] }, supportsWindows: false });
});


test('Whitelist target types: Focus closes tabs covered only by coerced JSON targets and preserves saved rows', async () => {
  const rules = [
    makeFocusRule(861, 'general', { blockURL: ['coerced.example'], isWhitelist: true }),
    makeFocusRule(862, 'general', { blockURL: true, isWhitelist: true }),
    makeFocusRule(863, 'general', { blockURL: 42, isWhitelist: true }),
    makeFocusRule(864, 'general', { blockURL: 'permitted', isWhitelist: true })
  ];
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [
      { id: 11, url: 'https://coerced.example/page', active: false },
      { id: 12, url: 'https://true.example/page', active: false },
      { id: 13, url: 'https://0.0.0.42/page', active: false },
      { id: 14, url: 'https://unlisted.example/page', active: false },
      { id: 15, url: 'https://permitted.example/page', active: true },
      { id: 16, url: 'about:blank', active: false }
    ];
    const response = await send({ type: 'start_focus_session', duration: 5, focusMode: 'whitelist' });
    assert.equal(response.success, true);
    assert.deepEqual(api.removedTabs, [11, 12, 13, 14]);
    assert.deepEqual(api.storage.local.data.rules, rules, 'malformed values remain available for explicit repair');
    api.tabs.values.push({ id: 17, url: 'https://coerced.example/next', active: false });
    await api.tabs.onUpdated.listeners[0](17, { url: 'https://coerced.example/next' },
      { id: 17, url: 'https://coerced.example/next', active: false });
    assert.deepEqual(api.removedTabs, [11, 12, 13, 14, 17]);
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
  }, { local: { rules, activeRuleListId: 'general' }, supportsWindows: false });
});

test('Whitelist target types: an unstringifiable target cannot interrupt initial or navigation enforcement', async () => {
  const rules = [
    makeFocusRule(865, 'general', { blockURL: { toString: null }, isWhitelist: true }),
    makeFocusRule(866, 'general', { blockURL: 'permitted.example', isWhitelist: true })
  ];
  await withWorker(async ({ api, send }) => {
    api.tabs.values = [
      { id: 11, url: 'https://unlisted.example/page', active: false },
      { id: 12, url: 'https://permitted.example/page', active: true },
      { id: 13, url: 'about:blank', active: false }
    ];
    const response = await send({ type: 'start_focus_session', duration: 5, focusMode: 'whitelist' });
    assert.equal(response.success, true);
    assert.deepEqual(api.removedTabs, [11]);
    api.tabs.values.push({ id: 14, url: 'https://unlisted.example/next', active: false });
    await api.tabs.onUpdated.listeners[0](14, { url: 'https://unlisted.example/next' },
      { id: 14, url: 'https://unlisted.example/next', active: false });
    assert.deepEqual(api.removedTabs, [11, 14]);
    assert.deepEqual(api.storage.local.data.rules, rules);
  }, { local: { rules, activeRuleListId: 'general' }, supportsWindows: false });
});


test('Empty conflicts: a saved blank whitelist cannot block valid add or update requests', async () => {
  const empty = { ...makeFocusRule(871, 'general', { isWhitelist: true }), blockURL: '   ' };
  const keep = makeFocusRule(872, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send }) => {
    const added = await send({ type: 'rules:add', payload: { blockURL: 'new.example', redirectURL: '', category: 'social' } });
    assert.equal(added.success, true);
    assert.notEqual(added.syncPending, true);
    const allowed = await send({ type: 'rules:add', payload: { blockURL: 'allowed.example', redirectURL: '',
      category: 'whitelist', isWhitelist: true } });
    assert.equal(allowed.success, true);
    const updated = await send({ type: 'rules:update', payload: { ruleId: keep.id,
      blockURL: 'changed.example', redirectURL: '', category: 'social' } });
    assert.equal(updated.success, true);
    assert.deepEqual(api.storage.local.data.rules.find(rule => rule.id === empty.id), empty);
    assert.ok(api.dynamicRules.some(rule => rule.condition.urlFilter === '||new.example'));
    assert.ok(api.dynamicRules.some(rule => rule.condition.urlFilter === '||changed.example'));
    const before = structuredClone({ rules: api.storage.local.data.rules, dnr: api.dynamicRules });
    for (const [blockURL, isWhitelist, code] of [['allow', false, 'conflict_whitelist'],
      ['changed', true, 'conflict_blacklist']]) {
      const rejected = await send({ type: 'rules:add', payload: { blockURL, redirectURL: '', category: 'social', isWhitelist } });
      assert.equal(rejected.success, false);
      assert.equal(rejected.error.code, code);
      assert.deepEqual({ rules: api.storage.local.data.rules, dnr: api.dynamicRules }, before);
    }
  }, { local: { rules: [empty, keep], activeRuleListId: 'general' }, supportsWindows: false });
});

test('Empty conflicts: whitelist additions and explicit blacklist repair retain an exhausted Daily Limit', async () => {
  const empty = { ...makeDailyLimitRule(873, 'general', { minutes: 1 }), blockURL: '' };
  const keep = makeFocusRule(874, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const added = await send({ type: 'rules:add', payload: { blockURL: 'allowed.example', redirectURL: '',
      category: 'whitelist', isWhitelist: true } });
    assert.equal(added.success, true);
    assert.equal(added.syncPending, true, 'the invalid saved blacklist is still reported by DNR synchronization');
    assert.deepEqual(api.storage.local.data.rules.find(rule => rule.id === empty.id), empty);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['873:general'], 60);
    const repaired = await send({ type: 'rules:update', payload: { ruleId: empty.id,
      blockURL: 'repaired.example', redirectURL: '', category: empty.category, assignment: empty.assignments[0] } });
    assert.equal(repaired.success, true);
    assert.notEqual(repaired.syncPending, true);
    assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['873:general'], 60);
    assert.ok(api.dynamicRules.some(rule => rule.condition.urlFilter === '||repaired.example'));
  }, { local: { rules: [empty, keep], activeRuleListId: 'general',
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '873:general': 60 } } }, supportsWindows: false });
});

// Model an extension update with a fresh worker module and browser-owned state.
// The same checkout runs on both sides; this is not a packed/store upgrade.
function updateRecoveryFixture() {
  return {
    rules: [
      makeFocusRule(901, 'general', { blockURL: 'always.example' }),
      makeDailyLimitRule(902, 'general', { blockURL: 'focus-only.example', minutes: 1 }),
      makeDailyLimitRule(903, 'general', { blockURL: 'spent.example', minutes: 1 })
    ],
    activeRuleListId: 'general',
    dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '902:general': 45, '903:general': 60 } }
  };
}

function snapshotUpdateState(api) {
  return structuredClone({
    local: api.storage.local.data,
    sync: api.storage.sync.data,
    dynamicRules: api.dynamicRules,
    alarms: [...api.alarmValues]
  });
}

function updateGuardReasons(api) {
  return api.dynamicRules.map(rule => [rule.id, new URL(rule.action.redirect.url).searchParams.get('reason')])
    .sort((a, b) => a[0] - b[0]);
}

function assertUpdateGuards(api, active) {
  assert.deepEqual(updateGuardReasons(api), active
    ? [[901, 'focus'], [902, 'focus'], [903, 'focus']]
    : [[901, 'always'], [903, 'daily_limit']]);
}

function assertUpdateDataUnchanged(api, saved, completed) {
  const { local, sync } = saved;
  assert.deepEqual(api.storage.local.data.rules, local.rules);
  assert.equal(api.storage.local.data.activeRuleListId, local.activeRuleListId);
  assert.deepEqual(api.storage.local.data.dailyRuleUsage, local.dailyRuleUsage);
  for (const key of ['isPro', 'licenseKey', 'installationDate', 'isLegacyUser']) {
    assert.equal(api.storage.sync.data.credentials[key], sync.credentials[key], key);
  }
  assert.equal(api.storage.local.data.statistics?.successfulFocusSessions ?? 0, completed);
  assert.equal(api.storage.local.data.statistics?.dailyHistory?.[getLocalDateKey()]?.focusSessions ?? 0, completed);
  assert.deepEqual((api.storage.local.data.diagnosticEvents || []).filter(event =>
    event.code?.startsWith('lifecycle_') && event.code.endsWith('_failed')), []);
  // Lifecycle recovery must not depend on a Popup/Options page being opened.
  assert.deepEqual(api.createdTabs, []);
}

async function withUpdatedWorker(saved, callback, { alarmState = 'missing' } = {}) {
  await withWorker(async worker => {
    const { api } = worker;
    assert.equal(api.runtime.onInstalled.listeners.length, 1);
    await api.runtime.onInstalled.listeners[0]({ reason: 'update', previousVersion: '5.7.11' });
    assert.equal(api.uninstallUrls.length, 1);
    assert.equal(api.alarmValues.has('update_scheduled_rules'), true);
    assert.equal(api.alarmValues.has('check_pro_expiry'), true);
    await callback(worker);
  }, {
    local: saved.local,
    credentials: saved.sync.credentials,
    settings: saved.sync.settings,
    supportsWindows: false,
    configureApi(api) {
      // Dynamic rules survive extension updates. One-shot alarms can disappear;
      // also exercise stale and already-correct native alarm deadlines.
      api.dynamicRules = structuredClone(saved.dynamicRules);
      // The generic harness reports an older fixture version by default.
      const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
      api.runtime.getManifest = () => manifest;
      if (alarmState !== 'missing') {
        for (const [name, alarm] of saved.alarms) {
          const oneShot = ['end_focus_session', 'pomodoro_break_end', 'pomodoro_hardcore_end'].includes(name);
          api.alarmValues.set(name, {
            ...alarm,
            ...(alarmState === 'stale' && oneShot ? { when: alarm.when + 30_000 } : {})
          });
        }
      }
    }
  });
}

for (const [label, duration, credentials, isHardcore, alarmState] of [
  ['Free 25-minute', 25, { isPro: false, licenseKey: null }, false, 'missing'],
  ['Pro custom Hardcore', 7, {}, true, 'stale'],
  ['Pro custom', 11, {}, false, 'retained']
]) {
  test(`extension update recovery: ${label} Focus preserves its absolute deadline without UI`, async () => {
    await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
      let saved;
      await withWorker(async ({ api, send, alarm }) => {
        await alarm({ name: 'update_scheduled_rules' });
        assertUpdateGuards(api, false);
        assert.equal((await send({ type: 'start_focus_session', duration, isHardcore })).success, true);
        assertUpdateGuards(api, true);
        const focus = api.storage.local.data.focusSession;
        assert.equal(focus.focusEndTime, Date.now() + duration * 60_000);
        assert.equal(focus.isHardcore, isHardcore);
        assert.equal(api.alarmValues.get('end_focus_session').when, focus.focusEndTime);
        saved = snapshotUpdateState(api);
      }, { credentials, settings: { showNotifications: false }, local: updateRecoveryFixture(), supportsWindows: false });

      clock.set(new Date(clock.now().getTime() + 60_000));
      await withUpdatedWorker(saved, async ({ api, alarm }) => {
        const deadline = saved.local.focusSession.focusEndTime;
        assert.deepEqual(api.storage.local.data.focusSession, saved.local.focusSession);
        assert.equal(api.alarmValues.get('end_focus_session').when, deadline);
        assert.deepEqual(api.dynamicRules, saved.dynamicRules);
        assertUpdateGuards(api, true);
        assertUpdateDataUnchanged(api, saved, 0);
        await alarm({ name: 'end_focus_session', scheduledTime: deadline - 30_000 });
        assert.deepEqual(api.storage.local.data.focusSession, saved.local.focusSession);
        clock.set(new Date(deadline));
        await Promise.all([
          alarm({ name: 'end_focus_session', scheduledTime: deadline }),
          alarm({ name: 'end_focus_session', scheduledTime: deadline }),
          alarm({ name: 'update_scheduled_rules' })
        ]);
        assert.equal(api.storage.local.data.focusSession.focusActive, false);
        assert.equal(api.alarmValues.has('end_focus_session'), false);
        assertUpdateGuards(api, false);
        assertUpdateDataUnchanged(api, saved, 1);
      }, { alarmState });
    });
  });
}

test('extension update recovery: Hardcore Pomodoro in work preserves both deadlines and continues once', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    let saved;
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'start_pomodoro', config: {
        workMinutes: 1, breakMinutes: 1, rounds: 3, isHardcore: true
      } })).success, true);
      assertUpdateGuards(api, true);
      saved = snapshotUpdateState(api);
    }, { settings: { showNotifications: false }, local: updateRecoveryFixture(), supportsWindows: false });

    const first = saved.local.pomodoroSession;
    clock.set(new Date(first.phaseEndTime - 30_000));
    await withUpdatedWorker(saved, async ({ api, alarm }) => {
      assert.deepEqual(api.storage.local.data.pomodoroSession, first);
      assert.deepEqual(api.storage.local.data.focusSession, saved.local.focusSession);
      assert.equal(api.alarmValues.get('end_focus_session').when, first.phaseEndTime);
      assert.equal(api.alarmValues.get('pomodoro_hardcore_end').when, first.hardcoreEndTime);
      assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
      assert.deepEqual(api.dynamicRules, saved.dynamicRules);
      assertUpdateGuards(api, true);
      assertUpdateDataUnchanged(api, saved, 0);
      clock.set(new Date(first.phaseEndTime));
      await Promise.all([
        alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime }),
        alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime })
      ]);
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      assert.equal(rest.phase, 'break');
      assert.equal(rest.completedRounds, 1);
      assert.equal(rest.phaseEndTime, first.phaseEndTime + 60_000);
      assert.equal(rest.hardcoreEndTime, first.hardcoreEndTime);
      assert.equal(api.alarmValues.get('pomodoro_break_end').when, rest.phaseEndTime);
      assertUpdateGuards(api, false);
      assertUpdateDataUnchanged(api, saved, 1);
      clock.set(new Date(rest.phaseEndTime + 500));
      await Promise.all([
        alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime }),
        alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime })
      ]);
      const next = structuredClone(api.storage.local.data.pomodoroSession);
      assert.equal(next.id, first.id);
      assert.equal(next.phase, 'work');
      assert.equal(next.completedRounds, 1);
      assert.equal(next.workStartedAt, rest.phaseEndTime);
      assert.equal(next.phaseEndTime, rest.phaseEndTime + 60_000);
      assert.equal(next.hardcoreEndTime, first.hardcoreEndTime);
      assert.equal(api.alarmValues.get('end_focus_session').when, next.phaseEndTime);
      assert.equal(api.alarmValues.get('pomodoro_hardcore_end').when, first.hardcoreEndTime);
      assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
      assertUpdateGuards(api, true);
      assertUpdateDataUnchanged(api, saved, 1);
    });
  });
});

async function startUpdateBreak(clock, config) {
  let saved;
  await withWorker(async ({ api, send, alarm }) => {
    assert.equal((await send({ type: 'start_pomodoro', config: {
      workMinutes: 1, breakMinutes: 1, rounds: 3, ...config
    } })).success, true);
    const first = api.storage.local.data.pomodoroSession;
    clock.set(new Date(first.phaseEndTime));
    await alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime });
    assert.equal(api.storage.local.data.pomodoroSession.phase, 'break');
    assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    assertUpdateGuards(api, false);
    saved = snapshotUpdateState(api);
  }, { settings: { showNotifications: false }, local: updateRecoveryFixture(), supportsWindows: false });
  return saved;
}

test('extension update recovery: manual Pomodoro survives a break and a second update while ready', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    const saved = await startUpdateBreak(clock, { autoContinue: false });
    const rest = saved.local.pomodoroSession;
    let readySaved;
    clock.set(new Date(rest.phaseEndTime - 30_000));
    await withUpdatedWorker(saved, async ({ api, alarm }) => {
      assert.deepEqual(api.storage.local.data.pomodoroSession, rest);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.get('pomodoro_break_end').when, rest.phaseEndTime);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.deepEqual(api.dynamicRules, saved.dynamicRules);
      assertUpdateGuards(api, false);
      assertUpdateDataUnchanged(api, saved, 1);
      clock.set(new Date(rest.phaseEndTime));
      await Promise.all([
        alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime }),
        alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime })
      ]);
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'ready');
      assert.equal(api.storage.local.data.pomodoroSession.completedRounds, 1);
      assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
      readySaved = snapshotUpdateState(api);
    }, { alarmState: 'stale' });
    clock.set(new Date(rest.phaseEndTime + 120_000));
    await withUpdatedWorker(readySaved, async ({ api, alarm }) => {
      await alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime });
      assert.deepEqual(api.storage.local.data.pomodoroSession, readySaved.local.pomodoroSession);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
      assertUpdateGuards(api, false);
      assertUpdateDataUnchanged(api, saved, 1);
    });
  });
});

for (const [lateness, resumes] of [[500, true], [60_000, true], [60_001, false]]) {
  test(`extension update recovery: automatic Pomodoro break overdue by ${lateness} ms`, async () => {
    await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
      const saved = await startUpdateBreak(clock, { autoContinue: true });
      const rest = saved.local.pomodoroSession;
      clock.set(new Date(rest.phaseEndTime + lateness));
      await withUpdatedWorker(saved, async ({ api, alarm }) => {
        const next = structuredClone(api.storage.local.data.pomodoroSession);
        assert.equal(next.id, rest.id);
        assert.equal(next.completedRounds, 1);
        assert.equal(next.phase, resumes ? 'work' : 'ready');
        assert.equal(api.storage.local.data.focusSession.focusActive, resumes);
        if (resumes) {
          assert.equal(next.phaseEndTime, Date.now() + 60_000);
          assert.equal(api.alarmValues.get('end_focus_session').when, next.phaseEndTime);
        } else {
          assert.equal(next.phaseEndTime, 0);
          assert.equal(api.alarmValues.has('end_focus_session'), false);
        }
        assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
        assertUpdateGuards(api, resumes);
        assertUpdateDataUnchanged(api, saved, 1);
        await Promise.all([
          alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime }),
          alarm({ name: 'update_scheduled_rules' })
        ]);
        assert.deepEqual(api.storage.local.data.pomodoroSession, next);
        assertUpdateDataUnchanged(api, saved, 1);
      });
    });
  });
}

for (const [lateness, resumes] of [[500, true], [60_001, false]]) {
  test(`extension update recovery: Hardcore break overdue by ${lateness} ms keeps the fixed lock`, async () => {
    await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
      const saved = await startUpdateBreak(clock, { isHardcore: true });
      const rest = saved.local.pomodoroSession;
      clock.set(new Date(rest.phaseEndTime + lateness));
      await withUpdatedWorker(saved, async ({ api, alarm }) => {
        const next = structuredClone(api.storage.local.data.pomodoroSession);
        assert.equal(next.id, rest.id);
        assert.equal(next.completedRounds, 1);
        assert.equal(next.phase, resumes ? 'work' : 'ready');
        assert.equal(next.hardcoreEndTime, rest.hardcoreEndTime);
        assert.equal(api.alarmValues.get('pomodoro_hardcore_end').when, rest.hardcoreEndTime);
        assert.equal(api.storage.local.data.focusSession.focusActive, resumes);
        if (resumes) {
          assert.equal(next.workStartedAt, rest.phaseEndTime);
          assert.equal(next.phaseEndTime, rest.phaseEndTime + 60_000);
          assert.equal(api.alarmValues.get('end_focus_session').when, next.phaseEndTime);
        } else {
          assert.equal(next.phaseEndTime, 0);
          assert.equal(api.alarmValues.has('end_focus_session'), false);
        }
        assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
        assertUpdateGuards(api, resumes);
        assertUpdateDataUnchanged(api, saved, 1);
        // Once the fixed lock deadline passes, do not replay a third round.
        clock.set(new Date(rest.hardcoreEndTime));
        await Promise.all([
          alarm({ name: 'pomodoro_hardcore_end', scheduledTime: rest.hardcoreEndTime }),
          alarm({ name: 'update_scheduled_rules' })
        ]);
        assert.equal(api.storage.local.data.pomodoroSession, null);
        assert.equal(api.storage.local.data.focusSession.focusActive, false);
        assert.equal(api.alarmValues.has('pomodoro_hardcore_end'), false);
        assertUpdateGuards(api, false);
        assertUpdateDataUnchanged(api, saved, resumes ? 2 : 1);
      });
    });
  });
}

test('extension update recovery: overdue Free Focus completes without waiting for a page or alarm', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    let saved;
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
      assertUpdateGuards(api, true);
      saved = snapshotUpdateState(api);
    }, { credentials: { isPro: false, licenseKey: null }, settings: { showNotifications: false },
      local: updateRecoveryFixture(), supportsWindows: false });
    const deadline = saved.local.focusSession.focusEndTime;
    clock.set(new Date(deadline + 1000));
    await withUpdatedWorker(saved, async ({ api, alarm }) => {
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assertUpdateGuards(api, false);
      assertUpdateDataUnchanged(api, saved, 1);
      await Promise.all([
        alarm({ name: 'end_focus_session', scheduledTime: deadline }),
        alarm({ name: 'update_scheduled_rules' })
      ]);
      assertUpdateGuards(api, false);
      assertUpdateDataUnchanged(api, saved, 1);
    });
  });
});

test('extension update recovery: expired Hardcore work does not replay missed rounds', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    let saved;
    await withWorker(async ({ api, send }) => {
      assert.equal((await send({ type: 'start_pomodoro', config: {
        workMinutes: 1, breakMinutes: 1, rounds: 3, isHardcore: true
      } })).success, true);
      assertUpdateGuards(api, true);
      saved = snapshotUpdateState(api);
    }, { settings: { showNotifications: false }, local: updateRecoveryFixture(), supportsWindows: false });
    const first = saved.local.pomodoroSession;
    clock.set(new Date(first.hardcoreEndTime + 1_000));
    await withUpdatedWorker(saved, async ({ api, alarm }) => {
      assert.equal(api.storage.local.data.pomodoroSession, null);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      for (const name of ['end_focus_session', 'pomodoro_break_end', 'pomodoro_hardcore_end']) {
        assert.equal(api.alarmValues.has(name), false, name);
      }
      assertUpdateGuards(api, false);
      assertUpdateDataUnchanged(api, saved, 1);
      await Promise.all([
        alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime }),
        alarm({ name: 'pomodoro_hardcore_end', scheduledTime: first.hardcoreEndTime }),
        alarm({ name: 'update_scheduled_rules' })
      ]);
      assert.equal(api.storage.local.data.pomodoroSession, null);
      assertUpdateGuards(api, false);
      assertUpdateDataUnchanged(api, saved, 1);
    });
  });
});

// Pomodoro runs through the real worker, its shared mutation queue and DNR builder.
test('Pomodoro work, break and continuation preserve ordinary rules and spent Daily Limits', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    const basic = makeFocusRule(1, 'general', { blockURL: 'always.example' });
    const limit = makeDailyLimitRule(2, 'general', { minutes: 1 });
    await withWorker(async ({ api, send, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const before = structuredClone(api.storage.local.data.rules);
      const response = await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 2 } });
      assert.equal(response.success, true);
      const first = structuredClone(api.storage.local.data.pomodoroSession);
      assert.equal(first.phase, 'work');
      assert.equal(api.storage.local.data.focusSession.pomodoroId, first.id);
      clock.set(new Date(first.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime });
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      assert.equal(rest.phase, 'break');
      assert.equal(rest.completedRounds, 1);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
      assert.deepEqual(api.storage.local.data.rules, before);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['2:general'], 60);
      assert.deepEqual(api.dynamicRules.map(r => r.id).sort(), [1, 2]);
      clock.set(new Date(rest.phaseEndTime));
      await alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime });
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'ready');
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal((await send({ type: 'continue_pomodoro', id: first.id, completedRounds: 1 })).success, true);
      const second = structuredClone(api.storage.local.data.focusSession);
      assert.equal(api.storage.local.data.pomodoroSession.completedRounds, 1);
      clock.set(new Date(second.focusEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: second.focusEndTime });
      assert.equal(api.storage.local.data.pomodoroSession, null);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 2);
      assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['2:general'], 60);
    }, { local: { rules: [basic, limit], activeRuleListId: 'general',
      dailyRuleUsage: { version: 2, date: getLocalDateKey(), usageSeconds: { '2:general': 60 } } } });
  });
});

test('Pomodoro automatic continuation happens once and stale alarms cannot restart work', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      assert.equal((await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 3, autoContinue: true } })).success, true);
      let cycle = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(cycle.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: cycle.phaseEndTime });
      cycle = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(cycle.phaseEndTime + 500));
      await Promise.all([alarm({ name: 'pomodoro_break_end', scheduledTime: cycle.phaseEndTime }),
        alarm({ name: 'pomodoro_break_end', scheduledTime: cycle.phaseEndTime })]);
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'work');
      assert.equal(api.storage.local.data.pomodoroSession.completedRounds, 1);
      const deadline = api.storage.local.data.focusSession.focusEndTime;
      await alarm({ name: 'pomodoro_break_end', scheduledTime: cycle.phaseEndTime - 3600_000 });
      assert.equal(api.storage.local.data.focusSession.focusEndTime, deadline);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    });
  });
});

test('Pomodoro recovery after a long suspension expires Hardcore without inventing rounds', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm, startup }) => {
      assert.equal((await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, isHardcore: true, autoContinue: true } })).success, true);
      const initial = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(initial.phaseEndTime + 8 * 3600_000));
      assert.equal((await send({ type: 'pomodoro_status' })).success, true);
      await startup();
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.pomodoroSession, null);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
      assert.equal(api.alarmValues.has('pomodoro_hardcore_end'), false);
      assert.equal((await send({ type: 'stop_pomodoro', id: initial.id })).code, 'pomodoro_changed');
    });
  });
});

test('Hardcore Pomodoro rejects Stop, replacement and restart across work and break', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      assert.equal((await send({ type: 'start_pomodoro', config: { workMinutes: 1, isHardcore: true } })).success, true);
      const cycle = structuredClone(api.storage.local.data.pomodoroSession);
      const focus = structuredClone(api.storage.local.data.focusSession);
      for (const message of [{ type: 'stop_focus_session' }, { type: 'stop_pomodoro', id: cycle.id },
        { type: 'continue_pomodoro', id: cycle.id }, { type: 'start_focus_session', duration: 25 },
        { type: 'start_pomodoro', config: {} }]) {
        assert.equal((await send(message)).success, false);
        assert.deepEqual(api.storage.local.data.focusSession, focus);
        assert.deepEqual(api.storage.local.data.pomodoroSession, cycle);
      }
      clock.set(new Date(focus.focusEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: focus.focusEndTime });
      assert.equal((await send({ type: 'stop_pomodoro', id: cycle.id })).code, 'hardcore_active');
      clock.set(new Date(cycle.hardcoreEndTime));
      await alarm({ name: 'pomodoro_hardcore_end', scheduledTime: cycle.hardcoreEndTime });
      assert.equal(api.storage.local.data.pomodoroSession, null);
    });
  });
});

test('Free Pomodoro allows 25/5 but rejects custom or forged paid configurations before storage changes', async () => {
  await withWorker(async ({ api, send }) => {
    for (const config of [{ workMinutes: 1 }, { breakMinutes: 7 }, { rounds: 8 }, { isHardcore: true }, { focusMode: 'whitelist' }, { autoContinue: true }]) {
      const result = await send({ type: 'start_pomodoro', config });
      assert.equal(result.code, 'pro_required');
      assert.equal(api.storage.local.data.pomodoroSession, undefined);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
    }
    assert.equal((await send({ type: 'start_pomodoro', config: { autoContinue: false } })).success, true);
    const cycle = api.storage.local.data.pomodoroSession;
    assert.equal(cycle.workMinutes, 25);
    assert.equal(cycle.breakMinutes, 5);
    assert.equal((await send({ type: 'stop_pomodoro', id: cycle.id })).success, true);
  }, { credentials: { isPro: false, licenseKey: null } });
});

test('a scheduled Focus occurrence cannot interrupt a Pomodoro break or waiting phase', async () => {
  await withControlledClock(new Date(2026, 8, 28, 8, 58), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      assert.equal((await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 5 } })).success, true);
      const cycle = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(cycle.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: cycle.phaseEndTime });
      clock.set(new Date(2026, 8, 28, 9));
      await alarm({ name: 'start_scheduled_focus' });
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'break');
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.deepEqual(api.storage.local.data.focusSchedule.handledKeys, ['2026-09-28@09:00']);
      assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, false);
      assert.equal((await send({ type: 'stop_pomodoro', id: 'stale-cycle' })).success, false);
      assert.equal((await send({ type: 'stop_pomodoro', id: cycle.id })).success, true);
      assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
    }, { local: { focusSchedule: scheduledFocusState() } });
  });
});

test('a rejected Stop racing the durable Hardcore Pomodoro start still finishes native protection', async () => {
  const rule = makeFocusRule(301, 'general', { blockURL: 'hardcore.example' });
  await withWorker(async ({ api, send }) => {
    const entered = createDeferred(), release = createDeferred();
    const original = api.storage.local.set.bind(api.storage.local);
    let held = false;
    api.storage.local.set = async (values, callback) => {
      const result = await original(values, callback);
      if (!held && values.focusSession?.focusActive && values.pomodoroSession) {
        held = true; entered.resolve(); await release.promise;
      }
      return result;
    };
    const starting = send({ type: 'start_pomodoro', config: { isHardcore: true } });
    await entered.promise;
    const stopping = send({ type: 'stop_focus_session' });
    release.resolve();
    const [, stopped] = await Promise.all([starting, stopping]);
    assert.equal(stopped.code, 'hardcore_active');
    assert.equal(api.storage.local.data.focusSession.focusActive, true);
    assert.equal(api.storage.local.data.pomodoroSession.phase, 'work');
    assert.equal(api.alarmValues.get('end_focus_session').when, api.storage.local.data.focusSession.focusEndTime);
    assert.equal(api.dynamicRules.some(r => r.id === 301), true);
  }, { local: { rules: [rule], activeRuleListId: 'general' } });
});

test('invalid Pomodoro and stale continuation requests never consume a scheduled occurrence', async () => {
  await withControlledClock(new Date(2026, 8, 28, 8), async clock => {
    await withWorker(async ({ api, send }) => {
      const before = structuredClone(api.storage.local.data.focusSchedule);
      clock.set(new Date(2026, 8, 28, 9, 20));
      assert.equal((await send({ type: 'start_pomodoro', config: { rounds: 0 } })).code, 'invalid_pomodoro');
      assert.equal((await send({ type: 'continue_pomodoro', id: 'stale', completedRounds: 0 })).code, 'pomodoro_changed');
      assert.deepEqual(api.storage.local.data.focusSchedule, before);
    }, { local: { focusSchedule: scheduledFocusState() } });
  });
});

test('Pomodoro loses automatic continuation after Pro logout but retains Free manual continuation', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      assert.equal((await send({ type: 'start_pomodoro', config: { autoContinue: true } })).success, true);
      const work = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(work.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: work.phaseEndTime });
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      assert.equal(rest.phase, 'break');
      assert.equal((await send({ type: 'logout_pro' })).success, true);
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      clock.set(new Date(rest.phaseEndTime));
      await alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime });
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'ready');
      assert.equal(api.storage.local.data.pomodoroSession.autoContinue, false);
      assert.equal(api.storage.local.data.pomodoroSession.completedRounds, 1);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.equal((await send({ type: 'continue_pomodoro', id: work.id, completedRounds: 1 })).success, true);
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'work');
      assert.equal(api.storage.local.data.pomodoroSession.autoContinue, false);
      assert.equal(api.storage.local.data.focusSession.focusEndTime, rest.phaseEndTime + 25 * 60_000);
    });
  });
});

test('a restored Free cycle cannot use a saved automatic-continuation flag to start work', async () => {
  const now = new Date(2026, 10, 20, 9);
  const id = '00000000-0000-4000-8000-000000000099';
  await withControlledClock(now, async () => {
    await withWorker(async ({ api, send, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'ready');
      assert.equal(api.storage.local.data.pomodoroSession.autoContinue, false);
      assert.equal(api.storage.local.data.pomodoroSession.completedRounds, 1);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
      assert.equal((await send({ type: 'continue_pomodoro', id, completedRounds: 1 })).success, true);
      assert.equal(api.storage.local.data.pomodoroSession.autoContinue, false);
    }, { credentials: { isPro: false, licenseKey: null }, local: { pomodoroSession: {
      schemaVersion: 1, id, workMinutes: 25, breakMinutes: 5, longBreakMinutes: 15,
      rounds: 4, autoContinue: true, isHardcore: false, focusMode: 'blacklist',
      phase: 'break', completedRounds: 1, phaseEndTime: now.getTime() - 1000
    } } });
  });
});

test('Hardcore cycle cannot be ended during a break through Stop, replacement, logout or rule deletion', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 3, isHardcore: true } });
      const work = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(work.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: work.phaseEndTime });
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      assert.equal(rest.phase, 'break');
      for (const message of [{ type: 'stop_focus_session' }, { type: 'stop_pomodoro', id: rest.id },
        { type: 'start_focus_session', duration: 25 }, { type: 'start_pomodoro', config: {} }, { type: 'logout_pro' }]) {
        assert.equal((await send(message)).code, 'hardcore_active', message.type);
        assert.deepEqual(api.storage.local.data.pomodoroSession, rest);
        assert.equal(api.storage.local.data.focusSession.focusActive, false);
      }
      const clear = await send({ type: 'rules:clear', payload: {} });
      assert.equal(clear.success, false);
      assert.equal(clear.error.code, 'hardcore_active');
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.equal(api.alarmValues.get('pomodoro_hardcore_end').when, work.hardcoreEndTime);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    });
  });
});

test('Hardcore fixed deadline survives recovery and the final alarm finishes exactly once', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm, startup }) => {
      await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 3, isHardcore: true } });
      const deadline = api.storage.local.data.pomodoroSession.hardcoreEndTime;
      for (let round = 0; round < 3; round++) {
        let cycle = structuredClone(api.storage.local.data.pomodoroSession);
        assert.equal(cycle.hardcoreEndTime, deadline);
        assert.equal(cycle.autoContinue, true);
        clock.set(new Date(cycle.phaseEndTime));
        await alarm({ name: 'end_focus_session', scheduledTime: cycle.phaseEndTime });
        if (round === 2) break;
        cycle = structuredClone(api.storage.local.data.pomodoroSession);
        await startup();
        assert.equal(api.storage.local.data.pomodoroSession.hardcoreEndTime, deadline);
        clock.set(new Date(cycle.phaseEndTime + 500));
        await alarm({ name: 'pomodoro_break_end', scheduledTime: cycle.phaseEndTime });
        assert.equal(api.storage.local.data.pomodoroSession.phase, 'work');
        assert.equal(api.storage.local.data.pomodoroSession.workStartedAt, cycle.phaseEndTime);
      }
      await alarm({ name: 'pomodoro_hardcore_end', scheduledTime: deadline });
      assert.equal(api.storage.local.data.pomodoroSession, null);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 3);
      assert.equal(api.alarmValues.has('pomodoro_hardcore_end'), false);
      assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
    });
  });
});

test('a Hardcore recovery interval clipped by the deadline is not credited as a full interval', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 2, isHardcore: true } });
      const work = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(work.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: work.phaseEndTime });
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(rest.phaseEndTime + 30_000));
      assert.equal((await send({ type: 'continue_pomodoro', id: rest.id, completedRounds: 1 })).success, true);
      assert.equal(api.storage.local.data.focusSession.focusEndTime, work.hardcoreEndTime);
      clock.set(new Date(work.hardcoreEndTime));
      await alarm({ name: 'pomodoro_hardcore_end', scheduledTime: work.hardcoreEndTime });
      assert.equal(api.storage.local.data.pomodoroSession, null);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
    });
  });
});

test('a stale confirmation cannot stop a normal automatic interval that has already begun', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 3, autoContinue: true } });
      let cycle = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(cycle.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: cycle.phaseEndTime });
      cycle = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(cycle.phaseEndTime));
      await alarm({ name: 'pomodoro_break_end', scheduledTime: cycle.phaseEndTime });
      const focus = structuredClone(api.storage.local.data.focusSession);
      assert.equal((await send({ type: 'stop_pomodoro', id: cycle.id, completedRounds: cycle.completedRounds, phase: 'break' })).code, 'pomodoro_changed');
      assert.deepEqual(api.storage.local.data.focusSession, focus);
      await alarm({ name: 'pomodoro_hardcore_end', scheduledTime: Date.now() - 1000 });
      assert.deepEqual(api.storage.local.data.focusSession, focus);
    });
  });
});

test('Hardcore deadline releases overdue waiting without replaying any later work', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm, startup }) => {
      await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 3, isHardcore: true } });
      const work = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(work.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: work.phaseEndTime });
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(rest.phaseEndTime + 61_000));
      await send({ type: 'pomodoro_status' });
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'ready');
      assert.equal((await send({ type: 'stop_focus_session' })).code, 'hardcore_active');
      clock.set(new Date(work.hardcoreEndTime));
      await Promise.all([alarm({ name: 'pomodoro_hardcore_end', scheduledTime: work.hardcoreEndTime }), send({ type: 'pomodoro_status' })]);
      await startup();
      assert.equal(api.storage.local.data.pomodoroSession, null);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
      assert.equal(api.alarmValues.has('pomodoro_hardcore_end'), false);
    });
  });
});

test('Hardcore alarm creation failure rolls back Focus and the cycle together', async () => {
  await withWorker(async ({ api, send }) => {
    const create = api.alarms.create;
    api.alarms.create = (name, info) => {
      if (name === 'pomodoro_hardcore_end') throw new Error('deadline alarm unavailable');
      return create(name, info);
    };
    const response = await send({ type: 'start_pomodoro', config: { isHardcore: true } });
    assert.equal(response.success, false);
    assert.equal(api.storage.local.data.focusSession.focusActive, false);
    assert.equal(api.storage.local.data.pomodoroSession, null);
    assert.equal(api.alarmValues.has('end_focus_session'), false);
    assert.equal(api.storage.local.data.statistics?.successfulFocusSessions || 0, 0);
  });
});

test('Stop racing a durable automatic Hardcore continuation preserves both alarms and native blocking', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 3, isHardcore: true } });
      const first = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(first.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime });
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      const entered = createDeferred(), release = createDeferred();
      const write = api.storage.local.set.bind(api.storage.local);
      let held = false;
      api.storage.local.set = async (values, callback) => {
        const result = await write(values, callback);
        if (!held && values.focusSession?.focusActive && values.pomodoroSession?.completedRounds === 1) {
          held = true; entered.resolve(); await release.promise;
        }
        return result;
      };
      clock.set(new Date(rest.phaseEndTime));
      const continuing = alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime });
      await entered.promise;
      const stopping = send({ type: 'stop_pomodoro', id: first.id });
      release.resolve();
      const [, response] = await Promise.all([continuing, stopping]);
      assert.equal(response.code, 'hardcore_active');
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
      assert.equal(api.storage.local.data.pomodoroSession.phase, 'work');
      assert.equal(api.storage.local.data.pomodoroSession.hardcoreEndTime, first.hardcoreEndTime);
      assert.equal(api.alarmValues.get('end_focus_session').when, api.storage.local.data.focusSession.focusEndTime);
      assert.equal(api.alarmValues.get('pomodoro_hardcore_end').when, first.hardcoreEndTime);
      assert.ok(api.dynamicRules.length > 0);
    }, { local: { rules: [makeFocusRule(411, 'general', { blockURL: 'guarded.example' })], activeRuleListId: 'general' } });
  });
});

test('a definitive license expiry releases Hardcore on a break while a manual logout cannot', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      await send({ type: 'start_pomodoro', config: { workMinutes: 1, breakMinutes: 1, rounds: 3, isHardcore: true } });
      const first = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(first.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime });
      assert.equal((await send({ type: 'logout_pro' })).code, 'hardcore_active');
      api.setFetchHandler(async () => ({ ok: true, status: 200, json: async () => ({ isPro: false, expiryDate: '2026-11-19' }) }));
      await send({ type: 'force_sync' });
      assert.equal(api.storage.sync.data.credentials.isPro, false);
      assert.equal(api.storage.local.data.pomodoroSession.isHardcore, false);
      assert.equal(api.storage.local.data.pomodoroSession.autoContinue, false);
      assert.equal(api.alarmValues.has('pomodoro_hardcore_end'), false);
      assert.equal((await send({ type: 'stop_pomodoro', id: first.id })).success, true);
    });
  });
});

test('a new worker recreates the saved Hardcore deadline without extending the cycle', async () => {
  let saved, credentials, deadline;
  await withWorker(async ({ api, send }) => {
    await send({ type: 'start_pomodoro', config: { isHardcore: true } });
    saved = structuredClone(api.storage.local.data);
    credentials = structuredClone(api.storage.sync.data.credentials);
    deadline = saved.pomodoroSession.hardcoreEndTime;
  });
  await withWorker(async ({ api, send, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.pomodoroSession.hardcoreEndTime, deadline);
    assert.equal(api.alarmValues.get('pomodoro_hardcore_end').when, deadline);
    assert.equal((await send({ type: 'stop_focus_session' })).code, 'hardcore_active');
  }, { local: saved, credentials });
});

test('explicitly skipping a Hardcore break shortens the saved end time and rearms its alarm', async () => {
  await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
    await withWorker(async ({ api, send, alarm }) => {
      await send({ type: 'start_pomodoro', config: { isHardcore: true } });
      const first = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(first.phaseEndTime));
      await alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime });
      const rest = structuredClone(api.storage.local.data.pomodoroSession);
      clock.set(new Date(rest.phaseEndTime - 3 * 60_000));
      assert.equal((await send({ type: 'continue_pomodoro', id: rest.id, completedRounds: 1 })).success, true);
      const next = api.storage.local.data.pomodoroSession;
      assert.equal(next.hardcoreEndTime, first.hardcoreEndTime - 3 * 60_000);
      assert.equal(api.alarmValues.get('pomodoro_hardcore_end').when, next.hardcoreEndTime);
      assert.equal(api.storage.local.data.focusSession.focusEndTime, Date.now() + 25 * 60_000);
      assert.equal((await send({ type: 'stop_focus_session' })).code, 'hardcore_active');
    });
  });
});
for (const hardcore of [false, true]) {
  test(`Pomodoro committed auto-continuation survives a rejected stale End (Hardcore: ${hardcore})`,
    { timeout: 5000 }, async () => {
      await withControlledClock(new Date(2026, 10, 20, 9), async clock => {
        await withWorker(async ({ api, send, alarm }) => {
          assert.equal((await send({ type: 'start_pomodoro', config: {
            workMinutes: 1, breakMinutes: 1, rounds: 3, autoContinue: true, isHardcore: hardcore
          } })).success, true);
          const first = structuredClone(api.storage.local.data.pomodoroSession);
          clock.set(new Date(first.phaseEndTime));
          await alarm({ name: 'end_focus_session', scheduledTime: first.phaseEndTime });
          const rest = structuredClone(api.storage.local.data.pomodoroSession);
          const entered = createDeferred(), release = createDeferred();
          const set = api.storage.local.set.bind(api.storage.local);
          let held = false;
          api.storage.local.set = async values => {
            const result = await set(values);
            if (!held && values.pomodoroSession?.phase === 'ready') {
              held = true; entered.resolve(); await release.promise;
            }
            return result;
          };
          clock.set(new Date(rest.phaseEndTime));
          const advancing = alarm({ name: 'pomodoro_break_end', scheduledTime: rest.phaseEndTime });
          let stopping;
          try {
            await entered.promise;
            stopping = send({ type: 'stop_pomodoro', id: rest.id, phase: 'break',
              completedRounds: rest.completedRounds });
          } finally { release.resolve(); }
          await advancing;
          assert.equal((await stopping).code, hardcore ? 'hardcore_active' : 'pomodoro_changed');
          const next = api.storage.local.data.pomodoroSession;
          assert.equal(next.phase, 'work');
          assert.equal(next.completedRounds, 1);
          assert.equal(next.hardcoreEndTime, first.hardcoreEndTime);
          assert.equal(api.storage.local.data.focusSession.focusActive, true);
          assert.equal(api.alarmValues.get('end_focus_session').when, next.phaseEndTime);
          assert.equal(api.alarmValues.has('pomodoro_break_end'), false);
          await send({ type: 'pomodoro_status' });
          await alarm({ name: 'update_scheduled_rules' });
          assert.equal(api.storage.local.data.pomodoroSession.phase, 'work');
          assert.equal(api.storage.local.data.statistics.successfulFocusSessions, 1);
        });
      });
    });
}

for (const interrupt of ['stale_end', 'normal_focus_start', 'valid_stop']) {
  for (const rejectDnr of [false, true]) {
    test(`Pomodoro committed activation finishes or rolls back before ${interrupt} (DNR failure: ${rejectDnr})`,
      { timeout: 5000 }, async () => {
        const rule = makeFocusRule(41, 'general', { blockURL: 'focus-only.example' });
        rule.assignments[0].disabledByUser = true;
        await withWorker(async ({ api, send, alarm }) => {
          await alarm({ name: 'update_scheduled_rules' });
          assert.deepEqual(api.dynamicRules, []);
          const entered = createDeferred(), release = createDeferred();
          const set = api.storage.local.set.bind(api.storage.local);
          let held = false;
          api.storage.local.set = async values => {
            const result = await set(values);
            if (!held && values.focusSession?.focusActive && values.pomodoroSession) {
              held = true; entered.resolve(); await release.promise;
            }
            return result;
          };
          if (rejectDnr) {
            const update = api.declarativeNetRequest.updateDynamicRules;
            api.declarativeNetRequest.updateDynamicRules = async change => {
              if (change.addRules.some(item => item.id === 41)) throw new Error('synthetic activation refusal');
              return update(change);
            };
          }
          const starting = send({ type: 'start_pomodoro', config: {} });
          let queued;
          try {
            await entered.promise;
            queued = send(interrupt === 'stale_end'
              ? { type: 'stop_pomodoro', id: '00000000-0000-4000-8000-000000000099',
                phase: 'work', completedRounds: 0 }
              : interrupt === 'valid_stop' ? { type: 'stop_focus_session' }
                : { type: 'start_focus_session', duration: 25 });
          } finally { release.resolve(); }
          const startResult = await starting;
          const later = await queued;
          if (rejectDnr) {
            assert.equal(startResult.success, false);
            assert.equal(api.storage.local.data.focusSession.focusActive, false);
            assert.equal(api.storage.local.data.pomodoroSession ?? null, null);
            assert.equal(api.alarmValues.has('end_focus_session'), false);
            assert.deepEqual(api.dynamicRules, []);
          } else if (interrupt === 'valid_stop') {
            assert.equal(startResult.success, true);
            assert.equal(later.success, true);
            assert.equal(api.storage.local.data.focusSession.focusActive, false);
            assert.equal(api.alarmValues.has('end_focus_session'), false);
            assert.deepEqual(api.dynamicRules, []);
          } else {
            assert.equal(startResult.success, true);
            assert.equal(later.code, 'pomodoro_changed');
            const cycle = api.storage.local.data.pomodoroSession;
            assert.equal(cycle.phase, 'work');
            assert.equal(api.storage.local.data.focusSession.focusActive, true);
            assert.equal(api.alarmValues.get('end_focus_session').when, cycle.phaseEndTime);
            assert.deepEqual(api.dynamicRules.map(item => item.id), [41]);
          }
        }, { local: { rules: [rule], activeRuleListId: 'general' } });
      });
  }
}

test('DNR health records bounded repeat observations and recovery across a worker restart',
  { timeout: 5000 }, async () => {
    await withControlledClock(new Date(2026, 10, 27, 9), async clock => {
      let persisted;
      await withWorker(async ({ api, alarm, send }) => {
        api.declarativeNetRequest.getDynamicRules = async () => { throw new Error('synthetic DNR read refusal'); };
        await alarm({ name: 'update_scheduled_rules' });
        const count = name => Object.values(api.storage.local.data.telemetryBuckets || {})
          .reduce((sum, bucket) => sum + (bucket.counters?.[name] || 0), 0);
        assert.equal(count('dnr_sync_failure_observed'), 1);
        const first = structuredClone(api.storage.local.data.diagnosticState.dnrSyncHealth);
        assert.equal(first.active, true);
        assert.deepEqual(first.lastFailureTriggers, ['minute_alarm']);
        clock.set(new Date(clock.now().getTime() + 60_000));
        await alarm({ name: 'update_scheduled_rules' });
        assert.equal(count('dnr_sync_failure_observed'), 1);
        assert.deepEqual(api.storage.local.data.diagnosticState.dnrSyncHealth, first);
        clock.set(new Date(clock.now().getTime() + 14 * 60_000));
        await alarm({ name: 'update_scheduled_rules' });
        assert.equal(count('dnr_sync_failure_observed'), 2);
        const report = await send({ type: 'diagnostics:getReport' });
        assert.equal(report.report.dnr.health.observations, 2);
        persisted = structuredClone(api.storage.local.data);
      }, { local: { telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
      await withWorker(async ({ api, alarm }) => {
        clock.set(new Date(clock.now().getTime() + 60_000));
        await alarm({ name: 'update_scheduled_rules' });
        const health = api.storage.local.data.diagnosticState.dnrSyncHealth;
        assert.equal(health.active, false);
        assert.equal(health.observations, 2);
        assert.equal(health.lastRecoveryDurationMs, 16 * 60_000);
        assert.deepEqual(health.recoveryTriggers, ['minute_alarm']);
        const count = name => Object.values(api.storage.local.data.telemetryBuckets || {})
          .reduce((sum, bucket) => sum + (bucket.counters?.[name] || 0), 0);
        assert.equal(count('dnr_sync_recovered'), 1);
        await alarm({ name: 'update_scheduled_rules' });
        assert.equal(count('dnr_sync_recovered'), 1);
        assert.equal(api.storage.local.data.diagnosticState.lastDnrSync.success, true);
      }, { local: persisted, supportsWindows: false });
    });
  });
test('a delayed missing-credentials read cannot overwrite a committed Pro activation',
  { timeout: 5000 }, async () => {
    await withWorker(async ({ api, send }) => {
      delete api.storage.sync.data.credentials;
      const entered = createDeferred(), release = createDeferred();
      const get = api.storage.sync.get.bind(api.storage.sync);
      let paused = false;
      api.storage.sync.get = async (keys, callback) => {
        const snapshot = await get(keys, callback);
        if (!paused && Array.isArray(keys) && keys.includes('credentials')) {
          paused = true; entered.resolve(); await release.promise;
        }
        return snapshot;
      };
      const reading = send({ type: 'check_pro_status' });
      try {
        await entered.promise;
        assert.equal((await send({ type: 'activate_pro_license', licenseKey: 'BD-NEW-VALID-KEY' })).success, true);
        assert.equal(api.storage.sync.data.credentials.isPro, true);
      } finally { release.resolve(); }
      await reading;
      assert.equal(api.storage.sync.data.credentials.isPro, true);
      assert.equal(api.storage.sync.data.credentials.licenseKey, 'BD-NEW-VALID-KEY');
      assert.equal(Number.isNaN(Date.parse(api.storage.sync.data.credentials.installationDate)), false);
    });
  });

for (const type of ['start_focus_session', 'start_pomodoro']) {
  test(`early ${type} preserves browser protection until sync rules are prepared`,
    { timeout: 5000 }, async () => {
      const entered = createDeferred(), release = createDeferred();
      const rule = makeFocusRule(41, 'general', { blockURL: 'legacy-focus.example' });
      let reads = 0;
      await withWorker(async ({ api, send, startup }) => {
        const initializing = startup();
        await entered.promise;
        let settled = false;
        const starting = send(type === 'start_pomodoro' ? { type, config: {} } : { type, duration: 25 });
        starting.then(() => { settled = true; });
        try {
          for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
          assert.equal(settled, false, 'Start must not acknowledge an empty pre-migration rule snapshot');
          assert.equal(api.storage.local.data.focusSession.focusActive, false);
          assert.deepEqual(api.dynamicRules.map(item => item.id), [41]);
        } finally { release.resolve(); await initializing; }
        assert.equal((await starting).success, true);
        assert.equal(reads, 1, 'concurrent startup and Start share the prepared rule state');
        assert.equal(api.storage.local.data.focusSession.focusActive, true);
        assert.deepEqual(api.dynamicRules.map(item => item.id), [41]);
        assert.equal(api.alarmValues.has('end_focus_session'), true);
      }, {
        local: { rules: [], activeRuleListId: 'general', is_migrated_to_local: false, lastCheck: Date.now() },
        configureApi(api) {
          api.storage.sync.data.rules = [rule];
          api.dynamicRules = [{ id: 41, priority: 1, action: { type: 'block' },
            condition: { urlFilter: '||legacy-focus.example', resourceTypes: ['main_frame'] } }];
          const get = api.storage.sync.get.bind(api.storage.sync);
          api.storage.sync.get = (keys, callback) => {
            if (keys === 'rules') { reads++; entered.resolve(); return release.promise.then(() => get(keys, callback)); }
            return get(keys, callback);
          };
        }
      });
    });
}

test('failed initial rule preparation preserves DNR and permits the next Start to retry',
  { timeout: 5000 }, async () => {
    let unavailable = true;
    const rule = makeFocusRule(41, 'general', { blockURL: 'legacy-retry.example' });
    await withWorker(async ({ api, send }) => {
      const failed = await send({ type: 'start_focus_session', duration: 25 });
      assert.equal(failed.success, false);
      assert.equal(api.storage.local.data.focusSession.focusActive, false);
      assert.equal(api.alarmValues.has('end_focus_session'), false);
      assert.deepEqual(api.dynamicRules.map(item => item.id), [41]);
      unavailable = false;
      assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
      assert.deepEqual(api.dynamicRules.map(item => item.id), [41]);
      assert.equal(api.storage.local.data.focusSession.focusActive, true);
    }, {
      local: { rules: [], activeRuleListId: 'general', is_migrated_to_local: false },
      configureApi(api) {
        api.storage.sync.data.rules = [rule];
        api.dynamicRules = [{ id: 41, priority: 1, action: { type: 'block' },
          condition: { urlFilter: '||legacy-retry.example', resourceTypes: ['main_frame'] } }];
        const get = api.storage.sync.get.bind(api.storage.sync);
        api.storage.sync.get = (keys, callback) => {
          if (keys === 'rules' && unavailable) return Promise.reject(new Error('synthetic rules migration read failure'));
          return get(keys, callback);
        };
      }
    });
  });
test('a permitted Whitelist tab waits for initial rules without being closed',
  { timeout: 5000 }, async () => {
    const entered = createDeferred(), release = createDeferred();
    const rule = makeFocusRule(41, 'general', { blockURL: 'allowed-startup.example', isWhitelist: true });
    await withWorker(async ({ api, startup }) => {
      const initializing = startup(); await entered.promise;
      const tab = { id: 77, active: true, url: 'https://allowed-startup.example/page' };
      api.tabs.values.push(tab);
      const updating = api.tabs.onUpdated.listeners[0](tab.id, { url: tab.url }, tab);
      try {
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(api.removedTabs, []);
      } finally { release.resolve(); await initializing; }
      await updating;
      assert.deepEqual(api.removedTabs, []);
      assert.equal(api.storage.local.data.rules[0].isWhitelist, true);
    }, {
      local: { rules: [], is_migrated_to_local: false, activeRuleListId: 'general', lastCheck: Date.now(),
        focusSession: { focusActive: true, focusEndTime: Date.now() + 600_000,
          isHardcore: true, focusMode: 'whitelist' } },
      configureApi(api) {
        api.storage.sync.data.rules = [rule];
        const get = api.storage.sync.get.bind(api.storage.sync);
        api.storage.sync.get = (keys, callback) => {
          if (keys === 'rules') { entered.resolve(); return release.promise.then(() => get(keys, callback)); }
          return get(keys, callback);
        };
      }
    });
  });

test('a deliberately empty migrated rule set does not restore old sync rules', async () => {
  await withWorker(async ({ api, send }) => {
    assert.equal((await send({ type: 'start_focus_session', duration: 25 })).success, true);
    assert.deepEqual(api.storage.local.data.rules, []);
    assert.deepEqual(api.dynamicRules, []);
  }, {
    local: { rules: [], activeRuleListId: 'general', is_migrated_to_local: true },
    configureApi(api) { api.storage.sync.data.rules = [makeFocusRule(41, 'general')]; }
  });
});
test('startup rule preparation failure preserves spent usage until migration can retry',
  { timeout: 5000 }, async () => {
    let unavailable = true;
    const rule = makeDailyLimitRule(41, 'general', { blockURL: 'legacy-budget.example', minutes: 1 });
    const usage = { version: 1, date: getLocalDateKey(), usageSeconds: { '41': 60 }, lastSample: null };
    await withWorker(async ({ api, startup }) => {
      await startup();
      assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
      assert.deepEqual(api.dynamicRules.map(item => item.id), [41]);
      unavailable = false;
      await startup();
      assert.equal(api.storage.local.data.dailyRuleUsage.usageSeconds['41:general'], 60);
      assert.deepEqual(api.dynamicRules.map(item => item.id), [41]);
    }, {
      local: { rules: [], activeRuleListId: 'general', is_migrated_to_local: false,
        dailyRuleUsage: usage, lastCheck: Date.now() },
      configureApi(api) {
        api.storage.sync.data.rules = [rule];
        api.dynamicRules = [{ id: 41, priority: 1, action: { type: 'block' },
          condition: { urlFilter: '||legacy-budget.example', resourceTypes: ['main_frame'] } }];
        const get = api.storage.sync.get.bind(api.storage.sync);
        api.storage.sync.get = (keys, callback) => {
          if (keys === 'rules' && unavailable) return Promise.reject(new Error('synthetic initial rules read failure'));
          return get(keys, callback);
        };
      }
    });
  });


test('redirect worker counts one hop per document and one terminal server-cycle block', async () => {
  await withRedirectWorker(async ({ api, send, sender, records, StatisticsManager }) => {
    sender.documentId = 'document-initial';
    const initialBlocked = api.storage.local.data.statistics?.totalBlocked || 0;
    const [first, duplicate] = await Promise.all([send({ type: 'record_redirect' }, sender), send({ type: 'record_redirect' }, sender)]);
    assert.equal(first.success, true); assert.equal(duplicate.success, true);
    assert.equal(records.length, 1);
    sender.documentId = 'server-return';
    assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false });
    assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false });
    await StatisticsManager.mutationTail;
    assert.equal(records.length, 1);
    assert.equal(api.storage.local.data.statistics.totalBlocked, initialBlocked + 1);
    const blocked = api.runtime.getURL('blocked.html');
    api.tabs.values = [{ id: 4, url: blocked, status: 'complete' }];
    await api.tabs.onUpdated.listeners[0](4, { status: 'complete' }, api.tabs.values[0]);
    api.tabs.values[0].url = sender.url; sender.documentId = 'manual-retry';
    assert.equal((await send({ type: 'record_redirect' }, sender)).success, true);
    assert.equal(records.length, 2);
  });
});


test('redirect worker cancels an obsolete request without replacing a newer pending navigation', async () => {
  await withRedirectWorker(async ({ api, send, sender, records }) => {
    api.tabs.values[0].pendingUrl = 'https://newer.example/';
    assert.deepEqual(await send({ type: 'record_redirect' }, sender), { success: false, obsolete: true });
    assert.deepEqual(records, []);
    assert.equal(api.storage.local.data.statistics?.totalBlocked || 0, 0);
  });
});


for (const phase of ['dnr-read', 'tab-read', 'checkpoint']) test(`a loading event cancels redirect authorization during ${phase} without pendingUrl`, async () => {
  await withRedirectWorker(async ({ api, send, sender, records }) => {
    const entered = createDeferred(), release = createDeferred();
    const [object, method] = phase === 'dnr-read' ? [api.declarativeNetRequest, 'getDynamicRules'] :
      phase === 'tab-read' ? [api.tabs, 'get'] : [api.storage.session, 'set'];
    const original = object[method]; let claimed = false;
    object[method] = async function(...args) {
      const value = await original.apply(this, args);
      if (!claimed) { claimed = true; entered.resolve(); await release.promise; }
      return value;
    };
    const usage = structuredClone(api.storage.local.data.dailyRuleUsage);
    const response = send({ type: 'record_redirect' }, sender);
    try {
      await entered.promise;
      assert.equal(Object.hasOwn(api.tabs.values[0], 'pendingUrl'), false);
      await api.tabs.onUpdated.listeners[0](4, { status: 'loading' }, { ...api.tabs.values[0], status: 'loading' });
      release.resolve();
      assert.deepEqual(await response, { success: false, obsolete: true });
      assert.deepEqual(records, []);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage, 'loading does not create another accounting sample');
      assert.equal(api.storage.local.data.statistics?.totalBlocked || 0, 0);
    } finally { release.resolve(); object[method] = original; await response; }
  }, { session: phase === 'checkpoint' });
});

for (const change of ['other-tab-loading', 'same-tab-complete']) test(`redirect navigation epochs preserve a valid authorization across ${change}`, async () => {
  await withRedirectWorker(async ({ api, send, sender, records, target }) => {
    const entered = createDeferred(), release = createDeferred(), original = api.declarativeNetRequest.getDynamicRules;
    api.declarativeNetRequest.getDynamicRules = async function(...args) {
      const value = await original.apply(this, args); entered.resolve(); await release.promise; return value;
    };
    const response = send({ type: 'record_redirect' }, sender);
    try {
      await entered.promise;
      const id = change === 'other-tab-loading' ? 99 : 4;
      await api.tabs.onUpdated.listeners[0](id, { status: change === 'other-tab-loading' ? 'loading' : 'complete' },
        { id, url: sender.url, active: false });
      release.resolve();
      assert.deepEqual(await response, { success: true, to: target });
      assert.equal(records.length, 1);
    } finally { release.resolve(); api.declarativeNetRequest.getDynamicRules = original; await response; }
  });
});

test('a closed redirect response channel cannot cause an unhandled failure or count an undelivered redirect', async () => {
  await withRedirectWorker(async ({ api, sender, records }) => {
    api.runtime.onMessage.listeners[0]({ type: 'record_redirect' }, sender, () => { throw Error('Response channel closed'); });
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(records, []);
  });
});


for (const outcome of ['closed', 'live-denied', 'read-denied', 'superseded', 'removed-event']) {
  test('SPA native update race preserves blocking state and classifies failure: ' + outcome, async () => {
    const url = 'https://restricted.example/feed';
    await withWorker(async ({ api, alarm }) => {
      await alarm({ name: 'update_scheduled_rules' });
      const rules = structuredClone(api.storage.local.data.rules);
      const before = structuredClone(api.dynamicRules);
      const usage = structuredClone(api.storage.local.data.dailyRuleUsage);
      const tab = { id: 9001, url, active: false, status: 'loading', windowId: 1 };
      api.tabs.values = [tab];
      const get = api.tabs.get.bind(api.tabs);
      let attempts = 0, after = false;
      api.tabs.get = async id => {
        if (after && outcome === 'closed') throw new Error('Invalid tab ID: 9001');
        if (after && outcome === 'read-denied') throw new Error('Permission denied');
        return get(id);
      };
      api.tabs.update = async () => {
        attempts++;
        after = true;
        if (outcome === 'closed' || outcome === 'removed-event') api.tabs.values = [];
        if (outcome === 'removed-event') await api.tabs.onRemoved.listeners[0](9001);
        if (outcome === 'superseded') tab.url = 'https://allowed.example/';
        throw new Error('Native update refused https://private.invalid/');
      };
      await withMutedErrors(() => api.tabs.onUpdated.listeners[0](9001, { url }, { ...tab }));
      assert.equal(attempts, 1);
      assert.deepEqual(api.dynamicRules, before);
      assert.deepEqual(api.storage.local.data.rules, rules);
      assert.deepEqual(api.storage.local.data.dailyRuleUsage, usage);
      const errors = Object.values(api.storage.local.data.telemetryBuckets || {})
        .flatMap(bucket => bucket.errors || []).filter(e => e.operation === 'tab_updated');
      assert.deepEqual(errors.map(e => [e.fingerprint,e.count]),
        ['live-denied','read-denied'].includes(outcome)
          ? [['worker:tab_updated_spa_failed:tab_updated:error',1]] : []);
      assert.doesNotMatch(JSON.stringify(errors), /private|restricted|9001/);
    }, { local: { activeRuleListId: 'general', rules: [makeFocusRule(901,'general',{blockURL:'restricted.example'})],
      telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
  });
}

test('DNR getDynamicRules rejection preserves native rules and existing consent-aware recovery', async () => {
  const original = makeFocusRule(901, 'general', { blockURL: 'keep.example' });
  await withWorker(async ({ api, alarm }) => {
    await alarm({ name: 'update_scheduled_rules' });
    const before = structuredClone(api.dynamicRules);
    assert.deepEqual(before.map(r => r.id), [901]);
    const get = api.declarativeNetRequest.getDynamicRules;
    const updateCount = api.dnrUpdates.length;
    api.declarativeNetRequest.getDynamicRules = async () => { throw new Error('An unexpected error occurred'); };
    await alarm({ name: 'update_scheduled_rules' });
    await alarm({ name: 'update_scheduled_rules' });
    assert.deepEqual(api.dynamicRules, before);
    assert.equal(api.dnrUpdates.length, updateCount);
    assert.deepEqual(api.storage.local.data.rules, [original]);
    const errors = Object.values(api.storage.local.data.telemetryBuckets || {}).flatMap(b => b.errors || []);
    assert.equal(errors.find(e => e.fingerprint === 'dnr:sync_rules_read_failed:update_dynamic_rules:error')?.count, 1);
    api.declarativeNetRequest.getDynamicRules = get;
    await alarm({ name: 'update_scheduled_rules' });
    assert.equal(api.storage.local.data.diagnosticState.dnrSyncHealth.active, false);
    assert.deepEqual(api.dynamicRules, before);
  }, { local: { activeRuleListId: 'general', rules: [original],
    telemetryConsent: { version: 1, enabled: true, decidedAt: 1 } }, supportsWindows: false });
});

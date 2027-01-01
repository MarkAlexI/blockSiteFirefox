import { findBestMatchingRule } from './urlRuleMatcher.js';
import {
  getAssignmentUsageKey,
  getRuleAssignment,
  parseAssignmentUsageKey
} from './ruleAssignments.js';
import { getDailyLimitSeconds } from './blockingMode.js';
import { getTrackableDailyLimitAssignments } from './ruleActivation.js';
import { getLocalDateKey, MAX_ACCOUNTING_GAP_MS } from './dailyLimitManager.js';

export const DAILY_LIMIT_VISIBILITY_MESSAGE = 'daily-limit:visibility';

// Runs in the extension's isolated top-frame world. Observe only native page
// transitions; no timer, page URL, content, or remote telemetry is involved.
export function readAndObserveDailyLimitVisibility() {
  const read = () => ({ visibilityState: document.visibilityState,
    hidden: document.hidden === true,
    hasFocus: typeof document.hasFocus === 'function' ? document.hasFocus() : null });
  const api = globalThis.browser || globalThis.chrome;
  const key = '__blockDistractionDailyLimitVisibilityV1';
  const isAlive = () => {
    try { return Boolean(api?.runtime?.id); }
    catch { return false; }
  };
  if (!globalThis[key] && isAlive() && typeof api?.runtime?.sendMessage === 'function' &&
      typeof document.addEventListener === 'function') {
    let active = true;
    const stop = () => {
      if (!active) return;
      active = false;
      document.removeEventListener('visibilitychange', changed);
      if (globalThis[key]?.changed === changed) delete globalThis[key];
    };
    const failed = error => {
      // A missing receiver can recover; a lost extension context cannot.
      if (!isAlive() || /extension context invalidated/i.test(error?.message || '')) stop();
    };
    const changed = event => {
      if (!active || !event.isTrusted) return;
      if (!isAlive()) { stop(); return; }
      const state = document.visibilityState;
      if (!['visible', 'hidden'].includes(state)) return;
      try {
        void Promise.resolve(api.runtime.sendMessage({ type: 'daily-limit:visibility',
          visibilityState: state, observedAt: Date.now() })).catch(failed);
      } catch (error) { failed(error); }
    };
    document.addEventListener('visibilitychange', changed);
    globalThis[key] = { changed };
  }
  return read();
}

export function isDailyLimitVisibilitySender(message, sender, runtimeApi) {
  if (message?.type !== DAILY_LIMIT_VISIBILITY_MESSAGE ||
      !['visible', 'hidden'].includes(message.visibilityState) ||
      !Number.isSafeInteger(message.observedAt) || message.observedAt <= 0 ||
      !runtimeApi?.id || sender?.id !== runtimeApi.id || sender?.frameId !== 0 ||
      !Number.isInteger(sender?.tab?.id) || sender.tab.id < 0) return false;
  try { return ['http:', 'https:'].includes(new URL(sender.url).protocol); }
  catch { return false; }
}

export const DAILY_LIMIT_DEADLINE_ALARM = 'daily_limit_deadline';
const LAST_VISIBLE_SAMPLE_KEY = 'dailyLimitLastVisibleSampleV1';

const SEGMENT_BOUNDARY_REASONS = new Set([
  'tab_url_changed',
  'tab_activated',
  'tab_created',
  'rules_intent',
  'visibility_hidden'
]);


function firstFiniteUsage(...values) {
  for (const value of values) {
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return number;
  }
  return 0;
}

function normalizeVisibilityProbeResult(results) {
  if (!Array.isArray(results)) return null;
  for (const item of results) {
    const result = item?.result;
    if (!result || typeof result !== 'object') continue;
    const visibilityState = typeof result.visibilityState === 'string'
      ? result.visibilityState
      : null;
    const hidden = typeof result.hidden === 'boolean' ? result.hidden : null;
    const hasFocus = typeof result.hasFocus === 'boolean' ? result.hasFocus : null;
    if (visibilityState || hidden !== null || hasFocus !== null) {
      return { visibilityState, hidden, hasFocus };
    }
  }
  return null;
}

export function createDailyLimitTracker({
  tabsApi,
  windowsApi,
  requiresWindowFocus = () => true,
  sessionStorage,
  scriptingApi,
  alarmsApi,
  getRules,
  getRuleListState,
  getFocusSessionState,
  dailyLimitManager,
  dnrSynchronizer,
  getStateGeneration = () => 0,
  ensureStateReady = null,
  getNow = () => new Date(),
  logger
}) {
  let operationTail = Promise.resolve();
  let scheduledDeadlineAt = null;
  let lastVisibleSample = null;

  let debugState = {
    lastReason: null,
    lastSampleAt: null,
    resolution: 'not_sampled',
    activeRuleId: null,
    activeAssignmentListIds: [],
    tabId: null,
    windowId: null,
    visibilityState: null,
    visibilitySource: null,
    documentHasFocus: null,
    addedSeconds: 0,
    currentUsageSeconds: 0,
    errorName: null
  };

  function enqueueOperation(task) {
    const result = operationTail.then(task, task);
    operationTail = result.catch(() => {});
    return result;
  }

  async function clearDeadlineAlarm() {
    scheduledDeadlineAt = null;
    if (typeof alarmsApi?.clear !== 'function') return;
    try {
      await alarmsApi.clear(DAILY_LIMIT_DEADLINE_ALARM);
    } catch (error) {
      logger?.info?.('Daily limit deadline alarm could not be cleared:', error);
    }
  }

  async function scheduleDeadlineAlarm(context, result, now) {
    if (
      context.status !== 'matched' ||
      !context.rule ||
      context.assignments.length === 0 ||
      typeof alarmsApi?.create !== 'function'
    ) {
      await clearDeadlineAlarm();
      return;
    }

    let earliestDeadline = null;
    for (const assignment of context.assignments) {
      const key = getAssignmentUsageKey(context.rule.id, assignment.listId);
      const limitSeconds = getDailyLimitSeconds(assignment);
      if (!key || limitSeconds === null) continue;

      const usageSeconds = firstFiniteUsage(
        result.state?.usageSeconds?.[key],
        result.usageUpdates?.[key]?.currentUsageSeconds,
        context.usageSeconds?.[key]
      );
      const remainderMs = Number(result.state?.usageRemaindersMs?.[key]) || 0;
      const remainingSeconds = limitSeconds - usageSeconds - remainderMs / 1000;
      if (remainingSeconds <= 0) continue;

      const deadline = now.getTime() + remainingSeconds * 1000;
      if (earliestDeadline === null || deadline < earliestDeadline) {
        earliestDeadline = deadline;
      }
    }

    if (earliestDeadline === null) {
      await clearDeadlineAlarm();
      return;
    }

    if (scheduledDeadlineAt !== null && Math.abs(scheduledDeadlineAt - earliestDeadline) < 1000) {
      return;
    }

    try {
      await alarmsApi.create(DAILY_LIMIT_DEADLINE_ALARM, { when: earliestDeadline });
      scheduledDeadlineAt = earliestDeadline;
    } catch (error) {
      scheduledDeadlineAt = null;
      logger?.info?.('Daily limit deadline alarm could not be scheduled:', error);
    }
  }

  async function resolveCandidateTab(tabHint = null) {
    // `active` is per-window: an unfocused normal window can also have a
    // visible active document. Native tab events from it must not replace the
    // foreground segment. Resolve foreground identity before accepting a hint.
    const tabs = await tabsApi.query({
      active: true,
      lastFocusedWindow: true
    });
    const current = Array.isArray(tabs)
      ? (tabs.find(tab => tab?.active === true && tab?.url) || null)
      : null;
    if (
      current && tabHint?.active === true && tabHint?.url &&
      tabHint.id === current.id && tabHint.windowId === current.windowId
    ) {
      // Preserve the event URL for this same foreground tab; the async query
      // may see a subsequent URL change while this sample is queued.
      return tabHint;
    }
    return current;
  }

  async function probePageVisibility(tab) {
    if (!Number.isInteger(tab?.id)) {
      return {
        visible: false,
        status: 'visibility_probe_unavailable',
        visibilityState: null,
        visibilitySource: 'missing_tab_id',
        documentHasFocus: null,
        errorName: null
      };
    }

    if (typeof scriptingApi?.executeScript !== 'function') {
      return {
        visible: false,
        status: 'visibility_probe_unavailable',
        visibilityState: null,
        visibilitySource: 'scripting_unavailable',
        documentHasFocus: null,
        errorName: null
      };
    }

    try {
      const results = await scriptingApi.executeScript({
        target: { tabId: tab.id },
        func: readAndObserveDailyLimitVisibility
      });
      const probe = normalizeVisibilityProbeResult(results);
      if (!probe || typeof probe.visibilityState !== 'string') {
        return {
          visible: false,
          status: 'visibility_probe_failed',
          visibilityState: null,
          visibilitySource: 'document_visibility',
          documentHasFocus: probe?.hasFocus ?? null,
          errorName: 'NoVisibilityResult'
        };
      }

      const visible = probe.visibilityState === 'visible' && probe.hidden !== true;
      return {
        visible,
        status: visible ? 'visible' : 'page_hidden',
        visibilityState: probe.visibilityState,
        visibilitySource: 'document_visibility',
        documentHasFocus: probe.hasFocus,
        errorName: null
      };
    } catch (error) {
      logger?.info?.('Daily limit page visibility probe failed:', error);
      return {
        visible: false,
        status: 'visibility_probe_failed',
        visibilityState: null,
        visibilitySource: 'scripting_execute_script',
        documentHasFocus: null,
        errorName: error?.name || 'Error'
      };
    }
  }

  async function resolveActiveDailyLimitContext(tabHint = null, now = new Date(), transition = null) {
    // A hidden event may follow a switch into Options. Only the last sampled
    // foreground owner can close its existing segment after losing selection.
    const tab = transition?.visibilityState === 'hidden' && debugState.tabId === transition.tabId
      ? await tabsApi.get(transition.tabId)
      : await resolveCandidateTab(tabHint);
    if (!tab) {
      return {
        rule: null,
        assignments: [],
        usageSeconds: {},
        tab: null,
        status: 'no_active_tab',
        visibilityState: null,
        visibilitySource: null,
        documentHasFocus: null,
        errorName: null
      };
    }

    const [rules, ruleListState, focusState, usageSeconds] = await Promise.all([
      getRules(),
      getRuleListState(),
      getFocusSessionState(),
      dailyLimitManager.getUsageSeconds(now)
    ]);

    if (focusState?.focusActive) {
      return {
        rule: null,
        assignments: [],
        usageSeconds,
        tab,
        status: 'focus_session_active',
        visibilityState: null,
        visibilitySource: null,
        documentHasFocus: null,
        errorName: null
      };
    }

    const activeRuleListId = ruleListState?.activeRuleListId || 'general';
    const activeProfile = (ruleListState?.lists || []).find(list => list?.id === activeRuleListId);
    const disabledCategories = new Set(activeProfile?.disabledCategories || []);
    const assignmentsByRuleId = new Map();

    const eligibleRules = (rules || []).filter(rule => {
      if (
        rule?.isWhitelist === true ||
        disabledCategories.has(rule.category)
      ) {
        return false;
      }

      const assignments = getTrackableDailyLimitAssignments(
        rule,
        activeRuleListId,
        now,
        usageSeconds
      );
      if (assignments.length === 0) return false;
      assignmentsByRuleId.set(Number(rule.id), assignments);
      return true;
    });

    const rule = findBestMatchingRule(tab.url, eligibleRules);
    if (!rule) {
      return {
        rule: null,
        assignments: [],
        usageSeconds,
        tab,
        status: 'no_matching_rule',
        visibilityState: null,
        visibilitySource: null,
        documentHasFocus: null,
        errorName: null
      };
    }

    const assignments = assignmentsByRuleId.get(Number(rule.id)) || [];
    const visibility = await probePageVisibility(tab);
    let status = visibility.visible ? 'matched' : visibility.status;
    let errorName = visibility.errorName;
    const windowFocusRequired = visibility.visible
      ? typeof windowsApi?.get === 'function' && await requiresWindowFocus()
      : null;
    let windowFocused = null;
    // lastFocusedWindow also finds a browser window while another application
    // owns focus. Mini Window can even retain document.hasFocus() in that state.
    // Verify native window focus after the asynchronous visibility probe.
    // Android keeps its visibility-based path even when Windows API exists.
    if (windowFocusRequired) {
      try {
        const window = await windowsApi.get(tab.windowId);
        windowFocused = typeof window?.focused === 'boolean' ? window.focused : null;
        if (window?.id !== tab.windowId || window.focused !== true) {
          status = 'window_unfocused';
        }
      } catch (error) {
        status = 'window_focus_unavailable';
        errorName = error?.name || 'Error';
        logger?.info?.('Daily limit window focus could not be verified:', error);
      }
    }
    return {
      rule,
      assignments,
      usageSeconds,
      tab,
      status,
      visibilityState: visibility.visibilityState,
      visibilitySource: visibility.visibilitySource,
      documentHasFocus: visibility.documentHasFocus,
      windowFocusRequired,
      windowFocused,
      errorName
    };
  }

  async function resolveActiveDailyLimitRule(tabHint = null, now = new Date()) {
    const context = await resolveActiveDailyLimitContext(tabHint, now);
    return context.status === 'matched' ? context.rule : null;
  }

  async function syncCrossedLimits(result) {
    let crossedLimit = false;
    const rules = Object.keys(result.usageUpdates || {}).length > 0 ? await getRules() : [];
    for (const [key, update] of Object.entries(result.usageUpdates || {})) {
      const parsed = parseAssignmentUsageKey(key);
      if (!parsed) continue;
      const accountedRule = rules.find(rule => Number(rule.id) === parsed.ruleId);
      const assignment = accountedRule ? getRuleAssignment(accountedRule, parsed.listId) : null;
      const limitSeconds = assignment ? getDailyLimitSeconds(assignment) : null;
      if (
        limitSeconds !== null &&
        update.previousUsageSeconds < limitSeconds &&
        update.currentUsageSeconds >= limitSeconds
      ) {
        crossedLimit = true;
        logger?.log?.(`Daily limit reached for rule ${parsed.ruleId} in list ${parsed.listId}`);
      }
    }

    if (crossedLimit) {
      await dnrSynchronizer.requestSync({ trigger: 'daily_limit' });
    }
    return crossedLimit;
  }

  function getActiveUsageSeconds(context, result) {
    const values = [];
    for (const assignment of context.assignments || []) {
      const key = getAssignmentUsageKey(context.rule?.id, assignment.listId);
      if (!key) continue;
      values.push(firstFiniteUsage(
        result.state?.usageSeconds?.[key],
        result.usageUpdates?.[key]?.currentUsageSeconds,
        context.usageSeconds?.[key]
      ));
    }
    return values.length > 0 ? Math.max(...values) : 0;
  }

  function currentVisibilityTimestamp(timestamp) {
    const receivedAt = getNow();
    return Number.isSafeInteger(timestamp) && timestamp > 0 &&
      timestamp <= receivedAt.getTime() && receivedAt.getTime() - timestamp <= MAX_ACCOUNTING_GAP_MS &&
      getLocalDateKey(new Date(timestamp)) === getLocalDateKey(receivedAt);
  }

  async function sampleOnce(reason = 'event', now = new Date(), tabHint = null, transition = null, focusWindowId = null) {
    if (ensureStateReady) await ensureStateReady();
    const generation = getStateGeneration();
    const shouldContinue = () => generation === getStateGeneration();
    const superseded = () => ({ resolution: 'superseded', activeRuleId: null,
      activeAssignmentListIds: [], accountedAssignmentKeys: [], addedSeconds: 0, usageUpdates: {} });
    let context = {
      rule: null,
      assignments: [],
      usageSeconds: {},
      tab: null,
      status: 'resolution_error',
      visibilityState: null,
      visibilitySource: null,
      documentHasFocus: null,
      errorName: null
    };

    try {
      context = await resolveActiveDailyLimitContext(tabHint, now, transition);
    } catch (error) {
      context.errorName = error?.name || 'Error';
      logger?.info?.(`Daily limit sampling could not resolve active tab (${reason}):`, error);
    }

    if (transition) {
      const ignored = () => ({ resolution: 'visibility_ignored', accountedAssignmentKeys: [],
        addedSeconds: 0, usageUpdates: {} });
      // A content event can arrive after navigation, activation, a newer sample,
      // or midnight. Never let its captured native timestamp rewind accounting.
      if (!currentVisibilityTimestamp(now.getTime()) || !context.rule ||
          context.tab?.id !== transition.tabId || context.tab.url !== transition.url ||
          context.visibilityState !== transition.visibilityState ||
          !['matched', 'page_hidden'].includes(context.status)) return ignored();
      const stored = await dailyLimitManager.readState(getNow(), { persistNormalization: false });
      if (stored.lastSample?.timestamp > now.getTime() || !currentVisibilityTimestamp(now.getTime())) return ignored();
      if (!shouldContinue()) return superseded();
      if (transition.visibilityState === 'visible') {
        // A missing/delayed hidden event must not turn screen-off time into
        // foreground usage. Begin this visible segment without charging that gap.
        const reset = await dailyLimitManager.recordSample([], now, { shouldContinue });
        if (reset.superseded) return superseded();
      }
    }

    // Firefox can deliver focus gained immediately before the activation event
    // when switching tabs inside the same already-observed focused window.
    // A changed foreground tab in that exact window is a native segment
    // boundary, but only when both the old and new focus have been verified.
    // Do not infer a boundary from an unrelated or unverified window gain.
    let sameWindowTabBoundary = false;
    if (reason === 'window_focus_gained' && Number.isInteger(focusWindowId) &&
        debugState.resolution === 'matched' && debugState.windowId === focusWindowId &&
        context.tab?.windowId === focusWindowId && context.tab.id !== debugState.tabId &&
        typeof windowsApi?.get === 'function') {
      try {
        const window = await windowsApi.get(focusWindowId);
        sameWindowTabBoundary = window?.id === focusWindowId && window.focused === true;
      } catch { /* No verified foreground boundary. */ }
    }

    // A rules/list/access change can complete while the visibility or window probe waits.
    // Leave the remapped stored segment intact for the next current sample.
    if (!shouldContinue()) return superseded();
    const activeKeys = context.status === 'matched' && context.rule
      ? context.assignments
          .map(item => getAssignmentUsageKey(context.rule.id, item.listId))
          .filter(Boolean)
      : [];
    const result = await dailyLimitManager.recordSample(activeKeys, now, {
      // If a native focus event was missed, the old segment's end is unknown.
      // Preserve spent time but do not charge an unverified background gap.
      closePreviousSegment: (SEGMENT_BOUNDARY_REASONS.has(reason) || sameWindowTabBoundary) &&
        context.status !== 'window_unfocused' && context.status !== 'window_focus_unavailable',
      shouldContinue
    });
    if (result.superseded) return superseded();
    if (result.stale) return { ...result, resolution: 'stale_sample', activeRuleId: null, activeAssignmentListIds: [] };

    await syncCrossedLimits(result);
    await scheduleDeadlineAlarm(context, result, now);

    debugState = {
      lastReason: reason,
      lastSampleAt: now.toISOString(),
      resolution: context.status,
      activeRuleId: context.rule?.id ?? null,
      activeAssignmentListIds: context.assignments.map(item => item.listId),
      tabId: Number.isInteger(context.tab?.id) ? context.tab.id : null,
      windowId: Number.isInteger(context.tab?.windowId) ? context.tab.windowId : null,
      visibilityState: context.visibilityState,
      visibilitySource: context.visibilitySource,
      documentHasFocus: context.documentHasFocus,
      addedSeconds: Number(result.addedSeconds) || 0,
      currentUsageSeconds: getActiveUsageSeconds(context, result),
      errorName: context.errorName
    };
    if (context.visibilityState === 'visible') {
      lastVisibleSample = { ...debugState,
        windowFocusRequired: context.windowFocusRequired,
        windowFocused: context.windowFocused };
      // Session storage survives an idle worker restart, stays on this device,
      // and is cleared by the browser on exit. No URL or page content is saved.
      try {
        await sessionStorage?.set?.({ [LAST_VISIBLE_SAMPLE_KEY]: lastVisibleSample });
      } catch (error) { logger?.info?.('Daily limit visible sample could not be retained:', error); }
    }

    return {
      ...result,
      resolution: context.status,
      activeRuleId: context.rule?.id ?? null,
      activeAssignmentListIds: context.assignments.map(item => item.listId)
    };
  }

  async function pauseOnce(reason = 'pause', now = new Date()) {
    if (ensureStateReady) await ensureStateReady();
    const result = await dailyLimitManager.resetSample(now);
    await syncCrossedLimits(result);
    await clearDeadlineAlarm();

    const currentUsageSeconds = Math.max(
      0,
      ...Object.values(result.usageUpdates || {}).map(item => Number(item.currentUsageSeconds) || 0)
    );
    debugState = {
      lastReason: reason,
      lastSampleAt: now.toISOString(),
      resolution: 'paused',
      activeRuleId: null,
      activeAssignmentListIds: [],
      tabId: null,
      windowId: null,
      visibilityState: null,
      visibilitySource: null,
      documentHasFocus: null,
      addedSeconds: Number(result.addedSeconds) || 0,
      currentUsageSeconds,
      errorName: null
    };

    return result;
  }

  function sample(reason = 'event', now = new Date(), tabHint = null, focusWindowId = null) {
    return enqueueOperation(() => sampleOnce(reason, now, tabHint, null, focusWindowId));
  }

  function pause(reason = 'pause', now = new Date()) {
    return enqueueOperation(() => pauseOnce(reason, now));
  }

  function visibilityChanged({ tabId, url, visibilityState, observedAt }) {
    if (!Number.isInteger(tabId) || !['visible', 'hidden'].includes(visibilityState) ||
        !currentVisibilityTimestamp(observedAt)) return Promise.resolve({ resolution: 'visibility_ignored' });
    return enqueueOperation(() => sampleOnce(`visibility_${visibilityState}`, new Date(observedAt), null,
      { tabId, url, visibilityState }));
  }

  function observeMatchingPages() {
    return enqueueOperation(async () => {
      const generation = getStateGeneration();
      const current = () => generation === getStateGeneration();
      const now = getNow();
      try {
        const [rules, listState, focus, usage] = await Promise.all([
          getRules(), getRuleListState(), getFocusSessionState(), dailyLimitManager.getUsageSeconds(now)
        ]);
        if (!current() || focus?.focusActive) return;
        const listId = listState?.activeRuleListId || 'general';
        const disabled = new Set((listState?.lists || []).find(list => list.id === listId)?.disabledCategories || []);
        const eligible = (rules || []).filter(rule => !rule.isWhitelist && !disabled.has(rule.category) &&
          getTrackableDailyLimitAssignments(rule, listId, now, usage).length > 0);
        if (!eligible.length) return;
        const tabs = await tabsApi.query({});
        if (!current()) return;
        // Settings can itself be the current tab. Install the observer in
        // matching background pages before the user returns to one of them.
        await Promise.allSettled((tabs || [])
          .filter(tab => Number.isInteger(tab.id) && tab.discarded !== true && tab.status !== 'loading' &&
            tab.url && findBestMatchingRule(tab.url, eligible))
          .map(tab => current() ? probePageVisibility(tab) : null));
      } catch (error) { logger?.info?.('Daily limit visibility observers could not be prepared:', error); }
    });
  }

  function getDebugState() {
    return { ...debugState };
  }

  async function getLastVisibleSample() {
    if (!lastVisibleSample) {
      try {
        const saved = await sessionStorage?.get?.(LAST_VISIBLE_SAMPLE_KEY);
        const sample = saved?.[LAST_VISIBLE_SAMPLE_KEY];
        if (!lastVisibleSample && sample?.visibilityState === 'visible') lastVisibleSample = sample;
      } catch (error) { logger?.info?.('Daily limit visible sample could not be read:', error); }
    }
    return lastVisibleSample ? { ...lastVisibleSample,
      activeAssignmentListIds: [...lastVisibleSample.activeAssignmentListIds] } : null;
  }

  return {
    sample,
    pause,
    visibilityChanged,
    observeMatchingPages,
    resolveActiveDailyLimitRule,
    getDebugState,
    getLastVisibleSample
  };
}

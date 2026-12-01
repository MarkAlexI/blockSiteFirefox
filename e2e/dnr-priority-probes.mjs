export async function readDnrPriorityState() {
  const api = globalThis.browser || chrome;
  return { ...await api.storage.local.get(['dailyRuleUsage', 'statistics']),
    dynamic: await api.declarativeNetRequest.getDynamicRules(), session: await api.declarativeNetRequest.getSessionRules(),
    enabledStatic: (await api.declarativeNetRequest.getEnabledRulesets()).sort(),
    minuteAlarm: await api.alarms.get('update_scheduled_rules') || null };
}
export async function pauseDnrPriorityReconcile() {
  const api = globalThis.browser || chrome, alarm = await api.alarms.get('update_scheduled_rules') || null;
  await api.alarms.clear('update_scheduled_rules'); return alarm;
}
export async function restoreDnrPriorityReconcile(alarm) {
  const api = globalThis.browser || chrome;
  if (alarm) await api.alarms.create('update_scheduled_rules', { when: alarm.scheduledTime, periodInMinutes: alarm.periodInMinutes });
  return await api.alarms.get('update_scheduled_rules') || null;
}
export async function resetDnrPriorityFixture(ids) {
  const api = globalThis.browser || chrome;
  await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids, addRules: [] });
  await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids, addRules: [] });
  await api.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: ['qa_priority_static'], enableRulesetIds: [] });
}
export async function installDnrPriorityPhase({ order, dynamic, session }) {
  const api = globalThis.browser || chrome;
  for (const source of order) {
    if (source === 'static') await api.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['qa_priority_static'], disableRulesetIds: [] });
    if (source === 'dynamic') await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [], addRules: dynamic });
    if (source === 'session') await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: [], addRules: session });
  }
}
export async function fetchDnrPriorityCase(url) {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    return { ok: true, status: response.status, url: response.url, body: await response.json() };
  } catch (error) { return { ok: false, error: { name: error.name, message: error.message } }; }
}
export function dnrPriorityDocument() {
  return { url: location.href, timeOrigin: performance.timeOrigin, token: document.body?.dataset.token,
    userAgent: navigator.userAgent };
}

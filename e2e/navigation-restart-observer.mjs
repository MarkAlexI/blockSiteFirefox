// Runs in the packaged, inert manifest.json document, not Popup or Options.
// Reads and passive listeners cannot send a readiness/repair intent to the
// background. This observer remains alive while the background is destroyed.
export function installNavigationRestartObserver() {
  const api = globalThis.browser || chrome;
  if (globalThis.__bdNavigationRestart) throw new Error('Restart observer already installed');
  const state = globalThis.__bdNavigationRestart = { events: [] };
  const record = (type, value) => state.events.push({ at: Date.now(), type, value: structuredClone(value) });
  state.changed = (changes, area) => {
    const selected = {};
    for (const key of ['redirectNavigationChainsV1', 'dailyRuleUsage', 'statistics']) {
      if (changes[key]) selected[key] = changes[key];
    }
    if (Object.keys(selected).length) record(`storage:${area}`, selected);
  };
  state.alarm = alarm => record('alarm', alarm);
  state.updated = (tabId, change, tab) => record('tab', {
    tabId, change, url: tab.url, pendingUrl: tab.pendingUrl, status: tab.status
  });
  api.storage.onChanged.addListener(state.changed);
  api.alarms.onAlarm.addListener(state.alarm);
  api.tabs.onUpdated.addListener(state.updated);
}

export async function readNavigationRestartObserver() {
  const api = globalThis.browser || chrome;
  const local = await api.storage.local.get(['dailyRuleUsage', 'statistics']);
  const session = await api.storage.session.get('redirectNavigationChainsV1');
  return { at: Date.now(), ...local, chains: session.redirectNavigationChainsV1 || {},
    tabs: (await api.tabs.query({})).map(({ id, url, pendingUrl, status }) => ({ id, url, pendingUrl, status })),
    events: globalThis.__bdNavigationRestart.events };
}

export function removeNavigationRestartObserver() {
  const api = globalThis.browser || chrome, state = globalThis.__bdNavigationRestart;
  if (!state) return;
  api.storage.onChanged.removeListener(state.changed);
  api.alarms.onAlarm.removeListener(state.alarm);
  api.tabs.onUpdated.removeListener(state.updated);
  delete globalThis.__bdNavigationRestart;
}

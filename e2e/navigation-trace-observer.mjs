export async function installNavigationTraceObserver({ origins, base }) {
  const api = globalThis.browser || chrome;
  if (globalThis.__bdNavigationTrace) throw new Error('Navigation trace already installed');
  const state = globalThis.__bdNavigationTrace = { events: [], overflow: false, phase: 'installed', listeners: [] };
  const owns = value => { try { const url = new URL(value); return origins.includes(url.origin) ||
    value.startsWith(`${base}/blocked.html`); } catch { return false; } };
  const record = (source, event, details) => {
    if (state.events.length >= 512) { state.overflow = true; return; }
    state.events.push({ source, event, phase: state.phase, receivedAt: Date.now(), details: structuredClone(details) });
  };
  for (const event of ['onBeforeRequest', 'onCompleted', 'onErrorOccurred']) {
    const listener = details => { if (owns(details.url)) record('request', event, details); };
    const target = api.webRequest[event];
    target.addListener(listener, { urls: ['http://127.0.0.1/*', 'http://127.0.0.2/*'] });
    state.listeners.push([target, listener]);
  }
  for (const event of ['onBeforeNavigate', 'onCommitted', 'onDOMContentLoaded', 'onCompleted',
    'onHistoryStateUpdated', 'onReferenceFragmentUpdated', 'onErrorOccurred']) {
    const listener = details => { if (owns(details.url)) record('navigation', event, details); };
    const target = api.webNavigation[event]; target.addListener(listener);
    state.listeners.push([target, listener]);
  }
  const updated = (tabId, changeInfo, tab) => {
    if (owns(changeInfo.url || tab.url)) record('tabs', 'onUpdated', {
      tabId, changeInfo, tab: { url: tab.url, pendingUrl: tab.pendingUrl, status: tab.status }
    });
  };
  api.tabs.onUpdated.addListener(updated); state.listeners.push([api.tabs.onUpdated, updated]);
  await api.runtime.getPlatformInfo();
  return { userAgent: navigator.userAgent, listeners: state.listeners.length };
}

export function setNavigationTracePhase(phase) { globalThis.__bdNavigationTrace.phase = phase; }
export function readNavigationTraceObserver() {
  const { events, overflow } = globalThis.__bdNavigationTrace;
  return { events: structuredClone(events), overflow };
}
export function removeNavigationTraceObserver() {
  const state = globalThis.__bdNavigationTrace;
  if (!state) return;
  for (const [event, listener] of state.listeners) event.removeListener(listener);
  delete globalThis.__bdNavigationTrace;
}
export async function navigationTraceSnapshot(tabId) {
  const api = globalThis.browser || chrome, tab = await api.tabs.get(tabId);
  const [injection] = await api.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => ({
    url: location.href, timeOrigin: performance.timeOrigin, token: document.body?.dataset.token || null,
    role: document.body?.dataset.h07Role || null, heading: document.querySelector('#blockedHeading')?.textContent || null
  }) });
  return { tab: { id: tab.id, url: tab.url, pendingUrl: tab.pendingUrl, status: tab.status },
    frameId: injection.frameId, ...(Object.hasOwn(injection, 'documentId') ? { documentId: injection.documentId } : {}),
    document: injection.result };
}

// Extension pages are intentionally outside scripting host access (including
// Firefox149+). Read their own DOM via WebDriver/Playwright, then correlate the
// tab with the raw native commit, without executing an injected script there.
export function readNavigationTraceDocument() {
  return { url: location.href, timeOrigin: performance.timeOrigin, token: document.body?.dataset.token || null,
    role: document.body?.dataset.h07Role || null, heading: document.querySelector('#blockedHeading')?.textContent || null };
}
export async function blockedNavigationTraceSnapshot({ tabId, document }) {
  const api = globalThis.browser || chrome, tab = await api.tabs.get(tabId);
  if (tab.url !== document.url) return null;
  // Chromium filters extension-scheme webNavigation events. Its own page DOM
  // and native tab URL still prove identity; do not invent a frame/document ID.
  if (new URL(document.url).protocol === 'chrome-extension:') return {
    tab: { id: tab.id, url: tab.url, pendingUrl: tab.pendingUrl, status: tab.status }, document
  };
  const commit = globalThis.__bdNavigationTrace.events.findLast(row => row.source === 'navigation' &&
    row.event === 'onCommitted' && row.details.tabId === tabId && row.details.url === document.url);
  if (!commit) return null;
  return { tab: { id: tab.id, url: tab.url, pendingUrl: tab.pendingUrl, status: tab.status },
    frameId: commit.details.frameId, ...(Object.hasOwn(commit.details, 'documentId') ? { documentId: commit.details.documentId } : {}),
    document };
}

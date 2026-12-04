// Installed in the inert extension manifest document. Browser request fields
// are copied verbatim; no frame type or parent ID is inferred from a URL.
export async function installFrameRequestObserver(urls) {
  const api = globalThis.browser || chrome;
  if (globalThis.__bdFrameRequests) throw new Error('Frame request observer already installed');
  const withoutHash = value => { const url = new URL(value); url.hash = ''; return url.href; };
  const allowed = new Set(urls.map(withoutHash));
  const state = globalThis.__bdFrameRequests = { events: [], overflow: false };
  state.listener = details => {
    if (!allowed.has(withoutHash(details.url))) return;
    if (state.events.length >= 128) { state.overflow = true; return; }
    const raw = {};
    for (const key of ['requestId', 'url', 'method', 'type', 'tabId', 'frameId', 'parentFrameId',
      'timeStamp', 'documentId', 'parentDocumentId']) if (Object.hasOwn(details, key)) raw[key] = details[key];
    state.events.push({ observedAt: Date.now(), ...raw });
  };
  const patterns = [...new Set(urls.map(value => {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !/^127\.0\.0\.[123]$/.test(url.hostname)) throw new Error('Owned HTTP frame URLs required');
    return `http://${url.hostname}/*`;
  }))];
  api.webRequest.onBeforeRequest.addListener(state.listener, { urls: patterns });
  // Roundtrip from this same context before the first navigation, so browser
  // process listener registration cannot trail the initial document request.
  await api.runtime.getPlatformInfo();
  return api.webRequest.onBeforeRequest.hasListener(state.listener);
}

export function readFrameRequestObserver() {
  const state = globalThis.__bdFrameRequests;
  return { events: structuredClone(state.events), overflow: state.overflow };
}

export function removeFrameRequestObserver() {
  const api = globalThis.browser || chrome, state = globalThis.__bdFrameRequests;
  if (!state) return;
  api.webRequest.onBeforeRequest.removeListener(state.listener);
  delete globalThis.__bdFrameRequests;
}

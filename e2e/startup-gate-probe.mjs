// Serialized as the first import of an owned, temporary background module.
// No top-level await: production listener registration keeps its native order.
export function installStartupGate() {
  const api = globalThis.browser || chrome;
  const channel = new BroadcastChannel('bd-h03-startup-gate');
  const realm = crypto.randomUUID();
  const state = { plan: null, planKnown: false, closed: true, pending: [], early: [], sequence: 0 };
  const emit = entry => {
    if (!state.plan?.token) return;
    channel.postMessage({ token: state.plan.token, realm, sequence: ++state.sequence, ...entry });
  };
  const record = (kind, detail = {}) => {
    const entry = { at: Date.now(), kind, ...structuredClone(detail) };
    // A native callback can precede the plan read too. Preserve that real
    // delivery instead of losing the observation during probe initialization.
    if (!state.planKnown) state.early.push(entry);
    else emit(entry);
  };
  // This genuine native plan read precedes the wrappers. There is no storage
  // write, clock shim, readiness message or application callback here.
  const plan = api.storage.session.get('__bdH03StartupGate').then(value => {
    state.plan = value.__bdH03StartupGate || null;
    state.planKnown = true;
    state.closed = Boolean(state.plan?.token);
    for (const entry of state.early.splice(0)) emit(entry);
    record('armed');
  });
  const hold = async (value, area, keys) => {
    await plan;
    if (state.closed) await new Promise(resolve => {
      state.pending.push(resolve); record('read-held', { area, keys });
    });
    return value;
  };
  const seenAreas = new Set(), seenEvents = new Set();
  for (const namespace of [globalThis.browser, globalThis.chrome].filter(Boolean)) {
    for (const name of ['local', 'sync', 'session']) {
      const area = namespace.storage[name];
      if (!area || seenAreas.has(area)) continue;
      seenAreas.add(area);
      const get = area.get;
      area.get = function(...args) {
        const callback = typeof args.at(-1) === 'function' ? args.pop() : null;
        const keys = args[0] ?? null;
        if (callback) return get.call(this, ...args, value => {
          if (namespace.runtime.lastError) { callback(value); return; }
          void hold(value, name, keys).then(callback);
        });
        return get.apply(this, args).then(value => hold(value, name, keys));
      };
    }
    for (const [event, kind] of [[namespace.runtime.onMessage, 'message'], [namespace.tabs.onUpdated, 'tab']]) {
      if (seenEvents.has(event)) continue;
      seenEvents.add(event);
      const add = event.addListener, remove = event.removeListener, has = event.hasListener;
      const wrappers = new WeakMap();
      event.addListener = function(listener, ...rest) {
        let wrapped = wrappers.get(listener);
        if (!wrapped) {
          wrapped = function(...args) {
            if (kind === 'message') {
              const [message, sender, sendResponse] = args;
              const detail = { type: message?.type, request: message?.__bdColdRequest ?? null,
                coldToken: message?.__bdColdToken ?? null, senderUrl: sender?.url ?? null };
              record('message-event', detail);
              if (typeof sendResponse === 'function') args[2] = response => {
                record('message-reply', { ...detail, response }); return sendResponse(response);
              };
            } else record('tab-event', { tabId: args[0], change: args[1], url: args[2]?.url, status: args[2]?.status });
            return listener.apply(this, args);
          };
          wrappers.set(listener, wrapped);
        }
        return add.call(this, wrapped, ...rest);
      };
      event.removeListener = function(listener) { return remove.call(this, wrappers.get(listener) || listener); };
      event.hasListener = function(listener) { return has.call(this, wrappers.get(listener) || listener); };
    }
  }
  channel.onmessage = event => {
    if (event.data?.token !== state.plan?.token || event.data?.command !== 'release') return;
    if (!state.closed) return;
    state.closed = false; record('released');
    for (const resolve of state.pending.splice(0)) resolve();
  };
  return { plan, state, channel };
}

export function installStartupObserver() {
  const channel = new BroadcastChannel('bd-h03-startup-gate');
  const state = globalThis.__bdStartupObserver = { channel, token: null, events: [], sent: [], replies: [], errors: [] };
  channel.onmessage = event => {
    if (event.data?.token === state.token) state.events.push(event.data);
  };
}

export function resetStartupObserver(token) {
  Object.assign(globalThis.__bdStartupObserver, { token, events: [], sent: [], replies: [], errors: [], tasks: [],
    triggerAt: null, navigationAt: null, completedAt: null });
}

export function triggerStartupProducer({ requests = [], tabId, url }) {
  const api = globalThis.browser || chrome, state = globalThis.__bdStartupObserver;
  state.tasks.push({ at: Date.now(), messages: requests.length, navigation: Boolean(url) });
  if (requests.length) {
    if (state.triggerAt !== null) throw new Error('Only one cold burst');
    state.triggerAt = Date.now();
    for (const request of requests) {
      const sentAt = Date.now(); state.sent.push({ id: request.id, type: request.message.type, at: sentAt });
      const done = (response, error = null) => {
        if (state.replies.some(reply => reply.id === request.id)) state.errors.push('Duplicate first reply');
        state.replies.push({ id: request.id, sentAt, repliedAt: Date.now(), response: response ?? null, error });
        if (state.replies.length === requests.length) state.completedAt = Date.now();
      };
      api.runtime.sendMessage(request.message).then(response => done(response), error => done(null, String(error)));
    }
  }
  if (url) {
    if (state.navigationAt !== null) throw new Error('Only one cold navigation');
    state.navigationAt = Date.now();
    api.tabs.update(tabId, { url }).catch(error => state.errors.push(String(error)));
  }
  return { triggerAt: state.triggerAt, navigationAt: state.navigationAt };
}

export function readStartupObserver() {
  const { channel, ...state } = globalThis.__bdStartupObserver;
  return structuredClone(state);
}

export function releaseStartupObserver() {
  const state = globalThis.__bdStartupObserver;
  state.channel.postMessage({ token: state.token, command: 'release' });
}

export function removeStartupObserver() {
  const state = globalThis.__bdStartupObserver;
  if (!state) return;
  state.channel.postMessage({ token: state.token, command: 'release' });
  state.channel.close(); delete globalThis.__bdStartupObserver;
}

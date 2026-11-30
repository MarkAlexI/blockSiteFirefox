// First import in a temporary runtime. Hold only delivery of selected native
// onUpdated callbacks; never create an event, edit its arguments or await init.
export function installNavigationCompletionGate() {
  const state = globalThis.__bdNavigationCompletion = { plan: null, held: [], events: [], sequence: 0 };
  const record = (kind, detail = {}) => state.events.push({ at: Date.now(), kind, ...structuredClone(detail) });
  state.arm = plan => {
    if (state.held.length) throw new Error('A native completion is still held');
    if (!Number.isInteger(plan.tabId) || !plan.token || !plan.urls?.length) throw new Error('Explicit owned completion plan required');
    state.plan = structuredClone(plan); state.events = []; state.sequence = 0;
  };
  state.release = () => {
    const pending = state.held.splice(0), ids = pending.map(item => item.id);
    state.plan = null; record('release', { ids });
    for (const item of pending) item.deliver();
    return ids;
  };
  state.read = () => ({ plan: structuredClone(state.plan), held: state.held.map(item => item.id),
    events: structuredClone(state.events) });
  const seen = new Set();
  for (const api of [globalThis.browser, globalThis.chrome].filter(Boolean)) {
    const event = api.tabs.onUpdated;
    if (seen.has(event)) continue;
    seen.add(event);
    const add = event.addListener, remove = event.removeListener, has = event.hasListener, wrappers = new WeakMap();
    event.addListener = function(listener, ...rest) {
      let wrapped = wrappers.get(listener);
      if (!wrapped) {
        wrapped = function(...args) {
          const [tabId, change, tab] = args, plan = state.plan;
          const watched = plan?.tabId === tabId, id = watched ? ++state.sequence : null;
          if (watched) record('native', { id, token: plan.token, tabId, change, tab });
          const deliver = () => {
            if (watched) record('delivered', { id });
            let result;
            try { result = listener.apply(this, args); }
            catch (error) { if (watched) record('error', { id, error: String(error) }); throw error; }
            if (watched) {
              const settled = () => record('settled', { id });
              if (result?.then) result.then(settled, error => record('error', { id, error: String(error) }));
              else settled();
            }
            return result;
          };
          if (watched && change.status === 'complete' && plan.urls.includes(tab.url)) {
            state.held.push({ id, deliver }); record('held', { id }); return undefined;
          }
          return deliver();
        };
        wrappers.set(listener, wrapped);
      }
      return add.call(this, wrapped, ...rest);
    };
    event.removeListener = function(listener) { return remove.call(this, wrappers.get(listener) || listener); };
    event.hasListener = function(listener) { return has.call(this, wrappers.get(listener) || listener); };
  }
  return state;
}

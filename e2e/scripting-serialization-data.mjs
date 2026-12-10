// Acceptance helpers only. Inspect the raw API value in its own realm before
// WebDriver/BiDi JSON transport can hide a Date, class, accessor or undefined.
export function requirePlainJsonData(value) {
  const fail = reason => { throw new Error('scripting JSON boundary: ' + reason); };
  const ancestors = new Set();
  const visit = item => {
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return;
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Object.is(item, -0)) fail('lossy number');
      return;
    }
    if (typeof item !== 'object') fail('non-data value');
    if (ancestors.has(item)) fail('cycle');
    const array = Array.isArray(item), prototype = Object.getPrototypeOf(item);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) fail('non-plain prototype');
    const keys = Reflect.ownKeys(item);
    if (keys.some(key => typeof key !== 'string')) fail('symbol key');
    if (array && (keys.length !== item.length + 1 ||
        keys.some(key => key !== 'length' && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length)))) fail('array hole or extra key');
    ancestors.add(item);
    for (const key of keys) {
      if (array && key === 'length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) fail('non-data descriptor');
      visit(descriptor.value);
    }
    ancestors.delete(item);
  };
  visit(value);
  // A transparent Proxy can imitate a plain object's reflective shape but
  // cannot cross the structured-clone boundary. Do this before JSON.stringify.
  try { structuredClone(value); } catch { fail('not cloneable'); }
  return JSON.stringify(value);
}

export function inspectVisibilityData(value) {
  const encoded = requirePlainJsonData(value);
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== 'hasFocus,hidden,visibilityState' ||
      !['visible', 'hidden'].includes(value.visibilityState) || typeof value.hidden !== 'boolean' ||
      !(typeof value.hasFocus === 'boolean' || value.hasFocus === null)) {
    throw new Error('scripting JSON boundary: visibility schema');
  }
  const copy = structuredClone(value), json = JSON.parse(encoded);
  for (const key of Object.keys(value)) if (!Object.is(value[key], copy[key]) || !Object.is(value[key], json[key])) {
    throw new Error('scripting JSON boundary: round-trip changed visibility');
  }
  return { encoded, value: json, checkedBeforeTransport: true };
}

// Construct the self-contained remote function in Node. The extension page
// receives ordinary function source, with no eval/import of test helpers and
// no CSP changes. The injected function itself is imported from production.
export const readNativeVisibilityBoundary = new Function(`return async function ({ tabId }) {
  const requirePlainJsonData = ${requirePlainJsonData.toString()};
  const inspectVisibilityData = ${inspectVisibilityData.toString()};
  const api = globalThis.browser || chrome;
  const { readAndObserveDailyLimitVisibility } = await import(api.runtime.getURL('rules/dailyLimitTracker.js'));
  const request = { target: { tabId }, func: readAndObserveDailyLimitVisibility };
  requirePlainJsonData(request.target);
  const results = await api.scripting.executeScript(request);
  if (!Array.isArray(results) || results.length !== 1 || results[0].frameId !== 0 || results[0].error) {
    throw new Error('scripting JSON boundary: native top-frame result');
  }
  const inspection = inspectVisibilityData(results[0].result);
  const [control] = await api.scripting.executeScript({ target: { tabId }, func: () =>
    [document.visibilityState, document.hidden === true,
      typeof document.hasFocus === 'function' ? document.hasFocus() : null] });
  return { inspection, control: control.result, frameId: results[0].frameId,
    target: request.target, argsPresent: Object.hasOwn(request, 'args'),
    functionSource: readAndObserveDailyLimitVisibility.toString() };
}`)();

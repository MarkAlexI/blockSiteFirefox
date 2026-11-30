import assert from 'node:assert/strict';

export const cacheUsage = Object.freeze({
  usageSeconds: { '1089:general': 123, '1089:list-1': 43, '1082:list-1': 60, '1084:list-1': 60 },
  usageRemaindersMs: { '1089:general': 417, '1089:list-1': 991 }
});
export function requireCacheUsage(usage) {
  assert.deepEqual(usage.usageSeconds, cacheUsage.usageSeconds);
  assert.deepEqual(usage.usageRemaindersMs, cacheUsage.usageRemaindersMs);
  assert.equal(usage.lastSample, null, 'no allowed landing owns an unrelated or exhausted budget');
}
const stripHash = value => { const url = new URL(value); url.hash = ''; return url.href; };
export const cacheNetworkEvents = Object.freeze([
  'network.beforeRequestSent', 'network.responseStarted', 'network.responseCompleted'
]);

// Modern Firefox returns a subscription ID. Older supported Firefox uses the
// original events/context selector. Choose from the actual reply, never retry
// or suppress a failed unsubscribe.
export async function subscribeFirefoxCacheEvents(command, context) {
  const selector = { events: [...cacheNetworkEvents], contexts: [context] };
  const reply = await command('session.subscribe', selector);
  const subscription = typeof reply?.subscription === 'string' ? { subscriptions: [reply.subscription] } : selector;
  let closed = false;
  return { selector, subscription, async close() {
    if (closed) return;
    await command('session.unsubscribe', subscription); closed = true;
  } };
}

// Passive native BiDi events only. Preserve the original phase for late
// responses, and distinguish redirect hops that share one request identifier.
export function observeFirefoxRedirectCache(bidi, context, entry) {
  let phase = null;
  const urls = new Set([entry.sourceUrl, entry.landingUrl].map(stripHash));
  const owners = new Map(), events = [], handlers = [];
  for (const name of cacheNetworkEvents) {
    const handler = e => {
      if (e.context !== context || typeof e.request?.url !== 'string') return;
      const url = stripHash(e.request.url); if (!urls.has(url)) return;
      const key = `${e.request.request}:${e.redirectCount}:${url}`;
      if (name === 'network.beforeRequestSent') owners.set(key, phase);
      const response = e.response ? { url: e.response.url, status: e.response.status,
        fromCache: e.response.fromCache } : null;
      events.push({ at: Date.now(), timestamp: e.timestamp, kind: name, phase: owners.get(key) ?? null,
        requestId: e.request.request, redirectCount: e.redirectCount, url, response });
    };
    bidi.on(name, handler); handlers.push([name, handler]);
  }
  return { events, phase: value => { phase = value; },
    close() { for (const [name, handler] of handlers) bidi.off(name, handler); } };
}
export const hasFirefoxCacheSignal = (events, phase, entry) => events.some(event => event.phase === phase &&
  event.response?.fromCache === true && [entry.sourceUrl, entry.landingUrl].some(url =>
    stripHash(url) === stripHash(event.response.url)));

export function requireFirefoxWarmRedirectCache(e) {
  assert.deepEqual(e.cases.map(c => [c.entry.status, c.entry.mode]),
    [[301, 'always'], [301, 'daily_limit'], [302, 'always'], [302, 'daily_limit']]);
  const base = new URL(e.extensionBaseUrl); assert.equal(base.protocol, 'moz-extension:');
  for (const item of e.cases) {
    const { entry, before, cold, warm, blocked } = item;
    for (const state of [before, cold, warm, blocked]) requireCacheUsage(state.usage);
    assert.deepEqual(cold.hits, { redirect: 1, landing: 1 });
    assert.deepEqual(warm.hits, cold.hits, 'both warm responses came from the browser cache');
    assert.deepEqual(blocked.hits, warm.hits, 'native blocking precedes another origin request');
    for (const { document } of [cold, warm]) {
      assert.equal(document.href, entry.landingUrl);
      assert.equal(typeof document.token, 'string'); assert.ok(document.token.length);
      assert.ok(Number.isFinite(document.timeOrigin) && document.timeOrigin > 0);
      assert.equal(document.pageshowPersisted, false); assert.equal(document.serviceWorkerControlled, false);
    }
    assert.equal(cold.document.token, warm.document.token, 'the actual cached HTML body was executed');
    assert.notEqual(cold.document.timeOrigin, warm.document.timeOrigin, 'new document, not BFCache');
    assert.ok(hasFirefoxCacheSignal(item.network, 'warm', entry), 'native BiDi fromCache proof is required');
    const redirects = item.network.filter(event => event.kind === 'network.responseStarted' && event.phase === 'cold' &&
      stripHash(event.response.url) === stripHash(entry.sourceUrl));
    assert.equal(redirects.length, 1); assert.equal(redirects[0].response.status, entry.status);
    const url = new URL(blocked.url);
    assert.equal(url.protocol, base.protocol); assert.equal(url.hostname, base.hostname);
    assert.equal(url.pathname, '/blocked.html'); assert.equal(url.searchParams.get('reason'), entry.mode);
    assert.equal(blocked.allowedResourceCount, 0);
    assert.deepEqual(blocked.executed, [cold.document.token, warm.document.token], 'protected cached HTML never executed');
    assert.equal(cold.statistics.totalBlocked, before.statistics.totalBlocked);
    assert.equal(warm.statistics.totalBlocked, cold.statistics.totalBlocked);
    assert.equal(blocked.statistics.totalBlocked - warm.statistics.totalBlocked, 1);
    for (const state of [cold, warm, blocked]) {
      assert.equal(state.statistics.totalRedirects, before.statistics.totalRedirects);
      assert.equal(state.statistics.successfulFocusSessions, before.statistics.successfulFocusSessions);
    }
    assert.ok(blocked.installed.some(rule => rule.id === entry.ruleId && rule.action.type === 'redirect' &&
      rule.condition.resourceTypes.includes('main_frame')), 'the current rule is installed in native DNR');
  }
  for (const event of e.storageEvents) if (event.type === 'storage:local' && event.value.dailyRuleUsage) {
    requireCacheUsage(event.value.dailyRuleUsage.newValue);
  }
  assert.ok(e.requests.length > 0);
  for (const request of e.requests) {
    assert.equal(request.encrypted, true); assert.match(request.tlsProtocol, /^TLS/);
  }
}

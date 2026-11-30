import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { get } from 'node:https';
import { startNativeRedirectCacheFixture } from '../e2e/native-redirect-cache-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { cacheUsage, cacheNetworkEvents, subscribeFirefoxCacheEvents, observeFirefoxRedirectCache,
  hasFirefoxCacheSignal, requireFirefoxWarmRedirectCache } from '../e2e/native-redirect-cache-evidence.mjs';

test('Firefox cache fixture requires its CA and preserves distinct native targets, cache headers and actual response bytes', async () => {
  const fixture = await startNativeRedirectCacheFixture();
  const fetch = (url, trusted = true) => new Promise((resolve, reject) => {
    const request = get(url, { ...(trusted ? { ca: fixture.ca } : {}), agent: false }, response => {
      let body = ''; response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    request.once('error', reject);
  });
  try {
    const entries = [301, 302].flatMap(status => ['always', 'daily_limit'].map((mode, i) => fixture.createCase(status, mode, status + i)));
    const filters = entries.map(entry => createDnrUrlFilter(entry.sourceUrl.split('#')[0]));
    assert.equal(new Set(filters).size, 4, 'production normalization cannot alias the four targets');
    assert.ok(filters.every(filter => filter.startsWith(`||${new URL(fixture.origin).host}/redirect/`)), 'native non-default port retained');
    await assert.rejects(fetch(entries[0].neutralUrl, false), /certificate|issuer|verify/i);
    for (const entry of entries) {
      const neutral = await fetch(entry.neutralUrl);
      assert.equal(neutral.headers['cache-control'], 'no-store'); assert.ok(neutral.body.includes(entry.sourceUrl));
      const redirect = await fetch(entry.sourceUrl);
      assert.equal(redirect.status, entry.status); assert.equal(redirect.headers.location, entry.landingUrl);
      assert.equal(redirect.headers['cache-control'], 'private, max-age=300'); assert.ok(redirect.headers.etag);
      const a = await fetch(entry.landingUrl), b = await fetch(entry.landingUrl);
      assert.equal(a.status, 200); assert.equal(a.headers['cache-control'], 'private, max-age=300');
      assert.notEqual(a.headers.etag, b.headers.etag, 'separate server requests cannot manufacture a reused HTML token');
      assert.ok(a.body.includes('serviceWorkerControlled')); assert.ok(a.body.includes('pageshow'));
    }
    assert.equal((await fetch(`${fixture.origin}/unknown`)).status, 404);
    assert.ok(fixture.requests.every(r => r.encrypted && r.tlsProtocol.startsWith('TLS')));
  } finally { await fixture.close(); await fixture.close(); }
});

test('passive BiDi observation keeps late redirect hops in their original phase and ignores other tabs and cache URLs', () => {
  const bidi = new EventEmitter(), entry = { sourceUrl: 'https://cache.test/redirect#one', landingUrl: 'https://cache.test/landing#two' };
  const probe = observeFirefoxRedirectCache(bidi, 'owned-tab', entry);
  const event = (request, url, redirectCount, response) => ({ context: 'owned-tab', redirectCount,
    request: { request, url }, ...(response ? { response } : {}) });
  probe.phase('cold');
  bidi.emit(cacheNetworkEvents[0], event('one', 'https://cache.test/redirect', 0));
  bidi.emit(cacheNetworkEvents[0], event('one', 'https://cache.test/landing', 1));
  probe.phase('warm');
  bidi.emit(cacheNetworkEvents[1], event('one', 'https://cache.test/redirect', 0,
    { url: 'https://cache.test/redirect', status: 301, fromCache: false }));
  bidi.emit(cacheNetworkEvents[2], event('one', 'https://cache.test/landing', 1,
    { url: 'https://cache.test/landing', status: 200, fromCache: false }));
  assert.equal(probe.events.at(-1).phase, 'cold');
  bidi.emit(cacheNetworkEvents[0], event('two', 'https://cache.test/landing', 1));
  bidi.emit(cacheNetworkEvents[1], event('two', 'https://cache.test/landing', 1,
    { url: 'https://cache.test/landing', status: 200, fromCache: true }));
  assert.equal(hasFirefoxCacheSignal(probe.events, 'warm', entry), true);
  const count = probe.events.length;
  bidi.emit(cacheNetworkEvents[1], { ...event('two', 'https://cache.test/landing', 1), context: 'another-tab' });
  bidi.emit(cacheNetworkEvents[1], event('noise', 'https://cache.test/unrelated', 0));
  assert.equal(probe.events.length, count);
  probe.close(); bidi.emit(cacheNetworkEvents[0], event('three', 'https://cache.test/redirect', 0));
  assert.equal(probe.events.length, count);
});

test('native BiDi subscription cleanup uses returned IDs or the original legacy selector and exposes failures', async () => {
  for (const reply of [{ subscription: 'native-subscription' }, {}]) {
    const calls = [], subscription = await subscribeFirefoxCacheEvents(async (method, params) => {
      calls.push({ method, params }); return reply;
    }, 'owned-tab');
    await subscription.close(); await subscription.close();
    assert.equal(calls.length, 2, 'cleanup is idempotent');
    assert.equal(calls[0].method, 'session.subscribe');
    assert.equal(calls[1].method, 'session.unsubscribe');
    assert.deepEqual(calls[1].params, reply.subscription ? { subscriptions: [reply.subscription] } :
      { events: [...cacheNetworkEvents], contexts: ['owned-tab'] });
  }
  const subscription = await subscribeFirefoxCacheEvents(async method => {
    if (method === 'session.unsubscribe') throw new Error('native cleanup refused');
    return { subscription: 'native-subscription' };
  }, 'owned-tab');
  await assert.rejects(subscription.close(), /native cleanup refused/);
});

function model() {
  const usage = () => ({ ...structuredClone(cacheUsage), lastSample: null });
  return { extensionBaseUrl: 'moz-extension://owned-addon', requests: [{ encrypted: true, tlsProtocol: 'TLSv1.3' }],
    storageEvents: [{ type: 'storage:local', value: { dailyRuleUsage: { newValue: usage() } } }],
    cases: [301, 302].flatMap((status, i) => ['always', 'daily_limit'].map((mode, j) => {
      const ruleId = 1081 + i * 2 + j, sourceUrl = `https://cache.test/redirect/${ruleId}#entry%2Ffragment`,
        landingUrl = `https://cache.test/landing/${ruleId}#landing%2Ffragment`, token = `native-${ruleId}`;
      const state = () => ({ usage: usage(), statistics: { totalBlocked: 0, totalRedirects: 0, successfulFocusSessions: 0 } });
      const doc = timeOrigin => ({ href: landingUrl, token, timeOrigin, pageshowPersisted: false, serviceWorkerControlled: false });
      return { entry: { status, mode, ruleId, sourceUrl, landingUrl }, before: state(),
        cold: { ...state(), hits: { redirect: 1, landing: 1 }, document: doc(1) },
        warm: { ...state(), hits: { redirect: 1, landing: 1 }, document: doc(2) },
        blocked: { ...state(), statistics: { totalBlocked: 1, totalRedirects: 0, successfulFocusSessions: 0 },
          url: `moz-extension://owned-addon/blocked.html?reason=${mode}`, allowedResourceCount: 0, executed: [token, token],
          hits: { redirect: 1, landing: 1 }, installed: [{ id: ruleId, action: { type: 'redirect' }, condition: { resourceTypes: ['main_frame'] } }] },
        network: [{ kind: 'network.responseStarted', phase: 'cold', response: { url: sourceUrl.split('#')[0], status, fromCache: false } },
          { kind: 'network.responseCompleted', phase: 'warm', response: { url: landingUrl.split('#')[0], status: 200, fromCache: true } }] };
    })) };
}
test('Firefox warm-cache oracle rejects false cache evidence, execution, counter, transport and one-millisecond regressions', () => {
  requireFirefoxWarmRedirectCache(model());
  const mutations = {
    'warm origin request': e => e.cases[0].warm.hits.redirect++,
    'protected origin request': e => e.cases[0].blocked.hits.landing++,
    'missing native cache': e => e.cases[0].network.pop(),
    'unrelated native cache': e => e.cases[0].network[1].response.url = 'https://cache.test/other',
    'different HTML': e => e.cases[0].warm.document.token = 'different',
    'same document': e => e.cases[0].warm.document.timeOrigin = 1,
    'BFCache': e => e.cases[0].warm.document.pageshowPersisted = true,
    'site worker': e => e.cases[0].warm.document.serviceWorkerControlled = true,
    'lost fragment': e => e.cases[0].warm.document.href = e.cases[0].entry.landingUrl.split('#')[0],
    'protected execution': e => e.cases[0].blocked.executed.push('protected'),
    'wrong reason': e => e.cases[1].blocked.url = 'moz-extension://owned-addon/blocked.html?reason=always',
    'wrong add-on': e => e.cases[0].blocked.url = 'moz-extension://other/blocked.html?reason=always',
    'extra block': e => e.cases[0].blocked.statistics.totalBlocked++,
    'extra redirect': e => e.cases[0].warm.statistics.totalRedirects++,
    'extra Focus': e => e.cases[0].blocked.statistics.successfulFocusSessions++,
    'missing DNR': e => e.cases[0].blocked.installed = [],
    'one millisecond snapshot loss': e => e.cases[0].blocked.usage.usageRemaindersMs['1089:general']--,
    'one millisecond storage loss': e => e.storageEvents[0].value.dailyRuleUsage.newValue.usageRemaindersMs['1089:list-1']--,
    'plaintext transport': e => e.requests[0].encrypted = false
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const evidence = model(); mutate(evidence); assert.throws(() => requireFirefoxWarmRedirectCache(evidence), undefined, name);
  }
});

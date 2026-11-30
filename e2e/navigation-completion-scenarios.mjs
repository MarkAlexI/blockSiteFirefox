import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startNavigationCompletionFixture } from './navigation-completion-fixture.mjs';
import { createNavigationCompletionRuntime } from './navigation-completion-runtime.mjs';
import { requireNavigationCompletionEvidence } from './navigation-completion-evidence.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver,
  removeNavigationRestartObserver } from './navigation-restart-observer.mjs';
import { inBackground } from './scheduled-expiry-probes.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, accepts, label) {
  const deadline = Date.now() + 15000;
  let value;
  do { value = await read(); if (accepts(value)) return value; await delay(50); } while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
const assignment = (listId, daily = false) => ({ listId, disabledByUser: false,
  blockingMode: daily ? 'daily_limit' : 'always', schedule: null, dailyLimit: daily ? { minutes: 10 } : null });

export const navigationCompletionScenarios = ['http:', 'https:'].map(protocol => ({
  id: protocol === 'https:' ? '119' : '118', nativeCompletion: true, secureCompletion: protocol === 'https:',
  title: `${protocol === 'https:' ? 'HTTPS navigation' : 'Navigation'} completion: native stale callbacks preserve a newer chain and completed visits allow JavaScript revisits`,
  async prepare(e) {
    const source = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
    const runtime = await createNavigationCompletionRuntime(source);
    e.navigationCompletionRuntime = runtime; e.config.extensionSource = runtime.directory;
    const close = e.close.bind(e);
    e.close = async () => {
      try { await close(); }
      finally { try { await e.navigationCompletionFixture?.close(); } finally { await runtime.close(); } }
    };
    if (protocol === 'https:') {
      const fixture = await startNavigationCompletionFixture({ protocol });
      e.navigationCompletionFixture = fixture;
      e.config.fixtureCaCertificates = [fixture.tls.ca];
    }
  },
  async run(e) {
    assert.ok(e.navigationCompletionRuntime, 'explicit temporary callback-latency runtime required');
    const server = e.navigationCompletionFixture || await startNavigationCompletionFixture({ protocol });
    assert.equal(server.protocol, protocol); e.navigationFixture = server;
    const evidence = { provenance: e.navigationCompletionRuntime.provenance, urls: server.urls,
      transport: { protocol, origin: server.origin, tls: server.tls ? {
        caSha256: server.tls.caSha256, certificateSha256: server.tls.certificateSha256, spki: server.tls.spki
      } : null }, requests: server.requests, snapshots: {}, scriptNavigations: [] };
    let observer, primary;
    const probe = () => inBackground(e, view => view.__bdNavigationCompletion.read());
    const read = async () => ({ ...await observer.evaluate(readNavigationRestartObserver), probe: await probe() });
    const capture = async (name, value) => {
      const state = value || await read();
      evidence.snapshots[name] = { ...state, eventCount: state.events.length };
      delete evidence.snapshots[name].events;
      return state;
    };
    const tab = state => state.tabs.find(tab => tab.id === evidence.tabId);
    const empty = state => Object.keys(state.chains).length === 0;
    const at = (state, url) => tab(state)?.url === url && tab(state).status === 'complete';
    const arm = (token, urls) => inBackground(e, (view, plan) => view.__bdNavigationCompletion.arm(plan),
      { token, urls, tabId: evidence.tabId });
    const release = async () => {
      const ids = await inBackground(e, view => view.__bdNavigationCompletion.release());
      assert.ok(ids.length, 'at least one genuine completion callback was withheld');
      await until(probe, p => ids.every(id => p.events.some(event => event.id === id && event.kind === 'settled')),
        'the original native callback finished processing after release');
    };
    const update = url => observer.evaluate(({ tabId, url }) => (globalThis.browser || chrome).tabs.update(tabId, { url }),
      { tabId: evidence.tabId, url });
    const scriptNavigate = async (page, url) => {
      evidence.scriptNavigations.push(await page.evaluate(url => {
        const command = { from: location.href, timeOrigin: performance.timeOrigin, to: url };
        // Return the old document's proof before its real JS navigation runs.
        setTimeout(() => location.assign(url), 0); return command;
      }, url));
    };
    try {
      await e.seed({ pro: true, rules: [
        { id: 1181, blockURL: server.urls.sourceWeb, redirectURL: server.urls.web,
          category: 'social', isWhitelist: false, assignments: [assignment('general')] },
        { id: 1182, blockURL: server.urls.sourceLoop, redirectURL: server.urls.loop,
          category: 'social', isWhitelist: false, assignments: [assignment('general')] },
        { id: 1189, blockURL: 'unrelated-r09-budget', redirectURL: '', category: 'social', isWhitelist: false,
          assignments: [assignment('general', true), assignment('list-1', true)] }
      ], rawUsage: { version: 2, usageSeconds: { '1189:general': 123, '1189:list-1': 43 },
        usageRemaindersMs: { '1189:general': 417, '1189:list-1': 991 }, lastSample: null } });
      const options = await e.openOptions(); await e.reconcile(options);
      const base = await options.evaluate(() => (globalThis.browser || chrome).runtime.getURL(''));
      evidence.blockedUrl = `${base}blocked.html`;
      evidence.installed = await options.evaluate(() => (globalThis.browser || chrome).declarativeNetRequest.getDynamicRules());
      observer = await e.newPage(`${base}manifest.json`);
      await observer.evaluate(installNavigationRestartObserver);
      const page = await e.newPage(server.urls.start);
      const started = await until(read, s => s.tabs.some(tab => tab.url === server.urls.start && tab.status === 'complete') && empty(s),
        'completed initial native document');
      evidence.tabId = started.tabs.find(tab => tab.url === server.urls.start).id;
      await capture('initial', started);

      await arm('web-spa-completion', [server.urls.web, server.urls.spa]);
      await update(`${server.urls.sourceWeb}?entry=a%2Fb#entry%2Ffragment`);
      await capture('webHeld', await until(read, s => at(s, server.urls.web) && s.probe.held.length > 0 && s.chains[evidence.tabId],
        'a real web completion is held before production handles it'));
      evidence.spaDocument = await page.evaluate(url => {
        const before = { href: location.href, timeOrigin: performance.timeOrigin };
        history.replaceState({}, '', url);
        return { before, after: { href: location.href, timeOrigin: performance.timeOrigin } };
      }, server.urls.spa);
      await capture('webSpaHeld', await until(read, s => at(s, server.urls.spa) && s.probe.held.length > 0,
        'same native document changed its fragment before callback delivery'));
      await release();
      await capture('webReleased', await until(read, s => at(s, server.urls.spa) && empty(s),
        'completed SPA document releases its guard despite its changed URL'));
      await scriptNavigate(page, `${server.urls.sourceWeb}?entry=js#revisit%2Ffragment`);
      await capture('webRevisited', await until(read, s => at(s, server.urls.web) && empty(s) &&
        s.statistics.totalRedirects === started.statistics.totalRedirects + 2, 'a new JS visit reaches the real target again'));
      evidence.revisitedDocument = await page.evaluate(() => ({ href: location.href, timeOrigin: performance.timeOrigin }));

      await arm('stale-native-completion', [server.urls.old]);
      await update(server.urls.old);
      await capture('staleOldHeld', await until(read, s => at(s, server.urls.old) && empty(s) && s.probe.held.length > 0,
        'an older allowed document has an actual withheld native completion'));
      await scriptNavigate(page, `${server.urls.sourceLoop}#entry%2Ffragment`);
      await until(() => server.pending, pending => pending.includes(0), 'new native target is waiting for real HTTP response headers');
      await capture('loopHeld', await until(read, s => tab(s)?.status === 'loading' && s.chains[evidence.tabId] &&
        s.statistics.totalRedirects === started.statistics.totalRedirects + 3, 'new unfinished chain is durably checkpointed'));
      await release();
      const afterStale = await capture('staleReleased');
      assert.deepEqual(afterStale.chains, evidence.snapshots.loopHeld.chains,
        'late completion of the old document must not erase the new unfinished chain');
      evidence.firstHttpReleaseAt = server.release(0);
      await capture('firstBlocked', await until(read, s => at(s, evidence.blockedUrl) && empty(s) &&
        s.statistics.totalBlocked === started.statistics.totalBlocked + 1, 'native HTTP return stops once and its blocked document completes'));
      await scriptNavigate(page, `${server.urls.sourceLoop}#manual-revisit%2Ffragment`);
      await until(() => server.pending, pending => pending.includes(1), 'a completed blocked visit permits a new authorized target');
      await capture('revisitHeld', await until(read, s => tab(s)?.status === 'loading' && s.chains[evidence.tabId] &&
        s.statistics.totalRedirects === started.statistics.totalRedirects + 4, 'the post-block JS revisit has a fresh guard'));
      evidence.secondHttpReleaseAt = server.release(1);
      const final = await until(read, s => at(s, evidence.blockedUrl) && empty(s) &&
        s.statistics.totalBlocked === started.statistics.totalBlocked + 2, 'the fresh visit stops its own loop exactly once');
      await capture('final', final); evidence.events = final.events;
      requireNavigationCompletionEvidence(evidence);
    } catch (error) { primary = error; }
    finally {
      const cleanupErrors = [];
      try { await inBackground(e, view => view.__bdNavigationCompletion.release()); } catch (error) { cleanupErrors.push(String(error)); }
      if (observer) {
        try { evidence.lastObservation = await read(); } catch (error) { cleanupErrors.push(String(error)); }
        try { await observer.evaluate(removeNavigationRestartObserver); } catch (error) { cleanupErrors.push(String(error)); }
      }
      e.navigationFixture = null;
      try { await server.close(); } catch (error) { cleanupErrors.push(String(error)); }
      evidence.cleanupErrors = cleanupErrors;
      if (primary) evidence.primaryError = String(primary);
      try {
        if (e.testInfo) await e.testInfo.attach('navigation-completion', { contentType: 'application/json', body: JSON.stringify(evidence) });
        else e.result.navigationCompletion = evidence;
      } catch (error) { cleanupErrors.push(String(error)); }
      if (!primary && cleanupErrors.length) primary = new Error(cleanupErrors.join('; '));
    }
    if (primary) throw primary;
  }
}));

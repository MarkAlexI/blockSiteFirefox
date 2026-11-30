import assert from 'node:assert/strict';
import { send, poll, equalEventually } from './fixtures.mjs';
import { startNativeRedirectCacheFixture } from './native-redirect-cache-fixture.mjs';
import { cacheUsage, requireCacheUsage, subscribeFirefoxCacheEvents, observeFirefoxRedirectCache,
  hasFirefoxCacheSignal, requireFirefoxWarmRedirectCache } from './native-redirect-cache-evidence.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver,
  removeNavigationRestartObserver } from './navigation-restart-observer.mjs';

export const warmRedirectCacheScenarios = [{
  id: '120', title: 'Navigation cache: native warm 301 and 302 responses obey Basic and exhausted Daily Limit rules',
  async prepare(e) {
    const fixture = await startNativeRedirectCacheFixture();
    e.nativeRedirectCacheFixture = fixture;
    e.config.fixtureCaCertificates = [...(e.config.fixtureCaCertificates || []), fixture.ca];
    const close = e.close.bind(e);
    e.close = async () => {
      let primary;
      try { await close(); } catch (error) { primary = error; }
      try { await fixture.close(); }
      catch (error) { e.result.nativeCacheCleanupError = String(error); primary ||= error; }
      if (primary) throw primary;
    };
  },
  async run(e) {
    const fixture = e.nativeRedirectCacheFixture;
    assert.ok(fixture, 'the real loopback TLS server must be prepared before native certificate setup');
    const evidence = e.result.nativeRedirectCacheEvidence = { extensionBaseUrl: e.baseUrl,
      browserVersion: e.result.browser.browserVersion, cases: [], storageEvents: [], requests: fixture.requests,
      nativeNetwork: { transport: 'owned loopback TLS', interception: false, origin: fixture.origin, tls: fixture.tls } };
    const entries = [301, 302].flatMap((status, i) => ['always', 'daily_limit'].map((mode, j) =>
      fixture.createCase(status, mode, 1081 + i * 2 + j)));
    const assignment = (listId, daily) => ({ listId, disabledByUser: false, blockingMode: daily ? 'daily_limit' : 'always',
      schedule: null, dailyLimit: daily ? { minutes: 1 } : null });
    let observer, primary;
    try {
      await e.seed({ pro: true, active: 'general', rawUsage: { version: 2, ...cacheUsage, lastSample: null }, rules: [
        ...entries.map(entry => ({ id: entry.ruleId, blockURL: entry.sourceUrl.split('#')[0], redirectURL: '',
          category: 'social', isWhitelist: false, assignments: [assignment('list-1', entry.mode === 'daily_limit')] })),
        { id: 1089, blockURL: 'unrelated-r10-budget.bd-e2e.test', redirectURL: '', category: 'social', isWhitelist: false,
          assignments: ['general', 'list-1'].map(listId => ({ ...assignment(listId, true), dailyLimit: { minutes: 10 } })) }
      ] });
      const options = await e.openOptions(); await e.reconcile(options);
      observer = await e.newPage(`${e.baseUrl}/manifest.json`);
      await observer.evaluate(installNavigationRestartObserver);
      const read = async () => {
        const state = await e.state(['statistics']); requireCacheUsage(state.dailyRuleUsage);
        return { usage: state.dailyRuleUsage, statistics: state.statistics, installed: state.dnr };
      };
      const sourceRules = async () => (await e.state()).dnr.filter(rule => entries.some(entry => entry.ruleId === rule.id));
      const activate = async listId => {
        const state = await e.state(), reply = await send(options, 'rules:activateList', { listId,
          expectedGeneration: state.rulesGeneration ?? null,
          expectedListRevision: state.ruleListRevisions?.[listId] ?? null });
        assert.equal(reply.success, true, JSON.stringify(reply));
        await equalEventually(async () => (await e.state()).activeRuleListId, listId, 'active native profile');
        await equalEventually(async () => (await sourceRules()).map(rule => rule.id).sort((a, b) => a - b),
          listId === 'list-1' ? entries.map(entry => entry.ruleId) : [], 'native source rules installed');
        if (listId === 'list-1') assert.equal(new Set((await sourceRules()).map(rule => rule.condition.urlFilter)).size, 4);
      };
      const hits = entry => Object.fromEntries(['redirect', 'landing'].map(kind => [kind,
        fixture.requests.filter(r => r.caseId === entry.caseId && r.kind === kind).length]));
      for (const entry of entries) {
        const item = { entry }; evidence.cases.push(item);
        const page = await e.newPage(entry.neutralUrl); await page.front();
        const network = observeFirefoxRedirectCache(e.bidi, page.context, entry), executed = [];
        let subscription, caseError;
        const consoleLog = event => {
          if (event.source?.context === page.context && event.text?.startsWith('bd-r10-executed:')) {
            executed.push(event.text.slice(16));
          }
        };
        e.bidi.on('log.entryAdded', consoleLog);
        try {
          subscription = await subscribeFirefoxCacheEvents((method, params) => e.command(method, params), page.context);
          item.subscription = subscription.subscription;
          item.before = await read();
          for (const phase of ['cold', 'warm']) {
            network.phase(phase); await page.click('#navigate');
            await equalEventually(() => page.url(), entry.landingUrl, `${phase} exact landing URL and fragment`);
            await poll(() => page.evaluate(() => window.__bdCacheVisit), doc =>
              doc?.href === entry.landingUrl && doc.pageshowPersisted === false, `${phase} new document complete`);
            if (phase === 'warm') await poll(() => hasFirefoxCacheSignal(network.events, 'warm', entry), Boolean,
              'native BiDi response.fromCache positive control');
            item[phase] = { ...await read(), document: await page.evaluate(() => window.__bdCacheVisit), hits: hits(entry) };
            if (phase === 'cold') await page.goto(entry.neutralUrl);
          }
          assert.deepEqual(item.warm.hits, item.cold.hits); assert.equal(item.warm.document.token, item.cold.document.token);
          await page.goto(entry.neutralUrl); network.phase('protected'); await activate('list-1');
          try { await page.click('#navigate'); }
          catch (error) { if (!(await page.url()).startsWith(`${e.baseUrl}/blocked.html`)) throw error; }
          await poll(() => page.url(), url => url.startsWith(`${e.baseUrl}/blocked.html`), 'native blocked document');
          await page.element('#blockedHeading');
          await equalEventually(async () => (await read()).statistics.totalBlocked, item.warm.statistics.totalBlocked + 1, 'one block');
          item.blocked = { ...await read(), url: await page.url(), executed: [...executed], hits: hits(entry),
            allowedResourceCount: await page.count('#allowed-resource') };
          item.network = [...network.events];
        } catch (error) { caseError = error; }
        finally {
          network.close(); e.bidi.off('log.entryAdded', consoleLog); item.cleanupErrors = [];
          for (const close of [() => subscription?.close(),
            () => e.command('browsingContext.close', { context: page.context })]) {
            try { await close(); } catch (error) { item.cleanupErrors.push(String(error)); }
          }
          if (!caseError && item.cleanupErrors.length) caseError = new Error(item.cleanupErrors.join('; '));
        }
        if (caseError) throw caseError;
        await activate('general');
      }
      evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events;
      requireFirefoxWarmRedirectCache(evidence);
    } catch (error) { primary = error; }
    finally {
      if (observer) {
        try { evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events; }
        catch (error) { evidence.observationError = String(error); primary ||= error; }
        try { await observer.evaluate(removeNavigationRestartObserver); }
        catch (error) { evidence.cleanupError = String(error); primary ||= error; }
      }
      if (primary) evidence.primaryError = String(primary);
    }
    if (primary) throw primary;
  }
}];

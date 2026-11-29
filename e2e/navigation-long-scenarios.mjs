import assert from 'node:assert/strict';
import { startNavigationLongFixture } from './navigation-long-fixture.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver,
  removeNavigationRestartObserver } from './navigation-restart-observer.mjs';
import { requireNavigationLongEvidence } from './navigation-long-evidence.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, accepts, label) {
  const deadline = Date.now() + 15000;
  let value;
  do { value = await read(); if (accepts(value)) return value; await delay(50); } while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
const assignment = (listId, daily = false) => ({ listId, disabledByUser: false,
  blockingMode: daily ? 'daily_limit' : 'always', schedule: null, dailyLimit: daily ? { minutes: 10 } : null });

export const navigationLongScenarios = [{
  id: '116', title: 'Navigation chain: forty native HTTP hops allow a safe landing and stop only a repeated rule target',
  async run(e) {
    const server = await startNavigationLongFixture(); e.navigationFixture = server;
    const evidence = { length: server.length, landing: server.landing, requests: server.requests, cases: [] };
    let observer, primaryError;
    const read = () => observer.evaluate(readNavigationRestartObserver);
    try {
      const rules = ['safe', 'loop'].flatMap((mode, group) => Array.from({ length: server.length }, (_, i) => ({
        id: 116000 + group * 100 + i, blockURL: server.blocked(mode, i), redirectURL: server.target(mode, i),
        category: 'social', isWhitelist: false, assignments: [assignment('general')]
      })));
      rules.push({ id: 116999, blockURL: 'unrelated-r07-budget', redirectURL: '', category: 'social',
        isWhitelist: false, assignments: [assignment('general', true), assignment('list-1', true)] });
      await e.seed({ pro: true, rules, rawUsage: { version: 2,
        usageSeconds: { '116999:general': 123, '116999:list-1': 43 },
        usageRemaindersMs: { '116999:general': 417, '116999:list-1': 991 }, lastSample: null } });
      const control = await e.openOptions(); await e.reconcile(control);
      const base = await control.evaluate(() => (globalThis.browser || chrome).runtime.getURL(''));
      evidence.blockedUrl = `${base}blocked.html`;
      observer = await e.newPage(`${base}manifest.json`);
      await observer.evaluate(installNavigationRestartObserver);
      const installed = await observer.evaluate(() => (globalThis.browser || chrome).declarativeNetRequest.getDynamicRules());
      for (const seed of rules.filter(rule => rule.id !== 116999)) {
        const rule = installed.find(rule => rule.id === seed.id);
        assert.equal(rule?.action?.type, 'redirect', 'owned rule installed in native DNR');
        assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
        const redirect = new URL(rule.action.redirect.url);
        assert.equal(redirect.pathname, '/redirect.html');
        assert.equal(redirect.searchParams.get('to'), seed.redirectURL, 'encoded query and fragment reach the installed rule');
      }
      for (const mode of ['safe', 'loop']) {
        const start = `${server.origin}/r07/${mode}/start`;
        const page = await e.newPage(start);
        const initial = await until(read, state => Object.keys(state.chains).length === 0 &&
          state.tabs.some(tab => tab.url === start && tab.status === 'complete'), 'native completed start document');
        const item = { mode, initial, tabId: initial.tabs.find(tab => tab.url === start).id,
          targets: Array.from({ length: server.length }, (_, i) => server.target(mode, i)),
          sources: rules.filter(rule => rule.id !== 116999 && rule.blockURL.includes(`/r07/${mode}/`)).map(rule => rule.blockURL),
          checkpoints: [] };
        delete item.initial.events;
        evidence.cases.push(item);
        const navigation = page.goto(`${server.blocked(mode, 0)}#entry%2Ffragment`).then(() => null, error =>
          /NS_BINDING_ABORTED|net::ERR_ABORTED/.test(error.message) ? null : String(error));
        for (let i = 0; i < server.length; i++) {
          await until(() => server.pending, pending => pending.some(held => held.mode === mode && held.step === i),
            `${mode} native target ${i} holds actual HTTP response headers`);
          const state = await read();
          // The final passive trace covers the whole case; do not duplicate
          // its growing event history in every checkpoint attachment.
          delete state.events; item.checkpoints.push(state);
          assert.equal(state.chains[item.tabId]?.hops.length, i + 1, 'all distinct native hops survive in one unfinished chain');
          assert.equal(state.statistics.totalBlocked, initial.statistics.totalBlocked, 'no premature block');
          server.release(mode, i);
        }
        item.final = await until(read, state => Object.keys(state.chains).length === 0 &&
          state.tabs.some(tab => tab.id === item.tabId && tab.status === 'complete' &&
            tab.url === (mode === 'safe' ? server.landing : evidence.blockedUrl)), 'native terminal document and checkpoint cleanup');
        item.navigationErrors = [await navigation].filter(Boolean);
        if (mode === 'safe') assert.equal(await page.evaluate(() => document.querySelector('h1')?.textContent), 'BD long redirect landing');
      }
      requireNavigationLongEvidence(evidence);
    } catch (error) { primaryError = error; }
    finally {
      const cleanupErrors = [];
      if (observer) {
        try { evidence.lastObservation = await read(); } catch (error) { cleanupErrors.push(String(error)); }
        try { await observer.evaluate(removeNavigationRestartObserver); } catch (error) { cleanupErrors.push(String(error)); }
      }
      e.navigationFixture = null;
      try { await server.close(); } catch (error) { cleanupErrors.push(String(error)); }
      evidence.cleanupErrors = cleanupErrors;
      if (primaryError) evidence.primaryError = String(primaryError);
      try {
        if (e.testInfo) await e.testInfo.attach('navigation-long', { contentType: 'application/json', body: JSON.stringify(evidence) });
        else e.result.navigationLong = evidence;
      } catch (error) { cleanupErrors.push(String(error)); }
      if (!primaryError && cleanupErrors.length) primaryError = new Error(cleanupErrors.join('; '));
    }
    if (primaryError) throw primaryError;
  }
}];

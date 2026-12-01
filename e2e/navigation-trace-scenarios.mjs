import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNavigationTraceRuntime } from './navigation-trace-runtime.mjs';
import { startNavigationTraceFixture } from './navigation-trace-fixture.mjs';
import { traceUsage, requireTraceUsage, requireNavigationTrace } from './navigation-trace-evidence.mjs';
import { installNavigationTraceObserver, readNavigationTraceObserver, setNavigationTracePhase,
  removeNavigationTraceObserver, navigationTraceSnapshot, readNavigationTraceDocument,
  blockedNavigationTraceSnapshot } from './navigation-trace-observer.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver, removeNavigationRestartObserver } from './navigation-restart-observer.mjs';

async function until(read, check, label) {
  const deadline = Date.now() + 15000; let value;
  do { value = await read(); if (check(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
  while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
export async function createNavigationTraceResources(source) {
  const runtime = await createNavigationTraceRuntime(source); let server;
  try { server = await startNavigationTraceFixture(); }
  catch (error) { await runtime.close(); throw error; }
  return { runtime, server, async close() {
    const results = await Promise.allSettled([server.close(), runtime.close()]);
    const failed = results.filter(result => result.status === 'rejected');
    if (failed.length) throw new AggregateError(failed.map(result => result.reason), 'Trace resources cleanup');
  } };
}
async function run(e) {
  const server = e.navigationTraceFixture, provenance = e.navigationTraceRuntime?.provenance;
  assert.ok(server && provenance);
  const entries = ['always', 'daily_limit'].map(reason => server.createCase(reason));
  const base = e.baseUrl || `chrome-extension://${e.id}`;
  const evidence = { provenance, extensionBaseUrl: base, requests: server.requests, cases: [], storageEvents: [] };
  if (!e.testInfo) e.result.navigationTraceEvidence = evidence;
  const assignment = (listId, daily = false) => ({ listId, disabledByUser: false, schedule: null,
    blockingMode: daily ? 'daily_limit' : 'always', dailyLimit: daily ? { minutes: 1 } : null });
  let observer, primary;
  try {
    await e.seed({ pro: true, active: 'list-1', rawUsage: { version: 2, ...traceUsage, lastSample: null }, rules: [
      ...entries.map((entry, index) => ({ id: 1221 + index, blockURL: `${server.origins.old}/h07-blocked/${entry.reason}`,
        redirectURL: '', category: 'social', isWhitelist: false, assignments: [assignment('list-1', index === 1)] })),
      { id: 1229, blockURL: 'unrelated-h07.bd-e2e.test', redirectURL: '', category: 'social', isWhitelist: false,
        assignments: ['general', 'list-1'].map(listId => ({ ...assignment(listId, true), dailyLimit: { minutes: 10 } })) }
    ] });
    const options = await e.openOptions(); await e.reconcile(options);
    await until(async () => (await e.state()).dnr.map(rule => rule.id).sort((a, b) => a - b),
      ids => JSON.stringify(ids) === '[1221,1222]', 'protected native main-frame rules installed');
    observer = await e.newPage(`${base}/manifest.json`);
    evidence.observer = await observer.evaluate(installNavigationTraceObserver, { origins: Object.values(server.origins), base });
    await observer.evaluate(installNavigationRestartObserver);
    const state = async () => { const value = await e.state(['statistics']); requireTraceUsage(value.dailyRuleUsage);
      return { usage: value.dailyRuleUsage, statistics: value.statistics, installed: value.dnr }; };
    const journal = () => observer.evaluate(readNavigationTraceObserver);
    for (const entry of entries) {
      const item = { entry, before: await state(), snapshots: {} }; evidence.cases.push(item);
      const phase = value => observer.evaluate(setNavigationTracePhase, `${entry.reason}:${value}`);
      await phase('old'); const page = await e.newPage(entry.oldUrl);
      if (page.front) await page.front(); else await page.bringToFront();
      const tabId = await observer.evaluate(async url => {
        const tabs = (await (globalThis.browser || chrome).tabs.query({})).filter(tab => tab.url === url);
        if (tabs.length !== 1) throw new Error('Expected one trace tab'); return tabs[0].id;
      }, entry.oldUrl);
      const blockedSnapshot = async () => observer.evaluate(blockedNavigationTraceSnapshot,
        { tabId, document: await page.evaluate(readNavigationTraceDocument) });
      const capture = async (name, url) => { item.snapshots[name] = await until(
        name === 'blocked' ? blockedSnapshot : () => observer.evaluate(navigationTraceSnapshot, tabId), value => value?.document.url === url &&
          value.tab.status === 'complete' && (name === 'blocked' ? !!value.document.heading : !!value.document.token),
        `native document ${name}`); };
      await capture('old', entry.oldUrl);
      item.beaconAccepted = await page.evaluate(url => navigator.sendBeacon(url, 'h07-native-beacon'), entry.beaconUrl);
      assert.equal(item.beaconAccepted, true);
      await until(async () => ({ pending: server.beaconPending(entry.caseId), journal: await journal() }),
        value => value.pending && value.journal.events.some(row => row.source === 'request' &&
          row.event === 'onBeforeRequest' && row.details.url === entry.beaconUrl), 'old native beacon held at HTTP server');
      await phase('next'); await page.click('#next'); await capture('next', entry.nextUrl);
      item.pendingAtNext = server.beaconPending(entry.caseId); assert.equal(item.pendingAtNext, true);
      await phase('history'); await page.evaluate(url => history.pushState({ h07: true }, '', url), entry.spaUrl);
      await capture('history', entry.spaUrl);
      await phase('hash'); await page.evaluate(url => { location.hash = new URL(url).hash; }, entry.hashUrl);
      await capture('hash', entry.hashUrl);
      await phase('blocked');
      try { await page.click('#blocked'); }
      catch (error) { if (!(await page.url()).startsWith(`${base}/blocked.html`)) throw error; }
      await until(() => page.url(), url => url.startsWith(`${base}/blocked.html`), 'new blocked document');
      if (page.element) await page.element('#blockedHeading'); else await page.locator('#blockedHeading').waitFor();
      await capture('blocked', await page.url());
      await until(async () => (await state()).statistics.totalBlocked,
        value => value === item.before.statistics.totalBlocked + 1, 'one top-level block');
      item.afterBlocked = await state(); item.pendingAtBlocked = server.beaconPending(entry.caseId);
      assert.equal(item.pendingAtBlocked, true);
      await phase('late-release'); server.releaseBeacon(entry.caseId);
      await until(journal, value => value.events.some(row => row.source === 'request' &&
        row.event === 'onCompleted' && row.details.url === entry.beaconUrl), 'old document response after new blocked document');
      item.snapshots.afterLate = await blockedSnapshot(); item.afterLate = await state();
      if (page.close) await page.close(); else await e.command('browsingContext.close', { context: page.context });
    }
    evidence.journal = await journal(); evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events;
    requireNavigationTrace(evidence);
  } catch (error) { primary = error; }
  finally {
    if (observer) {
      try { evidence.journal = await observer.evaluate(readNavigationTraceObserver);
        evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events; }
      catch (error) { evidence.observationError = String(error); primary ||= error; }
      for (const remove of [removeNavigationTraceObserver, removeNavigationRestartObserver]) {
        try { await observer.evaluate(remove); } catch (error) { (evidence.cleanupErrors ||= []).push(String(error)); primary ||= error; }
      }
    }
    if (primary) evidence.primaryError = String(primary);
    if (e.testInfo) await e.testInfo.attach('native-navigation-trace', { contentType: 'application/json', body: JSON.stringify(evidence) });
  }
  if (primary) throw primary;
}
export const navigationTraceScenarios = [{ id: '122',
  title: 'Navigation trace: late old-document responses preserve cross-site blocking and exact budgets',
  async prepare(e) {
    const source = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
    const resources = await createNavigationTraceResources(source);
    e.navigationTraceFixture = resources.server; e.navigationTraceRuntime = resources.runtime;
    e.config.extensionSource = resources.runtime.directory;
    const close = e.close.bind(e);
    e.close = async () => {
      let primary;
      try { await close(); } catch (error) { primary = error; }
      try { await resources.close(); } catch (error) { e.result.traceResourceCleanupError = String(error); primary ||= error; }
      if (primary) throw primary;
    };
  }, run }];

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDnrPriorityFixture, prioritySources } from './dnr-priority-fixture.mjs';
import { createDnrPriorityRuntime } from './dnr-priority-runtime.mjs';
import { priorityUsage, requirePriorityUsage, requireDnrPriorityEvidence } from './dnr-priority-evidence.mjs';
import { readDnrPriorityState, pauseDnrPriorityReconcile, restoreDnrPriorityReconcile, resetDnrPriorityFixture,
  installDnrPriorityPhase, fetchDnrPriorityCase, dnrPriorityDocument } from './dnr-priority-probes.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver, removeNavigationRestartObserver } from './navigation-restart-observer.mjs';

async function until(read, check, label) {
  const deadline = Date.now() + 15000; let value;
  do { value = await read(); if (check(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
  while (Date.now() < deadline); assert.fail(`${label}: ${JSON.stringify(value)}`);
}
export async function createDnrPriorityResources(source) {
  const server = await startDnrPriorityFixture(); let runtime;
  try { runtime = await createDnrPriorityRuntime(source, server.cases.map(item => item.rules.static)); }
  catch (error) { await server.close(); throw error; }
  return { runtime, server, async close() {
    const results = await Promise.allSettled([server.close(), runtime.close()]);
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Priority fixture cleanup');
  } };
}
async function run(e) {
  const server = e.dnrPriorityFixture, provenance = e.dnrPriorityRuntime?.provenance;
  assert.ok(server && provenance);
  const base = e.baseUrl || `chrome-extension://${e.id}`, ids = server.cases.map(item => item.rules.dynamic.id);
  const evidence = { origin: server.origin, extensionBaseUrl: base, definitions: server.cases, provenance,
    requests: server.requests, phases: [], production: [], storageEvents: [] };
  if (!e.testInfo) e.result.dnrPriorityEvidence = evidence;
  let observer, paused = false, restored = false, primary;
  try {
    const assignment = daily => ({ listId: 'list-1', disabledByUser: false, schedule: null,
      blockingMode: daily ? 'daily_limit' : 'always', dailyLimit: daily ? { minutes: 1 } : null });
    await e.seed({ pro: true, active: 'list-1', rawUsage: { version: 2, ...priorityUsage, lastSample: null }, rules: [
      ...['always','daily_limit'].map((reason, index) => ({ id: 1231 + index, blockURL: `${server.origin}/h02/production/${reason}`,
        redirectURL: '', isWhitelist: false, category: 'social', assignments: [assignment(index === 1)] })),
      { id: 1239, blockURL: 'unrelated-h02.bd-e2e.test', redirectURL: '', isWhitelist: false, category: 'social',
        assignments: ['general','list-1'].map(listId => ({ ...assignment(true), listId, dailyLimit: { minutes: 10 } })) }
    ] });
    const options = await e.openOptions(); await e.reconcile(options);
    observer = await e.newPage(`${base}/manifest.json`); await observer.evaluate(installNavigationRestartObserver);
    const state = async () => { const value = await observer.evaluate(readDnrPriorityState); requirePriorityUsage(value.dailyRuleUsage); return value; };
    evidence.baseline = await until(state, value => JSON.stringify(value.dynamic.map(rule => rule.id).sort((a,b)=>a-b)) === '[1231,1232]', 'production rules installed');
    const page = await e.newPage(server.controlUrl); if (page.front) await page.front(); else await page.bringToFront();
    evidence.beforeDocument = await page.evaluate(dnrPriorityDocument);
    // The production synchronizer correctly removes unknown dynamic rules on
    // its minute tick. Pause only that owned profile alarm for this native API
    // fixture, then restore it before testing ordinary production blocking.
    evidence.minuteBefore = await observer.evaluate(pauseDnrPriorityReconcile); paused = true;
    // Drain the production sync queue after clearing its periodic trigger.
    await e.reconcile(options);
    for (const name of ['forward','reverse']) {
      server.phase(name); await observer.evaluate(resetDnrPriorityFixture, ids);
      const order = name === 'forward' ? [...prioritySources] : [...prioritySources].reverse();
      const sourceRules = source => { const rows = server.cases.map(item => item.rules[source]); return name === 'reverse' ? rows.reverse() : rows; };
      await observer.evaluate(installDnrPriorityPhase, { order, dynamic: sourceRules('dynamic'), session: sourceRules('session') });
      const phase = { name, order, state: await state(), results: [] }; evidence.phases.push(phase);
      for (const entry of server.cases) phase.results.push({ key: entry.key,
        response: await page.evaluate(fetchDnrPriorityCase, `${entry.target}?order=${name}#request%2Ffragment`) });
      phase.state = await state();
    }
    evidence.afterDocument = await page.evaluate(dnrPriorityDocument);
    await observer.evaluate(resetDnrPriorityFixture, ids);
    await observer.evaluate(restoreDnrPriorityReconcile, evidence.minuteBefore); restored = true;
    evidence.afterCleanup = await state(); server.phase('production');
    for (const reason of ['always','daily_limit']) {
      const target = await e.newPage();
      try { await target.goto(`${server.origin}/h02/production/${reason}#production%2Ffragment`); }
      catch (error) { if (!(await target.url()).startsWith(`${base}/blocked.html`)) throw error; }
      await until(() => target.url(), value => value.startsWith(`${base}/blocked.html`), 'production blocked document');
      if (target.element) await target.element('#blockedHeading'); else await target.locator('#blockedHeading').waitFor();
      await until(async () => (await state()).statistics.totalBlocked,
        value => value === evidence.baseline.statistics.totalBlocked + evidence.production.length + 1, 'one production block');
      evidence.production.push({ reason, url: await target.url(), heading: await target.evaluate(() => document.querySelector('#blockedHeading').textContent), state: await state() });
      if (target.close) await target.close(); else await e.command('browsingContext.close', { context: target.context });
    }
    evidence.final = await state(); evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events;
    requireDnrPriorityEvidence(evidence);
  } catch (error) { primary = error; }
  finally {
    if (observer) {
      for (const cleanup of [() => observer.evaluate(resetDnrPriorityFixture, ids),
        () => paused && !restored ? observer.evaluate(restoreDnrPriorityReconcile, evidence.minuteBefore) : undefined,
        async () => { evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events; },
        () => observer.evaluate(removeNavigationRestartObserver)]) {
        try { await cleanup(); }
        catch (error) { (evidence.cleanupErrors ||= []).push(String(error)); primary ||= error; }
      }
    }
    if (primary) evidence.primaryError = String(primary);
    if (e.testInfo) await e.testInfo.attach('native-dnr-priorities', { contentType: 'application/json', body: JSON.stringify(evidence) });
  }
  if (primary) throw primary;
}
export const dnrPriorityScenarios = [{ id: '123', title: 'DNR priorities: static dynamic and session decisions preserve production blocking and budgets',
  async prepare(e) {
    const source = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
    const resources = await createDnrPriorityResources(source); e.dnrPriorityRuntime = resources.runtime; e.dnrPriorityFixture = resources.server;
    e.config.extensionSource = resources.runtime.directory;
    const close = e.close.bind(e);
    e.close = async () => { let primary; try { await close(); } catch (error) { primary = error; }
      try { await resources.close(); } catch (error) { e.result.priorityResourceCleanupError = String(error); primary ||= error; }
      if (primary) throw primary; };
  }, run }];

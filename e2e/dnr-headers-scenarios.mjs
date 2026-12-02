import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prioritySources } from './dnr-priority-fixture.mjs';
import { startHeaderFixture, headerRules, headerUrl, fetchHeaderCase, seedHeaderStatistics } from './dnr-headers-fixture.mjs';
import { requireHeaderEvidence } from './dnr-headers-evidence.mjs';
import { setAllowAllOwner } from './dnr-allow-all-probes.mjs';
import { readMainFrameCalendar } from './dnr-main-frame-fixture.mjs';
import { createDnrPriorityRuntime } from './dnr-priority-runtime.mjs';
import { priorityUsage, requirePriorityUsage } from './dnr-priority-evidence.mjs';
import { readDnrPriorityState, pauseDnrPriorityReconcile, restoreDnrPriorityReconcile, resetDnrPriorityFixture,
  installDnrPriorityPhase, dnrPriorityDocument } from './dnr-priority-probes.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver, removeNavigationRestartObserver } from './navigation-restart-observer.mjs';

async function until(read, check, label) {
  const deadline = Date.now() + 15000; let value;
  do { value = await read(); if (check(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
  while (Date.now() < deadline); assert.fail(`${label}: ${JSON.stringify(value)}`);
}
export async function createHeaderResources(source) {
  const server = await startHeaderFixture(); let runtime;
  try { runtime = await createDnrPriorityRuntime(source, headerRules(server.cases, 'static')); }
  catch (error) { await server.close(); throw error; }
  return { runtime, server, async close() {
    const results = await Promise.allSettled([server.close(), runtime.close()]);
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Header fixture cleanup');
  } };
}
async function run(e) {
  const server = e.dnrPriorityFixture, provenance = e.dnrPriorityRuntime?.provenance;
  assert.ok(server && provenance);
  const base = e.baseUrl || `chrome-extension://${e.id}`, ids = server.cases.flatMap(entry => prioritySources.flatMap(source => entry.rules[source].map(rule => rule.id)));
  const evidence = { origin: server.origin, extensionBaseUrl: base, definitions: server.cases, provenance,
    requests: server.requests, phases: [], production: [], storageEvents: [] };
  if (!e.testInfo) e.result.dnrHeaderEvidence = evidence;
  let observer, paused = false, restored = false, primary;
  try {
    const assignment = daily => ({ listId: 'list-1', disabledByUser: false, schedule: null,
      blockingMode: daily ? 'daily_limit' : 'always', dailyLimit: daily ? { minutes: 1 } : null });
    await e.seed({ pro: true, active: 'list-1', rawUsage: { version: 2, ...priorityUsage, lastSample: null }, rules: [
      ...['always','daily_limit'].map((reason, index) => ({ id: 1231 + index, blockURL: `${server.origin}/h02-headers/production/${reason}`,
        redirectURL: '', isWhitelist: false, category: 'social', assignments: [assignment(index === 1)] })),
      { id: 1239, blockURL: 'unrelated-h02-headers.bd-e2e.test', redirectURL: '', isWhitelist: false, category: 'social',
        assignments: ['general','list-1'].map(listId => ({ ...assignment(true), listId, dailyLimit: { minutes: 10 } })) }
    ] });
    const options = await e.openOptions(); await e.reconcile(options);
    observer = await e.newPage(`${base}/manifest.json`); await observer.evaluate(installNavigationRestartObserver);
    const state = async () => { const value = await observer.evaluate(readDnrPriorityState); requirePriorityUsage(value.dailyRuleUsage); return value; };
    evidence.calendar = await observer.evaluate(readMainFrameCalendar);
    evidence.seededStatistics = await observer.evaluate(seedHeaderStatistics);
    evidence.baseline = await until(state, value => JSON.stringify(value.dynamic.map(rule => rule.id).sort((a,b)=>a-b)) === '[1231,1232]', 'production rules installed');
    // The production synchronizer correctly removes unknown dynamic rules on
    // its minute tick. Pause only that owned profile alarm for this native API
    // fixture, then restore it before testing ordinary production blocking.
    evidence.minuteBefore = await observer.evaluate(pauseDnrPriorityReconcile); paused = true;
    // Drain the production sync queue after clearing its periodic trigger.
    await e.reconcile(options);
    for (const name of ['forward','reverse']) {
      server.phase(name); await observer.evaluate(resetDnrPriorityFixture, ids);
      const order = name === 'forward' ? [...prioritySources] : [...prioritySources].reverse();
      const sourceRules = source => { const rows = headerRules(server.cases, source); return name === 'reverse' ? rows.reverse() : rows; };
      await observer.evaluate(installDnrPriorityPhase, { order, dynamic: sourceRules('dynamic'), session: sourceRules('session') });
      const phase = { name, order, state: await state(), results: [] }; evidence.phases.push(phase);
      for (const entry of server.cases) {
        const page = await e.newPage(entry.control), row = { key: entry.key, steps: [] }; phase.results.push(row);
        try {
          if (page.front) await page.front(); else await page.bringToFront();
          const observe = async stage => {
            const step = { name: stage, requestedUrl: headerUrl(entry, name),
              beforeDocument: await page.evaluate(dnrPriorityDocument) }; row.steps.push(step);
            step.response = await page.evaluate(fetchHeaderCase, step.requestedUrl);
            step.afterDocument = await page.evaluate(dnrPriorityDocument); step.state = await state();
          };
          await observe(entry.kind === 'allowance' ? 'granted' : 'collision');
          if (entry.kind === 'allowance') {
            try {
              await observer.evaluate(setAllowAllOwner, { source: entry.source, rule: entry.ownerRule, enabled: false });
              // A fresh document cannot retain an exemption from its old owner.
              // Request-only allow has no document lifetime and needs no reload.
              if (entry.operation === 'allowAllRequests') await page.reload();
              await observe('without-owner');
            } finally { await observer.evaluate(setAllowAllOwner, { source: entry.source, rule: entry.ownerRule, enabled: true }); }
          }
          row.restoredState = await state();
        } finally {
          if (page.close) await page.close(); else await e.command('browsingContext.close', { context: page.context });
        }
      }
      phase.state = await state();
    }
    await observer.evaluate(resetDnrPriorityFixture, ids);
    await observer.evaluate(restoreDnrPriorityReconcile, evidence.minuteBefore); restored = true;
    evidence.afterCleanup = await state(); server.phase('production');
    for (const reason of ['always','daily_limit']) {
      const target = await e.newPage();
      try { await target.goto(`${server.origin}/h02-headers/production/${reason}#production%2Ffragment`); }
      catch (error) { if (!(await target.url()).startsWith(`${base}/blocked.html`)) throw error; }
      await until(() => target.url(), value => value.startsWith(`${base}/blocked.html`), 'production blocked document');
      if (target.element) await target.element('#blockedHeading'); else await target.locator('#blockedHeading').waitFor();
      await until(async () => (await state()).statistics.totalBlocked,
        value => value === evidence.baseline.statistics.totalBlocked + evidence.production.length + 1, 'one production block');
      evidence.production.push({ reason, url: await target.url(), heading: await target.evaluate(() => document.querySelector('#blockedHeading').textContent), state: await state() });
      if (target.close) await target.close(); else await e.command('browsingContext.close', { context: target.context });
    }
    evidence.final = await state(); evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events;
    requireHeaderEvidence(evidence);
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
    if (e.testInfo) await e.testInfo.attach('native-dnr-headers', { contentType: 'application/json', body: JSON.stringify(evidence) });
  }
  if (primary) throw primary;
}
export const dnrHeaderScenarios = [{ id: '126', title: 'DNR headers: allow cutoffs and cross-ruleset set append remove preserve exact budgets',
  async prepare(e) {
    const source = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
    const resources = await createHeaderResources(source); e.dnrPriorityRuntime = resources.runtime; e.dnrPriorityFixture = resources.server;
    e.config.extensionSource = resources.runtime.directory;
    const close = e.close.bind(e);
    e.close = async () => { let primary; try { await close(); } catch (error) { primary = error; }
      try { await resources.close(); } catch (error) { e.result.priorityResourceCleanupError = String(error); primary ||= error; }
      if (primary) throw primary; };
  }, run }];

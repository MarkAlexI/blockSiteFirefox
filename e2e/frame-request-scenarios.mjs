import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrameRequestRuntime } from './frame-request-runtime.mjs';
import { startFrameRequestFixture } from './frame-request-fixture.mjs';
import { frameSnapshot } from './frame-scenarios.mjs';
import { frameUsage, requireFrameUsage, requireFrameRequestEvidence } from './frame-request-evidence.mjs';
import { installFrameRequestObserver, readFrameRequestObserver, removeFrameRequestObserver } from './frame-request-observer.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver, removeNavigationRestartObserver } from './navigation-restart-observer.mjs';

async function until(read, check, label) {
  const deadline = Date.now() + 15000;
  let value;
  do { value = await read(); if (check(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
  while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
export async function createFrameRequestResources(source, fixtureOptions) {
  const runtime = await createFrameRequestRuntime(source);
  let server;
  try { server = await startFrameRequestFixture(fixtureOptions); }
  catch (error) { await runtime.close(); throw error; }
  return { runtime, server, async close() {
    const result = await Promise.allSettled([server.close(), runtime.close()]);
    const failed = result.filter(r => r.status === 'rejected');
    if (failed.length) throw new AggregateError(failed.map(r => r.reason), 'Frame request resources cleanup');
  } };
}

export async function runFrameRequestScenario(e, { readProcessTree, requireEvidence = requireFrameRequestEvidence } = {}) {
  const server = e.frameRequestFixture, provenance = e.frameRequestRuntime?.provenance;
  assert.ok(server && provenance, 'owned request-observer runtime and HTTP fixture required');
  const entries = [['embedded-before', 'main', false], ['top-middle-control', 'middle', false],
    ['top-leaf-control', 'leaf', false], ['embedded-protected', 'main', true],
    ['blocked-middle', 'middle', true], ['blocked-leaf', 'leaf', true]]
    .map(args => server.createCase(...args));
  const base = e.baseUrl || `chrome-extension://${e.id}`;
  const evidence = { provenance, extensionBaseUrl: base, requests: server.requests, cases: [], storageEvents: [] };
  if (!e.testInfo) e.result.frameRequestEvidence = evidence;
  const assignment = (listId, daily = false) => ({ listId, disabledByUser: false,
    blockingMode: daily ? 'daily_limit' : 'always', schedule: null, dailyLimit: daily ? { minutes: 1 } : null });
  let observer, protectedParent, protectedTabId, primary;
  try {
    await e.seed({ pro: true, active: 'general', rawUsage: { version: 2, ...frameUsage, lastSample: null }, rules: [
      ...[['middle', 1211, false], ['leaf', 1212, true]].map(([role, id, daily]) => ({ id,
        blockURL: `${server.origins[role]}/h06`, redirectURL: '', category: 'social', isWhitelist: false,
        assignments: [assignment('list-1', daily)] })),
      { id: 1219, blockURL: 'unrelated-h06.bd-e2e.test', redirectURL: '', category: 'social', isWhitelist: false,
        assignments: ['general', 'list-1'].map(listId => ({ ...assignment(listId, true), dailyLimit: { minutes: 10 } })) }
    ] });
    const options = await e.openOptions(); await e.reconcile(options);
    observer = await e.newPage(`${base}/manifest.json`);
    assert.equal(await observer.evaluate(installFrameRequestObserver, entries.flatMap(entry => Object.values(entry.urls))), true);
    await observer.evaluate(installNavigationRestartObserver);
    const read = async () => {
      const state = await e.state(['statistics']); requireFrameUsage(state.dailyRuleUsage);
      return { usage: state.dailyRuleUsage, statistics: state.statistics, installed: state.dnr };
    };
    const activate = async () => {
      const state = await e.state();
      const result = await options.evaluate(message => (globalThis.browser || chrome).runtime.sendMessage(message), {
        type: 'rules:activateList', payload: { listId: 'list-1', expectedGeneration: state.rulesGeneration ?? null,
          expectedListRevision: state.ruleListRevisions?.['list-1'] ?? null }
      });
      assert.equal(result.success, true, JSON.stringify(result));
      await until(async () => (await e.state()).dnr.map(rule => rule.id).sort((a, b) => a - b),
        ids => JSON.stringify(ids) === '[1211,1212]', 'native main_frame DNR installed');
      const rules = (await e.state()).dnr;
      for (const rule of rules) assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    };
    const tabId = async url => observer.evaluate(async url => {
      const tabs = (await (globalThis.browser || chrome).tabs.query({})).filter(tab => tab.url === url);
      if (tabs.length !== 1) throw new Error('Expected exactly one owned fixture tab');
      return tabs[0].id;
    }, url);
    for (const entry of entries) {
      if (entry.label === 'embedded-protected') await activate();
      const item = { entry, before: await read() }; evidence.cases.push(item);
      const page = await e.newPage();
      if (page.front) await page.front(); else await page.bringToFront();
      try { await page.goto(entry.urls[entry.topRole]); }
      catch (error) { if (!(await page.url()).startsWith(`${base}/blocked.html`)) throw error; }
      const blocked = entry.label.startsWith('blocked-');
      if (blocked) {
        await until(() => page.url(), url => url.startsWith(`${base}/blocked.html`), 'native top-level block');
        const heading = page.element ? await page.element('#blockedHeading') : page.locator('#blockedHeading');
        if (heading.waitFor) await heading.waitFor({ state: 'visible' });
        await until(async () => (await read()).statistics.totalBlocked,
          value => value === item.before.statistics.totalBlocked + 1, 'one native block');
        item.allowedResourceCount = page.count ? await page.count('body[data-frame-role]') : await page.locator('body[data-frame-role]').count();
      } else {
        await until(() => page.url(), url => url === entry.urls[entry.topRole], 'exact parent URL and fragment');
        const id = await tabId(entry.urls[entry.topRole]);
        item.snapshot = await until(() => observer.evaluate(frameSnapshot, id), snapshot =>
          snapshot.frames.length === ['main', 'middle', 'leaf'].slice(['main', 'middle', 'leaf'].indexOf(entry.topRole)).length &&
          snapshot.frames.every(frame => frame.role && frame.url === entry.urls[frame.role]), 'real frame documents complete');
        if (readProcessTree) item.processTree = await readProcessTree(entry.urls[entry.topRole]);
        await until(() => observer.evaluate(readFrameRequestObserver), journal =>
          item.snapshot.frames.every(frame => journal.events.some(event => event.tabId === id && event.frameId === frame.frameId)),
        'native webRequest journal reached every loaded frame');
        if (entry.label === 'embedded-protected') { protectedParent = page; protectedTabId = id; }
      }
      item.url = await page.url(); item.after = await read();
      if (page !== protectedParent) {
        if (page.close) await page.close(); else await e.command('browsingContext.close', { context: page.context });
      }
    }
    evidence.protectedParentAfter = await observer.evaluate(frameSnapshot, protectedTabId);
    if (readProcessTree) evidence.protectedParentProcessAfter = await readProcessTree(entries[3].urls.main);
    evidence.journal = await observer.evaluate(readFrameRequestObserver);
    evidence.storageEvents = (await observer.evaluate(readNavigationRestartObserver)).events;
    requireEvidence(evidence);
  } catch (error) { primary = error; }
  finally {
    if (observer) {
      for (const [key, read] of [['journal', readFrameRequestObserver], ['storageObservation', readNavigationRestartObserver]]) {
        try { evidence[key] = await observer.evaluate(read); }
        catch (error) { evidence[`${key}Error`] = String(error); primary ||= error; }
      }
      if (evidence.storageObservation) { evidence.storageEvents = evidence.storageObservation.events; delete evidence.storageObservation; }
      for (const remove of [removeFrameRequestObserver, removeNavigationRestartObserver]) {
        try { await observer.evaluate(remove); }
        catch (error) { (evidence.cleanupErrors ||= []).push(String(error)); primary ||= error; }
      }
    }
    if (primary) evidence.primaryError = String(primary);
    if (e.testInfo) await e.testInfo.attach('native-frame-requests', { contentType: 'application/json', body: JSON.stringify(evidence) });
  }
  if (primary) throw primary;
}

export async function prepareFrameRequestScenario(e, fixtureOptions) {
  const source = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
  const resources = await createFrameRequestResources(source, fixtureOptions);
  e.frameRequestFixture = resources.server; e.frameRequestRuntime = resources.runtime;
  e.config.extensionSource = resources.runtime.directory;
  const close = e.close.bind(e);
  e.close = async () => {
    let primary;
    try { await close(); } catch (error) { primary = error; }
    try { await resources.close(); } catch (error) { e.result.frameResourceCleanupError = String(error); primary ||= error; }
    if (primary) throw primary;
  };
}

export const frameRequestScenarios = [{ id: '121',
  title: 'Frame requests: native main and nested frame types preserve top-level blocking and exact budgets',
  prepare: prepareFrameRequestScenario, run: runFrameRequestScenario }];

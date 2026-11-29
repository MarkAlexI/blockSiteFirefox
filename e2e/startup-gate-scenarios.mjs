import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { startNavigationHttpFixture } from './navigation-http-fixture.mjs';
import { navigationRestartBackend } from './native-navigation-restart.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver,
  removeNavigationRestartObserver } from './navigation-restart-observer.mjs';
import { installStartupObserver, resetStartupObserver, triggerStartupProducer, readStartupObserver,
  releaseStartupObserver, removeStartupObserver } from './startup-gate-probe.mjs';
import { createStartupGateRuntime } from './startup-gate-runtime.mjs';
import { requireStartupGateEvidence } from './startup-gate-evidence.mjs';
import { COLD_SCHEDULE, coldMetadata, coldRequests } from './cold-message.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, check, label) {
  const end = Date.now() + 15000;
  let value;
  do { value = await read(); if (check(value)) return value; await delay(50); } while (Date.now() < end);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
export async function readStartupState() {
  const api = globalThis.browser || chrome;
  return { ...await api.storage.local.get(['rules', 'ruleLists', 'activeRuleListId', 'rulesGeneration',
    'ruleRevisions', 'ruleListRevisions', 'dailyRuleUsage', 'focusSession', 'statistics']),
    ...await api.storage.sync.get(['credentials']), dnr: await api.declarativeNetRequest.getDynamicRules() };
}
const assignment = (listId, daily = false) => ({ listId, disabledByUser: false,
  blockingMode: daily ? 'daily_limit' : 'always', schedule: null, dailyLimit: daily ? { minutes: 10 } : null });

export const startupGateScenarios = [{
  id: '117', title: 'Startup gate: first messages and navigation overlap withheld native storage results after real background restarts',
  async prepare(e) {
    const source = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
    const runtime = await createStartupGateRuntime(source);
    e.startupGateRuntime = runtime; e.config.extensionSource = runtime.directory;
    const close = e.close.bind(e);
    e.close = async () => { try { await close(); } finally { await runtime.close(); } };
  },
  async run(e) {
    assert.ok(e.startupGateRuntime, 'explicit instrumented native fixture required');
    const server = await startNavigationHttpFixture(); e.navigationFixture = server;
    const evidence = { provenance: e.startupGateRuntime.provenance, requests: server.requests, cases: [] };
    let observer, backend, primary;
    const read = async () => ({ ...await observer.evaluate(readNavigationRestartObserver),
      state: await observer.evaluate(readStartupState), probe: await observer.evaluate(readStartupObserver) });
    try {
      for (const order of ['messages-first', 'navigation-first', 'same-task']) {
        const token = randomUUID();
        const target = `${server.origin}/h03/landing?case=${token}&encoded=a%2Fb#cold%2Ffragment`;
        await e.seed({ pro: true, rules: [
          { id: 21, blockURL: 'unrelated-h03-budget', redirectURL: '', category: 'social', isWhitelist: false,
            assignments: [assignment('general', true), assignment('list-1', true)] },
          { id: 22, blockURL: `${server.origin}/h03/blocked`, redirectURL: target, category: 'social',
            isWhitelist: false, assignments: [assignment('general')] }
        ], rawUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
          usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null } });
        await e.writeLocal(coldMetadata(token));
        const options = await e.openOptions(); await e.reconcile(options);
        await e.writeLocal({ focusSchedule: COLD_SCHEDULE });
        const base = await options.evaluate(() => (globalThis.browser || chrome).runtime.getURL(''));
        if (!observer) {
          observer = await e.newPage(`${base}manifest.json`);
          await observer.evaluate(installNavigationRestartObserver);
          await observer.evaluate(installStartupObserver);
        }
        await observer.evaluate(resetStartupObserver, token);
        backend = await navigationRestartBackend(e, observer);
        const start = `${server.origin}/h03/start?case=${token}`; await e.newPage(start);
        const current = await until(read, value => value.tabs.some(tab => tab.url === start && tab.status === 'complete'),
          'native start document');
        const tabId = current.tabs.find(tab => tab.url === start).id;
        const alarms = await until(() => observer.evaluate(() => (globalThis.browser || chrome).alarms.getAll()),
          values => values.every(alarm => alarm.scheduledTime - Date.now() > 10000), 'real native alarm window');
        const earliestAlarm = Math.min(...alarms.map(alarm => alarm.scheduledTime));
        const before = await observer.evaluate(readStartupState);
        await observer.evaluate(async token => (globalThis.browser || chrome).storage.session.set({
          __bdH03StartupGate: { token }
        }), token);
        const item = { order, token, target, tabId, before, earliestAlarm,
          beforeNative: await backend.read({ inspectRealm: true }) };
        evidence.cases.push(item);
        item.stopped = await backend.stop();
        const requests = coldRequests(before, token);
        const navigation = { tabId, url: `${server.origin}/h03/blocked?case=${token}#entry%2Ffragment` };
        if (order === 'same-task') await observer.evaluate(triggerStartupProducer, { requests, ...navigation });
        else {
          await observer.evaluate(triggerStartupProducer, order === 'messages-first' ? { requests } : navigation);
          await until(() => observer.evaluate(readStartupObserver),
            probe => probe.events.some(event => event.kind === 'read-held'),
            'cold background holds actual native storage success');
          await observer.evaluate(triggerStartupProducer, order === 'messages-first' ? navigation : { requests });
        }
        await until(() => observer.evaluate(readStartupObserver), probe =>
          probe.events.filter(event => event.kind === 'message-event' && event.coldToken === token).length === 5 &&
          probe.events.some(event => event.kind === 'message-event' && event.type === 'record_redirect'),
        'all native message callbacks arrived while storage is withheld');
        await delay(100); item.held = await read();
        assert.deepEqual(item.held.probe.replies, [], 'first callbacks cannot return stale defaults');
        await observer.evaluate(releaseStartupObserver);
        item.final = await until(read, value => value.probe.replies.length === 5 &&
          value.probe.events.some(event => event.kind === 'released') &&
          value.tabs.some(tab => tab.id === tabId && tab.url === target && tab.status === 'complete') &&
          value.state.statistics.totalRedirects === before.statistics.totalRedirects + 1,
        'first replies and native navigation complete after genuine storage results');
        item.afterNative = await backend.read({ inspectRealm: true });
        await backend.finish(); await backend.close(); backend = null;
        await observer.evaluate(async () => (globalThis.browser || chrome).storage.session.remove('__bdH03StartupGate'));
      }
      requireStartupGateEvidence(evidence);
    } catch (error) { primary = error; }
    finally {
      const cleanup = [];
      if (observer) {
        try { await observer.evaluate(releaseStartupObserver); evidence.lastObservation = await read(); }
        catch (error) { cleanup.push(String(error)); }
      }
      try { await backend?.finish(); await backend?.close(); } catch (error) { cleanup.push(String(error)); }
      if (observer) {
        try { await observer.evaluate(removeStartupObserver); await observer.evaluate(removeNavigationRestartObserver); }
        catch (error) { cleanup.push(String(error)); }
      }
      e.navigationFixture = null;
      try { await server.close(); } catch (error) { cleanup.push(String(error)); }
      evidence.cleanupErrors = cleanup;
      if (primary) evidence.primaryError = String(primary);
      try {
        if (e.testInfo) await e.testInfo.attach('startup-gate', { contentType: 'application/json', body: JSON.stringify(evidence) });
        else e.result.startupGate = evidence;
      } catch (error) { cleanup.push(String(error)); }
      if (!primary && cleanup.length) primary = new Error(cleanup.join('; '));
    }
    if (primary) throw primary;
  }
}];

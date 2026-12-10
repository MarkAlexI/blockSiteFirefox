import assert from 'node:assert/strict';
import { readAndObserveDailyLimitVisibility } from '../rules/dailyLimitTracker.js';
import { startNavigationHttpFixture } from './navigation-http-fixture.mjs';
import { readNativeVisibilityBoundary } from './scripting-serialization-data.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver,
  removeNavigationRestartObserver } from './navigation-restart-observer.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, check, label) {
  const deadline = Date.now() + 15000;
  let value;
  do { value = await read(); if (check(value)) return value; await pause(50); } while (Date.now() < deadline);
  assert.fail(label + ': ' + JSON.stringify(value));
}
const front = page => page.front ? page.front() : page.bringToFront();
const usage = { usageSeconds: { '21:general': 123, '21:list-1': 43 },
  usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null };
function requireUsage(value) {
  for (const key of Object.keys(usage)) assert.deepEqual(value[key], usage[key], 'visibility boundary preserves ' + key);
}

export const scriptingSerializationScenarios = [{
  id: '132', title: 'Scripting serialization: production visibility data crosses native JSON/clone boundaries without changing exact budgets',
  async run(e) {
    const server = await startNavigationHttpFixture(); e.navigationFixture = server;
    const evidence = { cases: [], requests: server.requests };
    let observer, primary;
    try {
      const assignment = listId => ({ listId, disabledByUser: false, blockingMode: 'daily_limit',
        schedule: null, dailyLimit: { minutes: 10 } });
      await e.seed({ pro: true, active: 'general', rawUsage: { version: 2, ...usage }, rules: [
        { id: 21, blockURL: 'unrelated-serialization-budget.bd-e2e.test', redirectURL: '', category: 'social',
          isWhitelist: false, assignments: [assignment('general'), assignment('list-1')] },
        { id: 22, blockURL: `${server.origin}/serialization/protected`, redirectURL: '', category: 'social',
          isWhitelist: false, assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always',
            schedule: null, dailyLimit: null }] }
      ] });
      const options = await e.openOptions(); await e.reconcile(options);
      const base = await options.evaluate(() => (globalThis.browser || chrome).runtime.getURL(''));
      observer = await e.newPage(base + 'manifest.json');
      await observer.evaluate(installNavigationRestartObserver);
      evidence.before = await e.state(['statistics']); requireUsage(evidence.before.dailyRuleUsage);
      assert.deepEqual(evidence.before.dnr.map(rule => rule.id), [22], 'production control rule is installed');
      const subjectUrl = server.origin + '/serialization/subject';
      const subject = await e.newPage(subjectUrl), control = await e.newPage(server.origin + '/serialization/control');
      const tabs = await observer.evaluate(async url => (await (globalThis.browser || chrome).tabs.query({})).filter(tab => tab.url === url), subjectUrl);
      assert.equal(tabs.length, 1); const tabId = tabs[0].id;
      for (const state of ['visible', 'hidden', 'visible']) {
        await front(state === 'visible' ? subject : control);
        await until(() => subject.evaluate(() => document.visibilityState), value => value === state, 'native document visibility');
        const result = await observer.evaluate(readNativeVisibilityBoundary, { tabId });
        const value = result.inspection.value;
        assert.equal(result.inspection.checkedBeforeTransport, true);
        assert.equal(result.functionSource, readAndObserveDailyLimitVisibility.toString(), 'exact production function');
        assert.equal(result.frameId, 0); assert.deepEqual(result.target, { tabId });
        assert.equal(result.argsPresent, false, 'production probe uses no arguments');
        assert.deepEqual(value, JSON.parse(result.inspection.encoded));
        assert.deepEqual([value.visibilityState, value.hidden, value.hasFocus], result.control, 'native DOM positive control');
        assert.equal(value.visibilityState, state); assert.equal(value.hidden, state === 'hidden');
        const snapshot = await e.state(['statistics']); requireUsage(snapshot.dailyRuleUsage);
        for (const key of ['rules', 'rulesGeneration', 'ruleRevisions', 'ruleListRevisions', 'ruleLists',
          'activeRuleListId', 'focusSession', 'dnr', 'statistics']) assert.deepEqual(snapshot[key], evidence.before[key], key);
        evidence.cases.push({ state, result, usage: snapshot.dailyRuleUsage });
      }
      assert.ok(server.requests.some(request => request.url === subjectUrl && request.status === 200));
      assert.ok(server.requests.some(request => request.path === '/serialization/control' && request.status === 200));
      const blocked = await e.newPage(server.origin + '/serialization/protected');
      await until(() => blocked.url(), url => url.startsWith(base + 'blocked.html'), 'production DNR still blocks after visibility probes');
      await until(async () => (await e.state(['statistics'])).statistics.totalBlocked,
        value => value === evidence.before.statistics.totalBlocked + 1, 'one production block');
      evidence.after = await e.state(['statistics']); requireUsage(evidence.after.dailyRuleUsage);
      assert.deepEqual(evidence.after.dnr, evidence.before.dnr);
      assert.equal(server.requests.some(request => request.path === '/serialization/protected'), false);
      evidence.observer = await observer.evaluate(readNavigationRestartObserver);
      for (const event of evidence.observer.events) if (event.type === 'storage:local' && event.value.dailyRuleUsage) {
        requireUsage(event.value.dailyRuleUsage.newValue);
      }
    } catch (error) { primary = error; }
    finally {
      const cleanup = [];
      try { if (observer) await observer.evaluate(removeNavigationRestartObserver); } catch (error) { cleanup.push(String(error)); }
      e.navigationFixture = null;
      try { await server.close(); } catch (error) { cleanup.push(String(error)); }
      evidence.cleanupErrors = cleanup;
      if (primary) evidence.primaryError = String(primary);
      if (e.testInfo) await e.testInfo.attach('scripting-serialization', { contentType: 'application/json', body: JSON.stringify(evidence) });
      else e.result.scriptingSerialization = evidence;
      if (!primary && cleanup.length) primary = new Error(cleanup.join('; '));
    }
    if (primary) throw primary;
  }
}];

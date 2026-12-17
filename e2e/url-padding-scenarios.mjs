import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPaddingFixture } from './url-padding-fixture.mjs';
import { paddingMatrix, paddingCases, paddingUri, paddingMarker, replacePaddingMarker, requirePaddingEvidence } from './url-padding-evidence.mjs';

const assignment = listId => ({ listId, disabledByUser: false, blockingMode: 'daily_limit', schedule: null, dailyLimit: { minutes: 10 } });
const unused = { id: 21, blockURL: 'unused-padding-budget.bd-e2e.test', redirectURL: '', category: 'social', isWhitelist: false,
  assignments: [assignment('general'), assignment('list-1')] };
const usage = { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 }, usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null };
const filters = state => state.dnr.map(rule => rule.condition.urlFilter).sort();
async function settle(e, expected) {
  const deadline = Date.now() + 15_000; let state;
  do {
    state = await e.state(); if (JSON.stringify(filters(state)) === JSON.stringify([...expected].sort())) return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.fail('native padding DNR mismatch: ' + JSON.stringify({ expected, observed: filters(state) }));
}
export const urlPaddingScenarios = [{
  id: '145', tags: ['@native-url-padding', '@native-url-serialization'], nativeDesktop: true,
  title: 'URL padding: native C0 edges preserve canonical aliases and distinct encoded path scope',
  async run(e) {
    const token = randomUUID(), fixture = await createPaddingFixture(e, token);
    const evidence = { schemaVersion: 1, scenario: '145', token, port: fixture.port, phases: [] };
    if (e.result) e.result.urlPadding = evidence;
    const close = async page => {
      if (typeof page?.close === 'function') await page.close();
      else await e.command('browsingContext.close', { context: page.context });
    };
    let options;
    const requests = marker => fixture.requests.filter(request => paddingMarker(request.url) === marker)
      .map(request => ({ ...request, id: fixture.documents.find(document => document.url === request.url)?.id }));
    const capture = async expected => {
      const page = await e.newPage('about:blank'); let navigationError, observation;
      try {
        try { await page.goto(expected.inputUrl); } catch (error) { navigationError = { name: error.name, message: error.message }; }
        const deadline = Date.now() + 15_000;
        do {
          try {
            const controllerUrl = await page.url();
            observation = await page.evaluate(() => ({ href: location.href,
              id: document.querySelector('meta[name="bd-url-id"]')?.content,
              fixtureUrl: document.querySelector('meta[name="bd-url-request"]')?.content,
              blockedHeading: document.querySelector('#blockedHeading')?.textContent }));
            if (controllerUrl.startsWith(evidence.blockedPage) && observation.blockedHeading) {
              const url = new URL(controllerUrl);
              return { ...expected, blocked: true, controllerUrl, enforcedTarget: decodeURIComponent(url.searchParams.get('url')),
                document: null, requests: requests(expected.marker), navigationError };
            }
            if (observation.id) {
              const tab = await options.evaluate(async marker => {
                const matching = (await (globalThis.browser || chrome).tabs.query({})).filter(tab => tab.url?.includes(marker));
                if (matching.length !== 1) throw new Error('Expected one native padding tab for ' + marker);
                return { id: matching[0].id, url: matching[0].url };
              }, expected.marker);
              return { ...expected, blocked: false, controllerUrl, tabUrl: tab.url, tabId: tab.id,
                document: observation, requests: requests(expected.marker), navigationError };
            }
          } catch (error) { observation = { error: error.message }; }
          await new Promise(resolve => setTimeout(resolve, 100));
        } while (Date.now() < deadline);
        assert.fail('native padding document did not settle: ' + JSON.stringify({ expected, observation, navigationError }));
      } finally { await close(page); }
    };
    try {
      await e.seed({ pro: true, rules: [unused], rawUsage: usage }); options = await e.openOptions(); await e.reconcile(options);
      evidence.blockedPage = await options.evaluate(() => (globalThis.browser || chrome).runtime.getURL('blocked.html'));
      const initial = await settle(e, []); evidence.initialUsage = initial.dailyRuleUsage; evidence.initialFilters = filters(initial);
      const mutate = async (type, payload) => {
        const state = await e.state();
        return options.evaluate(async message => (globalThis.browser || chrome).runtime.sendMessage(message), { type,
          payload: { ...payload, expectedGeneration: state.rulesGeneration ?? null, expectedRevision: state.ruleRevisions?.[payload.ruleId] ?? null,
            expectedListRevisions: state.ruleListRevisions || {} } });
      };
      const add = blockURL => mutate('rules:add', { blockURL, redirectURL: '', category: 'social',
        assignment: { ...assignment('general'), blockingMode: 'always', dailyLimit: null } });
      evidence.emptyTarget = await add(String.fromCharCode(0).repeat(5));
      assert.equal(evidence.emptyTarget.success, false);
      const afterEmpty = await e.state(); evidence.afterEmptyFilters = filters(afterEmpty); evidence.afterEmptyUsage = afterEmpty.dailyRuleUsage;
      assert.deepEqual(evidence.afterEmptyFilters, []); assert.deepEqual(evidence.afterEmptyUsage, evidence.initialUsage);
      for (const plan of paddingMatrix(fixture.port, token)) {
        const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget, preflight: [], visits: [] };
        evidence.phases.push(phase);
        const cases = paddingCases(), uri = (mode, index, item) => paddingUri(fixture.port, token, plan.name, mode, index, item);
        for (const [index, item] of cases.entries()) phase.preflight.push(await capture(uri('preflight', index, item)));
        const beforeIds = new Set((await e.state()).rules.map(rule => rule.id));
        phase.addTarget = await add(plan.target);
        assert.equal(phase.addTarget.success, true); assert.equal(phase.addTarget.syncPending, false);
        const targetState = await settle(e, [plan.filter]);
        const targetRule = targetState.rules.find(rule => !beforeIds.has(rule.id)); assert.ok(targetRule);
        phase.storedTarget = targetRule.blockURL;
        phase.duplicate = await add(plan.duplicateTarget);
        assert.equal(phase.duplicate.success, false); assert.equal(phase.duplicate.error.code, 'rule_already_exists');
        const duplicateState = await settle(e, [plan.filter]);
        phase.afterDuplicateFilters = filters(duplicateState); phase.afterDuplicateUsage = duplicateState.dailyRuleUsage;
        assert.equal(duplicateState.rules.length, targetState.rules.length);
        phase.addPositive = await add(plan.positiveTarget);
        assert.equal(phase.addPositive.success, true); assert.equal(phase.addPositive.syncPending, false);
        const armed = await settle(e, [plan.filter, plan.positiveFilter]); phase.nativeFilters = filters(armed);
        const positiveRule = armed.rules.find(rule => rule.id !== unused.id && rule.id !== targetRule.id); assert.ok(positiveRule);
        phase.storedPositiveTarget = positiveRule.blockURL;
        phase.targetNativeId = armed.dnr.find(rule => rule.condition.urlFilter === plan.filter).id;
        phase.positiveNativeId = armed.dnr.find(rule => rule.condition.urlFilter === plan.positiveFilter).id;
        for (const [index, item] of cases.entries()) {
          const expected = uri('armed', index, item), preflight = phase.preflight[index]; phase.pending = expected;
          const nativeInputUrl = replacePaddingMarker(preflight.tabUrl, preflight.marker, expected.marker);
          const model = await options.evaluate(async ({ nativeInputUrl, originalInputUrl, target, rules }) => {
            const api = globalThis.browser || chrome;
            const matcher = await import(api.runtime.getURL('rules/urlRuleMatcher.js'));
            const factory = await import(api.runtime.getURL('rules/dnrRuleFactory.js'));
            return { nativeInputUrl, jsSerializedUrl: new URL(nativeInputUrl).href, compiled: factory.createDnrUrlFilter(target),
              predicate: matcher.doesUrlMatchBlockRule(nativeInputUrl, target),
              originalInputPredicate: matcher.doesUrlMatchBlockRule(originalInputUrl, target),
              selectedId: matcher.createDnrRuleMatcher(rules)(nativeInputUrl)?.id ?? null };
          }, { nativeInputUrl, originalInputUrl: expected.inputUrl, target: item.kind === 'positive' ? positiveRule.blockURL : targetRule.blockURL, rules: armed.dnr });
          phase.visits.push({ ...await capture(expected), model }); delete phase.pending;
        }
        phase.removeTarget = await mutate('rules:delete', { ruleId: targetRule.id });
        phase.targetRemovedFilters = filters(await settle(e, [plan.positiveFilter]));
        phase.targetRemovalIndex = cases.findIndex(item => item.kind === plan.kind);
        phase.targetRemoval = await capture(uri('removed-target', phase.targetRemovalIndex, cases[phase.targetRemovalIndex]));
        phase.removePositive = await mutate('rules:delete', { ruleId: positiveRule.id });
        phase.removedFilters = filters(await settle(e, []));
        phase.positiveRemoval = await capture(uri('removed-positive', cases.length - 1, cases.at(-1)));
        const after = await e.state(); phase.afterUsage = after.dailyRuleUsage;
        assert.deepEqual(after.rules.find(rule => rule.id === unused.id), unused);
      }
      evidence.finalUsage = (await e.state()).dailyRuleUsage; evidence.requests = fixture.requests; evidence.documents = fixture.documents;
      evidence.summary = requirePaddingEvidence(evidence);
    } finally {
      evidence.requests = fixture.requests; evidence.documents = fixture.documents;
      try {
        if (e.testInfo) await e.testInfo.attach('native-url-padding', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
      } finally { await fixture.close(); }
    }
  }
}];

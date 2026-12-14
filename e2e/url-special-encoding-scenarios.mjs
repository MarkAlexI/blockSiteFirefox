import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCanonicalizationFixture } from './url-canonicalization-fixture.mjs';
import { specialEncodingMatrix, specialEncodingUri, replaceVisitMarker, requireSpecialEncodingEvidence } from './url-special-encoding-evidence.mjs';

const assignment = listId => ({ listId, disabledByUser: false, blockingMode: 'daily_limit', schedule: null, dailyLimit: { minutes: 10 } });
const unused = { id: 21, blockURL: 'unused-special-encoding-budget.bd-e2e.test', redirectURL: '', category: 'social', isWhitelist: false,
  assignments: [assignment('general'), assignment('list-1')] };
const usage = { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 }, usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null };
const filters = state => state.dnr.map(rule => rule.condition.urlFilter).sort();
async function settle(e, expected) {
  const deadline = Date.now() + 15_000; let state;
  do {
    state = await e.state(); if (JSON.stringify(filters(state)) === JSON.stringify([...expected].sort())) return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.fail('native special-encoding DNR mismatch: ' + JSON.stringify({ expected, observed: filters(state) }));
}
export const urlSpecialEncodingScenarios = [{
  id: '138', tags: ['@native-url-special-encoding', '@native-url-serialization'], nativeDesktop: true,
  title: 'URL special encoding: native pipe and plus decisions agree with production matchers using captured tabs.url',
  async run(e) {
    const fixture = await createCanonicalizationFixture(e);
    const evidence = { schemaVersion: 1, scenario: '138', token: randomUUID(), port: fixture.port, phases: [] };
    if (e.result) e.result.urlSpecialEncoding = evidence;
    const close = async page => {
      if (typeof page?.close === 'function') await page.close();
      else await e.command('browsingContext.close', { context: page.context });
    };
    let options;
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
                const tabs = await (globalThis.browser || chrome).tabs.query({});
                const matching = tabs.filter(tab => tab.url?.includes(marker));
                if (matching.length !== 1) throw new Error('Expected one native tab for ' + marker);
                return { id: matching[0].id, url: matching[0].url };
              }, expected.marker);
              return { ...expected, blocked: false, controllerUrl, tabUrl: tab.url, tabId: tab.id,
                document: observation, requests: requests(expected.marker), navigationError };
            }
          } catch (error) { observation = { error: error.message }; }
          await new Promise(resolve => setTimeout(resolve, 100));
        } while (Date.now() < deadline);
        assert.fail('native special-encoding document did not settle: ' + JSON.stringify({ expected, observation, navigationError }));
      } finally { await close(page); }
    };
    const requests = marker => fixture.requests.filter(request => new URL(request.url).searchParams.get('qa137') === marker)
      .map(request => ({ ...request, id: fixture.documents.find(document => document.url === request.url)?.id }));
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
      for (const plan of specialEncodingMatrix(fixture.port)) {
        const phase = { name: plan.name, target: plan.target, positiveTarget: plan.positiveTarget, preflight: [], visits: [] };
        evidence.phases.push(phase);
        const uri = (mode, index, path) => specialEncodingUri(fixture.port, evidence.token, plan.name, mode, index, path);
        const paths = [...plan.paths, plan.positivePath, plan.negativePath];
        for (const [index, path] of paths.entries()) phase.preflight.push(await capture(uri('preflight', index, path)));
        const beforeIds = new Set((await e.state()).rules.map(rule => rule.id));
        phase.addTarget = await mutate('rules:add', { blockURL: plan.target, redirectURL: '', category: 'social',
          assignment: { ...assignment('general'), blockingMode: 'always', dailyLimit: null } });
        assert.equal(phase.addTarget.success, true); assert.equal(phase.addTarget.syncPending, false);
        const targetState = await settle(e, [plan.filter]);
        const targetRule = targetState.rules.find(rule => !beforeIds.has(rule.id)); assert.ok(targetRule);
        phase.storedTarget = targetRule.blockURL;
        phase.addPositive = await mutate('rules:add', { blockURL: plan.positiveTarget, redirectURL: '', category: 'social',
          assignment: { ...assignment('general'), blockingMode: 'always', dailyLimit: null } });
        assert.equal(phase.addPositive.success, true); assert.equal(phase.addPositive.syncPending, false);
        const armed = await settle(e, [plan.filter, plan.positiveFilter]); phase.nativeFilters = filters(armed);
        const positiveRule = armed.rules.find(rule => rule.id !== unused.id && rule.id !== targetRule.id); assert.ok(positiveRule);
        phase.storedPositiveTarget = positiveRule.blockURL;
        phase.targetNativeId = armed.dnr.find(rule => rule.condition.urlFilter === plan.filter).id;
        phase.positiveNativeId = armed.dnr.find(rule => rule.condition.urlFilter === plan.positiveFilter).id;
        for (const [index, path] of paths.entries()) {
          const expected = uri('armed', index, path), preflight = phase.preflight[index]; phase.pending = expected;
          const nativeInputUrl = replaceVisitMarker(preflight.tabUrl, preflight.marker, expected.marker);
          const model = await options.evaluate(async ({ nativeInputUrl, originalInputUrl, target, rules }) => {
            const api = globalThis.browser || chrome;
            const matcher = await import(api.runtime.getURL('rules/urlRuleMatcher.js'));
            const factory = await import(api.runtime.getURL('rules/dnrRuleFactory.js'));
            return { nativeInputUrl, jsSerializedUrl: new URL(nativeInputUrl).href, compiled: factory.createDnrUrlFilter(target),
              predicate: matcher.doesUrlMatchBlockRule(nativeInputUrl, target),
              originalInputPredicate: matcher.doesUrlMatchBlockRule(originalInputUrl, target),
              selectedId: matcher.createDnrRuleMatcher(rules)(nativeInputUrl)?.id ?? null };
          }, { nativeInputUrl, originalInputUrl: expected.inputUrl, target: index === 7 ? positiveRule.blockURL : targetRule.blockURL, rules: armed.dnr });
          phase.visits.push({ ...await capture(expected), model }); delete phase.pending;
        }
        phase.removeTarget = await mutate('rules:delete', { ruleId: targetRule.id });
        phase.targetRemovedFilters = filters(await settle(e, [plan.positiveFilter]));
        const firstBlocked = phase.visits.slice(0, 7).findIndex(visit => visit.blocked);
        phase.targetRemovalIndex = firstBlocked < 0 ? 0 : firstBlocked;
        phase.targetRemoval = await capture(uri('removed-target', phase.targetRemovalIndex, paths[phase.targetRemovalIndex]));
        phase.removePositive = await mutate('rules:delete', { ruleId: positiveRule.id });
        phase.removedFilters = filters(await settle(e, [])); phase.positiveRemoval = await capture(uri('removed-positive', 7, plan.positivePath));
        const after = await e.state(); phase.afterUsage = after.dailyRuleUsage;
        assert.deepEqual(after.rules.find(rule => rule.id === unused.id), unused);
      }
      evidence.finalUsage = (await e.state()).dailyRuleUsage; evidence.requests = fixture.requests; evidence.documents = fixture.documents;
      evidence.summary = requireSpecialEncodingEvidence(evidence);
    } finally {
      evidence.requests = fixture.requests; evidence.documents = fixture.documents;
      try {
        if (e.testInfo) await e.testInfo.attach('native-url-special-encoding', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
      } finally { await fixture.close(); }
    }
  }
}];

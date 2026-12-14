import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCanonicalizationFixture } from './url-canonicalization-fixture.mjs';
import { canonicalizationMatrix, canonicalizationUri, requireCanonicalizationEvidence } from './url-canonicalization-evidence.mjs';

const assignment = listId => ({ listId, disabledByUser: false, blockingMode: 'daily_limit', schedule: null, dailyLimit: { minutes: 10 } });
const usage = { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
  usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null };
const unused = { id: 21, blockURL: 'unused-canonicalization-budget.bd-e2e.test', redirectURL: '', category: 'social',
  isWhitelist: false, assignments: [assignment('general'), assignment('list-1')] };
const filters = state => state.dnr.map(rule => rule.condition.urlFilter);
async function settleDnr(e, expected) {
  const deadline = Date.now() + 15_000; let state;
  do {
    state = await e.state();
    if (JSON.stringify(filters(state)) === JSON.stringify(expected)) return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.fail('canonicalization native DNR mismatch: ' + JSON.stringify({ expected, observed: filters(state) }));
}
export const urlCanonicalizationScenarios = [{
  id: '137', tags: ['@native-url-canonicalization', '@native-url-serialization'], nativeDesktop: true,
  title: 'URL canonicalization: native IDN Unicode paths and dot segments agree with production rules and exact budgets',
  async run(e) {
    const fixture = await createCanonicalizationFixture(e);
    const evidence = { schemaVersion: 1, scenario: '137', token: randomUUID(), port: fixture.port, preflight: [], phases: [] };
    if (e.result) e.result.urlCanonicalization = evidence;
    const matrix = canonicalizationMatrix(fixture.port);
    const close = async page => {
      if (typeof page?.close === 'function') await page.close();
      else if (page?.context) await e.command('browsingContext.close', { context: page.context });
    };
    const receipt = (row, phase, mode, index) => ({
      inputUrl: canonicalizationUri(row, fixture.port, evidence.token, phase, mode, index),
      url: canonicalizationUri(row, fixture.port, evidence.token, phase, mode, index, true)
    });
    const control = async visit => {
      const page = await e.newPage(visit.inputUrl);
      try {
        return { ...visit, finalUrl: await page.url(), blocked: false, requests: fixture.hits(visit.url),
          document: await page.evaluate(() => ({ id: document.querySelector('meta[name="bd-url-id"]')?.content,
            url: document.querySelector('meta[name="bd-url-request"]')?.content })), modelMatches: false, compiled: '' };
      } finally { await close(page); }
    };
    try {
      await e.seed({ pro: true, rules: [unused], rawUsage: usage });
      const options = await e.openOptions(); await e.reconcile(options);
      const initial = await settleDnr(e, []);
      evidence.initialUsage = initial.dailyRuleUsage; evidence.initialFilters = filters(initial);
      const mutate = async (type, payload) => {
        const state = await e.state();
        return options.evaluate(async message => (globalThis.browser || chrome).runtime.sendMessage(message), { type,
          payload: { ...payload, expectedGeneration: state.rulesGeneration ?? null,
            expectedRevision: state.ruleRevisions?.[payload.ruleId] ?? null,
            expectedListRevisions: state.ruleListRevisions || {} } });
      };
      for (const phase of matrix) for (const [index, row] of phase.rows.entries()) {
        evidence.preflight.push(await control(receipt(row, phase.name, 'preflight', index)));
      }
      for (const phase of matrix) {
        const observed = { name: phase.name, target: phase.target, visits: [] }; evidence.phases.push(observed);
        observed.add = await mutate('rules:add', { blockURL: phase.target, redirectURL: '', category: 'social',
          assignment: { ...assignment('general'), blockingMode: 'always', dailyLimit: null } });
        assert.equal(observed.add.success, true); assert.equal(observed.add.syncPending, false);
        const armed = await settleDnr(e, [phase.filter]); observed.nativeFilters = filters(armed);
        const rule = armed.rules.find(item => item.id !== unused.id); assert.ok(rule);
        for (const [index, row] of phase.rows.entries()) {
          const visit = receipt(row, phase.name, 'armed', index);
          observed.pending = visit;
          const model = await options.evaluate(async ({ url, target }) => {
            const api = globalThis.browser || chrome;
            const matcher = await import(api.runtime.getURL('rules/urlRuleMatcher.js'));
            const factory = await import(api.runtime.getURL('rules/dnrRuleFactory.js'));
            return { compiled: factory.createDnrUrlFilter(target), modelMatches: matcher.doesUrlMatchBlockRule(url, target) };
          }, { url: visit.inputUrl, target: phase.target });
          let result;
          if (row.blocked) {
            const page = await e.assertBlocked(visit.inputUrl, 'always');
            try { result = { ...visit, blocked: true, blockedUrl: await page.url(), document: null }; }
            finally { await close(page); }
          } else result = await control(visit);
          observed.visits.push({ ...result, ...model, requests: fixture.hits(visit.url) }); delete observed.pending;
        }
        const after = await e.state(); observed.afterUsage = after.dailyRuleUsage;
        assert.deepEqual(after.rules.find(item => item.id === unused.id), unused);
        observed.remove = await mutate('rules:delete', { ruleId: rule.id });
        assert.equal(observed.remove.success, true); assert.equal(observed.remove.syncPending, false);
        observed.removedFilters = filters(await settleDnr(e, []));
        observed.removal = await control(receipt(phase.rows[0], phase.name, 'removed', 0));
      }
      evidence.finalUsage = (await e.state()).dailyRuleUsage;
      evidence.requests = fixture.requests; evidence.documents = fixture.documents;
      requireCanonicalizationEvidence(evidence);
    } finally {
      evidence.requests = fixture.requests; evidence.documents = fixture.documents;
      try {
        if (e.testInfo) await e.testInfo.attach('native-url-canonicalization', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
      } finally { await fixture.close(); }
    }
  }
}];

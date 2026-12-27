import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSerializationFixture } from './url-serialization-fixture.mjs';
import { serializationMatrix, requireSerializationVisit, serializationVisitUrl, PROTECTED_SERIALIZATION_HOST } from './url-serialization-evidence.mjs';

const assignment = listId => ({ listId, disabledByUser: false, blockingMode: 'daily_limit', schedule: null, dailyLimit: { minutes: 10 } });
const usage = { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
  usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null };
const unused = { id: 21, blockURL: 'unused-serialization-budget.bd-e2e.test', redirectURL: '', category: 'social',
  isWhitelist: false, assignments: [assignment('general'), assignment('list-1')] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function settleDnr(e, filters) {
  const deadline = Date.now() + 15_000;
  let observed;
  do {
    const state = await e.state();
    observed = state.dnr;
    if (JSON.stringify(state.dnr.map(rule => rule.condition.urlFilter)) === JSON.stringify(filters)) return state;
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('native DNR did not match the serialization phase: ' + JSON.stringify({ expected: filters, observed }));
}

export const urlSerializationScenarios = [{
  id: '136', tags: ['@native-url-serialization', '@native-protected-serialization'], nativeDesktop: true,
  title: 'URL serialization: native DNR and production matcher retain FQDN dots, domain boundaries, encoded delimiters and protected exclusions',
  async run(e) {
    const token = randomUUID(), fixture = await createSerializationFixture(e, token);
    const evidence = { schemaVersion: 1, scenario: '136', token, port: fixture.port,
      transport: e.worker ? 'real loopback HTTP and native DNS mappings' : 'real Firefox loopback HTTP proxy', phases: [] };
    if (e.result) e.result.urlSerialization = evidence;
    const matrix = serializationMatrix(fixture.port), requireRawTarget = Boolean(e.worker);
    const close = async page => {
      if (typeof page?.close === 'function') await page.close();
      else if (page?.context) await e.command('browsingContext.close', { context: page.context });
    };
    let options;
    const seed = async target => {
      await e.seed({ pro: true, rules: [unused, ...(target ? [{ id: 1361, blockURL: target, redirectURL: '', category: 'social',
        isWhitelist: false, assignments: [{ ...assignment('general'), blockingMode: 'always', dailyLimit: null }] }] : [])], rawUsage: usage });
      options ||= await e.openOptions(); await e.reconcile(options);
      return options;
    };
    const uri = (row, phase, mode, index) => serializationVisitUrl(fixture.port, token, phase, mode, index, row);
    const control = async url => {
      const page = await e.newPage(url);
      try {
        const document = await page.evaluate(() => ({ id: document.querySelector('meta[name="bd-url-id"]')?.content,
          url: document.querySelector('meta[name="bd-url-request"]')?.content }));
        const finalUrl = await page.url(), destination = new URL(finalUrl);
        const blocked = ['chrome-extension:', 'moz-extension:'].includes(destination.protocol) &&
          destination.pathname === '/blocked.html';
        return { url, finalUrl, blocked, requests: fixture.hits(url), document: blocked ? null : document };
      } finally { await close(page); }
    };
    try {
      await seed(null); await settleDnr(e, []);
      evidence.preflight = [];
      for (const phase of matrix) for (const [index, row] of phase.rows.entries()) {
        const visit = { ...await control(uri(row, phase.name, 'preflight', index)), modelMatches: false, compiled: '' };
        evidence.preflight.push(visit); requireSerializationVisit({ blocked: false, filter: '', requireRawTarget }, visit);
      }
      for (const phase of matrix) {
        const options = await seed(phase.target);
        const observed = { name: phase.name, target: phase.target, expectedFilter: phase.filter, visits: [] };
        evidence.phases.push(observed);
        const before = observed.before = await settleDnr(e, [phase.filter]);
        if (phase.name === 'protected-exclusions') {
          const domains = before.dnr[0].condition.excludedRequestDomains;
          for (const domain of [PROTECTED_SERIALIZATION_HOST, PROTECTED_SERIALIZATION_HOST + '.']) {
            assert.ok(domains.includes(domain), 'native installed exclusion: ' + domain);
          }
        }
        for (const [index, row] of phase.rows.entries()) {
          const url = uri(row, phase.name, 'armed', index);
          const model = await options.evaluate(async ({ url, target }) => {
            const api = globalThis.browser || chrome;
            const matcher = await import(api.runtime.getURL('rules/urlRuleMatcher.js'));
            const factory = await import(api.runtime.getURL('rules/dnrRuleFactory.js'));
            return { compiled: factory.createDnrUrlFilter(target), modelMatches: matcher.doesUrlMatchBlockRule(url, target) };
          }, { url, target: phase.target });
          observed.pending = { url, model, expected: row };
          const visit = row.blocked ? { url, blocked: true, document: null } : await control(url);
          if (row.blocked) { const page = await e.assertBlocked(url, 'always'); await close(page); }
          Object.assign(visit, model, { requests: fixture.hits(url) }); observed.visits.push(visit);
          requireSerializationVisit({ ...row, filter: phase.filter, requireRawTarget }, visit);
          delete observed.pending;
        }
        observed.after = await e.state();
        assert.deepEqual(observed.after.dailyRuleUsage, before.dailyRuleUsage, 'exact inactive budgets survive every native URL boundary');
        assert.deepEqual(observed.after.dnr, before.dnr, 'navigation did not change the installed native filter');
        await seed(null); await settleDnr(e, []);
        observed.removal = { ...await control(uri(phase.rows[0], phase.name, 'removed', 0)), modelMatches: false, compiled: '' };
        requireSerializationVisit({ blocked: false, filter: '', requireRawTarget }, observed.removal);
      }
    } finally {
      evidence.requests = fixture.requests; evidence.documents = fixture.documents;
      try {
        if (e.testInfo) await e.testInfo.attach('native-url-serialization', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
      } finally { await fixture.close(); }
    }
  }
}];

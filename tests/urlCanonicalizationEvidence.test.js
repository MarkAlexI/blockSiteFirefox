import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { canonicalizationMatrix, canonicalizationUri, requireCanonicalizationEvidence, IDN_HOST } from '../e2e/url-canonicalization-evidence.mjs';
import { createCanonicalizationFixture, ownsCanonicalizationUrl } from '../e2e/url-canonicalization-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';

test('declared IDN, dot-segment and unreserved-encoding cases use independent serialized expectations and preserve partial paths', () => {
  const matrix = canonicalizationMatrix(43137);
  assert.equal(matrix.length, 6); assert.equal(matrix.flatMap(p => p.rows).length, 39);
  assert.equal(matrix.flatMap(p => p.rows).filter(r => r.blocked).length, 21);
  for (const phase of matrix) {
    assert.equal(createDnrUrlFilter(phase.target), phase.filter);
    for (const [index, row] of phase.rows.entries()) {
      const input = canonicalizationUri(row, 43137, 'unit', phase.name, 'armed', index);
      assert.equal(new URL(input).href, canonicalizationUri(row, 43137, 'unit', phase.name, 'armed', index, true));
      assert.equal(doesUrlMatchBlockRule(input, phase.target), row.blocked);
    }
  }
});
// API-shaped model receipts exercise the oracle only; these are not browser evidence.
function modelEvidence() {
  const evidence = { scenario: '137', token: 'unit137', port: 43137, preflight: [], phases: [], requests: [], documents: [],
    initialFilters: [], initialUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null } };
  const visit = (row, phase, mode, index, blocked, compiled) => {
    const inputUrl = canonicalizationUri(row, evidence.port, evidence.token, phase, mode, index);
    const url = canonicalizationUri(row, evidence.port, evidence.token, phase, mode, index, true);
    if (blocked) return { inputUrl, url, compiled, modelMatches: true, blocked: true, document: null, requests: [] };
    const document = { id: 'model-document-' + evidence.documents.length, url };
    evidence.documents.push(document); evidence.requests.push({ ...document });
    return { inputUrl, url, compiled, modelMatches: false, blocked: false, finalUrl: url, document, requests: [{ ...document }] };
  };
  for (const phase of canonicalizationMatrix(evidence.port)) {
    for (const [index, row] of phase.rows.entries()) evidence.preflight.push(visit(row, phase.name, 'preflight', index, false, ''));
    evidence.phases.push({ name: phase.name, target: phase.target, add: { success: true, syncPending: false },
      remove: { success: true, syncPending: false }, nativeFilters: [phase.filter], removedFilters: [],
      afterUsage: structuredClone(evidence.initialUsage), visits: phase.rows.map((row, index) => visit(row, phase.name, 'armed', index, row.blocked, phase.filter)),
      removal: visit(phase.rows[0], phase.name, 'removed', 0, false, '') });
  }
  evidence.finalUsage = structuredClone(evidence.initialUsage); return evidence;
}
test('the canonicalization oracle accepts the complete model control', () => requireCanonicalizationEvidence(modelEvidence()));
for (const [name, change] of [
  ['missing phase', e => e.phases.pop()],
  ['decoded percent-encoded preflight', e => { e.preflight.at(-7).finalUrl = e.preflight.at(-7).finalUrl.replace('%7E', '~'); }],
  ['literal and encoded filters conflated', e => { e.phases.at(-1).nativeFilters = e.phases.at(-2).nativeFilters; }],
  ['encoded spelling fails to block', e => { e.phases.at(-1).visits[1].blocked = false; }],
  ['double encoding falsely blocked', e => { e.phases.at(-1).visits[4].blocked = true; }],
  ['missing preflight', e => e.preflight.pop()],
  ['missing visit', e => e.phases[0].visits.pop()],
  ['wrong Unicode input', e => { e.phases[0].visits[0].inputUrl += '-other'; }],
  ['wrong serialized URL', e => { e.phases[0].visits[0].url += '-other'; }],
  ['a network leak before blocking', e => e.phases[0].visits[0].requests.push({})],
  ['another compiler result', e => { e.phases[0].visits[0].compiled += '/other'; }],
  ['a missing native filter', e => { e.phases[0].nativeFilters = []; }],
  ['a pending production addition', e => { e.phases[0].add.syncPending = true; }],
  ['a failed production deletion', e => { e.phases[0].remove.success = false; }],
  ['lost exact milliseconds', e => e.phases[0].afterUsage.usageRemaindersMs['21:general']--],
  ['a corrupted initial budget', e => e.initialUsage.usageRemaindersMs['21:general']--],
  ['an unverified rule removal', e => { e.phases[0].removedFilters = ['||still-installed']; }],
  ['a reused document', e => { e.phases[0].removal.document = e.preflight[0].document; }],
  ['a lost transport document', e => e.documents.pop()]
]) test('canonicalization oracle rejects ' + name, () => {
  const value = modelEvidence(); change(value); assert.throws(() => requireCanonicalizationEvidence(value));
});
test('real HTTP fixture owns only its reserved canonical hosts and preserves encoded wire bytes', async () => {
  const e = { worker: {}, navigationFixture: null }, fixture = await createCanonicalizationFixture(e);
  try {
    const host = `${IDN_HOST}:${fixture.port}`, path = '/a/%252e/final?qa137=unit';
    const url = `http://${host}${path}`;
    assert.equal(fixture.owns(new URL(url)), true);
    for (const other of [url.replace('qa137', 'qa136'), url.replace(IDN_HOST, IDN_HOST + '.evil'),
      url.replace('http:', 'https:'), url.replace(':' + fixture.port, ':' + (fixture.port + 1))]) {
      assert.equal(fixture.owns(new URL(other)), false);
    }
    assert.equal(ownsCanonicalizationUrl(new URL(`http://bücher.bd-e2e.test:${fixture.port}${path}`)), true);
    const body = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port: fixture.port, path, headers: { host } }, response => {
        let text = ''; response.setEncoding('utf8'); response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve(text));
      }).on('error', reject);
    });
    const [request] = fixture.hits(url);
    assert.equal(request.rawTarget, path); assert.equal(request.host, host); assert.ok(body.includes(request.id));
  } finally { await fixture.close(); }
  assert.equal(e.navigationFixture, null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { serializationMatrix, requireSerializationVisit } from '../e2e/url-serialization-evidence.mjs';
import { createSerializationFixture, ownsSerializationUrl, ownsProtectedSerializationUrl } from '../e2e/url-serialization-fixture.mjs';
import { createDnrUrlFilter } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';

test('declared FQDN and encoding cases retain six filters and twenty-nine independent outcomes', () => {
  const phases = serializationMatrix(43121);
  assert.equal(phases.length, 6);
  assert.equal(phases.flatMap(phase => phase.rows).length, 29);
  assert.equal(phases.flatMap(phase => phase.rows).filter(row => row.blocked).length, 14);
  for (const phase of phases) {
    assert.equal(createDnrUrlFilter(phase.target), phase.filter);
    for (const row of phase.rows) assert.equal(doesUrlMatchBlockRule(
      `http://${row.host}:43121${row.path}?qa136=unit`, phase.target), row.blocked);
  }
});

const allowed = () => ({ url: 'http://serial.bd-e2e.test.:43121/a%252Fb?qa136=unit',
  finalUrl: 'http://serial.bd-e2e.test.:43121/a%252Fb?qa136=unit', compiled: '||declared',
  modelMatches: false, blocked: false,
  document: { id: 'fresh-document-id', url: 'http://serial.bd-e2e.test.:43121/a%252Fb?qa136=unit' },
  requests: [{ id: 'fresh-document-id' }] });
test('allowed native receipt requires a real HTTP/DOM identity, not just a matching URL', () => {
  requireSerializationVisit({ blocked: false, filter: '||declared' }, allowed());
});
for (const [name, change] of [
  ['another compiled filter', value => { value.compiled += '/other'; }],
  ['another model decision', value => { value.modelMatches = true; }],
  ['another native decision', value => { value.blocked = true; }],
  ['a normalized-away FQDN dot', value => { value.finalUrl = value.finalUrl.replace('test.', 'test'); }],
  ['decoded encoded data', value => { value.finalUrl = value.finalUrl.replace('%252F', '/'); }],
  ['no HTTP control', value => { value.requests = []; }],
  ['duplicate HTTP requests', value => { value.requests.push(value.requests[0]); }],
  ['missing real document', value => { value.document = null; }],
  ['another HTTP/DOM identity', value => { value.requests[0].id = 'another-document'; }],
  ['another document URL', value => { value.document.url += '-other'; }]
]) test('serialization oracle rejects ' + name, () => {
  const value = allowed(); change(value);
  assert.throws(() => requireSerializationVisit({ blocked: false, filter: '||declared' }, value));
});
test('blocked receipt rejects an HTTP leak or loaded fixture despite a blocked end URL', () => {
  const value = { url: 'http://serial.bd-e2e.test/a', compiled: '||declared', modelMatches: true,
    blocked: true, document: null, requests: [] };
  requireSerializationVisit({ blocked: true, filter: '||declared' }, value);
  assert.throws(() => requireSerializationVisit({ blocked: true, filter: '||declared' }, { ...value, requests: [{}] }));
  assert.throws(() => requireSerializationVisit({ blocked: true, filter: '||declared' }, { ...value, document: {} }));
});

test('real loopback fixture retains dotted Host, non-default port and double-encoded raw path', async () => {
  const e = { worker: {}, navigationFixture: null }, fixture = await createSerializationFixture(e);
  try {
    const host = `serial.bd-e2e.test.:${fixture.port}`, path = '/a%252Fb?qa136=unit';
    const url = `http://${host}${path}`;
    assert.equal(fixture.owns(new URL(url)), true);
    for (const other of [`http://${host}/a`, `http://serial.bd-e2e.test.evil:${fixture.port}${path}`,
      `https://${host}${path}`, `http://serial.bd-e2e.test.:${fixture.port + 1}${path}`]) {
      assert.equal(fixture.owns(new URL(other)), false);
    }
    const body = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port: fixture.port, path, headers: { host } }, response => {
        assert.equal(response.statusCode, 200);
        assert.equal(response.headers['cache-control'], 'no-store');
        let text = ''; response.setEncoding('utf8'); response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve(text));
      }).on('error', reject);
    });
    const [request] = fixture.hits(url);
    assert.equal(request.host, host); assert.equal(request.rawTarget, path);
    assert.ok(body.includes(request.id)); assert.ok(body.includes(url));
    assert.equal(ownsSerializationUrl(new URL(url)), true);
  } finally { await fixture.close(); }
  assert.equal(e.navigationFixture, null);
});

test('protected native HTTP admission is exact, offline and scoped to the scenario token', async () => {
  const origin = 'http://markdigital.cc.:43121';
  const url = new URL(origin + '/bd-protected-dnr-qa?qa136=unit-preflight');
  assert.equal(ownsProtectedSerializationUrl(url), true);
  for (const other of [
    origin + '/other?qa136=unit-preflight',
    origin + '/bd-protected-dnr-qa',
    'https://markdigital.cc.:43121/bd-protected-dnr-qa?qa136=unit-preflight',
    'http://notmarkdigital.cc:43121/bd-protected-dnr-qa?qa136=unit-preflight',
    'http://child.child.markdigital.cc:43121/bd-protected-dnr-qa?qa136=unit-preflight',
    'http://markdigital.cc.example.com:43121/bd-protected-dnr-qa?qa136=unit-preflight'
  ]) assert.equal(ownsProtectedSerializationUrl(new URL(other)), false, other);
  const e = { worker: {}, navigationFixture: null };
  const fixture = await createSerializationFixture(e, 'unit');
  try {
    url.port = String(fixture.port);
    assert.equal(fixture.owns(url), true);
    const differentToken = new URL(url); differentToken.searchParams.set('qa136', 'other-preflight');
    assert.equal(fixture.owns(differentToken), false);
    const differentPort = new URL(url); differentPort.port = String(fixture.port + 1);
    assert.equal(fixture.owns(differentPort), false);
    const request = value => new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port: fixture.port, path: value.pathname + value.search,
        headers: { host: value.host } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }).on('error', reject);
    });
    assert.equal(await request(differentToken), 404);
    assert.equal(await request(url), 200);
    assert.equal(fixture.hits(url.href).length, 1);
    assert.equal(fixture.hits(differentToken.href).length, 0);
  } finally { await fixture.close(); }
  const config = { fixtureHtml: () => 'previous' };
  const firefox = { config, proxy: { port: 43121 }, events: [] };
  const proxyFixture = await createSerializationFixture(firefox, 'unit');
  try {
    url.port = '43121';
    assert.equal(config.fixtureHttpUrl(url), true);
    const wrong = new URL(url); wrong.searchParams.set('qa136', 'other-preflight');
    assert.equal(config.fixtureHttpUrl(wrong), false);
    wrong.searchParams.set('qa136', 'unit-preflight'); wrong.port = '43122';
    assert.equal(config.fixtureHttpUrl(wrong), false);
  } finally { await proxyFixture.close(); }
  assert.equal(config.fixtureHttpUrl, undefined);
  assert.equal(config.fixtureHtml(), 'previous');
});

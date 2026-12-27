import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { serializationMatrix, requireSerializationVisit, serializationVisitUrl, serializationRequestUrl } from '../e2e/url-serialization-evidence.mjs';
import { createSerializationFixture, ownsSerializationUrl, ownsProtectedSerializationUrl } from '../e2e/url-serialization-fixture.mjs';
import { createDnrUrlFilter, createDnrRuleFactory } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule, createDnrRuleMatcher } from '../rules/urlRuleMatcher.js';
import { RulesManager } from '../rules/rulesManager.js';
import { createDnrSynchronizer } from '../scripts/dnrSynchronizer.js';

test('declared FQDN and encoding cases retain nine filters and forty-four independent outcomes', () => {
  const phases = serializationMatrix(43121);
  assert.equal(phases.length, 9);
  assert.equal(phases.flatMap(phase => phase.rows).length, 44);
  assert.equal(phases.flatMap(phase => phase.rows).filter(row => row.blocked).length, 19);
  const createRule = createDnrRuleFactory(path => `https://extension.invalid/${path}`);
  for (const phase of phases) {
    assert.equal(createDnrUrlFilter(phase.target), phase.filter);
    const nativeRule = createRule(1361, phase.target, '', 'always');
    const select = createDnrRuleMatcher([nativeRule]);
    for (const [index, row] of phase.rows.entries()) {
      const url = serializationVisitUrl(43121, 'unit', phase.name, 'armed', index, row);
      assert.equal(new URL(url).searchParams.get('qa136'), `unit-${phase.name}-armed-${index}`);
      assert.equal(doesUrlMatchBlockRule(url, phase.target), row.blocked, phase.name + ': ' + url);
      assert.equal(select(url)?.id ?? null, row.blocked ? 1361 : null, phase.name + ': installed selector ' + url);
    }
  }
});

const allowed = () => ({ url: 'http://serial.bd-e2e.test.:43121/a%252Fb?qa136=unit',
  finalUrl: 'http://serial.bd-e2e.test.:43121/a%252Fb?qa136=unit', compiled: '||declared',
  modelMatches: false, blocked: false,
  document: { id: 'fresh-document-id', url: 'http://serial.bd-e2e.test.:43121/a%252Fb?qa136=unit' },
  requests: [{ id: 'fresh-document-id', url: 'http://serial.bd-e2e.test.:43121/a%252Fb?qa136=unit', rawTarget: '/a%252Fb?qa136=unit' }] });
test('allowed native receipt requires a real HTTP/DOM identity, not just a matching URL', () => {
  requireSerializationVisit({ blocked: false, filter: '||declared', requireRawTarget: true }, allowed());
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
  ['a different HTTP URL', value => { value.requests[0].url = value.url.replace('%252F', '%2F'); }],
  ['a missing Chromium raw target', value => { delete value.requests[0].rawTarget; }],
  ['a decoded raw request target', value => { value.requests[0].rawTarget = value.requests[0].rawTarget.replace('%252F', '%2F'); }],
  ['another HTTP/DOM identity', value => { value.requests[0].id = 'another-document'; }],
  ['another document URL', value => { value.document.url += '-other'; }]
]) test('serialization oracle rejects ' + name, () => {
  const value = allowed(); change(value);
  assert.throws(() => requireSerializationVisit({ blocked: false, filter: '||declared', requireRawTarget: true }, value));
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

test('serialization markers preserve escaped query data and stay before literal fragments', () => {
  const build = path => serializationVisitUrl(43121, 'unit', 'reserved', 'armed', 0, { host: 'serial.bd-e2e.test', path });
  assert.equal(build('/query?value=a%26b%3dc'), 'http://serial.bd-e2e.test:43121/query?value=a%26b%3dc&qa136=unit-reserved-armed-0');
  assert.equal(build('/fragment#part'), 'http://serial.bd-e2e.test:43121/fragment?qa136=unit-reserved-armed-0#part');
  assert.equal(build('/question%3fpart'), 'http://serial.bd-e2e.test:43121/question%3fpart?qa136=unit-reserved-armed-0');
  assert.equal(serializationRequestUrl(build('/fragment%23part')), build('/fragment%23part'));
  assert.equal(serializationRequestUrl(build('/fragment#part')), build('/fragment'));
  assert.equal(createDnrUrlFilter('serial.bd-e2e.test:43121/query?value=a%26b%3Dc'),
    '||serial.bd-e2e.test:43121/query', 'normal URL rules still discard query strings');
});

test('real HTTP controls retain reserved encodings and query separators; literal fragments stay browser-side', async () => {
  const e = { worker: {}, navigationFixture: null }, fixture = await createSerializationFixture(e, 'unit');
  try {
    const rows = ['/question%3fpart', '/question?part=1', '/fragment%23part',
      '/fragment#part', '/query?value=a%26b%3dc', '/query?value=a&b=c'];
    for (const [index, path] of rows.entries()) {
      const url = serializationVisitUrl(fixture.port, 'unit', 'reserved', 'preflight', index, { host: 'serial.bd-e2e.test', path });
      const parsed = new URL(url), requestUrl = serializationRequestUrl(url);
      const rawTarget = parsed.pathname + parsed.search;
      const body = await new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port: fixture.port, path: rawTarget,
          headers: { host: parsed.host } }, response => {
          assert.equal(response.statusCode, 200);
          let text = ''; response.setEncoding('utf8'); response.on('data', chunk => { text += chunk; });
          response.on('end', () => resolve(text));
        }).on('error', reject);
      });
      const requests = fixture.hits(url);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].rawTarget, rawTarget);
      assert.equal(requests[0].url, requestUrl);
      assert.ok(body.includes(requests[0].id));
      assert.ok(body.includes(requestUrl.replaceAll('&', '&amp;')));
      requireSerializationVisit({ blocked: false, filter: '', requireRawTarget: true }, {
        url, finalUrl: url, blocked: false, compiled: '', modelMatches: false, requests,
        document: { id: requests[0].id, url: requestUrl }
      });
      if (parsed.hash) {
        assert.throws(() => requireSerializationVisit({ blocked: false, filter: '' }, {
          url, finalUrl: url, blocked: false, compiled: '', modelMatches: false, requests,
          document: { id: requests[0].id, url }
        }), /HTTP request URL/);
      }
    }
    assert.equal(new Set(fixture.documents.map(document => document.id)).size, rows.length);
  } finally { await fixture.close(); }
});

test('Firefox proxy evidence correlates a fragment-bearing navigation with its HTTP-only request', async () => {
  const e = { config: {}, proxy: { port: 43121 }, events: [] };
  const fixture = await createSerializationFixture(e, 'unit');
  try {
    const url = serializationVisitUrl(43121, 'unit', 'reserved', 'preflight', 0,
      { host: 'serial.bd-e2e.test', path: '/fragment#part' });
    const requestUrl = serializationRequestUrl(url);
    e.events.push({ url: requestUrl, method: 'GET', status: 200 });
    e.config.fixtureHtml(new URL(requestUrl));
    const requests = fixture.hits(url);
    requireSerializationVisit({ blocked: false, filter: '' }, {
      url, finalUrl: url, blocked: false, compiled: '', modelMatches: false, requests,
      document: fixture.documents[0]
    });
    assert.equal(requests.length, 1);
    assert.equal(fixture.hits(url.replace('preflight-0', 'preflight-1')).length, 0);
  } finally { await fixture.close(); }
});

test('reserved-delimiter targets validate and synchronize without rewriting saved rules or misrouting allowed URLs', async () => {
  const manager = new RulesManager();
  const createRule = createDnrRuleFactory(path => `https://extension.invalid/${path}`);
  let rules = [], installed = [];
  const updates = [];
  const sync = createDnrSynchronizer({
    getRules: async () => structuredClone(rules),
    getRuleListState: async () => ({ lists: [{ id: 'general', disabledCategories: [] }], activeRuleListId: 'general' }),
    getDailyUsage: async () => ({}),
    getFocusSessionState: async () => ({ focusActive: false }),
    getAccess: async () => ({ isPro: true }),
    isRuleActiveNow: () => true,
    createDnrRule: createRule,
    closeTabsMatchingRules: async () => {},
    declarativeNetRequest: {
      getDynamicRules: async () => structuredClone(installed),
      async updateDynamicRules(update) {
        updates.push(structuredClone(update));
        installed = installed.filter(rule => !update.removeRuleIds.includes(rule.id)).concat(structuredClone(update.addRules));
      }
    },
    logger: { log() {}, info() {}, warn() {}, error() {} }
  });
  const phases = serializationMatrix(43121).filter(phase => ['encoded-question-path', 'encoded-hash-path', 'encoded-query-value'].includes(phase.name));
  assert.equal(phases.length, 3);
  for (const phase of phases) {
    const validated = manager.validateRule(phase.target, '', null, 'social');
    assert.deepEqual(validated, { isValid: true, errors: [] }, phase.name);
    rules = [{ id: 1361, blockURL: phase.target, redirectURL: '', category: 'social', isWhitelist: false,
      assignments: [{ listId: 'general', blockingMode: 'always', schedule: null, dailyLimit: null }] }];
    const before = structuredClone(rules);
    assert.equal((await sync.requestSync()).success, true, phase.name);
    assert.deepEqual(installed.map(rule => rule.condition.urlFilter), [phase.filter]);
    for (const [index, row] of phase.rows.entries()) {
      const url = serializationVisitUrl(43121, 'unit', phase.name, 'armed', index, row);
      const navigation = await sync.resolveNavigation(url);
      assert.deepEqual(navigation, row.blocked ? { redirectUrl: installed[0].action.redirect.url } : null, url);
    }
    assert.deepEqual(rules, before);
    assert.equal((await sync.inspectState()).inSync, true);
    rules = [];
    assert.equal((await sync.requestSync()).success, true);
    assert.deepEqual(installed, []);
    assert.deepEqual(updates.at(-1), { removeRuleIds: [1361], addRules: [] });
  }
  assert.equal(updates.length, 6);
});

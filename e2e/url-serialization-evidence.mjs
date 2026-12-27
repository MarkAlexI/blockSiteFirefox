import assert from 'node:assert/strict';

export const SERIALIZATION_HOST = 'serial.bd-e2e.test';
export const PROTECTED_SERIALIZATION_HOST = 'markdigital.cc';
export const PROTECTED_SERIALIZATION_PATH = '/bd-protected-dnr-qa';
const protectedHost = PROTECTED_SERIALIZATION_HOST;
export const PROTECTED_SERIALIZATION_HOSTS = Object.freeze([
  protectedHost, protectedHost + '.', 'child.' + protectedHost, 'child.' + protectedHost + '.'
]);
export function serializationMatrix(port) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  const plain = `${SERIALIZATION_HOST}:${port}`, dot = `${SERIALIZATION_HOST}.:${port}`;
  const row = (host, path, blocked) => ({ host, path, blocked });
  return [
    { name: 'domain', target: 'SeRiAl.bd-e2e.test', filter: `||${SERIALIZATION_HOST}`, rows: [
      row(SERIALIZATION_HOST, '/a', true), row(SERIALIZATION_HOST + '.', '/a', true),
      row('child.' + SERIALIZATION_HOST, '/a', true), row('x' + SERIALIZATION_HOST, '/a', false)] },
    { name: 'plain-path', target: plain + '/a', filter: '||' + plain + '/a', rows: [
      row(SERIALIZATION_HOST, '/a', true), row(SERIALIZATION_HOST + '.', '/a', false),
      row('child.' + SERIALIZATION_HOST, '/a', true), row(SERIALIZATION_HOST, '/b', false)] },
    { name: 'dotted-path', target: dot + '/a', filter: '||' + dot + '/a', rows: [
      row(SERIALIZATION_HOST + '.', '/a', true), row(SERIALIZATION_HOST, '/a', false),
      row('child.' + SERIALIZATION_HOST + '.', '/a', true), row(SERIALIZATION_HOST + '.', '/b', false)] },
    { name: 'encoded-slash', target: plain + '/a%2Fb', filter: '||' + plain + '/a%2Fb', rows: [
      row(SERIALIZATION_HOST, '/a%2Fb', true), row(SERIALIZATION_HOST, '/a%2fb', true),
      row(SERIALIZATION_HOST, '/a%252Fb', false), row(SERIALIZATION_HOST, '/a/b', false)] },
    { name: 'double-encoded-slash', target: plain + '/a%252Fb', filter: '||' + plain + '/a%252Fb', rows: [
      row(SERIALIZATION_HOST, '/a%252Fb', true), row(SERIALIZATION_HOST, '/a%252fb', true),
      row(SERIALIZATION_HOST, '/a%2Fb', false), row(SERIALIZATION_HOST, '/a/b', false)] },
    { name: 'encoded-question-path', target: plain + '/question%3Fpart', filter: '||' + plain + '/question%3Fpart', rows: [
      row(SERIALIZATION_HOST, '/question%3Fpart', true),
      row(SERIALIZATION_HOST, '/question%3fpart', true),
      row(SERIALIZATION_HOST, '/question%253Fpart', false),
      row(SERIALIZATION_HOST, '/question?part=1', false),
      row(SERIALIZATION_HOST, '/question?value=%3Fpart', false)] },
    { name: 'encoded-hash-path', target: plain + '/fragment%23part', filter: '||' + plain + '/fragment%23part', rows: [
      row(SERIALIZATION_HOST, '/fragment%23part', true),
      row(SERIALIZATION_HOST, '/fragment%2523part', false),
      row(SERIALIZATION_HOST, '/fragment#part', false),
      row(SERIALIZATION_HOST, '/fragment?value=%23part', false)] },
    // Use the existing partial-filter syntax here, rather than a normal URL
    // target: the normalizer deliberately strips queries from ordinary URLs.
    { name: 'encoded-query-value', target: SERIALIZATION_HOST + '^' + port + '/query?value=a%26b%3Dc',
      filter: '||' + SERIALIZATION_HOST + '^' + port + '/query?value=a%26b%3Dc', rows: [
        row(SERIALIZATION_HOST, '/query?value=a%26b%3Dc', true),
        row(SERIALIZATION_HOST, '/query?value=a%26b%3dc', true),
        row(SERIALIZATION_HOST, '/query?value=a%2526b%253Dc', false),
        row(SERIALIZATION_HOST, '/query?value=a&b=c', false),
        row(SERIALIZATION_HOST, '/query?value=a%26b=c', false),
        row(SERIALIZATION_HOST, '/query?other=1&value=a%26b%3Dc', false)] },
    { name: 'protected-exclusions', target: 'markdigital', filter: '||markdigital', rows: [
      ...PROTECTED_SERIALIZATION_HOSTS.map(host => row(host, PROTECTED_SERIALIZATION_PATH, false)),
      row(protectedHost + '.bd-e2e.test', PROTECTED_SERIALIZATION_PATH, true),
      row(protectedHost + '.bd-e2e.test.', PROTECTED_SERIALIZATION_PATH, true),
      row('child.' + protectedHost + '.bd-e2e.test.', PROTECTED_SERIALIZATION_PATH, true),
      row('x' + protectedHost + '.bd-e2e.test', PROTECTED_SERIALIZATION_PATH, false),
      row(SERIALIZATION_HOST, '/markdigital.cc', false)
    ] }
  ];
}

// Keep the marker in the actual query without using URLSearchParams, which
// could reserialize the percent escapes or '+' being investigated. A fragment
// is a browser-side identifier and is never sent to the HTTP fixture.
export const serializationRequestUrl = url => url.split('#', 1)[0];
export function serializationVisitUrl(port, token, phase, mode, index, row) {
  const path = serializationRequestUrl(row.path);
  const fragment = row.path.slice(path.length);
  const separator = path.includes('?') ? '&' : '?';
  return `http://${row.host}:${port}${path}${separator}qa136=${token}-${phase}-${mode}-${index}${fragment}`;
}

export function requireSerializationVisit(expected, visit) {
  assert.equal(visit.modelMatches, expected.blocked, 'production JS matcher agrees with the declared case');
  assert.equal(visit.compiled, expected.filter, 'production compiler preserves the declared filter');
  assert.equal(visit.blocked, expected.blocked, 'actual native navigation agrees with the matcher');
  if (expected.blocked) {
    assert.deepEqual(visit.requests, [], 'native blocking precedes HTTP');
    assert.equal(visit.document, null, 'no fixture document was loaded');
  } else {
    assert.equal(visit.finalUrl, visit.url, 'browser keeps the serialized hostname, port and path');
    assert.equal(visit.requests.length, 1, 'exactly one real HTTP document request');
    assert.ok(typeof visit.document?.id === 'string' && visit.document.id.length > 10);
    const requestUrl = serializationRequestUrl(visit.url);
    assert.equal(visit.document.url, requestUrl, 'rendered fixture belongs to the HTTP request URL');
    assert.equal(visit.requests[0].url, requestUrl, 'HTTP request preserves the serialized path and query');
    if (expected.requireRawTarget || visit.requests[0].rawTarget !== undefined) {
      const parsed = new URL(requestUrl);
      assert.equal(visit.requests[0].rawTarget, parsed.pathname + parsed.search, 'raw origin request target preserves each escape and separator');
    }
    assert.equal(visit.requests[0].id, visit.document.id, 'HTTP request and real DOM have the same fresh identity');
  }
}

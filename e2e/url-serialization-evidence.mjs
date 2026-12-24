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
    assert.equal(visit.document.url, visit.url, 'rendered fixture belongs to the requested URL');
    assert.equal(visit.requests[0].id, visit.document.id, 'HTTP request and real DOM have the same fresh identity');
  }
}

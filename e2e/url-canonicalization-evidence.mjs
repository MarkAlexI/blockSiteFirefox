import assert from 'node:assert/strict';
import { requireSerializationVisit } from './url-serialization-evidence.mjs';

export const IDN_HOST = 'xn--bcher-kva.bd-e2e.test';
export const DOT_HOST = 'dot137.bd-e2e.test';
export const UNICODE_PATH = '/Читати/Книга';
export const UTF8_PATH = '/%D0%A7%D0%B8%D1%82%D0%B0%D1%82%D0%B8/%D0%9A%D0%BD%D0%B8%D0%B3%D0%B0';
const row = (host, path, serializedHost, serializedPath, blocked) => ({ host, path, serializedHost, serializedPath, blocked });
export function canonicalizationMatrix(port) {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  const unicodeRows = () => [
    row('BÜCHER.bd-e2e.test', UNICODE_PATH, IDN_HOST, UTF8_PATH, true),
    row(IDN_HOST, UTF8_PATH, IDN_HOST, UTF8_PATH, true),
    row('child.bücher.bd-e2e.test', UNICODE_PATH, 'child.' + IDN_HOST, UTF8_PATH, true),
    row('x' + IDN_HOST, UNICODE_PATH, 'x' + IDN_HOST, UTF8_PATH, false),
    row('bucher.bd-e2e.test', UNICODE_PATH, 'bucher.bd-e2e.test', UTF8_PATH, false),
    row(IDN_HOST, '/other', IDN_HOST, '/other', false)
  ];
  return [
    { name: 'unicode-target', target: `BÜCHER.bd-e2e.test:${port}${UNICODE_PATH}`,
      filter: `||${IDN_HOST}:${port}${UTF8_PATH}`, rows: unicodeRows() },
    { name: 'punycode-target', target: `${IDN_HOST}:${port}${UTF8_PATH}`,
      filter: `||${IDN_HOST}:${port}${UTF8_PATH}`, rows: unicodeRows() },
    { name: 'literal-dot-segments', target: `${DOT_HOST}:${port}/a/./temporary/../final`,
      filter: `||${DOT_HOST}:${port}/a/final`, rows: [
        row(DOT_HOST, '/a/final', DOT_HOST, '/a/final', true),
        row(DOT_HOST, '/a/./temporary/../final', DOT_HOST, '/a/final', true),
        row(DOT_HOST, '/a/%2e/temporary/%2E%2e/final', DOT_HOST, '/a/final', true),
        row(DOT_HOST, '/a/%252e/final', DOT_HOST, '/a/%252e/final', false),
        row(DOT_HOST, '/a%2Ffinal', DOT_HOST, '/a%2Ffinal', false),
        // Preserve the product's partial-path contract, including suffixes.
        row(DOT_HOST, '/a/finale', DOT_HOST, '/a/finale', true),
        row('x' + DOT_HOST, '/a/final', 'x' + DOT_HOST, '/a/final', false)
      ] },
    { name: 'encoded-dot-segments', target: `${DOT_HOST}:${port}/a/%2E%2E/final`,
      filter: `||${DOT_HOST}:${port}/final`, rows: [
        row(DOT_HOST, '/final', DOT_HOST, '/final', true),
        row(DOT_HOST, '/a/%2E%2E/final', DOT_HOST, '/final', true),
        row(DOT_HOST, '/a/.%2e/final', DOT_HOST, '/final', true),
        row(DOT_HOST, '/a/%252E%252E/final', DOT_HOST, '/a/%252E%252E/final', false),
        row(DOT_HOST, '/a/final', DOT_HOST, '/a/final', false),
        row('child.' + DOT_HOST, '/final', 'child.' + DOT_HOST, '/final', true)
      ] },
    // An unreserved character is not an instruction to decode a stored path.
    // Preserve the existing case-insensitive substring contract: %7E and %7e
    // share a filter, but neither is the literal ~ or the double-encoded %257E.
    { name: 'literal-unreserved', target: `${DOT_HOST}:${port}/path/~user`,
      filter: `||${DOT_HOST}:${port}/path/~user`, rows: [
        row(DOT_HOST, '/path/~user', DOT_HOST, '/path/~user', true),
        row(DOT_HOST, '/path/~user/profile', DOT_HOST, '/path/~user/profile', true),
        row(DOT_HOST, '/path/%7Euser', DOT_HOST, '/path/%7Euser', false),
        row(DOT_HOST, '/path/%7euser', DOT_HOST, '/path/%7euser', false),
        row(DOT_HOST, '/path/%257Euser', DOT_HOST, '/path/%257Euser', false),
        row('child.' + DOT_HOST, '/path/~user', 'child.' + DOT_HOST, '/path/~user', true),
        row('x' + DOT_HOST, '/path/~user', 'x' + DOT_HOST, '/path/~user', false)
      ] },
    { name: 'encoded-unreserved', target: `${DOT_HOST}:${port}/path/%7Euser`,
      filter: `||${DOT_HOST}:${port}/path/%7Euser`, rows: [
        row(DOT_HOST, '/path/%7Euser', DOT_HOST, '/path/%7Euser', true),
        row(DOT_HOST, '/path/%7euser', DOT_HOST, '/path/%7euser', true),
        row(DOT_HOST, '/path/%7Euser/profile', DOT_HOST, '/path/%7Euser/profile', true),
        row(DOT_HOST, '/path/~user', DOT_HOST, '/path/~user', false),
        row(DOT_HOST, '/path/%257Euser', DOT_HOST, '/path/%257Euser', false),
        row('child.' + DOT_HOST, '/path/%7Euser', 'child.' + DOT_HOST, '/path/%7Euser', true),
        row('x' + DOT_HOST, '/path/%7Euser', 'x' + DOT_HOST, '/path/%7Euser', false)
      ] }
  ];
}
export function canonicalizationUri(row, port, token, phase, mode, index, serialized = false) {
  const host = serialized ? row.serializedHost : row.host;
  const path = serialized ? row.serializedPath : row.path;
  return `http://${host}:${port}${path}?qa137=${token}-${phase}-${mode}-${index}`;
}
function requireBudgets(value) {
  for (const [key, expected] of [['21:general', 123417], ['21:list-1', 43991]]) {
    assert.equal(value.usageSeconds[key] * 1000 + (value.usageRemaindersMs[key] || 0), expected);
  }
  assert.equal(value.lastSample, null);
}
export function requireCanonicalizationEvidence(evidence) {
  assert.equal(evidence.scenario, '137');
  const matrix = canonicalizationMatrix(evidence.port), ids = [];
  const check = (visit, row, phase, mode, index, blocked, filter) => {
    assert.equal(visit.inputUrl, canonicalizationUri(row, evidence.port, evidence.token, phase, mode, index));
    assert.equal(visit.url, canonicalizationUri(row, evidence.port, evidence.token, phase, mode, index, true));
    requireSerializationVisit({ blocked, filter }, visit);
    if (!blocked) ids.push(visit.document.id);
  };
  requireBudgets(evidence.initialUsage);
  assert.deepEqual(evidence.initialFilters, []);
  assert.equal(evidence.preflight.length, 39);
  let preflightIndex = 0;
  for (const phase of matrix) for (const [index, row] of phase.rows.entries()) {
    check(evidence.preflight[preflightIndex++], row, phase.name, 'preflight', index, false, '');
  }
  assert.equal(evidence.phases.length, matrix.length);
  for (const [phaseIndex, expected] of matrix.entries()) {
    const phase = evidence.phases[phaseIndex];
    assert.equal(phase.name, expected.name); assert.equal(phase.target, expected.target);
    assert.equal(phase.add.success, true); assert.equal(phase.add.syncPending, false);
    assert.equal(phase.remove.success, true); assert.equal(phase.remove.syncPending, false);
    assert.deepEqual(phase.nativeFilters, [expected.filter]);
    assert.equal(phase.visits.length, expected.rows.length);
    for (const [index, row] of expected.rows.entries()) check(phase.visits[index], row, expected.name, 'armed', index, row.blocked, expected.filter);
    assert.deepEqual(phase.afterUsage, evidence.initialUsage);
    assert.deepEqual(phase.removedFilters, []);
    check(phase.removal, expected.rows[0], expected.name, 'removed', 0, false, '');
  }
  assert.deepEqual(evidence.finalUsage, evidence.initialUsage);
  assert.equal(ids.length, 63); assert.equal(new Set(ids).size, ids.length, 'every allowed visit has its own HTTP/DOM identity');
  assert.equal(evidence.requests.length, 63); assert.equal(evidence.documents.length, 63);
}

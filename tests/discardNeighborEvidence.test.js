import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { requireDiscardNeighborEvidence, installDiscardMarker } from '../e2e/discard-neighbor-scenarios.mjs';

test('HTTP discard fixture marker does not need a secure-context crypto API', () => {
  const window = {};
  const result = runInNewContext(`(${installDiscardMarker.toString()})('node-generated-marker')`,
    { window, performance: { timeOrigin: 123.456 } });
  assert.equal(window.__bdDiscardMarker, 'node-generated-marker');
  assert.equal(result.marker, 'node-generated-marker');
  assert.equal(result.timeOrigin, 123.456);
});

function fixture() {
  return { helper: { manifest: { permissions: ['tabs'] }, temporary: true },
    selectionPreferences: { tested: { 'browser.tabs.selectOwnerOnClose': false, 'browser.tabs.selectMRUOnClose': false } },
    cases: ['blocked-button', 'whitelist-focus'].flatMap(path => [false, true].map(discard => ({
      path, discard, ids: { A: 1, B: 2, C: 3, D: 4 }, initialDocument: { marker: 'original', timeOrigin: 100 },
      before: { activeId: 2, c: { id: 3, active: false, discarded: discard, url: 'http://fixture.test/C', windowId: 9 } },
      after: { ready: true, context: 'restored-C', contexts: [{ context: 'restored-C', url: 'http://fixture.test/C' }],
        tabs: [1, 3, 4].map(id => ({ id, active: id === 3, discarded: false, status: 'complete',
        url: id === 3 ? 'http://fixture.test/C' : 'http://fixture.test/other', windowId: 9 })),
        document: { heading: 'BD E2E fixture', href: 'http://fixture.test/C', readyState: 'complete',
          marker: discard ? null : 'original', timeOrigin: discard ? 200 : 100 } }
    }))) };
}

test('discard-neighbour evidence requires both close paths and live/native controls', () => {
  assert.doesNotThrow(() => requireDiscardNeighborEvidence(fixture()));
  const missing = fixture(); missing.cases.pop();
  assert.throws(() => requireDiscardNeighborEvidence(missing), /both production close paths/);
  const duplicate = fixture(); duplicate.cases[3] = duplicate.cases[2];
  assert.throws(() => requireDiscardNeighborEvidence(duplicate), /duplicate/);
});

for (const [name, mutate] of [
  ['wrong native successor', e => { e.cases[1].after.tabs[1].active = false; e.cases[1].after.tabs[2].active = true; }],
  ['peer did not discard C', e => { e.cases[1].before.c.discarded = false; }],
  ['B still exists', e => { e.cases[0].after.tabs.push({ id: 2 }); }],
  ['allowed A was removed', e => { e.cases[1].after.tabs.shift(); }],
  ['restored C URL changed', e => { e.cases[1].after.tabs[1].url = 'about:blank'; }],
  ['native observation still pending', e => { e.cases[1].after.ready = false; }],
  ['document from another URL', e => { e.cases[1].after.document.href = 'about:blank'; }],
  ['context from another URL', e => { e.cases[1].after.contexts[0].url = 'about:blank'; }],
  ['discard only hid the same document', e => { e.cases[1].after.document = { heading: 'BD E2E fixture', marker: 'original', timeOrigin: 100 }; }],
  ['non-discarded control was reloaded', e => { e.cases[0].after.document.timeOrigin = 200; }],
  ['wrong selection preference', e => { e.selectionPreferences.tested['browser.tabs.selectOwnerOnClose'] = true; }]
]) {
  test(`discard-neighbour oracle rejects ${name}`, () => {
    const value = fixture(); mutate(value);
    assert.throws(() => requireDiscardNeighborEvidence(value));
  });
}

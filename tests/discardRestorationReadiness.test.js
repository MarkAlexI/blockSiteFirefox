import test from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../e2e/popup-probes.mjs';
import { readDiscardRestoration } from '../e2e/discard-neighbor-scenarios.mjs';

const ids = { A: 1, B: 2, C: 3, D: 4 };
const url = 'http://fixture.test/C';
const liveDocument = { heading: 'BD E2E fixture', href: url, readyState: 'complete', marker: null, timeOrigin: 200 };

function browserModel({ tabs, contexts, document = liveDocument, error } = {}) {
  const calls = [];
  return { calls, probe: { async evaluate() {
    calls.push('tabs.query');
    return tabs ?? [1, 3, 4].map(id => ({ id, active: id === 3, discarded: false, status: 'complete', url }));
  } }, async command(name, parameters) {
    assert.equal(name, 'browsingContext.getTree'); assert.deepEqual(parameters, { maxDepth: 0 });
    calls.push(name);
    if (error) throw error;
    return { contexts: contexts ?? [{ context: 'restored-C', url }] };
  }, pageForContext(context) {
    assert.equal(context, 'restored-C'); calls.push('pageForContext');
    return { async evaluate() { calls.push('script.evaluate'); return document; } };
  } };
}

test('tabs complete with a pending BiDi URL remains pending without document evaluation', async () => {
  const e = browserModel({ contexts: [{ context: 'restored-C', url: 'about:blank' }] });
  const state = await readDiscardRestoration(e, ids, url);
  assert.equal(state.ready, false); assert.equal(state.document, null);
  assert.equal(state.tabs.find(t => t.id === ids.C).status, 'complete');
  assert.deepEqual(e.calls, ['tabs.query', 'browsingContext.getTree']);
});

test('readiness observes delayed native context publication without activating or reloading tabs', async () => {
  const e = browserModel(); let reads = 0;
  e.command = async name => {
    assert.equal(name, 'browsingContext.getTree'); e.calls.push(name);
    return { contexts: ++reads === 1 ? [] : [{ context: 'restored-C', url }] };
  };
  const state = await until(() => readDiscardRestoration(e, ids, url), s => s.ready, 'read-only restoration');
  assert.equal(reads, 2); assert.equal(state.context, 'restored-C');
  assert.deepEqual(e.calls, ['tabs.query', 'browsingContext.getTree', 'tabs.query', 'browsingContext.getTree', 'pageForContext', 'script.evaluate']);
});

for (const [label, tabs] of [
  ['wrong successor', [{ id: 3, active: false, discarded: false, status: 'complete' }, { id: 4, active: true }]],
  ['B still open', [{ id: 2 }, { id: 3, active: true, discarded: false, status: 'complete' }]],
  ['C still discarded', [{ id: 3, active: true, discarded: true, status: 'complete' }]],
  ['C still loading', [{ id: 3, active: true, discarded: false, status: 'loading' }]]
]) {
  test(`readiness cannot pass or inspect a document while ${label}`, async () => {
    const e = browserModel({ tabs }); const state = await readDiscardRestoration(e, ids, url);
    assert.equal(state.ready, false); assert.equal(state.document, null);
    assert.deepEqual(e.calls, ['tabs.query']);
  });
}

for (const [label, document] of [
  ['incomplete document', { ...liveDocument, readyState: 'loading' }],
  ['stale document URL', { ...liveDocument, href: 'about:blank' }],
  ['missing fixture document', { ...liveDocument, heading: null }]
]) {
  test(`readiness cannot pass with ${label}`, async () => {
    const state = await readDiscardRestoration(browserModel({ document }), ids, url);
    assert.equal(state.ready, false);
  });
}

test('a live native context and complete fixture document satisfy readiness', async () => {
  const state = await readDiscardRestoration(browserModel(), ids, url);
  assert.equal(state.ready, true); assert.equal(state.context, 'restored-C');
  assert.deepEqual(state.document, liveDocument);
});

test('protocol failures propagate instead of being retried as pending readiness', async () => {
  const error = new Error('native protocol failure');
  await assert.rejects(readDiscardRestoration(browserModel({ error }), ids, url), e => e === error);
});

test('duplicate fixture contexts fail instead of choosing an arbitrary document', async () => {
  const contexts = [{ context: 'restored-C', url }, { context: 'foreign-C', url }];
  await assert.rejects(readDiscardRestoration(browserModel({ contexts }), ids, url), /one restored C/);
});

test('a never-published context reaches the bounded readiness failure', async () => {
  const e = browserModel({ contexts: [] });
  await assert.rejects(until(() => readDiscardRestoration(e, ids, url), s => s.ready, 'missing native C', 1), /missing native C/);
  assert.deepEqual(e.calls, ['tabs.query', 'browsingContext.getTree']);
});

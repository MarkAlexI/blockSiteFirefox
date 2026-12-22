import assert from 'node:assert/strict';

export const listenerPhases = Object.freeze([
  ['baseline', false, false],
  ['add-a', true, false],
  ['duplicate-a', true, false],
  ['add-b', true, true],
  ['remove-a', false, true],
  ['remove-b', false, false],
  ['readd-a', true, false],
  ['cleanup', false, false]
]);

export function listenerLifecycleManifest(id) {
  return { manifest_version: 3, name: 'Owned BD QA listener lifecycle',
    version: '1.0.0', permissions: ['storage'], browser_specific_settings: { gecko: { id } } };
}

// Runs in a disposable extension tab, not a BlockDistraction production realm.
// One stable witness observes every actual write independently of A and B.
export function listenerLifecyclePage() {
  const api = browser, event = api.storage.onChanged, key = 'bd-listener-sequence';
  const instance = crypto.randomUUID(), events = [];
  let sequence = 0;
  const record = (listener, changes, area) => {
    if (area !== 'local' || !Object.hasOwn(changes, key)) return;
    const { oldValue, newValue } = changes[key];
    if (Object.is(oldValue, newValue)) return; // Firefox may report unchanged keys.
    events.push({ listener, oldValue: oldValue ?? null, newValue: newValue ?? null });
  };
  function a(changes, area) { record('a', changes, area); }
  function b(changes, area) { record('b', changes, area); }
  function witness(changes, area) { record('witness', changes, area); }
  const active = () => ({ a: event.hasListener(a), b: event.hasListener(b), witness: event.hasListener(witness) });
  const barrier = () => api.storage.local.get(key);
  async function stimulate(expected, reset = false) {
    const previous = (await barrier())[key];
    // A reopened context reads the actual previous value, not a reset storage.
    if (reset) sequence = previous ?? 0;
    const next = ++sequence;
    await api.storage.local.set({ [key]: next });
    const deadline = performance.now() + 10000;
    const delivered = name => events.some(item => item.listener === name && item.newValue === next);
    const required = ['witness', ...(expected.a ? ['a'] : []), ...(expected.b ? ['b'] : [])];
    while (!required.every(delivered)) {
      if (performance.now() >= deadline) throw new Error('Missing native storage delivery: ' + JSON.stringify({ next, required, events }));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const stored = (await barrier())[key];
    return { instance, sequence: next, previous: previous ?? null, stored, active: active() };
  }
  globalThis.bdListenerLifecycle = {
    instance,
    async phase(name, expected) {
      switch (name) {
        case 'baseline': event.addListener(witness); break;
        case 'add-a': case 'duplicate-a': case 'readd-a': event.addListener(a); break;
        case 'add-b': event.addListener(b); break;
        case 'remove-a': event.removeListener(a); break;
        case 'remove-b': event.removeListener(b); break;
        case 'cleanup': event.removeListener(a); event.removeListener(b); break;
        default: throw new Error('Unknown listener phase');
      }
      await barrier(); // parent API roundtrip after add/remove and before a new seq
      return stimulate(expected, name === 'baseline');
    },
    async churn(pairs) {
      let incorrect = 0;
      for (let i = 0; i < pairs; i++) {
        // New identity every iteration; no captured values or stored reference.
        const callback = function () {};
        event.addListener(callback);
        if (!event.hasListener(callback)) incorrect++;
        event.removeListener(callback);
        if (event.hasListener(callback)) incorrect++;
      }
      await barrier();
      return { pairs, incorrect, ...(await stimulate({ a: false, b: false })) };
    },
    async idle(ms) {
      await new Promise(resolve => setTimeout(resolve, ms));
      return stimulate({ a: false, b: false });
    },
    snapshot() { return { instance, events: structuredClone(events), active: active() }; }
  };
}

export function requireListenerLifecycleEvidence(report, expectation = 'observe') {
  assert.ok(['observe', 'retained', 'released'].includes(expectation));
  assert.equal(report.phases.length, listenerPhases.length);
  assert.equal(report.stress.length, report.batches.length);
  assert.equal(report.fixture.manifest.manifest_version, 3);
  assert.deepEqual(report.fixture.manifest.permissions, ['storage']);
  const instance = report.phases[0].instance;
  assert.match(instance, /^[a-f0-9-]{36}$/i);
  const expected = listenerPhases.map(([name, a, b], i) => {
    const phase = report.phases[i];
    assert.equal(phase.name, name);
    assert.deepEqual(phase.active, { a, b, witness: true });
    assert.equal(phase.instance, instance);
    return { phase, names: ['witness', ...(a ? ['a'] : []), ...(b ? ['b'] : [])] };
  });
  assert.equal(report.idleControl.instance, instance);
  assert.deepEqual(report.idleControl.active, { a: false, b: false, witness: true });
  expected.push({ phase: report.idleControl, names: ['witness'] });
  for (const [i, batch] of report.stress.entries()) {
    assert.equal(batch.pairs, report.batches[i]);
    assert.ok(Number.isSafeInteger(batch.pairs) && batch.pairs > 0);
    assert.equal(batch.incorrect, 0, 'native hasListener after churn');
    assert.equal(batch.instance, instance);
    assert.deepEqual(batch.active, { a: false, b: false, witness: true });
    expected.push({ phase: batch, names: ['witness'] });
  }
  assert.equal(report.journal.instance, instance);
  assert.deepEqual(report.journal.active, { a: false, b: false, witness: true });
  const assertJournal = (rows, journal, firstPrevious) => {
    let previous = firstPrevious, total = 0;
    assert.ok(Array.isArray(journal));
    for (const { phase, names } of rows) {
      assert.equal(phase.previous, previous);
      assert.equal(phase.sequence, (previous ?? 0) + 1);
      assert.equal(phase.stored, phase.sequence);
      const delivered = journal.filter(item => item.newValue === phase.sequence);
      assert.deepEqual(delivered.map(item => item.listener).sort(), [...names].sort(),
        'exact native callbacks at sequence ' + phase.sequence);
      for (const item of delivered) assert.equal(item.oldValue, previous);
      previous = phase.sequence;
      total += names.length;
    }
    assert.equal(journal.length, total, 'no extra, unknown, duplicate or late callback');
    return previous;
  };
  const last = assertJournal(expected, report.journal.events, null);

  // Parent proxy maps are a privileged diagnostic, not a WebExtensions API.
  // Require one stable tab context throughout the first series.
  const counts = expected.map(({ phase }) => {
    assert.equal(phase.parent.contexts.length, 1);
    const [context] = phase.parent.contexts;
    assert.equal(context.viewType, 'tab');
    assert.equal(context.id, report.phases[0].parent.contexts[0].id);
    assert.ok(Number.isSafeInteger(context.proxies) && context.proxies >= 1);
    return context.proxies;
  });
  const baseline = counts[0];
  assert.equal(baseline, 1, 'only witness proxy initially');
  assert.equal(counts[8], counts[7], 'idle control does not create a listener proxy');
  const phaseDeltas = counts.slice(0, 8).map(n => n - baseline);
  const churnDeltas = counts.slice(9).map((n, i) => n - counts[8 + i]);
  if (expectation === 'released') {
    assert.deepEqual(phaseDeltas, [0, 1, 1, 2, 1, 0, 1, 0]);
    assert.deepEqual(churnDeltas, report.batches.map(() => 0));
  } else if (expectation === 'retained') {
    assert.deepEqual(phaseDeltas.slice(0, 4), [0, 1, 1, 2]);
    assert.equal(phaseDeltas[4], phaseDeltas[3], 'affected remove A still retains parent proxy');
    assert.equal(phaseDeltas[5], phaseDeltas[4], 'affected remove B still retains parent proxy');
    assert.deepEqual(churnDeltas, report.batches, 'affected positive control: all new removed callbacks retained');
  }
  assert.deepEqual(report.closed.contexts, [], 'old tab context must be destroyed');
  assert.notEqual(report.reopened.instance, instance);
  assert.equal(report.reopened.parent.contexts.length, 1);
  assert.equal(report.reopened.parent.contexts[0].viewType, 'tab');
  assert.notEqual(report.reopened.parent.contexts[0].id, report.phases[0].parent.contexts[0].id);
  assert.equal(report.reopened.parent.contexts[0].proxies, 1, 'fresh tab has only witness proxy');
  assert.deepEqual(report.reopened.active, { a: false, b: false, witness: true });
  assert.equal(report.reopenedJournal.instance, report.reopened.instance);
  assertJournal([{ phase: report.reopened, names: ['witness'] }], report.reopenedJournal.events, last);
  assert.deepEqual(report.finalClosed.contexts, []);
  return { functional: 'passed', phaseDeltas, churnDeltas,
    proxyExpectation: expectation, tabTurnover: 'passed' };
}

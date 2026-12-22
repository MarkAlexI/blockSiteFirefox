import test from 'node:test';
import assert from 'node:assert/strict';
import { listenerLifecycleManifest, listenerPhases,
  requireListenerLifecycleEvidence } from '../e2e/listener-lifecycle-fixture.mjs';

function sample(retained = false) {
  const instance = '01234567-0123-0123-0123-0123456789ab', nextInstance = 'fedcba98-0123-0123-0123-0123456789ab';
  const parent = (proxies, id = 'old') => ({ contexts: [{ id, viewType: 'tab', proxies }] });
  let seq = 0;
  const events = [];
  const write = (a, b, proxies, token = instance, id = 'old') => {
    const previous = seq || null, sequence = ++seq;
    for (const listener of ['witness', ...(a ? ['a'] : []), ...(b ? ['b'] : [])])
      events.push({ listener, oldValue: previous, newValue: sequence });
    return { instance: token, previous, sequence, stored: sequence,
      active: { a, b, witness: true }, parent: parent(proxies, id) };
  };
  const phases = listenerPhases.map(([name, a, b], i) =>
    ({ name, ...write(a, b, (retained ? [1, 2, 2, 3, 3, 3, 4, 4] : [1, 2, 2, 3, 2, 1, 2, 1])[i]) }));
  const baseline = retained ? 4 : 1;
  const idleControl = write(false, false, baseline);
  const batches = [1000, 10000];
  let count = baseline;
  const stress = batches.map(pairs => {
    count += retained ? pairs : 0;
    return { pairs, incorrect: 0, ...write(false, false, count) };
  });
  const journal = { instance, events: events.splice(0), active: { a: false, b: false, witness: true } };
  const reopened = write(false, false, 1, nextInstance, 'new');
  return { fixture: { manifest: listenerLifecycleManifest('test@blockdistraction.test') }, batches, phases,
    idleControl, stress, journal, closed: { contexts: [] }, reopened,
    reopenedJournal: { instance: nextInstance, events, active: reopened.active }, finalClosed: { contexts: [] } };
}

test('separate functional oracle distinguishes released and affected-parent retention', () => {
  assert.deepEqual(requireListenerLifecycleEvidence(sample(), 'released').churnDeltas, [0, 0]);
  assert.deepEqual(requireListenerLifecycleEvidence(sample(true), 'retained').churnDeltas, [1000, 10000]);
  assert.equal(requireListenerLifecycleEvidence(sample(true)).functional, 'passed');
  assert.throws(() => requireListenerLifecycleEvidence(sample(true), 'released'));
  assert.throws(() => requireListenerLifecycleEvidence(sample(), 'retained'));
});
for (const [name, mutate] of [
  ['missing witness', e => { e.journal.events.shift(); }],
  ['duplicate add callback', e => { e.journal.events.push({ ...e.journal.events.find(x => x.listener === 'a' && x.newValue === 3) }); }],
  ['removed callback on new sequence', e => { e.journal.events.push({ listener: 'a', oldValue: 4, newValue: 5 }); }],
  ['wrong old value', e => { e.journal.events[0].oldValue = 7; }],
  ['storage write not persisted', e => { e.phases[1].stored = 1; }],
  ['hasListener remained true on remove', e => { e.phases[4].active.a = true; }],
  ['wrong phase', e => { e.phases[2].name = 'add-a'; }],
  ['nonempty parent proxy after cleanup on fixed build', e => { e.phases[7].parent.contexts[0].proxies++; }],
  ['context changed in stress', e => { e.stress[0].parent.contexts[0].id = 'replacement'; }],
  ['churn identity not removed', e => { e.stress[0].incorrect = 1; }],
  ['partial stress batch', e => { e.stress[0].pairs--; }],
  ['missing churn data', e => { e.stress.pop(); }],
  ['closed context still registered', e => { e.closed.contexts.push(e.phases[0].parent.contexts[0]); }],
  ['reused page instance', e => { e.reopened.instance = e.phases[0].instance; }],
  ['fresh context has retained proxy', e => { e.reopened.parent.contexts[0].proxies = 2; }],
  ['no genuine fresh-context stimulus', e => { e.reopenedJournal.events = []; }],
  ['final context remains', e => { e.finalClosed.contexts.push(e.reopened.parent.contexts[0]); }]
]) test('listener evidence rejects ' + name, () => {
  const report = sample(); mutate(report); assert.throws(() => requireListenerLifecycleEvidence(report, 'released'));
});

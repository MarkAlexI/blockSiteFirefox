import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, access } from 'node:fs/promises';
import { installNavigationCompletionGate } from '../e2e/navigation-completion-probe.mjs';
import { createNavigationCompletionRuntime } from '../e2e/navigation-completion-runtime.mjs';

// API-model controls establish probe transparency, not native extension behavior.
function fixture() {
  const event = { listeners: new Set(), filters: null,
    addListener(fn, ...filters) { this.listeners.add(fn); this.filters = filters; return 'native registration'; },
    removeListener(fn) { return this.listeners.delete(fn); }, hasListener(fn) { return this.listeners.has(fn); },
    fire(receiver, ...args) { return [...this.listeners].map(fn => fn.apply(receiver, args)); } };
  const api = { tabs: { onUpdated: event } };
  const state = vm.runInNewContext(`(${installNavigationCompletionGate.toString()})()`,
    { chrome: api, browser: api, structuredClone });
  return { api, event, state };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('unarmed completion probe preserves native registration, listener identity and literal Promise return', async () => {
  const f = fixture(), promise = Promise.resolve('native result'), filters = { tabId: 7 };
  let calls = 0;
  const listener = () => { calls++; return promise; };
  assert.equal(f.event.addListener(listener, filters), 'native registration');
  assert.equal(f.event.filters[0], filters);
  assert.equal(f.event.hasListener(listener), true);
  assert.equal(f.event.fire(null, 7, { status: 'complete' }, { url: 'https://example.test/' })[0], promise);
  assert.equal(calls, 1, 'browser/chrome aliases do not wrap or deliver twice');
  assert.equal(f.state.events.length, 0);
  assert.equal(f.event.removeListener(listener), true);
  assert.equal(f.event.hasListener(listener), false);
});

test('completion latency holds only the selected native callback and replays its exact arguments and receiver once', async () => {
  const f = fixture(), receiver = {}, delivered = [], change = { status: 'complete' };
  const tab = { id: 7, url: 'https://example.test/old#fragment', status: 'complete' };
  const promise = Promise.resolve();
  f.event.addListener(function(...args) { delivered.push({ receiver: this, args }); return promise; });
  f.state.arm({ tabId: 7, urls: [tab.url], token: 'owned' });
  assert.equal(f.event.fire(receiver, 7, change, tab)[0], undefined);
  assert.equal(delivered.length, 0);
  assert.equal(f.state.read().held.length, 1);
  assert.throws(() => f.state.arm({ tabId: 8, urls: [tab.url], token: 'other' }), /still held/);
  assert.equal(f.event.fire(receiver, 8, change, { ...tab, id: 8 })[0], promise, 'another tab passes through');
  assert.equal(f.event.fire(receiver, 7, { status: 'loading' }, tab)[0], promise, 'loading passes through');
  assert.equal(f.event.fire(receiver, 7, change, { ...tab, url: 'https://example.test/new' })[0], promise, 'a different completion passes through');
  const ids = f.state.release(); assert.equal(ids.length, 1);
  const replay = delivered.at(-1);
  assert.equal(replay.receiver, receiver); assert.equal(replay.args[1], change); assert.equal(replay.args[2], tab);
  const count = delivered.length;
  assert.equal(f.state.release().length, 0); assert.equal(delivered.length, count);
  await tick();
  const events = f.state.read().events;
  assert.equal(events.filter(event => event.id === ids[0] && event.kind === 'native').length, 1);
  assert.equal(events.filter(event => event.id === ids[0] && event.kind === 'delivered').length, 1);
  assert.equal(events.filter(event => event.id === ids[0] && event.kind === 'settled').length, 1);
});

test('completion observer records original callback failures without turning a rejection into success', async () => {
  const f = fixture(), failure = new Error('native handler failed');
  f.state.arm({ tabId: 7, urls: ['https://example.test/old'], token: 'owned' });
  const listener = () => { throw failure; };
  f.event.addListener(listener);
  assert.throws(() => f.event.fire(null, 7, { status: 'loading' }, {}), error => error === failure);
  f.event.removeListener(listener);
  const promise = Promise.reject(failure);
  f.event.addListener(() => promise);
  assert.equal(f.event.fire(null, 7, { status: 'loading' }, {})[0], promise);
  await assert.rejects(promise, error => error === failure); await tick();
  assert.equal(f.state.read().events.filter(event => event.kind === 'error').length, 2);
});

test('temporary completion runtime preserves production worker bytes and the complete manifest, then removes its owned copy', async () => {
  const source = fileURLToPath(new URL('..', import.meta.url));
  const runtime = await createNavigationCompletionRuntime(source);
  try {
    assert.equal(runtime.provenance.workerBodyUnchanged, true);
    assert.equal(runtime.provenance.manifestUnchanged, true);
    assert.deepEqual(await readFile(path.join(runtime.directory, 'manifest.json')), await readFile(path.join(source, 'manifest.json')));
    const worker = await readFile(path.join(runtime.directory, 'scripts/service_worker.js'));
    assert.equal(worker.subarray(0, Buffer.byteLength(runtime.provenance.prefix)).toString(), runtime.provenance.prefix);
    assert.deepEqual(worker.subarray(Buffer.byteLength(runtime.provenance.prefix)), await readFile(path.join(source, 'scripts/service_worker.js')));
    assert.notEqual(runtime.provenance.sourceWorkerSha256, runtime.provenance.instrumentedWorkerSha256);
  } finally { await runtime.close(); }
  await assert.rejects(access(runtime.directory));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readAndObserveDailyLimitVisibility } from '../rules/dailyLimitTracker.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const invalidated = () => new Error('Extension context invalidated.');

function fixture(namespace) {
  const listeners = new Set(), messages = [];
  let attempts = 0, removals = 0, send = message => { messages.push(message); };
  const runtime = { id: 'self', sendMessage(message) { attempts++; return send(message); } };
  const api = { runtime };
  const document = { visibilityState: 'visible', hidden: false, hasFocus: () => true,
    addEventListener(type, listener) { assert.equal(type, 'visibilitychange'); listeners.add(listener); },
    removeEventListener(type, listener) { assert.equal(type, 'visibilitychange'); removals++; listeners.delete(listener); }
  };
  const realm = vm.createContext({ document, [namespace]: api });
  const install = () => JSON.parse(JSON.stringify(vm.runInContext(`(${readAndObserveDailyLimitVisibility.toString()})()`, realm)));
  return { runtime, api, document, realm, listeners, messages, install,
    attempts: () => attempts, removals: () => removals, send: handler => { send = handler; },
    emit(isTrusted = true) { for (const listener of [...listeners]) listener({ isTrusted }); }
  };
}

for (const namespace of ['chrome', 'browser']) {
  test(`${namespace}: a live observer survives repeated injection and ignores synthetic events`, async () => {
    const f = fixture(namespace);
    assert.deepEqual(f.install(), { visibilityState: 'visible', hidden: false, hasFocus: true });
    f.install(); assert.equal(f.listeners.size, 1);
    f.emit(false); assert.equal(f.attempts(), 0);
    f.emit(); await settle();
    assert.equal(f.messages.length, 1); assert.equal(f.removals(), 0);
    assert.deepEqual(Object.keys(f.messages[0]).sort(), ['observedAt', 'type', 'visibilityState']);
  });

  test(`${namespace}: an unavailable runtime never installs a page listener`, () => {
    for (const mode of ['missing-id', 'missing-runtime', 'throwing-runtime']) {
      const f = fixture(namespace);
      if (mode === 'missing-id') delete f.runtime.id;
      if (mode === 'missing-runtime') delete f.api.runtime;
      if (mode === 'throwing-runtime') Object.defineProperty(f.api, 'runtime', { get() { throw invalidated(); } });
      assert.deepEqual(f.install(), { visibilityState: 'visible', hidden: false, hasFocus: true });
      assert.equal(f.listeners.size, 0); assert.equal(f.attempts(), 0);
    }
  });

  test(`${namespace}: losing the id stops the old callback and permits one fresh observer`, async () => {
    const f = fixture(namespace); f.install();
    const old = [...f.listeners][0];
    delete f.runtime.id; f.emit();
    assert.equal(f.listeners.size, 0); assert.equal(f.attempts(), 0); assert.equal(f.removals(), 1);
    f.runtime.id = 'self'; f.install(); f.install();
    for (let i = 0; i < 10; i++) old({ isTrusted: true });
    assert.equal(f.attempts(), 0, 'queued old callbacks stay inactive even after a new installation');
    f.emit(); await settle();
    assert.equal(f.listeners.size, 1); assert.equal(f.messages.length, 1); assert.equal(f.removals(), 1);
  });

  test(`${namespace}: invalidated runtime property access tears down without another extension call`, () => {
    const f = fixture(namespace); f.install();
    Object.defineProperty(f.api, 'runtime', { get() { throw invalidated(); } });
    assert.doesNotThrow(() => f.emit());
    assert.equal(f.listeners.size, 0); assert.equal(f.attempts(), 0); assert.equal(f.removals(), 1);
  });

  for (const asynchronous of [false, true]) {
    test(`${namespace}: ${asynchronous ? 'rejected' : 'thrown'} invalidation after the id check removes the observer once`, async () => {
      const f = fixture(namespace); f.install();
      const old = [...f.listeners][0];
      f.send(() => { if (asynchronous) return Promise.reject(invalidated()); throw invalidated(); });
      f.emit(); await settle();
      assert.equal(f.runtime.id, 'self', 'the error path also covers an invalidation racing the id check');
      assert.equal(f.listeners.size, 0); assert.equal(f.attempts(), 1); assert.equal(f.removals(), 1);
      old({ isTrusted: true }); await settle();
      assert.equal(f.attempts(), 1); assert.equal(f.removals(), 1);
    });

    test(`${namespace}: ${asynchronous ? 'rejected' : 'thrown'} delivery failure keeps the live observer usable`, async () => {
      const f = fixture(namespace); f.install();
      f.send(() => {
        const error = new Error('Could not establish connection. Receiving end does not exist.');
        if (asynchronous) return Promise.reject(error);
        throw error;
      });
      f.emit(); await settle();
      assert.equal(f.listeners.size, 1); assert.equal(f.removals(), 0);
      f.send(message => { f.messages.push(message); });
      f.emit(); await settle();
      assert.equal(f.messages.length, 1); assert.equal(f.attempts(), 2);
    });
  }

  test(`${namespace}: losing context while a message is in flight still cleans up on rejection`, async () => {
    const f = fixture(namespace); f.install();
    let reject;
    f.send(() => new Promise((_, fail) => { reject = fail; }));
    f.emit(); delete f.runtime.id; reject(new Error('The message port closed.')); await settle();
    assert.equal(f.listeners.size, 0); assert.equal(f.attempts(), 1); assert.equal(f.removals(), 1);
  });

  test(`${namespace}: a late old rejection cannot remove a replacement observer or its marker`, async () => {
    const f = fixture(namespace); f.install();
    const old = [...f.listeners][0]; let reject;
    f.send(() => new Promise((_, fail) => { reject = fail; }));
    f.emit();
    vm.runInContext('delete globalThis.__blockDistractionDailyLimitVisibilityV1', f.realm);
    f.install(); assert.equal(f.listeners.size, 2);
    reject(invalidated()); await settle();
    assert.equal(f.listeners.size, 1); assert.equal(f.listeners.has(old), false);
    f.install(); assert.equal(f.listeners.size, 1, 'the replacement still owns its deduplication marker');
    f.send(message => { f.messages.push(message); });
    old({ isTrusted: true }); f.emit(); await settle();
    assert.equal(f.messages.length, 1); assert.equal(f.attempts(), 2); assert.equal(f.removals(), 1);
  });
}

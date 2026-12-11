import test from 'node:test';
import assert from 'node:assert/strict';
import { readNativeWindowManager } from '../e2e/native-window-manager.mjs';

function desktop({ child = '0x123', supported = true, childError = null } = {}) {
  const calls = [];
  const property = id => `_NET_SUPPORTING_WM_CHECK(WINDOW): window id # ${id}\n`;
  return { calls, run: async (command, args) => {
    assert.equal(command, 'xprop');
    calls.push(args);
    if (args[0] === '-id') {
      if (childError) throw childError;
      return { stdout: property(child) };
    }
    return { stdout: args[1] === '_NET_SUPPORTING_WM_CHECK' ? property('0x000123') :
      `_NET_SUPPORTED(ATOM) = _NET_WM_STATE${supported ? ', _NET_ACTIVE_WINDOW' : ''}\n` };
  } };
}

test('a live EWMH manager can be reused for native browser activation', async () => {
  const model = desktop();
  assert.match(await readNativeWindowManager(model), /0x000123$/);
  assert.deepEqual(model.calls, [
    ['-root', '_NET_SUPPORTING_WM_CHECK'],
    ['-id', '0x123', '_NET_SUPPORTING_WM_CHECK'],
    ['-root', '_NET_SUPPORTED']
  ]);
});

test('a stale or incomplete EWMH marker cannot satisfy desktop readiness', async () => {
  const childError = Object.assign(new Error('xprop failed'),
    { code: 1, stderr: 'X Error of failed request: BadWindow (invalid Window parameter)' });
  for (const input of [{ childError }, { child: '0x456' }, { supported: false }]) {
    assert.equal(await readNativeWindowManager(desktop(input)), null);
  }
  const unavailable = Object.assign(new Error('display closed'), { code: 1, stderr: 'unable to open display' });
  await assert.rejects(readNativeWindowManager(desktop({ childError: unavailable })), error => error === unavailable);
});

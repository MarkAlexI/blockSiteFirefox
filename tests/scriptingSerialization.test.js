import test from 'node:test';
import assert from 'node:assert/strict';
import { requirePlainJsonData, inspectVisibilityData } from '../e2e/scripting-serialization-data.mjs';

for (const visibilityState of ['visible', 'hidden']) for (const hasFocus of [true, false, null]) {
  test(`visibility data keeps its exact JSON/clone shape: ${visibilityState}/${hasFocus}`, () => {
    const value = { visibilityState, hidden: visibilityState === 'hidden', hasFocus };
    const inspected = inspectVisibilityData(value);
    assert.deepEqual(inspected.value, value);
    assert.deepEqual(JSON.parse(inspected.encoded), structuredClone(value));
    assert.equal(inspected.checkedBeforeTransport, true);
  });
}

const invalidData = [
  ['Date', () => new Date(0)], ['Map', () => new Map([['safe', true]])],
  ['Set', () => new Set([true])], ['ArrayBuffer', () => new ArrayBuffer(4)],
  ['typed array', () => new Uint8Array([1])], ['Blob', () => new Blob(['private control'])],
  ['class', () => new (class Visibility { constructor() { this.visible = true; } })()],
  ['transparent Proxy', () => new Proxy({ safe: true }, {})],
  ['function-valued property', () => ({ safe() {} })],
  ['toJSON hook', () => ({ safe: true, toJSON() { return { safe: true }; } })],
  ['undefined property', () => ({ safe: undefined })], ['undefined array entry', () => [undefined]],
  ['Symbol value', () => ({ safe: Symbol('private control') })],
  ['Symbol key', () => ({ [Symbol('private control')]: true })],
  ['BigInt', () => ({ safe: 1n })], ['NaN', () => ({ safe: NaN })],
  ['Infinity', () => ({ safe: Infinity })], ['negative zero', () => ({ safe: -0 })],
  ['sparse array', () => Array(1)], ['array extra key', () => Object.assign([1], { extra: true })],
  ['non-enumerable data', () => Object.defineProperty({}, 'safe', { value: true })],
  ['cycle', () => { const value = {}; value.self = value; return value; }]
];
for (const [name, make] of invalidData) test(`scripting boundary rejects raw ${name} before JSON hides it`, () => {
  assert.throws(() => requirePlainJsonData(make()), /scripting JSON boundary/);
  assert.throws(() => requirePlainJsonData([make()]), /scripting JSON boundary/, 'future args use the same data contract');
});

test('scripting boundary rejects an accessor without invoking its getter', () => {
  let reads = 0;
  const value = Object.defineProperty({}, 'visibilityState', { enumerable: true, get() { reads++; return 'visible'; } });
  assert.throws(() => requirePlainJsonData(value), /descriptor/);
  assert.equal(reads, 0);
});

test('visibility oracle rejects extra, missing and incorrectly typed data even when JSON-safe', () => {
  const valid = { visibilityState: 'visible', hidden: false, hasFocus: true };
  for (const value of [
    { ...valid, pageUrl: 'https://private-control.invalid/' }, { ...valid, hidden: null },
    { ...valid, hasFocus: 'true' }, { visibilityState: 'visible', hidden: false },
    { ...valid, visibilityState: 'private control' }, [valid], Object.assign(Object.create(null), valid)
  ]) assert.throws(() => inspectVisibilityData(value), /visibility schema/);
});

test('checking after bridge JSON would hide a raw class-instance regression', () => {
  class Visibility { constructor() { this.visibilityState = 'visible'; this.hidden = false; this.hasFocus = null; } }
  const raw = new Visibility();
  assert.throws(() => inspectVisibilityData(raw), /prototype/);
  assert.deepEqual(inspectVisibilityData(JSON.parse(JSON.stringify(raw))).value,
    { visibilityState: 'visible', hidden: false, hasFocus: null });
});

test('plain JSON argument data remains accepted without calling custom serialization', () => {
  const input = [{ enabled: true, count: 123417, nullable: null, text: 'a/b#c', values: [false, 0, 43991] }];
  assert.deepEqual(JSON.parse(requirePlainJsonData(input)), input);
});

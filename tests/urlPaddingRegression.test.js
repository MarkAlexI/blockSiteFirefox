import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePathRule } from '../rules/normalizePathRule.js';
import { createDnrUrlFilter, getBlacklistTargetKey, InvalidDnrUrlFilterError } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';
import { RulesManager } from '../rules/rulesManager.js';

const host = 'padding145.bd-e2e.test:43145';
const expected = host + '/left';
for (const prefix of ['http://', 'https://', '']) for (let code = 0; code <= 32; code++) {
  const padding = String.fromCharCode(code);
  const input = prefix + expected;
  for (const [position, target] of [['leading', padding + input], ['trailing', input + padding],
    ['both', padding + input + padding]]) {
    test(`${position} U+${code.toString(16).padStart(4, '0')} around ${prefix || 'bare'} target keeps canonical blocking and identity`, () => {
      assert.equal(new RulesManager().validateRule(target, '', null, 'social').isValid, true);
      assert.equal(normalizePathRule(target), expected);
      assert.equal(createDnrUrlFilter(target), '||' + expected);
      assert.equal(getBlacklistTargetKey(target), getBlacklistTargetKey(input));
      assert.equal(doesUrlMatchBlockRule('http://' + expected, target), true);
    });
  }
}

for (let code = 0; code <= 32; code++) {
  const hex = code.toString(16).toUpperCase().padStart(2, '0');
  test(`internal U+${hex.padStart(4, '0')} retains URL path encoding instead of being stripped as padding`, () => {
    const target = 'http://' + host + '/le' + String.fromCharCode(code) + 'ft';
    const leaf = [9, 10, 13].includes(code) ? 'left' : 'le%' + hex + 'ft';
    assert.equal(createDnrUrlFilter(target), '||' + host + '/' + leaf);
    assert.equal(doesUrlMatchBlockRule('http://' + host + '/' + leaf, target), true);
    assert.equal(doesUrlMatchBlockRule('http://' + expected, target), [9, 10, 13].includes(code));
  });
  test(`encoded %${hex} inside a path keeps its literal URL scope and differs from double encoding`, () => {
    const target = host + '/le%' + hex + 'ft';
    assert.equal(createDnrUrlFilter(target), '||' + target);
    assert.equal(doesUrlMatchBlockRule('https://' + target, target), true);
    assert.equal(doesUrlMatchBlockRule('https://' + expected, target), false);
    assert.equal(doesUrlMatchBlockRule('https://' + host + '/le%25' + hex + 'ft', target), false);
  });
}

test('padding-only targets are rejected before a broad or ineffective native filter can be installed', () => {
  for (let code = 0; code <= 32; code++) {
    const target = String.fromCharCode(code).repeat(5);
    assert.throws(() => createDnrUrlFilter(target), InvalidDnrUrlFilterError);
    assert.equal(new RulesManager().validateRule(target, '', null, 'social').isValid, false);
    assert.equal(getBlacklistTargetKey(target), null);
  }
});

test('DEL is outside URL padding and remains an encoded final path character', () => {
  const target = 'http://' + expected + String.fromCharCode(127);
  assert.equal(createDnrUrlFilter(target), '||' + expected + '%7F');
  assert.equal(doesUrlMatchBlockRule('http://' + expected, target), false);
  assert.equal(doesUrlMatchBlockRule('http://' + expected + '%7F', target), true);
});

test('long internal control runs remain complete URL path data', () => {
  const target = 'http://' + host + '/x' + String.fromCharCode(1).repeat(8192) + 'y';
  assert.equal(normalizePathRule(target), host + '/x' + '%01'.repeat(8192) + 'y');
});

test('long mixed edge padding still resolves the same exact target', () => {
  const padding = String.fromCharCode(0, 31, 1, 32).repeat(8192);
  assert.equal(normalizePathRule(padding + 'https://' + expected + padding), expected);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { hasUnsupportedExplicitScheme, isBlockedURL } from '../scripts/isBlockedURL.js';
import { createDnrSynchronizer } from '../scripts/dnrSynchronizer.js';
import { createDnrRuleFactory } from '../rules/dnrRuleFactory.js';
import { isRuleActiveNow } from '../rules/ruleActivation.js';

for (const target of [
  'serial.bd-e2e.test.:43121/a', 'child.serial.bd-e2e.test.:43121/a',
  'serial.bd-e2e.test.:43121', 'serial.bd-e2e.test.:43121?x=1',
  'serial.bd-e2e.test.:43121#x', 'http://serial.bd-e2e.test.:43121/a',
  'https://serial.bd-e2e.test.:43121/a', 'serial.bd-e2e.test:43121/a'
]) test('valid FQDN host/port remains a supported web target: ' + target, () => {
  assert.equal(hasUnsupportedExplicitScheme(target), false);
  assert.equal(isBlockedURL([{ url: target }]), false);
});

for (const target of ['chrome:43121/a', 'edge:43121/a', 'about:43121',
  'moz-extension:43121/a', 'view-source:http://serial.bd-e2e.test/',
  'custom:payload', 'custom.:payload', 'serial.bd-e2e.test..:43121/a']) {
  test('FQDN port support retains unsupported-scheme rejection: ' + target, () => {
    assert.equal(hasUnsupportedExplicitScheme(target), true);
    assert.equal(isBlockedURL([{ url: target }]), true);
  });
}

for (const target of ['accounts.google.com.:43121/a', 'blockdistraction.com.:43121/a']) {
  test('FQDN port support retains protected host rejection: ' + target, () => {
    assert.equal(hasUnsupportedExplicitScheme(target), false);
    assert.equal(isBlockedURL([{ url: target }]), true);
  });
}

test('real DNR synchronizer compiles bare and explicit FQDN port rules while excluding custom schemes', async () => {
  let native = [];
  const stored = ['serial.bd-e2e.test.:43121/a', 'http://serial.bd-e2e.test.:43121/a', 'custom:payload']
    .map((blockURL, index) => ({ id: index + 1, blockURL, redirectURL: '', category: 'social', isWhitelist: false,
      assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] }));
  const sync = createDnrSynchronizer({ getRules: async () => structuredClone(stored),
    getRuleListState: async () => ({ activeRuleListId: 'general', lists: [{ id: 'general', disabledCategories: [] }] }),
    getDailyUsage: async () => ({}), getFocusSessionState: async () => ({ focusActive: false }),
    getAccess: async () => ({ isPro: true, isLegacyUser: false }), isRuleActiveNow,
    createDnrRule: createDnrRuleFactory(file => 'https://extension.invalid/' + file),
    closeTabsMatchingRules: async () => {},
    declarativeNetRequest: { getDynamicRules: async () => structuredClone(native),
      updateDynamicRules: async update => { native = [...native.filter(rule => !update.removeRuleIds.includes(rule.id)), ...update.addRules]; } },
    logger: { log() {}, warn() {}, error() {}, info() {} } });
  await sync.requestSync();
  assert.deepEqual(native.map(rule => rule.id).sort(), [1, 2]);
  assert.deepEqual(native.map(rule => rule.condition.urlFilter),
    ['||serial.bd-e2e.test.:43121/a', '||serial.bd-e2e.test.:43121/a']);
  assert.equal(stored[0].blockURL, 'serial.bd-e2e.test.:43121/a', 'the saved target is not rewritten');
});

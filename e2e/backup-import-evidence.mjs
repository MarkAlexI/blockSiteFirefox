import assert from 'node:assert/strict';

export function requireBackupImportEvidence(e) {
  assert.equal(e.scenario, '150'); assert.equal(e.schemaVersion, 1);
  assert.equal(e.limit, 5 * 1024 * 1024);
  assert.equal(e.before.rules.length, 1); assert.equal(e.before.rules[0].id, 150);
  assert.equal(e.before.usage.usageSeconds['150:general'], 123);
  assert.equal(e.before.usage.usageRemaindersMs['150:general'], 417);
  assert.deepEqual(e.selections.map(file => file.name), Array(3).fill('backup150.json'));
  assert.ok(e.selections.every(file => file.nativeFile === true));
  assert.ok(e.selections[0].size > e.limit); assert.ok(e.selections[1].size < e.limit);
  for (const [phase, reads] of [[e.oversized, 0], [e.malformed, 1]]) {
    assert.deepEqual(phase.state, e.before, 'invalid imports preserve rules, profiles, settings and exact usage');
    assert.equal(phase.reads, reads); assert.equal(phase.mutations, 0); assert.equal(phase.confirms, 0);
    assert.equal(phase.ui.fileCleared, true); assert.equal(phase.ui.expectedText, true); assert.equal(phase.ui.error, true);
    assert.deepEqual(phase.ui.announcement, { role: 'status', live: 'polite', atomic: 'true' });
    assert.ok(phase.ui.buttons.every(button => button.disabled === 'false' && button.busy === 'false'));
  }
  for (const ui of [e.oversized.ui, e.pending.ui, e.malformed.ui, e.finalUi]) {
    assert.deepEqual(ui.buttons.map(button => button.id), ['importRules', 'clearAllRules', 'resetSettings']);
  }
  assert.deepEqual(e.pending.state, e.before); assert.equal(e.pending.mutations, 0); assert.equal(e.pending.confirms, 0);
  assert.equal(e.pending.ui.expectedText, true); assert.equal(e.pending.ui.error, false);
  assert.equal(e.pending.ui.fileCleared, true);
  assert.ok(e.pending.ui.buttons.every(button => button.disabled === 'true'));
  assert.equal(e.pending.ui.buttons.find(button => button.id === 'importRules').busy, 'true');
  assert.deepEqual(e.pending.keys, [{ key: 'Enter', target: 'clearAllRules', trusted: true }]);
  assert.equal(e.nativeText, true); assert.equal(e.reads.length, 2);
  assert.ok(e.reads.every(read => read.name === 'backup150.json' && read.nativeFile === true && read.characters > 0));
  assert.equal(e.confirmations.length, 1); assert.equal(e.confirmations[0].expectedMessage, true);
  assert.ok(['Playwright-native', 'Firefox-native', 'WebDriver-native'].includes(e.confirmations[0].handling));
  assert.deepEqual(e.mutations, [{ rules: 1, active: 'list-150' }]);
  assert.equal(e.after.rules.length, 1); assert.equal(e.after.rules[0].blockURL, 'imported150.bd-e2e.test');
  assert.equal(e.after.rules[0].assignments[0].listId, 'list-150'); assert.equal(e.after.active, 'list-150');
  assert.equal(e.after.lists.find(list => list.id === 'list-150').name, 'Навчання 📚');
  assert.equal(e.after.settings.showNotifications, false);
  assert.deepEqual(e.after.usage.usageSeconds, {}); assert.deepEqual(e.after.usage.usageRemaindersMs || {}, {});
  assert.equal(e.after.usage.lastSample, null);
  assert.equal(e.finalUi.expectedText, true); assert.equal(e.finalUi.error, false); assert.equal(e.finalUi.fileCleared, true);
  assert.ok(e.finalUi.buttons.every(button => button.disabled === 'false' && button.busy === 'false'));
  assert.deepEqual(e.readers, { first: true, second: true }); assert.equal(e.nativeBlocked, true);
  return { oversizedBeforeRead: 'passed', malformedPreservesState: 'passed', conflictingAction: 'passed',
    sameFilenameRetry: 'passed', unicodeProfile: 'passed', realConfirmationAndCommit: 'passed', android: 'not-run' };
}

import assert from 'node:assert/strict';

export function requirePasswordRecoveryEvidence(e) {
  assert.equal(e.schemaVersion, 1); assert.equal(e.scenario, '148'); assert.equal(e.surface, 'two-options');
  assert.equal(e.rulesBefore.length, 1); assert.equal(e.rulesBefore[0].id, 148);
  for (const rules of [e.rulesBeforeWrite, e.rulesAfterWrite, e.rulesAfterReset, e.rulesAfterOldPassword])
    assert.deepEqual(rules, e.rulesBefore, 'recovery and rejected/cancelled prompts cannot delete rules');
  assert.deepEqual(e.initialProtection, { enabled: true, hasHash: true, sameOriginalHash: true });
  assert.equal(e.initialOldPasswordValid, true);
  for (const [value, stage, fulfilled] of [[e.beforeWrite, 'before-native', false], [e.afterWrite, 'after-native', true]]) {
    assert.equal(value.open, true); assert.equal(value.busy, 'true'); assert.equal(value.cancelDisabled, true);
    assert.equal(value.confirmDisabled, true); assert.equal(value.readOnly, true); assert.equal(value.calls, 1);
    assert.equal(value.stage, stage); assert.equal(value.nativeFulfilled, fulfilled); assert.equal(value.writeReleased, fulfilled);
    assert.equal(value.ackReleased, false); assert.equal(value.closes, 0);
    assert.ok(value.keys.some(key => key.key === 'Enter' && key.stage === stage && key.trusted));
    assert.ok(value.keys.some(key => key.key === 'Escape' && key.stage === stage && key.trusted));
    assert.ok(value.keys.every(key => key.trusted === true), 'native keyboard events only');
  }
  assert.deepEqual(e.protectionBeforeWrite, e.initialProtection);
  assert.deepEqual(e.protectionAfterWrite, { enabled: false, hasHash: false, sameOriginalHash: false });
  assert.deepEqual(e.otherPrompt, { open: true, inputType: 'password', busy: 'false' });
  assert.deepEqual(e.otherCancelled, { open: false, focusReturned: true, deletes: 0 });
  const { promptHandling, ...reload } = e.reload;
  assert.ok(['WebDriver-native', 'Firefox-native', 'Playwright-native'].includes(promptHandling));
  assert.deepEqual(reload, { replaced: true, ready: true, modalOpen: false, observerPreserved: true,
    alerts: [{ type: 'alert', expectedMessage: true }] });
  assert.deepEqual(e.newProtection, { enabled: true, hasHash: true, sameOriginalHash: false });
  assert.deepEqual(e.oldRejected, { open: true, invalid: 'true', expectedError: true });
  assert.deepEqual(e.deletes, [{ method: 'RulesClient.removeAssignment', ruleId: 148, listId: 'general' }]); assert.deepEqual(e.rulesAfter, []);
  return { durableReset: 'passed', closeDuringWrite: 'passed', otherOptionsProtection: 'passed',
    realReload: 'passed', newPasswordReplacesOld: 'passed', authorizedDelete: 'passed', androidBack: 'not-run' };
}

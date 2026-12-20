import assert from 'node:assert/strict';

export function requirePasswordRecoveryFailureEvidence(e) {
  assert.equal(e.schemaVersion, 1); assert.equal(e.scenario, '149');
  assert.equal(e.fault, 'injected rejection before native reset write');
  const protectedState = { enabled: true, hasHash: true, sameOriginalHash: true };
  assert.deepEqual(e.initialProtection, protectedState);
  assert.equal(e.rulesBefore.length, 1); assert.equal(e.rulesBefore[0].id, 149);
  for (const rules of [e.rulesPending, e.rulesRejected, e.rulesCancelled]) assert.deepEqual(rules, e.rulesBefore);
  for (const state of [e.protectionPending, e.protectionRejected, e.protectionCancelled]) assert.deepEqual(state, protectedState);
  for (const snapshot of [e.pending, e.rejected, e.cancelled]) {
    assert.equal(snapshot.attempts, 1);
    assert.equal(snapshot.pagehides, 0); assert.equal(snapshot.documentPreserved, true);
    assert.ok(snapshot.keys.length > 0 && snapshot.keys.every(key => key.trusted === true &&
      key.target === 'passwordInput1' && key.inputType === 'text'));
  }
  assert.deepEqual(e.pending.ui, { open: true, busy: 'true', confirmDisabled: true, cancelDisabled: true, readOnly: true });
  assert.equal(e.pending.rejections, 0); assert.equal(e.pending.closes, 0);
  for (const key of ['Enter', 'Escape']) assert.ok(e.pending.keys.some(event => event.key === key), key);
  assert.ok(e.pending.keys.filter(event => event.key === 'Enter').length >= 2, 'duplicate trusted Enter was exercised');
  assert.deepEqual(e.rejected.ui, { open: true, busy: 'false', confirmDisabled: false, cancelDisabled: false, readOnly: false });
  assert.equal(e.rejected.rejections, 1); assert.equal(e.rejected.closes, 0);
  assert.deepEqual(e.error, { expectedText: true, role: 'alert', atomic: 'true', visible: true });
  assert.deepEqual(e.otherPrompt, { open: true, inputType: 'password', busy: 'false' });
  assert.deepEqual(e.otherCancelled, { open: false, focusReturned: true, deletes: 0 });
  assert.deepEqual(e.cancelled.ui, { open: false, busy: 'false', confirmDisabled: false, cancelDisabled: false, readOnly: false });
  assert.equal(e.cancelled.rejections, 1); assert.equal(e.cancelled.closes, 1);
  const { openerConnected, sameOpenerFocused, fallbackFocused, ...cleared } = e.cancelledFocus;
  assert.equal(typeof openerConnected, 'boolean');
  assert.equal(sameOpenerFocused, openerConnected);
  assert.equal(fallbackFocused, !openerConnected, 'only Add rule may replace a removed opener');
  assert.deepEqual(cleared, { input1: '', input2: '', error: '' });
  assert.deepEqual(e.finalVerification, { open: true, inputType: 'password', empty: true });
  assert.deepEqual(e.deletes, [{ method: 'RulesClient.removeAssignment', ruleId: 149, listId: 'general' }]);
  assert.deepEqual(e.rulesAfter, []); assert.equal(e.finalModalOpen, false);
  return { injectedStorageFailure: 'passed', protectionRetained: 'passed', errorAndCancel: 'passed',
    otherOptionsProtection: 'passed', originalPasswordStillWorks: 'passed', nativeQuotaFailure: 'not-run', androidBack: 'not-run' };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { requirePasswordRecoveryEvidence } from '../e2e/password-recovery-evidence.mjs';

// Models test the acceptance gate. Only real browser reports establish native
// storage ordering, password verification, trusted input and reload behavior.
function evidence() {
  const rules = [{ id: 148 }], locked = (stage, nativeFulfilled) => ({ open: true, busy: 'true', cancelDisabled: true,
    confirmDisabled: true, readOnly: true, calls: 1, stage, nativeFulfilled, writeReleased: nativeFulfilled, ackReleased: false, closes: 0,
    keys: ['Enter', 'Escape'].map(key => ({ key, stage, trusted: true })) });
  return { schemaVersion: 1, scenario: '148', surface: 'two-options', rulesBefore: rules, rulesBeforeWrite: rules,
    rulesAfterWrite: rules, rulesAfterReset: rules, rulesAfterOldPassword: rules, rulesAfter: [],
    initialProtection: { enabled: true, hasHash: true, sameOriginalHash: true }, initialOldPasswordValid: true,
    beforeWrite: locked('before-native', false), afterWrite: locked('after-native', true),
    protectionBeforeWrite: { enabled: true, hasHash: true, sameOriginalHash: true },
    protectionAfterWrite: { enabled: false, hasHash: false, sameOriginalHash: false },
    otherPrompt: { open: true, inputType: 'password', busy: 'false' }, otherCancelled: { open: false, focusReturned: true, deletes: 0 },
    reload: { replaced: true, ready: true, modalOpen: false, observerPreserved: true, promptHandling: 'Firefox-native', alerts: [{ type: 'alert', expectedMessage: true }] },
    newProtection: { enabled: true, hasHash: true, sameOriginalHash: false },
    oldRejected: { open: true, invalid: 'true', expectedError: true }, deletes: [{ method: 'RulesClient.removeAssignment', ruleId: 148, listId: 'general' }] };
}

for (const promptHandling of ['Firefox-native', 'WebDriver-native', 'Playwright-native']) test(`recovery acceptance with ${promptHandling} requires both native write boundaries and explicit authorization`, () => {
  const input = evidence(); input.reload.promptHandling = promptHandling;
  const summary = requirePasswordRecoveryEvidence(input);
  assert.equal(summary.durableReset, 'passed'); assert.equal(summary.androidBack, 'not-run');
});

for (const [name, change] of [
  ['no initial valid password', e => { e.initialOldPasswordValid = false; }],
  ['premature protection removal', e => { e.protectionBeforeWrite.enabled = false; }],
  ['cancel closes before native write', e => { e.beforeWrite.open = false; }],
  ['cancel enabled before native write', e => { e.beforeWrite.cancelDisabled = false; }],
  ['duplicate write', e => { e.afterWrite.calls = 2; }],
  ['invented completion before call', e => { e.beforeWrite.nativeFulfilled = true; }],
  ['no actual native completion', e => { e.afterWrite.nativeFulfilled = false; }],
  ['acknowledgement was not held', e => { e.afterWrite.ackReleased = true; }],
  ['cancel closes after native commit', e => { e.afterWrite.closes = 1; }],
  ['editable committing form', e => { e.afterWrite.readOnly = false; }],
  ['synthetic Escape', e => { e.beforeWrite.keys[1].trusted = false; }],
  ['missing duplicate Enter control', e => { e.afterWrite.keys.shift(); }],
  ['other Options skips protection', e => { e.otherPrompt.open = false; }],
  ['other cancellation loses focus', e => { e.otherCancelled.focusReturned = false; }],
  ['other cancellation sends delete', e => { e.otherCancelled.deletes = 1; }],
  ['native reset leaves old hash', e => { e.protectionAfterWrite.hasHash = true; }],
  ['no real reload', e => { e.reload.replaced = false; }],
  ['observer also reloaded', e => { e.reload.observerPreserved = false; }],
  ['no native success alert', e => { e.reload.alerts = []; }],
  ['a dialog shim', e => { e.reload.promptHandling = 'window.alert stub'; }],
  ['password was not replaced', e => { e.newProtection.sameOriginalHash = true; }],
  ['old password authorizes', e => { e.oldRejected.open = false; }],
  ['wrong rule deleted', e => { e.deletes[0].ruleId = 149; }],
  ['wrong list removed', e => { e.deletes[0].listId = 'list-1'; }],
  ['duplicate delete call', e => { e.deletes.push({ method: 'RulesClient.removeAssignment', ruleId: 148, listId: 'general' }); }],
  ['authorized delete did not commit', e => { e.rulesAfter = [{ id: 148 }]; }],
  ['rule changed during reset', e => { e.rulesAfterReset = []; }]
]) test(`recovery gate rejects ${name}`, () => {
  const input = structuredClone(evidence()); change(input); assert.throws(() => requirePasswordRecoveryEvidence(input));
});

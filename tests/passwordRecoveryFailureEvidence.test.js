import test from 'node:test';
import assert from 'node:assert/strict';
import { requirePasswordRecoveryFailureEvidence } from '../e2e/password-recovery-failure-evidence.mjs';

function fixture(connected = false) {
  const ui = { open: true, busy: 'true', confirmDisabled: true, cancelDisabled: true, readOnly: true };
  const snapshot = { ui, attempts: 1, rejections: 0, closes: 0, pagehides: 0, documentPreserved: true,
    keys: ['Enter', 'Enter', 'Escape'].map(key => ({ key, trusted: true, target: 'passwordInput1', inputType: 'text' })) };
  const protection = { enabled: true, hasHash: true, sameOriginalHash: true }, rules = [{ id: 149 }];
  return JSON.parse(JSON.stringify({ schemaVersion: 1, scenario: '149', fault: 'injected rejection before native reset write',
    initialProtection: protection, protectionPending: protection, protectionRejected: protection, protectionCancelled: protection,
    rulesBefore: rules, rulesPending: rules, rulesRejected: rules, rulesCancelled: rules,
    pending: snapshot,
    rejected: { ...snapshot, ui: { open: true, busy: 'false', confirmDisabled: false, cancelDisabled: false, readOnly: false }, rejections: 1 },
    cancelled: { ...snapshot, ui: { open: false, busy: 'false', confirmDisabled: false, cancelDisabled: false, readOnly: false }, rejections: 1, closes: 1 },
    error: { expectedText: true, role: 'alert', atomic: 'true', visible: true },
    otherPrompt: { open: true, inputType: 'password', busy: 'false' },
    otherCancelled: { open: false, focusReturned: true, deletes: 0 },
    cancelledFocus: { openerConnected: connected, sameOpenerFocused: connected, fallbackFocused: !connected, input1: '', input2: '', error: '' },
    finalVerification: { open: true, inputType: 'password', empty: true },
    deletes: [{ method: 'RulesClient.removeAssignment', ruleId: 149, listId: 'general' }], rulesAfter: [], finalModalOpen: false }));
}

for (const connected of [true, false]) test(`evidence accepts ${connected ? 'retained opener' : 'removed opener with exact Add rule fallback'}`, () => {
  assert.equal(requirePasswordRecoveryFailureEvidence(fixture(connected)).protectionRetained, 'passed');
});

for (const [label, mutate] of [
  ['wrong scenario', e => { e.scenario = '148'; }],
  ['native quota claim', e => { e.fault = 'native quota'; }],
  ['unprotected before failure', e => { e.protectionPending.enabled = false; }],
  ['replaced hash after rejection', e => { e.protectionRejected.sameOriginalHash = false; }],
  ['cleared protection after cancellation', e => { e.protectionCancelled.hasHash = false; }],
  ['lost rule before settlement', e => { e.rulesPending = []; }],
  ['lost rule after error', e => { e.rulesRejected = []; }],
  ['lost rule on cancel', e => { e.rulesCancelled = []; }],
  ['duplicate reset', e => { e.rejected.attempts = 2; }],
  ['invented early failure', e => { e.pending.rejections = 1; }],
  ['failure never delivered', e => { e.rejected.rejections = 0; }],
  ['synthetic keyboard event', e => { e.pending.keys[0].trusted = false; }],
  ['Enter on another control', e => { e.pending.keys[1].target = 'forgotPassword'; }],
  ['Enter before recovery mode', e => { e.pending.keys[1].inputType = 'password'; }],
  ['no repeated Enter', e => { e.pending.keys = [e.pending.keys[0], e.pending.keys[2]]; }],
  ['missing Escape', e => { e.pending.keys = e.pending.keys.filter(event => event.key !== 'Escape'); }],
  ['premature close', e => { e.pending.ui.open = false; }],
  ['busy latch after failure', e => { e.rejected.ui.busy = 'true'; }],
  ['cancel remains locked', e => { e.rejected.ui.cancelDisabled = true; }],
  ['confirm remains locked', e => { e.rejected.ui.confirmDisabled = true; }],
  ['input remains read-only', e => { e.rejected.ui.readOnly = true; }],
  ['unannounced error', e => { e.error.role = null; }],
  ['wrong error', e => { e.error.expectedText = false; }],
  ['invisible error', e => { e.error.visible = false; }],
  ['other document bypasses prompt', e => { e.otherPrompt.open = false; }],
  ['other cancellation deletes', e => { e.otherCancelled.deletes = 1; }],
  ['unrelated fallback', e => { e.cancelledFocus.fallbackFocused = false; }],
  ['lost valid opener', e => { e.cancelledFocus.openerConnected = true; }],
  ['stale key draft', e => { e.cancelledFocus.input1 = 'old-draft'; }],
  ['unexpected reload', e => { e.cancelled.pagehides = 1; }],
  ['replaced document', e => { e.cancelled.documentPreserved = false; }],
  ['stale verification draft', e => { e.finalVerification.empty = false; }],
  ['wrong rule', e => { e.deletes[0].ruleId = 148; }],
  ['wrong list', e => { e.deletes[0].listId = 'list-1'; }],
  ['replayed deletion', e => { e.deletes.push(e.deletes[0]); }],
  ['missing final commit', e => { e.rulesAfter = e.rulesBefore; }]
]) test(`rejects ${label}`, () => {
  const e = fixture(); mutate(e); assert.throws(() => requirePasswordRecoveryFailureEvidence(e));
});

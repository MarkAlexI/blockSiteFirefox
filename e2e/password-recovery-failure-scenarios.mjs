import assert from 'node:assert/strict';
import { until } from './popup-probes.mjs';
import { requirePasswordRecoveryFailureEvidence } from './password-recovery-failure-evidence.mjs';

const press = (page, key) => page.keyboard ? page.keyboard.press(key) : page.press(key);
const front = page => page.front ? page.front() : page.bringToFront();
const fill = (page, selector, value) => page.locator ? page.locator(selector).fill(value) : page.fill(selector, value);
const activate = async (page, selector, key = 'Enter') => {
  await front(page); await page.evaluate(selector => document.querySelector(selector).focus(), selector); await press(page, key);
};
const modalOpen = page => page.evaluate(() => document.getElementById('passwordModal').open);
const protection = (state, original) => ({ enabled: state.settings.enablePassword,
  hasHash: typeof state.settings.passwordHash === 'string' && state.settings.passwordHash.length > 0,
  sameOriginalHash: state.settings.passwordHash === original });
const snapshot = (page, token) => page.evaluate(token => {
  const p = window.__bdRecoveryFailure, d = document.getElementById('passwordModal');
  return { ui: { open: d.open, busy: d.getAttribute('aria-busy'),
    confirmDisabled: document.getElementById('confirmPassword').disabled,
    cancelDisabled: document.getElementById('cancelPassword').disabled,
    readOnly: document.getElementById('passwordInput1').readOnly },
    attempts: p.attempts, rejections: p.rejections,
    closes: p.closes, pagehides: p.pagehides, documentPreserved: p.token === token, keys: structuredClone(p.keys) };
}, token);

export const passwordRecoveryFailureScenarios = [{
  id: '149', nativeDesktop: true, tags: ['@native-i18n'],
  title: 'Password recovery failure retains protection across Options, announces the rejected write and restores Escape cancellation',
  async run(e) {
    const evidence = { schemaVersion: 1, scenario: '149', fault: 'injected rejection before native reset write' };
    let a, b;
    try {
      await e.seed({ pro: true, rules: [{ id: 149, blockURL: 'password-recovery-failure.bd-e2e.test', redirectURL: '', category: 'social',
        isWhitelist: false, assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] }] });
      a = await e.openOptions();
      const password = 'BD-original-password-149';
      await activate(a, '[aria-controls="security-settings-panel"]'); await activate(a, '#enablePassword', 'Space');
      await until(() => modalOpen(a), Boolean, 'set-password dialog');
      await fill(a, '#passwordInput1', password); await fill(a, '#passwordInput2', password); await press(a, 'Enter');
      await until(async () => (await e.state()).settings.enablePassword, Boolean, 'password created by production UI');
      b = await e.openOptions();
      const initial = await e.state(), hash = initial.settings.passwordHash;
      evidence.initialProtection = protection(initial, hash); evidence.rulesBefore = initial.rules;
      assert.ok(initial.credentials.licenseKey, 'owned test profile has a recovery key');
      const token = await a.evaluate(() => {
        const original = chrome.storage.sync.set.bind(chrome.storage.sync), modal = document.getElementById('passwordModal');
        const p = window.__bdRecoveryFailure = { token: crypto.randomUUID(), original, attempts: 0,
          rejections: 0, closes: 0, pagehides: 0, keys: [] };
        const gate = new Promise(resolve => { p.release = resolve; });
        chrome.storage.sync.set = async value => {
          if (value?.settings?.enablePassword !== false || value.settings.passwordHash !== null) return original(value);
          p.attempts++;
          // Controlled failure only: no fabricated successful write, storage
          // mutation, native quota error or password-verification result.
          await gate; p.rejections++;
          throw new Error('BD_E2E_RECOVERY_STORAGE_REJECTED');
        };
        p.key = event => { if (modal.open && event.target.id === 'passwordInput1' && event.target.type === 'text' &&
          ['Enter', 'Escape'].includes(event.key)) p.keys.push({ key: event.key, trusted: event.isTrusted,
            target: event.target.id, inputType: event.target.type }); };
        p.close = () => { p.closes++; }; p.pagehide = () => { p.pagehides++; };
        document.addEventListener('keydown', p.key, true); modal.addEventListener('close', p.close);
        window.addEventListener('pagehide', p.pagehide);
        return p.token;
      });
      await b.evaluate(async () => {
        const { RulesClient } = await import((globalThis.browser || chrome).runtime.getURL('rules/rulesClient.js'));
        const prototype = RulesClient.prototype, original = prototype.removeAssignment;
        const p = window.__bdRecoveryFailureObserver = { prototype, original, deletes: [] };
        prototype.removeAssignment = function (ruleId, listId) {
          p.deletes.push({ method: 'RulesClient.removeAssignment', ruleId, listId });
          return original.apply(this, arguments);
        };
      });
      const target = '#rules-container tr[data-rule-id="149"] .delete-btn';
      await front(a); await a.evaluate(selector => {
        document.querySelector(selector).focus(); window.__bdRecoveryFailureOpener = document.activeElement;
      }, target); await press(a, 'Enter');
      await until(() => modalOpen(a), Boolean, 'protected action opens verification');
      await activate(a, '#forgotPassword'); await fill(a, '#passwordInput1', initial.credentials.licenseKey); await press(a, 'Enter');
      await until(() => a.evaluate(() => window.__bdRecoveryFailure.attempts), value => value === 1, 'reset reached controlled storage failure gate');
      await press(a, 'Enter'); await press(a, 'Escape');
      evidence.pending = await snapshot(a, token);
      let state = await e.state(); evidence.protectionPending = protection(state, hash); evidence.rulesPending = state.rules;
      await a.evaluate(() => window.__bdRecoveryFailure.release());
      await until(() => a.evaluate(() => document.getElementById('passwordError').textContent ===
        (globalThis.browser || chrome).i18n.getMessage('errorsavingsettings')), Boolean, 'production save error announced');
      evidence.rejected = await snapshot(a, token);
      evidence.error = await a.evaluate(() => {
        const error = document.getElementById('passwordError');
        return { expectedText: error.textContent === (globalThis.browser || chrome).i18n.getMessage('errorsavingsettings'),
          role: error.getAttribute('role'), atomic: error.getAttribute('aria-atomic'), visible: error.getClientRects().length > 0 };
      });
      state = await e.state(); evidence.protectionRejected = protection(state, hash); evidence.rulesRejected = state.rules;
      await activate(b, target);
      await until(() => modalOpen(b), Boolean, 'other Options still requires a password after failure');
      evidence.otherPrompt = await b.evaluate(() => ({ open: document.getElementById('passwordModal').open,
        inputType: document.getElementById('passwordInput1').type, busy: document.getElementById('passwordModal').getAttribute('aria-busy') }));
      await press(b, 'Escape');
      evidence.otherCancelled = await b.evaluate(selector => ({ open: document.getElementById('passwordModal').open,
        focusReturned: document.activeElement === document.querySelector(selector), deletes: window.__bdRecoveryFailureObserver.deletes.length }), target);
      await front(a); await press(a, 'Escape');
      await until(() => a.evaluate(() => window.__bdRecoveryFailure.closes), value => value === 1, 'failed reset can now be cancelled');
      evidence.cancelled = await snapshot(a, token);
      evidence.cancelledFocus = await a.evaluate(() => ({ openerConnected: window.__bdRecoveryFailureOpener.isConnected,
        sameOpenerFocused: document.activeElement === window.__bdRecoveryFailureOpener,
        fallbackFocused: document.activeElement === document.getElementById('add-rule'),
        input1: document.getElementById('passwordInput1').value, input2: document.getElementById('passwordInput2').value,
        error: document.getElementById('passwordError').textContent }));
      state = await e.state(); evidence.protectionCancelled = protection(state, hash); evidence.rulesCancelled = state.rules;
      await activate(b, target); await until(() => modalOpen(b), Boolean, 'fresh protected prompt');
      evidence.finalVerification = await b.evaluate(() => ({ open: document.getElementById('passwordModal').open,
        inputType: document.getElementById('passwordInput1').type, empty: document.getElementById('passwordInput1').value === '' }));
      await fill(b, '#passwordInput1', password); await press(b, 'Enter');
      await until(async () => (await e.state()).rules.length, count => count === 0, 'original password still authorizes one explicit deletion');
      evidence.deletes = await b.evaluate(() => structuredClone(window.__bdRecoveryFailureObserver.deletes));
      evidence.rulesAfter = (await e.state()).rules; evidence.finalModalOpen = await modalOpen(b);
      evidence.acceptance = requirePasswordRecoveryFailureEvidence(evidence);
    } finally {
      try {
        if (a) await a.evaluate(() => { const p = window.__bdRecoveryFailure; if (!p) return;
          chrome.storage.sync.set = p.original; p.release();
          document.removeEventListener('keydown', p.key, true);
          document.getElementById('passwordModal').removeEventListener('close', p.close);
          window.removeEventListener('pagehide', p.pagehide); });
        if (b) await b.evaluate(() => { const p = window.__bdRecoveryFailureObserver; if (p) p.prototype.removeAssignment = p.original; });
      } finally {
        if (e.result) e.result.passwordRecoveryFailure = evidence;
        if (e.testInfo) await e.testInfo.attach('native-password-recovery-failure', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
      }
    }
  }
}];

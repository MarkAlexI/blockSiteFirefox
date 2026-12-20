import assert from 'node:assert/strict';
import { until } from './popup-probes.mjs';
import { requirePasswordRecoveryEvidence } from './password-recovery-evidence.mjs';
import { passwordRecoveryFailureScenarios } from './password-recovery-failure-scenarios.mjs';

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
const locked = page => page.evaluate(() => {
  const p = window.__bdRecoveryWrite, d = document.getElementById('passwordModal');
  return { open: d.open, busy: d.getAttribute('aria-busy'), cancelDisabled: document.getElementById('cancelPassword').disabled,
    confirmDisabled: document.getElementById('confirmPassword').disabled, readOnly: document.getElementById('passwordInput1').readOnly,
    stage: p.stage, calls: p.calls, nativeFulfilled: p.nativeFulfilled, writeReleased: p.writeReleased,
    ackReleased: p.ackReleased, closes: p.closes, keys: structuredClone(p.keys) };
});

export const passwordRecoveryScenarios = [{
  id: '148', nativeDesktop: true, tags: ['@native-i18n'],
  title: 'Password recovery: durable reset resists Escape and duplicate Enter while another Options remains protected, then a new password replaces the old one',
  async run(e) {
    const evidence = { schemaVersion: 1, scenario: '148', surface: 'two-options' };
    let a, b, promptHandler, promptAcceptance, promptError, manuallyAccepted = false;
    try {
      await e.seed({ pro: true, rules: [{ id: 148, blockURL: 'password-recovery.bd-e2e.test', redirectURL: '', category: 'social',
        isWhitelist: false, assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] }] });
      a = await e.openOptions();
      const oldPassword = 'BD-old-password-148', newPassword = 'BD-new-password-148';
      await activate(a, '[aria-controls="security-settings-panel"]'); await activate(a, '#enablePassword', 'Space');
      await until(() => modalOpen(a), Boolean, 'set-password prompt');
      await fill(a, '#passwordInput1', oldPassword); await fill(a, '#passwordInput2', oldPassword); await press(a, 'Enter');
      await until(async () => (await e.state()).settings.enablePassword, Boolean, 'initial password saved by production UI');
      b = await e.openOptions();
      const before = await e.state(), oldHash = before.settings.passwordHash;
      evidence.rulesBefore = before.rules; evidence.initialProtection = protection(before, oldHash);
      evidence.initialOldPasswordValid = await b.evaluate(async password => {
        const { PasswordUtils } = await import((globalThis.browser || chrome).runtime.getURL('pro/password.js'));
        const { settings } = await chrome.storage.sync.get('settings'); return PasswordUtils.verifyPassword(password, settings.passwordHash);
      }, oldPassword);
      const observerToken = await b.evaluate(async () => {
        const token = window.__bdRecoveryObserverToken = crypto.randomUUID();
        const { RulesClient } = await import((globalThis.browser || chrome).runtime.getURL('rules/rulesClient.js'));
        // The normal profile-row Delete removes its assignment. The last
        // assignment removal also removes the rule; whitelist Delete differs.
        const prototype = RulesClient.prototype, original = prototype.removeAssignment;
        window.__bdRecoveryObserver = { prototype, original, deletes: [] };
        prototype.removeAssignment = function (ruleId, listId, ...args) {
          window.__bdRecoveryObserver.deletes.push({ method: 'RulesClient.removeAssignment', ruleId, listId });
          return original.call(this, ruleId, listId, ...args);
        };
        return token;
      });
      await a.evaluate(() => {
        window.__bdRecoverySourceToken = crypto.randomUUID();
        const p = window.__bdRecoveryWrite = { original: chrome.storage.sync.set, calls: 0, stage: 'idle',
          nativeFulfilled: false, writeReleased: false, ackReleased: false, closes: 0, keys: [] };
        document.getElementById('passwordModal').addEventListener('close', () => p.closes++);
        document.addEventListener('keydown', event => {
          if (['Enter', 'Escape'].includes(event.key)) p.keys.push({ key: event.key, trusted: event.isTrusted, stage: p.stage });
        }, true);
        chrome.storage.sync.set = async function (values, ...args) {
          if (values.settings?.enablePassword !== false || values.settings?.passwordHash !== null) return p.original.call(this, values, ...args);
          p.calls++; p.stage = 'before-native';
          if (p.calls !== 1) throw new Error('duplicate password reset write');
          // Delay the real call, then delay only its real successful result.
          // No storage value, cryptographic result or success is invented.
          await new Promise(resolve => { p.releaseWrite = () => { p.writeReleased = true; resolve(); }; });
          const result = await p.original.call(this, values, ...args);
          p.nativeFulfilled = true; p.stage = 'after-native';
          await new Promise(resolve => { p.releaseAck = () => { p.ackReleased = true; resolve(); }; });
          return result;
        };
      });
      const target = '#rules-container tr[data-rule-id="148"] .delete-btn';
      await activate(a, target); await until(() => modalOpen(a), Boolean, 'source protected delete');
      await activate(a, '#forgotPassword'); await fill(a, '#passwordInput1', before.credentials.licenseKey);
      const expectedAlert = await a.evaluate(() => (globalThis.browser || chrome).i18n.getMessage('passwordreset'));
      const alerts = [];
      if (a.on) a.on('dialog', dialog => alerts.push({ type: dialog.type(), message: dialog.message() }));
      if (e.bidi) {
        // Firefox 128 reports the real alert without a native automatic handler.
        // Accept that observed alert through classic WebDriver. Later Firefox
        // handles it natively; never race its advertised 'accept' handler.
        promptHandler = event => {
          if (event.context !== a.context || event.type !== 'alert' || event.message !== expectedAlert ||
              event.handler === 'accept' || promptAcceptance) return;
          promptAcceptance = (async () => {
            const alert = await e.driver.switchTo().alert(); await alert.accept(); manuallyAccepted = true;
          })().catch(error => { promptError = error; });
        };
        e.bidi.on('browsingContext.userPromptOpened', promptHandler);
      }
      await press(a, 'Enter'); await until(() => locked(a), value => value.stage === 'before-native', 'native reset write invoked but held');
      await press(a, 'Enter'); await press(a, 'Escape');
      evidence.beforeWrite = await locked(a); evidence.protectionBeforeWrite = protection(await e.state(), oldHash);
      // The first Options is committing. The other document must still require
      // the stored password and can cancel its own independent prompt.
      await activate(b, target); await until(() => modalOpen(b), Boolean, 'other Options still protected before native reset');
      evidence.otherPrompt = await b.evaluate(() => ({ open: document.getElementById('passwordModal').open,
        inputType: document.getElementById('passwordInput1').type, busy: document.getElementById('passwordModal').getAttribute('aria-busy') }));
      await press(b, 'Escape'); await until(() => modalOpen(b), open => !open, 'other Options cancels independently');
      evidence.otherCancelled = await b.evaluate(selector => ({ open: document.getElementById('passwordModal').open,
        focusReturned: document.activeElement.matches(selector), deletes: window.__bdRecoveryObserver.deletes.length }), target);
      evidence.rulesBeforeWrite = (await e.state()).rules;
      await front(a); await a.evaluate(() => window.__bdRecoveryWrite.releaseWrite());
      await until(() => locked(a), value => value.stage === 'after-native', 'real native storage write completed before held acknowledgement');
      const resetState = await e.state(); evidence.protectionAfterWrite = protection(resetState, oldHash); evidence.rulesAfterWrite = resetState.rules;
      await press(a, 'Enter'); await press(a, 'Escape'); evidence.afterWrite = await locked(a);
      await a.evaluate(() => window.__bdRecoveryWrite.releaseAck());
      await promptAcceptance;
      if (promptError) throw promptError;
      const reloaded = await until(async () => {
        try { return await a.evaluate(() => ({ replaced: window.__bdRecoverySourceToken == null,
          ready: document.readyState === 'complete' && Boolean(document.getElementById('add-rule')),
          modalOpen: document.getElementById('passwordModal')?.open ?? null })); }
        catch (error) {
          if (/execution context.*destroyed|document.*unloaded|browsing context.*discarded|cannot find context/i.test(error.message)) return null;
          throw error;
        }
      }, value => value?.replaced && value.ready && value.modalOpen === false, 'production recovery reload completed');
      const observedAlerts = e.result ? (e.result.userPrompts || []).filter(event => event.context === a.context) : alerts;
      evidence.reload = { ...reloaded, observerPreserved: await b.evaluate(token => window.__bdRecoveryObserverToken === token, observerToken),
        promptHandling: e.result ? (manuallyAccepted ? 'WebDriver-native' : 'Firefox-native') : 'Playwright-native',
        alerts: observedAlerts.map(event => ({ type: event.type, expectedMessage: event.message === expectedAlert })) };
      evidence.rulesAfterReset = (await e.state()).rules;
      await activate(a, '[aria-controls="security-settings-panel"]'); await activate(a, '#enablePassword', 'Space');
      await until(() => modalOpen(a), Boolean, 'new-password prompt after reset');
      await fill(a, '#passwordInput1', newPassword); await fill(a, '#passwordInput2', newPassword); await press(a, 'Enter');
      await until(async () => (await e.state()).settings.enablePassword, Boolean, 'new password saved by production UI');
      evidence.newProtection = protection(await e.state(), oldHash);
      await activate(b, target); await until(() => modalOpen(b), Boolean, 'other Options requires new password');
      await fill(b, '#passwordInput1', oldPassword); await press(b, 'Enter');
      await until(() => b.evaluate(() => document.getElementById('passwordError').textContent), Boolean, 'old password rejected after real reset and replacement');
      evidence.oldRejected = await b.evaluate(() => ({ open: document.getElementById('passwordModal').open,
        invalid: document.getElementById('passwordInput1').getAttribute('aria-invalid'),
        expectedError: document.getElementById('passwordError').textContent === (globalThis.browser || chrome).i18n.getMessage('invalidpassword') }));
      evidence.rulesAfterOldPassword = (await e.state()).rules;
      await fill(b, '#passwordInput1', newPassword); await press(b, 'Enter');
      await until(async () => (await e.state()).rules.length, count => count === 0, 'new password authorizes exactly the explicit deletion');
      evidence.rulesAfter = (await e.state()).rules;
      evidence.deletes = await b.evaluate(() => window.__bdRecoveryObserver.deletes);
      evidence.summary = requirePasswordRecoveryEvidence(evidence);
    } finally {
      try {
        if (promptHandler) e.bidi.off('browsingContext.userPromptOpened', promptHandler);
        if (a) await a.evaluate(() => { const p = window.__bdRecoveryWrite; if (p) {
          chrome.storage.sync.set = p.original; p.releaseWrite?.(); p.releaseAck?.(); } });
        if (b) await b.evaluate(() => { const p = window.__bdRecoveryObserver; if (p) p.prototype.removeAssignment = p.original; });
      } finally {
        if (e.result) e.result.passwordRecovery = evidence;
        if (e.testInfo) await e.testInfo.attach('native-password-recovery', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
      }
    }
  }
}, ...passwordRecoveryFailureScenarios];

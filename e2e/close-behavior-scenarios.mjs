import assert from 'node:assert/strict';
import { openToolbarPopup, toolbarCount, until } from './popup-probes.mjs';
import { nativeCloseInput } from './close-native-input.mjs';
import { requireCloseBehaviorEvidence } from './close-behavior-evidence.mjs';

const press = (page, key) => page.keyboard ? page.keyboard.press(key) : page.press(key);
const focus = (page, selector) => page.evaluate(selector => document.querySelector(selector).focus(), selector);
const fill = (page, selector, value) => page.locator ? page.locator(selector).fill(value) : page.fill(selector, value);
const activate = async (page, selector, key = 'Enter') => { await focus(page, selector); await press(page, key); };
const rule = id => ({ id, blockURL: 'close-request.bd-e2e.test', redirectURL: '', category: 'social', isWhitelist: false,
  assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] });
const capability = page => page.evaluate(() => ({ closeWatcher: typeof CloseWatcher === 'function',
  popover: typeof HTMLElement.prototype.showPopover === 'function' }));
const modalOpen = page => page.evaluate(() => document.getElementById('passwordModal').open);
const attach = async (e, evidence) => {
  if (e.result) e.result.closeBehavior = evidence;
  if (e.testInfo) await e.testInfo.attach('native-close-behavior', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
};

// Popover visibility changes immediately, but the browser queues toggle as a
// DOM-manipulation task. Observe both in the same snapshot before the next
// native key: a queued open/close pair may otherwise be coalesced.
export async function settlePopoverPhase(page, open, timeout) {
  const state = open ? 'open' : 'closed';
  const snapshot = await until(() => page.evaluate(() => ({
    step: 'popover', parentOpen: document.getElementById('rule-packs-dialog').open,
    childOpen: document.querySelector('.schedule-dialog').open,
    popoverOpen: document.getElementById('__bdClosePopover').matches(':popover-open'),
    focusReturned: document.activeElement.id === '__bdClosePopoverOpener',
    trace: structuredClone(window.__bdCloseTrace)
  })), value => value.popoverOpen === open && value.trace.popovers.some(event => event.state === state),
  'native popover ' + state + ' and toggle event settled', timeout);
  assert.deepEqual(snapshot.trace.popovers, [
    { state: 'open', trusted: true },
    ...(!open ? [{ state: 'closed', trusted: true }] : [])
  ], 'separate native toggle events in transition order');
  return snapshot;
}

export const closeBehaviorScenarios = [{
  id: '146', nativeDesktop: true, tags: ['@native-close-behavior', '@native-i18n'],
  title: 'Close requests: native nested dialogs and popover retain focus while cancelled crypto cannot authorize a reopened prompt',
  async run(e) {
    const evidence = { schemaVersion: 1, scenario: '146', surface: 'options', nested: [] };
    try {
      await e.seed({ pro: true, rules: [rule(146)] });
      const page = await e.openOptions(); evidence.capabilities = await capability(page);
      assert.equal(evidence.capabilities.popover, true, 'the supported native browser exposes popover');
      // Isolate this API diagnostic before any key/click in the new document.
      // A document used by earlier tests can retain extra activation allowance.
      evidence.watcherGrouping = { status: 'unsupported' };
      if (evidence.capabilities.closeWatcher) {
        const create = () => {
          const group = window.__bdCloseGroup = { closed: [0, 0], watchers: [], menus: [], inputs: [] };
          group.activation = navigator.userActivation ? { observable: true,
            active: navigator.userActivation.isActive, previouslyActive: navigator.userActivation.hasBeenActive } : { observable: false };
          document.addEventListener('keydown', event => group.inputs.push({ key: event.key, trusted: event.isTrusted }), true);
          for (let i = 0; i < 2; i++) {
            const menu = document.createElement('div'); menu.textContent = 'Diagnostic custom menu'; document.body.appendChild(menu); group.menus.push(menu);
            const watcher = new CloseWatcher(); group.watchers.push(watcher);
            watcher.addEventListener('close', () => { group.closed[i]++; menu.hidden = true; });
          }
          return { activation: group.activation, inputsBefore: group.inputs.length };
        };
        let created, diagnostic = page;
        if (page.keyboard) {
          // Harness reads may already have granted sticky activation to Options.
          // Navigate a separate owned document through CDP, using no gesture for
          // any read or constructor call before its first Escape.
          diagnostic = await e.context.newPage();
          const session = await e.context.newCDPSession(diagnostic);
          const url = new URL('manifest.json', page.url()).href;
          try {
            await session.send('Page.navigate', { url });
            await until(async () => {
              try {
                const reply = await session.send('Runtime.evaluate', { expression: 'location.href === ' + JSON.stringify(url) + " && document.readyState === 'complete'",
                  userGesture: false, returnByValue: true });
                return reply.result.value === true;
              } catch (error) {
                if (/execution context|Cannot find context/i.test(error.message)) return false;
                throw error;
              }
            }, Boolean, 'fresh diagnostic document without activation');
            const reply = await session.send('Runtime.evaluate', { expression: '(' + create.toString() + ')()',
              userGesture: false, returnByValue: true, awaitPromise: true });
            assert.ok(!reply.exceptionDetails, 'native watcher creation without user activation'); created = reply.result.value;
          } finally { await session.detach(); }
        } else created = await page.evaluate(create);
        try {
          await press(diagnostic, 'Escape');
          await until(() => diagnostic.evaluate(() => window.__bdCloseGroup.closed), values => values.every(n => n === 1), 'one request closes watchers created without activation');
          evidence.watcherGrouping = await diagnostic.evaluate(created => ({ status: 'passed', activation: created.activation,
            inputsBefore: created.inputsBefore, closed: [...window.__bdCloseGroup.closed],
            menusHidden: window.__bdCloseGroup.menus.every(menu => menu.hidden),
            escapeTrusted: window.__bdCloseGroup.inputs.some(event => event.key === 'Escape' && event.trusted) }), created);
        } finally {
          await diagnostic.evaluate(() => { window.__bdCloseGroup?.watchers.forEach(watcher => watcher.destroy()); window.__bdCloseGroup?.menus.forEach(menu => menu.remove()); });
          if (diagnostic !== page) { await diagnostic.close(); await page.bringToFront(); }
        }
      }

      await activate(page, '[aria-controls="rules-management-panel"]');
      await activate(page, '#open-rule-packs');
      await until(() => page.evaluate(() => document.getElementById('rule-packs-dialog').open), Boolean, 'Rule Packs open');
      await activate(page, '#rule-packs-schedule-container .enable-schedule-toggle', 'Space');
      await activate(page, '#rule-packs-schedule-container .schedule-edit-button');
      await page.evaluate(() => {
        const parent = document.getElementById('rule-packs-dialog'), child = document.querySelector('.schedule-dialog');
        const trace = window.__bdCloseTrace = { parentCancel: 0, parentClose: 0, childCancel: 0, childClose: 0, keys: [], popovers: [] };
        for (const [element, prefix] of [[parent, 'parent'], [child, 'child']]) for (const name of ['cancel', 'close'])
          element.addEventListener(name, event => { trace[prefix + (name === 'cancel' ? 'Cancel' : 'Close')]++; });
        document.addEventListener('keydown', event => { if (event.key === 'Escape') trace.keys.push({ key: event.key, trusted: event.isTrusted }); }, true);
        const button = document.createElement('button'); button.id = '__bdClosePopoverOpener'; button.type = 'button';
        button.textContent = 'Native close test'; button.setAttribute('popovertarget', '__bdClosePopover');
        const popover = document.createElement('div'); popover.id = '__bdClosePopover'; popover.setAttribute('popover', 'auto');
        const inside = document.createElement('button'); inside.type = 'button'; inside.textContent = 'Popover control'; inside.autofocus = true;
        popover.appendChild(inside); child.append(button, popover);
        popover.addEventListener('toggle', event => trace.popovers.push({ state: event.newState, trusted: event.isTrusted }));
      });
      await activate(page, '#__bdClosePopoverOpener');
      await settlePopoverPhase(page, true);
      await press(page, 'Escape');
      evidence.nested.push(await settlePopoverPhase(page, false));
      assert.equal(evidence.nested[0].parentOpen, true); assert.equal(evidence.nested[0].childOpen, true);
      await press(page, 'Escape');
      await until(() => page.evaluate(() => !document.querySelector('.schedule-dialog')), Boolean, 'only schedule dismissed');
      await until(() => page.evaluate(() => window.__bdCloseTrace.childClose), value => value === 1, 'child close event settled');
      evidence.nested.push(await page.evaluate(() => ({ step: 'child', parentOpen: document.getElementById('rule-packs-dialog').open,
        childOpen: Boolean(document.querySelector('.schedule-dialog[open]')), focusReturned: document.activeElement.matches('#rule-packs-schedule-container .schedule-edit-button'),
        trace: structuredClone(window.__bdCloseTrace) })));
      await press(page, 'Escape');
      await until(() => page.evaluate(() => window.__bdCloseTrace.parentClose), value => value === 1, 'parent close event settled');
      evidence.nested.push(await page.evaluate(() => ({ step: 'parent', parentOpen: document.getElementById('rule-packs-dialog').open,
        childOpen: Boolean(document.querySelector('.schedule-dialog[open]')), focusReturned: document.activeElement.id === 'open-rule-packs', trace: structuredClone(window.__bdCloseTrace) })));

      // Real UI password creation, followed by a real WebCrypto result whose
      // delivery alone is held. No successful hash or mutation is invented.
      await activate(page, '[aria-controls="security-settings-panel"]');
      await activate(page, '#enablePassword', 'Space');
      const password = 'BD-close-password-146';
      await fill(page, '#passwordInput1', password); await fill(page, '#passwordInput2', password); await press(page, 'Enter');
      await until(async () => (await e.state()).settings.enablePassword, Boolean, 'password configured');
      await until(() => modalOpen(page), open => open === false, 'set dialog closed');
      const before = await e.state(); evidence.rulesBefore = before.rules;
      await page.evaluate(() => {
        const subtle = crypto.subtle, original = subtle.deriveBits;
        const gate = window.__bdCloseCrypto = { calls: 0, ready: false, released: false, bytes: 0, original };
        subtle.deriveBits = async function (...args) {
          if (gate.calls++) return original.apply(this, args);
          const result = await original.apply(this, args); gate.bytes = result.byteLength; gate.ready = true;
          await new Promise(resolve => { gate.release = () => { gate.released = true; resolve(); }; });
          return result;
        };
      });
      const target = '#rules-container tr[data-rule-id="146"] .delete-btn';
      try {
        await activate(page, target); await until(() => modalOpen(page), Boolean, 'verification opened');
        await fill(page, '#passwordInput1', password); await press(page, 'Enter');
        await until(() => page.evaluate(() => window.__bdCloseCrypto.ready), Boolean, 'native crypto completed before held delivery');
        await press(page, 'Escape'); await until(() => modalOpen(page), open => open === false, 'pending verification cancelled');
        evidence.pendingDismiss = await page.evaluate(target => ({ open: document.getElementById('passwordModal').open,
          focusReturned: document.activeElement.matches(target), ready: window.__bdCloseCrypto.ready,
          released: window.__bdCloseCrypto.released, bytes: window.__bdCloseCrypto.bytes, calls: window.__bdCloseCrypto.calls }), target);
        await activate(page, target); await until(() => modalOpen(page), Boolean, 'new verification opened');
        await fill(page, '#passwordInput1', 'fresh-draft-146');
        await page.evaluate(() => window.__bdCloseCrypto.release());
        // Await the actual Promise chain and subsequent task, without another action.
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
        evidence.afterRelease = await page.evaluate(() => ({ open: document.getElementById('passwordModal').open,
          draft: document.getElementById('passwordInput1').value, busy: document.getElementById('passwordModal').getAttribute('aria-busy'),
          released: window.__bdCloseCrypto.released, calls: window.__bdCloseCrypto.calls }));
        await page.evaluate(selector => document.querySelector(selector).remove(), target);
        await press(page, 'Escape'); await until(() => modalOpen(page), open => open === false, 'fresh prompt cancelled');
        evidence.fallbackFocus = await page.evaluate(selector => ({ openerRemoved: !document.querySelector(selector),
          open: document.getElementById('passwordModal').open, active: document.activeElement.id }), target);
      } finally {
        await page.evaluate(() => { const gate = window.__bdCloseCrypto; gate.release?.(); crypto.subtle.deriveBits = gate.original; });
      }
      const after = await e.state(); evidence.rulesAfter = after.rules; evidence.passwordStillEnabled = after.settings.enablePassword;
      evidence.summary = requireCloseBehaviorEvidence(evidence);
    } finally { await attach(e, evidence); }
  }
}, {
  id: '147', nativeToolbar: true, nativeDesktop: true, nativeKeyboard: true,
  tags: ['@native-close-behavior', '@native-visibility'],
  title: 'Close requests: real toolbar Popup Escape cancels password UI without losing rules and reopens with an empty prompt',
  async run(e) {
    const evidence = { schemaVersion: 1, scenario: '147', surface: 'toolbar', rounds: [] };
    let input;
    try {
      await e.seed({ pro: true, rules: [rule(147)] });
      const host = await e.openOptions();
      await host.evaluate(async () => {
        const api = globalThis.browser || chrome;
        const { PasswordUtils } = await import(api.runtime.getURL('pro/password.js'));
        const { settings } = await api.storage.sync.get('settings');
        await api.storage.sync.set({ settings: { ...settings, enablePassword: true, passwordHash: await PasswordUtils.hashPassword('BD-close-password-147') } });
        window.__bdToolbarCloseJournal = [];
      });
      evidence.rulesBefore = (await e.state()).rules;
      input = await nativeCloseInput(e, host); evidence.inputBackend = input.evidence;
      let popup;
      for (let round = 0; round < 2; round++) {
        if (!popup || await toolbarCount(host) === 0) popup = await openToolbarPopup(host);
        await until(() => popup.evaluate(view => Boolean(view.document.querySelector('.rule[data-rule-id="147"] .delete-btn'))), Boolean, 'real toolbar rule ready');
        const entry = { round, token: popup.token, viewCount: await toolbarCount(host) }; evidence.rounds.push(entry);
        entry.before = await popup.evaluate((view, round) => {
          const modal = view.document.getElementById('passwordModal');
          view.document.addEventListener('click', event => { if (event.target.closest('.delete-btn')) window.__bdToolbarCloseJournal.push({ round, type: 'delete-click', trusted: event.isTrusted }); }, { once: true, capture: true });
          view.document.addEventListener('keydown', event => window.__bdToolbarCloseJournal.push({ round, type: 'keydown', key: event.key, trusted: event.isTrusted }), true);
          return { surface: view.document.body.dataset.popupSurface, modalOpen: modal.open, draftLength: view.document.getElementById('passwordInput1').value.length,
            closeWatcher: typeof view.CloseWatcher === 'function' };
        }, round);
        entry.pointer = await input.click(popup, '.rule[data-rule-id="147"] .delete-btn');
        await until(() => popup.evaluate(view => view.document.getElementById('passwordModal').open), Boolean, 'native toolbar password shown');
        await input.type('unsaved-toolbar-draft');
        await until(() => popup.evaluate(view => view.document.getElementById('passwordInput1').value.length), value => value === 21, 'native typing reached password');
        entry.escape = await input.key('Escape');
        await until(async () => await toolbarCount(host) === 0 || await popup.evaluate(view => !view.document.getElementById('passwordModal').open), Boolean, 'Escape dismisses native surface or its modal');
        entry.after = { viewCount: await toolbarCount(host) };
        if (entry.after.viewCount) entry.after.modal = await popup.evaluate(view => ({ open: view.document.getElementById('passwordModal').open,
          draftLength: view.document.getElementById('passwordInput1').value.length,
          focusReturned: view.document.activeElement.matches('.rule[data-rule-id="147"] .delete-btn') }));
        else entry.after.focus = 'document-destroyed';
      }
      if (await toolbarCount(host)) { await input.key('Escape'); await until(() => toolbarCount(host), count => count === 0, 'remaining native surface closed'); }
      const after = await e.state(); evidence.rulesAfter = after.rules; evidence.passwordStillEnabled = after.settings.enablePassword;
      evidence.journal = await host.evaluate(() => window.__bdToolbarCloseJournal);
      evidence.summary = requireCloseBehaviorEvidence(evidence);
    } finally { try { await attach(e, evidence); } finally { await input?.close(); } }
  }
}];

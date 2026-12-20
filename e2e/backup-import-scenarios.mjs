import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { until } from './popup-probes.mjs';
import { requireBackupImportEvidence } from './backup-import-evidence.mjs';

const front = page => page.front ? page.front() : page.bringToFront();
const press = (page, key) => page.keyboard ? page.keyboard.press(key) : page.press(key);
const activate = async (page, selector) => {
  await front(page); await page.evaluate(selector => document.querySelector(selector).focus(), selector); await press(page, 'Enter');
};
const state = async e => { const s = await e.state(); return {
  rules: s.rules, settings: s.settings, lists: s.ruleLists, active: s.activeRuleListId, usage: s.dailyRuleUsage }; };
const view = (page, key) => page.evaluate(key => {
  const s = document.getElementById('importStatus'), file = document.getElementById('importFileInput');
  return { expectedText: s.textContent === (globalThis.browser || chrome).i18n.getMessage(key, key === 'importedrules' ? '1' : undefined),
    error: s.classList.contains('error'), fileCleared: file.value === '' && file.files.length === 0,
    announcement: { role: s.getAttribute('role'), live: s.getAttribute('aria-live'), atomic: s.getAttribute('aria-atomic') },
    buttons: ['importRules', 'clearAllRules', 'resetSettings'].map(id => {
      const button = document.getElementById(id); return { id, disabled: button.getAttribute('aria-disabled'), busy: button.getAttribute('aria-busy') }; }) };
}, key);
const probe = page => page.evaluate(() => {
  const p = window.__bdImport150; return { selections: structuredClone(p.selections), reads: structuredClone(p.reads),
    mutations: structuredClone(p.mutations), keys: structuredClone(p.keys), stage: p.stage, nativeText: p.nativeText };
});

export const backupImportScenarios = [{
  id: '150', nativeDesktop: true, tags: ['@native-i18n'],
  title: 'Backup import rejects oversized and malformed files without state loss, then retries the same filename with a Unicode profile',
  async run(e) {
    const evidence = { schemaVersion: 1, scenario: '150', confirmations: [] };
    let a, b, promptHandler, promptTask, promptError, dialogObserver;
    try {
      await e.seed({ pro: true, rules: [{ id: 150, blockURL: 'kept150.bd-e2e.test', redirectURL: '', category: 'social', isWhitelist: false,
        assignments: [{ listId: 'general', disabledByUser: true, blockingMode: 'daily_limit', schedule: null, dailyLimit: { minutes: 10 } }] }],
        rawUsage: { version: 2, usageSeconds: { '150:general': 123 }, usageRemaindersMs: { '150:general': 417 }, lastSample: null } });
      a = await e.openOptions(); b = await e.openOptions();
      await activate(a, '[aria-controls="rules-management-panel"]');
      evidence.before = await state(e);
      evidence.limit = await a.evaluate(async () => (await import((globalThis.browser || chrome).runtime.getURL('backup/backupFormat.js'))).MAX_BACKUP_FILE_BYTES);
      assert.equal(evidence.limit, 5 * 1024 * 1024, 'bounded backup fixture follows the published 5 MiB limit');
      const expectedConfirm = await a.evaluate(() => (globalThis.browser || chrome).i18n.getMessage('willimportrules', '1') +
        (globalThis.browser || chrome).i18n.getMessage('ruleswillbereplaced'));
      if (a.on) {
        dialogObserver = dialog => evidence.confirmations.push({ expectedMessage: dialog.type() === 'confirm' && dialog.message() === expectedConfirm,
          handling: 'Playwright-native' });
        a.on('dialog', dialogObserver);
      }
      if (e.bidi) {
        promptHandler = event => {
          if (event.context !== a.context) return;
          const row = { expectedMessage: event.type === 'confirm' && event.message === expectedConfirm,
            handling: event.handler === 'accept' ? 'Firefox-native' : 'WebDriver-native' };
          evidence.confirmations.push(row);
          if (!row.expectedMessage || event.handler === 'accept' || promptTask) return;
          promptTask = (async () => {
            const alert = await e.driver.switchTo().alert(); assert.equal(await alert.getText(), expectedConfirm); await alert.accept();
          })().catch(error => { promptError = error; });
        };
        e.bidi.on('browsingContext.userPromptOpened', promptHandler);
      }
      await a.evaluate(async () => {
        const original = File.prototype.text, own = Object.hasOwn(File.prototype, 'text');
        const { RulesClient } = await import((globalThis.browser || chrome).runtime.getURL('rules/rulesClient.js'));
        const prototype = RulesClient.prototype, replace = prototype.replaceAll;
        const p = window.__bdImport150 = { original, own, prototype, replace, nativeText: original.toString().includes('[native code]'),
          selections: [], reads: [], mutations: [], keys: [], hold: true, stage: 'idle' };
        const gate = new Promise(resolve => { p.release = resolve; });
        File.prototype.text = async function () {
          const text = await original.call(this);
          if (this.name === 'backup150.json') {
            p.reads.push({ name: this.name, nativeFile: this instanceof File, characters: text.length });
            if (p.hold) { p.hold = false; p.stage = 'read-held'; await gate; p.stage = 'released'; }
          }
          return text;
        };
        prototype.replaceAll = function (backup) {
          p.mutations.push({ rules: backup.rules.length, active: backup.activeRuleListId });
          return replace.apply(this, arguments);
        };
        p.change = event => {
          if (event.target.id !== 'importFileInput') return;
          const f = event.target.files[0]; if (f) p.selections.push({ name: f.name, size: f.size, nativeFile: f instanceof File });
        };
        p.key = event => { if (p.stage === 'read-held' && event.key === 'Enter' && event.target.id === 'clearAllRules')
          p.keys.push({ key: event.key, target: event.target.id, trusted: event.isTrusted }); };
        document.addEventListener('change', p.change, true); document.addEventListener('keydown', p.key, true);
      });
      const filename = path.join(e.profile || e.root, 'backup150.json');
      const upload = async text => {
        await writeFile(filename, text); await front(a);
        await a.evaluate(() => document.getElementById('importRules').focus());
        if (a.locator) await a.locator('#importFileInput').setInputFiles(filename);
        else await (await a.element('#importFileInput')).sendKeys(filename);
      };
      const collect = async key => {
        const p = await probe(a); return { state: await state(e), ui: await view(a, key), reads: p.reads.length,
          mutations: p.mutations.length, confirms: evidence.confirmations.length };
      };
      await upload(' '.repeat(evidence.limit + 1));
      await until(() => view(a, 'importfiletoolarge'), value => value.expectedText && value.buttons.every(button => button.busy === 'false'), 'oversized file rejected before read');
      evidence.oversized = await collect('importfiletoolarge');
      await upload('{"rules":[');
      await until(() => probe(a), value => value.stage === 'read-held', 'native File.text finished and its result is held');
      await activate(a, '#clearAllRules');
      evidence.pending = await collect('importinprogress'); evidence.pending.keys = (await probe(a)).keys;
      await a.evaluate(() => window.__bdImport150.release());
      await until(() => view(a, 'importinvalidbackup'), value => value.expectedText && value.buttons.every(button => button.busy === 'false'), 'malformed file rejected and lock released');
      evidence.malformed = await collect('importinvalidbackup');
      const backup = { format: 'blockdistraction-backup', schemaVersion: 1,
        ruleLists: [{ id: 'general', name: 'General', disabledCategories: [] }, { id: 'list-150', name: 'Навчання 📚', disabledCategories: [] }],
        activeRuleListId: 'list-150', settings: { showNotifications: false }, rules: [{ id: 1500, blockURL: 'imported150.bd-e2e.test',
          redirectURL: '', category: 'social', isWhitelist: false, assignments: [{ listId: 'list-150', disabledByUser: false,
            blockingMode: 'always', schedule: null, dailyLimit: null }] }] };
      // The actual UTF-8 file includes a BOM and a Unicode profile name. The
      // same path is selected again through the browser's native file input.
      await upload('\uFEFF' + JSON.stringify(backup));
      await until(async () => (await state(e)).rules, rules => rules.length === 1 && rules[0].blockURL === 'imported150.bd-e2e.test', 'one real import commit');
      await promptTask; if (promptError) throw promptError;
      await until(() => view(a, 'importedrules'), value => value.expectedText && value.buttons.every(button => button.busy === 'false'), 'import success announced and controls unlocked');
      const reader = page => page.evaluate(() => document.getElementById('rules-container').textContent.includes('imported150.bd-e2e.test') &&
        document.getElementById('rule-lists-container').textContent.includes('Навчання 📚'));
      await until(() => reader(a), Boolean, 'first Options refreshed'); await until(() => reader(b), Boolean, 'second Options refreshed');
      evidence.readers = { first: await reader(a), second: await reader(b) };
      evidence.after = await state(e); evidence.finalUi = await view(a, 'importedrules');
      const p = await probe(a); evidence.selections = p.selections; evidence.reads = p.reads; evidence.nativeText = p.nativeText; evidence.mutations = p.mutations;
      await e.assertBlocked('http://imported150.bd-e2e.test/native-control'); evidence.nativeBlocked = true;
      evidence.acceptance = requireBackupImportEvidence(evidence);
    } finally {
      try {
        if (promptHandler) e.bidi.off('browsingContext.userPromptOpened', promptHandler);
        if (a && dialogObserver) a.off('dialog', dialogObserver);
        if (a) evidence.diagnostic = { probe: await probe(a), status: await a.evaluate(() => document.getElementById('importStatus').textContent),
          errors: e.pageErrors || [] };
        if (a) await a.evaluate(() => { const p = window.__bdImport150; if (!p) return;
          p.release(); if (p.own) File.prototype.text = p.original; else delete File.prototype.text;
          p.prototype.replaceAll = p.replace; document.removeEventListener('change', p.change, true); document.removeEventListener('keydown', p.key, true); });
      } finally {
        if (e.result) e.result.backupImport = evidence;
        if (e.testInfo) await e.testInfo.attach('native-backup-import', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
      }
    }
  }
}];

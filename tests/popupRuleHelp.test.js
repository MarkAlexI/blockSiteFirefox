import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FakeDocument } from './helpers/extensionTestHarness.js';

const source = await readFile(new URL('../popup.js', import.meta.url), 'utf8');
const classSource = source.slice(source.indexOf('class PopupPage {'), source.indexOf('const popupPage = new PopupPage();'));

test('both Popup settings buttons use the existing navigation handler without changing rules', async () => {
  const document = new FakeDocument();
  const buttons = {};
  for (const id of ['options-link', 'rule-help-options', 'feedback-btn', 'add-rule', 'scrollToTopBtn']) {
    buttons[id] = document.addElement(id, 'button');
  }
  const PopupPage = new Function('document', `return ${classSource}`)(document);
  const actions = [];
  const page = Object.assign(Object.create(PopupPage.prototype), {
    addRuleButton: buttons['add-rule'], scrollToTopBtn: buttons.scrollToTopBtn,
    openOptionsPage: () => actions.push('options'),
    createRuleInputs: () => actions.push('create-rule'),
    rulesManager: { getRules: () => { throw new Error('Navigation must not read or change rules'); } }
  });
  page.setupEventListeners();
  assert.deepEqual(actions, [], 'installing help never opens a page or changes rules');
  for (const id of ['options-link', 'rule-help-options']) {
    let prevented = false;
    await buttons[id].dispatch('click', { preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true, id);
  }
  assert.deepEqual(actions, ['options', 'options']);
});


import { openInstallPage } from '../utils/createInstallURL.js';

for (const outcome of ['native-success', 'native-reject', 'both-reject', 'native-missing']) {
  test('Firefox Popup Settings uses Promise API, fallback and repeat-click recovery: ' + outcome, async () => {
    const calls = [], notices = [], errors = [], closeTimers = [];
    let resolveNative, rejectNative;
    const result = new Promise((resolve,reject) => { resolveNative=resolve; rejectNative=reject; });
    result.catch(() => {});
    let fail = outcome === 'both-reject';
    const browser = {
      runtime: { getURL: path => 'moz-extension://test/' + path },
      tabs: { async create(...args) {
        assert.equal(args.length, 1, 'Firefox API receives no callback');
        calls.push('fallback');
        assert.deepEqual(args[0], { url: 'moz-extension://test/options/options.html', active: true });
        if (fail) throw new Error('tab creation denied');
      } }
    };
    if (outcome !== 'native-missing') browser.runtime.openOptionsPage = (...args) => {
      assert.equal(args.length, 0, 'Firefox API receives no callback');
      calls.push('native');
      return result;
    };
    const PopupPage = new Function('browser','openInstallPage','customAlert','t','setTimeout','window',
      `return ${classSource}`)(browser,openInstallPage,message => notices.push(message),key => key,
        handler => closeTimers.push(handler),{ close: () => calls.push('closed') });
    const page = Object.assign(Object.create(PopupPage.prototype), { logger: {
      error: (...args) => errors.push(args), info() {}
    } });
    const first = page.openOptionsPage();
    const second = page.openOptionsPage();
    assert.equal(closeTimers.length, 0, 'do not close before successful native settlement');
    if (outcome === 'native-success') resolveNative();
    else if (outcome !== 'native-missing') rejectNative(new Error('native options denied'));
    await Promise.all([first,second]);
    assert.deepEqual(calls, outcome === 'native-success' ? ['native'] :
      outcome === 'native-missing' ? ['fallback'] : ['native','fallback']);
    assert.equal(closeTimers.length, fail ? 0 : 1);
    assert.deepEqual(notices, fail ? ['errorloadingsettings'] : []);
    if (fail) {
      fail = false;
      delete browser.runtime.openOptionsPage;
      await page.openOptionsPage();
      assert.deepEqual(calls, ['native','fallback','fallback'], 'manual retry after failure');
      assert.equal(closeTimers.length, 1);
    }
    closeTimers[0]();
    assert.equal(calls.at(-1), 'closed');
  });
}

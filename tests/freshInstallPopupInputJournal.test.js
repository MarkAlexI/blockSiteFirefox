import test from 'node:test';
import assert from 'node:assert/strict';
import { installFreshPopupInputJournal, readFreshPopupInputJournal } from '../e2e/fresh-install-popup-scenarios.mjs';

// Diagnostic capture only. This does not simulate a working browser or accept
// an untrusted Save; the native test still requires the original exact clicks.
const selectors = { addButton: '#add-rule', saveButton: '.draft .save-btn', input: '.draft input' };
function model() {
  const windowListeners = new Map(), documentListeners = new Map();
  const button = control => {
    const target = {
      tagName: 'BUTTON', id: control === 'add' ? 'add-rule' : '',
      className: control === 'save' ? 'save-btn' : '',
      closest: selector => selector === selectors[control + 'Button'] ? target : null,
      disabled: false, matches: selector => selector === ':hover', getAttribute: () => null,
      getBoundingClientRect: () => ({ x: 20, y: 40, width: 30, height: 20 })
    };
    return target;
  };
  const add = button('add'), save = button('save'), other = { tagName: 'DIV', closest: () => null };
  const field = { tagName: 'INPUT', value: 'fixture-rule' };
  const document = {
    body: { dataset: { popupSurface: 'toolbar' } }, activeElement: field,
    hasFocus: () => true, visibilityState: 'visible', querySelectorAll: () => [],
    querySelector: selector => selector === selectors.input ? field : selector === selectors.saveButton ? save : null,
    addEventListener(type, listener, options) { assert.equal(options.capture, true); documentListeners.set(type, listener); }
  };
  const view = { document, location: { href: 'moz-extension://fixture/index.html' },
    addEventListener(type, listener, options) { assert.equal(options.capture, true); windowListeners.set(type, listener); } };
  return { view, add, save, other, dispatch(type, target, trusted = true) {
    const event = { type, target, isTrusted: trusted, button: 0, clientX: 35, clientY: 50 };
    windowListeners.get(type)?.(event); documentListeners.get(type)?.(event);
  } };
}
test('journal differentiates full Add and Save, including a descendant and pointer phases', () => {
  const m = model();
  installFreshPopupInputJournal(m.view, selectors);
  m.dispatch('click', m.add);
  const descendant = { tagName: 'SPAN', closest: selector => m.save.closest(selector) };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) m.dispatch(type, descendant);
  const result = readFreshPopupInputJournal(m.view, selectors);
  assert.deepEqual(result.clicks.map(({ control, trusted }) => ({ control, trusted })), [
    { control: 'add', trusted: true }, { control: 'save', trusted: true }
  ]);
  assert.deepEqual(result.events.slice(1).map(e => e.type), ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  assert.equal(result.events[1].target.tag, 'SPAN');
  assert.equal(result.events[1].control, 'save');
  assert.equal(result.draft.length, 12);
  assert.equal(result.save.rect.y, 40);
});
test('journal retains wrong-target input and incomplete pointer sequence without inventing Save', () => {
  const m = model();
  installFreshPopupInputJournal(m.view, selectors);
  m.dispatch('click', m.add);
  m.dispatch('pointerdown', m.save);
  m.dispatch('pointerup', m.other);
  m.dispatch('click', m.other);
  const result = readFreshPopupInputJournal(m.view, selectors);
  assert.deepEqual(result.clicks.map(e => e.control), ['add']);
  assert.deepEqual(result.events.slice(1).map(e => [e.type, e.control]), [
    ['pointerdown', 'save'], ['pointerup', null], ['click', null]
  ]);
});
test('synthetic Save remains false in both journals', () => {
  const m = model();
  installFreshPopupInputJournal(m.view, selectors);
  m.dispatch('click', m.add);
  m.dispatch('click', m.save, false);
  const result = readFreshPopupInputJournal(m.view, selectors);
  assert.equal(result.clicks[1].trusted, false);
  assert.equal(result.events[1].trusted, false);
});

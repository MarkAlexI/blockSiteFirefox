import test from 'node:test';
import assert from 'node:assert/strict';
import { observePopupReopenToggle } from '../e2e/popup-reopen-scenarios.mjs';

// A small DOM-event model for binding lifetime; native pointer delivery is
// checked separately by scenario 151. No browser API is replaced here.
function model() {
  const rootListeners = [];
  const add = (items, callback, options) => items.push({ callback, once: options?.once === true });
  const remove = (items, callback) => { const i = items.findIndex(item => item.callback === callback); if (i >= 0) items.splice(i, 1); };
  const invoke = (items, event) => {
    for (const item of [...items]) {
      item.callback(event);
      if (item.once) remove(items, item.callback);
    }
  };
  const makeButton = () => {
    const listeners = [];
    const button = { connected: true, listeners,
      closest: selector => selector === '.rule-toggle-popup' ? button : null,
      addEventListener: (type, callback, options) => { assert.equal(type, 'click'); add(listeners, callback, options); } };
    return button;
  };
  let current = makeButton();
  const view = { document: {
    querySelector: selector => { assert.equal(selector, '.rule-toggle-popup'); return current; },
    addEventListener: (type, callback, options) => { assert.equal(type, 'click'); add(rootListeners, callback, options); },
    removeEventListener: (type, callback) => { assert.equal(type, 'click'); remove(rootListeners, callback); }
  } };
  return { view, replace() { current.connected = false; current = makeButton(); },
    click({ trusted = true, child = false, unrelated = false } = {}) {
      const target = unrelated ? { closest: () => null } : child ? { closest: selector => current.closest(selector) } : current;
      const event = { type: 'click', target, isTrusted: trusted };
      invoke(rootListeners, event);
      if (!unrelated && current.connected) invoke(current.listeners, event);
    } };
}

test('Popup click observer records the original live control', () => {
  const m = model(); observePopupReopenToggle(m.view); m.click();
  assert.equal(m.view.__bdReopenToggleTrusted, true);
});
test('Popup click observer survives replacement of the rule button', () => {
  const m = model(); observePopupReopenToggle(m.view); m.replace(); m.click();
  assert.equal(m.view.__bdReopenToggleTrusted, true);
});
test('Popup click observer accepts a descendant of the replacement control', () => {
  const m = model(); observePopupReopenToggle(m.view); m.replace(); m.click({ child: true });
  assert.equal(m.view.__bdReopenToggleTrusted, true);
});
test('unrelated document clicks do not consume the matching observer', () => {
  const m = model(); observePopupReopenToggle(m.view); m.click({ unrelated: true });
  assert.equal(m.view.__bdReopenToggleTrusted, null);
  m.click(); assert.equal(m.view.__bdReopenToggleTrusted, true);
});
test('synthetic matching input remains untrusted and cannot be promoted by a later click', () => {
  const m = model(); observePopupReopenToggle(m.view); m.click({ trusted: false });
  assert.equal(m.view.__bdReopenToggleTrusted, false);
  m.click(); assert.equal(m.view.__bdReopenToggleTrusted, false);
});
test('the first matching trusted click is not overwritten by later synthetic input', () => {
  const m = model(); observePopupReopenToggle(m.view); m.click(); m.click({ trusted: false });
  assert.equal(m.view.__bdReopenToggleTrusted, true);
});

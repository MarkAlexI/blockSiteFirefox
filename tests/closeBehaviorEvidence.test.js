import test from 'node:test';
import assert from 'node:assert/strict';
import { requireCloseBehaviorEvidence } from '../e2e/close-behavior-evidence.mjs';

// API-shaped records validate acceptance rules; they do not prove browser input.
const trace = (count, childCancel, childClose, parentCancel, parentClose) => ({
  keys: Array.from({ length: count }, () => ({ key: 'Escape', trusted: true })),
  popovers: [{ state: 'open', trusted: true }, { state: 'closed', trusted: true }],
  childCancel, childClose, parentCancel, parentClose
});
const options = () => ({ schemaVersion: 1, scenario: '146', surface: 'options', capabilities: { closeWatcher: true, popover: true },
  watcherGrouping: { status: 'passed', inputsBefore: 0, activation: { observable: true, active: false, previouslyActive: false }, closed: [1, 1], menusHidden: true, escapeTrusted: true },
  rulesBefore: [{ id: 146 }], rulesAfter: [{ id: 146 }], passwordStillEnabled: true,
  nested: [
    { step: 'popover', parentOpen: true, childOpen: true, popoverOpen: false, focusReturned: true, trace: trace(1, 0, 0, 0, 0) },
    { step: 'child', parentOpen: true, childOpen: false, focusReturned: true, trace: trace(2, 1, 1, 0, 0) },
    { step: 'parent', parentOpen: false, childOpen: false, focusReturned: true, trace: trace(3, 1, 1, 1, 1) }
  ], pendingDismiss: { open: false, focusReturned: true, ready: true, released: false, bytes: 32, calls: 1 },
  afterRelease: { open: true, draft: 'fresh-draft-146', busy: 'false', released: true, calls: 1 },
  fallbackFocus: { openerRemoved: true, open: false, active: 'add-rule' }
});
const toolbar = (mode = 'whole-surface') => ({ schemaVersion: 1, scenario: '147', surface: 'toolbar',
  inputBackend: { xtest: true, windowId: '0x400001' }, rulesBefore: [{ id: 147 }], rulesAfter: [{ id: 147 }], passwordStillEnabled: true,
  rounds: [0, 1].map(round => ({ round, token: mode === 'whole-surface' ? 'real-document-token-' + round : 'same-native-document-token', viewCount: 1,
    before: { surface: 'toolbar', modalOpen: false, draftLength: 0, closeWatcher: true },
    pointer: { backend: 'XTEST', windowId: '0x400001', sentAt: 100, completedAt: 101 },
    escape: { backend: 'XTEST', windowId: '0x400001', sentAt: 110, completedAt: 111, key: 'Escape' },
    after: mode === 'whole-surface' ? { viewCount: 0, focus: 'document-destroyed' } :
      { viewCount: 1, modal: { open: false, draftLength: 0, focusReturned: true } }
  })), journal: [0, 1].map(round => ({ round, type: 'delete-click', trusted: true }))
});

test('native close gates accept complete Options data with and without the optional CloseWatcher API', () => {
  for (const available of [true, false]) { const data = options(); data.capabilities.closeWatcher = available; if (!available) data.watcherGrouping = { status: 'unsupported' };
    assert.equal(requireCloseBehaviorEvidence(data).androidBack, 'not-run'); }
});
test('toolbar gate records modal-only and whole-surface dismissal separately without claiming Android Back', () => {
  for (const mode of ['modal-only', 'whole-surface']) assert.deepEqual(requireCloseBehaviorEvidence(toolbar(mode)).dismissal, [mode, mode]);
});
for (const [name, alter] of [
  ['missing supported grouping probe', e => { e.watcherGrouping = { status: 'unsupported' }; }],
  ['grouping starts after prior activation', e => { e.watcherGrouping.activation.previouslyActive = true; }],
  ['only one programmatic watcher closed', e => { e.watcherGrouping.closed[1] = 0; }],
  ['programmatic menu remained visible', e => { e.watcherGrouping.menusHidden = false; }],
  ['synthetic grouping Escape', e => { e.watcherGrouping.escapeTrusted = false; }],
  ['popover also closed parent', e => { e.nested[0].parentOpen = false; }],
  ['popover also cancelled schedule', e => { e.nested[0].trace.childCancel = 1; }],
  ['popover remains open', e => { e.nested[0].popoverOpen = true; }],
  ['synthetic Escape', e => { e.nested[0].trace.keys[0].trusted = false; }],
  ['synthetic popover event', e => { e.nested[0].trace.popovers[1].trusted = false; }],
  ['lost child focus', e => { e.nested[1].focusReturned = false; }],
  ['duplicate child close', e => { e.nested[1].trace.childClose = 2; }],
  ['child dismissed parent too', e => { e.nested[1].parentOpen = false; }],
  ['missing parent phase', e => { e.nested.pop(); }],
  ['duplicate parent close', e => { e.nested[2].trace.parentClose = 2; }],
  ['crypto not executed', e => { e.pendingDismiss.ready = false; }],
  ['crypto was not held', e => { e.pendingDismiss.released = true; }],
  ['fake crypto size', e => { e.pendingDismiss.bytes = 0; }],
  ['late success closed reopened prompt', e => { e.afterRelease.open = false; }],
  ['late success erased new draft', e => { e.afterRelease.draft = ''; }],
  ['duplicate verification', e => { e.afterRelease.calls = 2; }],
  ['missing focus fallback', e => { e.fallbackFocus.active = ''; }],
  ['rule mutation after cancellation', e => { e.rulesAfter = []; }],
  ['password disabled after cancellation', e => { e.passwordStillEnabled = false; }]
]) test('Options close gate rejects ' + name, () => { const data = options(); alter(data); assert.throws(() => requireCloseBehaviorEvidence(data)); });
for (const [name, alter] of [
  ['ordinary tab as toolbar', e => { e.rounds[0].before.surface = 'page'; }],
  ['no native view', e => { e.rounds[0].viewCount = 0; }],
  ['two native views', e => { e.rounds[0].viewCount = 2; }],
  ['retained old document after host close', e => { e.rounds[1].token = e.rounds[0].token; }],
  ['retained password draft', e => { e.rounds[1].before.draftLength = 5; }],
  ['synthetic click', e => { e.journal[0].trusted = false; }],
  ['duplicate click', e => { e.journal.push({ ...e.journal[0] }); }],
  ['wrong native window', e => { e.rounds[0].escape.windowId = '0x400002'; }],
  ['DOM key instead of native key', e => { e.rounds[0].escape.backend = 'dispatchEvent'; }],
  ['wrong native key', e => { e.rounds[0].escape.key = 'BackSpace'; }],
  ['rule deletion', e => { e.rulesAfter = []; }],
  ['missing reopen', e => { e.rounds.pop(); }]
]) test('toolbar close gate rejects ' + name, () => { const data = toolbar(); alter(data); assert.throws(() => requireCloseBehaviorEvidence(data)); });
test('modal-only toolbar dismissal requires returned focus and an empty modal', () => {
  for (const field of ['focusReturned', 'open']) { const data = toolbar('modal-only'); data.rounds[0].after.modal[field] = !data.rounds[0].after.modal[field];
    assert.throws(() => requireCloseBehaviorEvidence(data)); }
});

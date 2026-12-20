import test from 'node:test';
import assert from 'node:assert/strict';
import { requireBackupImportEvidence } from '../e2e/backup-import-evidence.mjs';

function fixture() {
  const ui = (error = true, busy = false) => ({ expectedText: true, error, fileCleared: true,
    announcement: { role: 'status', live: 'polite', atomic: 'true' },
    buttons: ['importRules', 'clearAllRules', 'resetSettings'].map(id => ({ id, disabled: String(busy), busy: String(busy && id === 'importRules') })) });
  const before = { rules: [{ id: 150 }], settings: { showNotifications: true }, lists: [], active: 'general',
    usage: { usageSeconds: { '150:general': 123 }, usageRemaindersMs: { '150:general': 417 } } };
  const phase = reads => ({ state: before, reads, mutations: 0, confirms: 0, ui: ui() });
  return JSON.parse(JSON.stringify({ schemaVersion: 1, scenario: '150', limit: 5 * 1024 * 1024, before,
    oversized: phase(0), malformed: phase(1), pending: { ...phase(1), ui: ui(false, true),
      keys: [{ key: 'Enter', target: 'clearAllRules', trusted: true }] },
    selections: [5 * 1024 * 1024 + 1, 10, 500].map(size => ({ name: 'backup150.json', size, nativeFile: true })),
    reads: [10, 497].map(characters => ({ name: 'backup150.json', nativeFile: true, characters })), nativeText: true,
    confirmations: [{ expectedMessage: true, handling: 'Firefox-native' }], mutations: [{ rules: 1, active: 'list-150' }],
    after: { rules: [{ blockURL: 'imported150.bd-e2e.test', assignments: [{ listId: 'list-150' }] }], active: 'list-150',
      lists: [{ id: 'list-150', name: 'Навчання 📚' }], settings: { showNotifications: false },
      usage: { usageSeconds: {}, usageRemaindersMs: {}, lastSample: null } },
    finalUi: ui(false), readers: { first: true, second: true }, nativeBlocked: true }));
}

for (const handling of ['Firefox-native', 'WebDriver-native', 'Playwright-native']) test(`accepts ${handling} confirmation evidence`, () => {
  const e = fixture(); e.confirmations[0].handling = handling;
  assert.equal(requireBackupImportEvidence(e).sameFilenameRetry, 'passed');
});

for (const [name, mutate] of [
  ['wrong case', e => { e.scenario = '149'; }],
  ['unbounded fixture', e => { e.limit = Infinity; }],
  ['not oversized', e => { e.selections[0].size = 100; }],
  ['fake File', e => { e.selections[1].nativeFile = false; }],
  ['different retry filename', e => { e.selections[2].name = 'another.json'; }],
  ['missing repeat selection', e => { e.selections.pop(); }],
  ['oversized read', e => { e.oversized.reads = 1; }],
  ['lost rules', e => { e.oversized.state.rules = []; }],
  ['changed remainder', e => { e.malformed.state.usage.usageRemaindersMs['150:general'] = 0; }],
  ['changed settings', e => { e.pending.state.settings.showNotifications = false; }],
  ['premature mutation', e => { e.malformed.mutations = 1; }],
  ['premature confirmation', e => { e.oversized.confirms = 1; }],
  ['missing error text', e => { e.malformed.ui.expectedText = false; }],
  ['missing error class', e => { e.malformed.ui.error = false; }],
  ['unannounced error', e => { e.malformed.ui.announcement.live = 'off'; }],
  ['stale selected file', e => { e.malformed.ui.fileCleared = false; }],
  ['missing control', e => { e.pending.ui.buttons.pop(); }],
  ['unlocked conflicting action', e => { e.pending.ui.buttons[1].disabled = 'false'; }],
  ['busy lock retained', e => { e.malformed.ui.buttons[0].busy = 'true'; }],
  ['synthetic conflicting action', e => { e.pending.keys[0].trusted = false; }],
  ['no conflicting action', e => { e.pending.keys = []; }],
  ['fabricated text method', e => { e.nativeText = false; }],
  ['missing native read', e => { e.reads.pop(); }],
  ['unexpected extra read', e => { e.reads.push(e.reads[0]); }],
  ['missing confirmation', e => { e.confirmations = []; }],
  ['wrong confirmation', e => { e.confirmations[0].expectedMessage = false; }],
  ['synthetic confirmation', e => { e.confirmations[0].handling = 'window.confirm override'; }],
  ['duplicate commit', e => { e.mutations.push(e.mutations[0]); }],
  ['wrong profile', e => { e.after.active = 'general'; }],
  ['lost Unicode name', e => { e.after.lists[0].name = 'Study'; }],
  ['lost settings import', e => { e.after.settings.showNotifications = true; }],
  ['uncleared old usage', e => { e.after.usage.usageSeconds = { '150:general': 123 }; }],
  ['lost second reader', e => { e.readers.second = false; }],
  ['stale error after success', e => { e.finalUi.error = true; }],
  ['locked success controls', e => { e.finalUi.buttons[2].disabled = 'true'; }],
  ['no native blocking control', e => { e.nativeBlocked = false; }]
]) test(`rejects ${name}`, () => {
  const e = fixture(); mutate(e); assert.throws(() => requireBackupImportEvidence(e));
});

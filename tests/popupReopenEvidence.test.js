import test from 'node:test';
import assert from 'node:assert/strict';
import { requirePopupReopenEvidence, semanticReopenDnr } from '../e2e/popup-reopen-evidence.mjs';
import { popupReopenScenarios } from '../e2e/popup-reopen-scenarios.mjs';

const dnr = [{ priority: 1, action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
  condition: { urlFilter: 'popup-reopen.bd-e2e.test', resourceTypes: ['main_frame'] } }];
function completeEvidence() {
  const id = 151, url = 'popup-reopen.bd-e2e.test', generation = 'replacement-before-ui';
  return JSON.parse(JSON.stringify({ schemaVersion: 1, scenario: '151', rule: { id, url },
    baseline: { revision: 'revision-0', generation, dnr },
    blockedPage: 'moz-extension://test/blocked.html',
    cycles: Array.from({ length: 20 }, (_, index) => {
      const cycle = index + 1, disabled = index % 2 === 0;
      return { cycle, popupToken: `native-popup-${cycle}`, popupViewsBefore: 0, popupViewsOpen: 1,
        rendered: [{ id, url, pressed: String(disabled) }], ruleId: id, url, ruleCount: 1, assignmentCount: 1,
        disabled, savedAfterClose: disabled, beforeRevision: `revision-${index}`, afterRevision: `revision-${cycle}`,
        beforeGeneration: generation, afterGeneration: generation, dnr: disabled ? [] : dnr,
        toggleTrusted: true, toggleInput: { backend: 'XTEST' }, close: { type: cycle % 5 ? 'escape' : 'options',
          input: { backend: 'XTEST', ...(cycle % 5 ? { key: 'Escape' } : {}) }, viewsAfter: 0,
          ...(cycle % 5 ? {} : { optionsActive: true }) } };
    }),
    options: Array.from({ length: 5 }, (_, index) => ({ token: `options-${index}`, timeOrigin: 1000 + index,
      afterCycle: index * 5, ...(index ? { previousToken: `options-${index - 1}`, previousAbsent: true } : {}) })),
    navigation: [{ cycle: 1, requested: `http://${url}/native-cycle-1`, actual: `http://${url}/native-cycle-1`, heading: 'BD E2E fixture' },
      { cycle: 2, requested: `http://${url}/native-cycle-2`, actual: `moz-extension://test/blocked.html?url=${url}` }],
    final: { ruleCount: 1, assignmentCount: 1, ruleId: id, url, disabled: false, revision: 'revision-20', generation, dnr } }));
}

test('complete native Popup/Options lifecycle evidence requires every cycle and both navigation controls', () => {
  assert.deepEqual(requirePopupReopenEvidence(completeEvidence()), {
    cycles: 20, optionsDocuments: 5, nativeEscapeCloses: 16, optionsLinkCloses: 4, navigationControls: 2 });
});
for (const [label, change] of [
  ['missing cycle', e => e.cycles.pop()],
  ['reused native popup', e => { e.cycles[1].popupToken = e.cycles[0].popupToken; }],
  ['reader tab in place of the action panel', e => { e.cycles[0].popupViewsOpen = 0; }],
  ['duplicate live action panels', e => { e.cycles[0].popupViewsOpen = 2; }],
  ['stale enabled state after reopen', e => { e.cycles[1].rendered[0].pressed = 'true'; }],
  ['duplicate rule', e => { e.cycles[3].ruleCount = 2; }],
  ['changed assignment ownership', e => { e.cycles[3].assignmentCount = 2; }],
  ['toggle lost after panel closure', e => { e.cycles[0].savedAfterClose = false; }],
  ['retired view mutation', e => { e.cycles[3].beforeRevision = 'late-old-row'; }],
  ['missing durable rule revision', e => { e.cycles[2].afterRevision = null; }],
  ['unchanged rule revision', e => { e.cycles[2].afterRevision = e.cycles[2].beforeRevision; }],
  ['mistaken replacement-generation increment', e => { e.cycles[0].afterGeneration = 'new-generation'; }],
  ['DNR still blocks the disabled target', e => { e.cycles[0].dnr = dnr; }],
  ['DNR missing after re-enable', e => { e.cycles[1].dnr = []; }],
  ['different native blocking condition', e => { e.cycles[1].dnr[0].condition.urlFilter = 'wrong-site.test'; }],
  ['synthetic toggle', e => { e.cycles[0].toggleTrusted = false; }],
  ['synthetic Escape backend', e => { e.cycles[0].close.input.backend = 'DOM-dispatch'; }],
  ['popup left alive', e => { e.cycles[0].close.viewsAfter = 1; }],
  ['Options link failed to activate Options', e => { e.cycles[4].close.optionsActive = false; }],
  ['reused Options document', e => { e.options[1].token = e.options[0].token; }],
  ['reused native document origin', e => { e.options[1].timeOrigin = e.options[0].timeOrigin; }],
  ['closed Options still in browser views', e => { e.options[1].previousAbsent = false; }],
  ['missing allowed navigation', e => e.navigation.shift()],
  ['allowed navigation reached an error document', e => { e.navigation[0].heading = 'Network error'; }],
  ['enabled navigation bypassed DNR', e => { e.navigation[1].actual = e.navigation[1].requested; }],
  ['ordinary HTTP page posing as the blocker', e => { e.blockedPage = 'https://other.test/blocked.html'; e.navigation[1].actual = e.blockedPage + '?url=target'; }],
  ['final duplicate assignment', e => { e.final.assignmentCount = 2; }],
  ['final disabled rule', e => { e.final.disabled = true; }]
]) test(`Popup reopen oracle rejects ${label}`, () => {
  const evidence = completeEvidence(); change(evidence);
  assert.throws(() => requirePopupReopenEvidence(evidence));
});

test('DNR comparison ignores only native IDs, preserving action and condition semantics', () => {
  const first = [{ id: 1, ...dnr[0] }], second = [{ id: 999, ...dnr[0] }];
  assert.deepEqual(semanticReopenDnr(first), semanticReopenDnr(second));
  second[0] = { id: 999, ...dnr[0], action: { type: 'allow' } };
  assert.notDeepEqual(semanticReopenDnr(first), semanticReopenDnr(second));
});

test('native Popup reopen scenario requires real desktop, toolbar and keyboard setup', () => {
  assert.equal(popupReopenScenarios.length, 1);
  const scenario = popupReopenScenarios[0];
  assert.equal(scenario.id, '151');
  for (const flag of ['nativeToolbar', 'nativeDesktop', 'nativeKeyboard']) assert.equal(scenario[flag], true);
});

import { desktop128ScenarioIds, macosSmokeScenarioIds, selectScenarioGroup } from '../e2e/scenario-groups.mjs';
test('native Popup reopen is required in Firefox core and minimum-128 compatibility', () => {
  const [scenario] = popupReopenScenarios;
  const catalog = [...new Set([...desktop128ScenarioIds, ...macosSmokeScenarioIds])].map(id => id === '151' ? scenario : { id });
  for (const group of ['all', 'core', 'compatibility']) assert.ok(selectScenarioGroup(catalog, group).some(item => item === scenario));
  for (const group of ['lifecycle', 'overdue', 'upgrade', 'macos-smoke', 'esr115']) assert.equal(selectScenarioGroup(catalog, group).some(item => item === scenario), false);
});

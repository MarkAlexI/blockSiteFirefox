import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { macosSmokeScenarioIds, selectScenarioGroup, urlScenarioIds } from '../e2e/scenario-groups.mjs';
import { urlSafetyScenarios } from '../e2e/url-safety-scenarios.mjs';
import { urlSerializationScenarios } from '../e2e/url-serialization-scenarios.mjs';
import { urlCanonicalizationScenarios } from '../e2e/url-canonicalization-scenarios.mjs';
import { urlSpecialEncodingScenarios } from '../e2e/url-special-encoding-scenarios.mjs';
import { urlBoundaryScenarios } from '../e2e/url-boundary-scenarios.mjs';
import { urlIpv4Scenarios } from '../e2e/url-ipv4-scenarios.mjs';
import { urlIpv6Scenarios } from '../e2e/url-ipv6-scenarios.mjs';
import { urlAuthorityScenarios } from '../e2e/url-authority-scenarios.mjs';
import { urlBackslashScenarios } from '../e2e/url-backslash-scenarios.mjs';
import { urlControlsScenarios } from '../e2e/url-controls-scenarios.mjs';
import { urlPaddingScenarios } from '../e2e/url-padding-scenarios.mjs';

test('Firefox CI groups preserve original order, include overdue once and reject unknown groups', async () => {
  const scenarios = [{ id: '01' }, { id: '64' }, { id: '65' }, { id: '67' }, { id: '67-5.5.11', upgrade: true }];
  assert.deepEqual(selectScenarioGroup(scenarios), scenarios);
  assert.deepEqual(selectScenarioGroup(scenarios, 'core'), scenarios.slice(0,2));
  assert.deepEqual(selectScenarioGroup(scenarios, 'overdue'), scenarios.slice(2,3));
  assert.deepEqual(selectScenarioGroup(scenarios, 'upgrade'), scenarios.slice(3));
  for (const group of ['typo', '', null]) assert.throws(() => selectScenarioGroup(scenarios, group), /Unknown/);
  const workflow = await readFile(new URL('../.github/workflows/e2e-firefox.yml', import.meta.url), 'utf8');
  assert.match(workflow, /group: \[core, urls, lifecycle, overdue, upgrade\]/);
  assert.match(workflow, /needs: \[scenarios, macos, compatibility\]/);
  assert.match(workflow, /SCENARIO_RESULT.*success/);
  assert.match(workflow, /MACOS_RESULT.*success/);
  assert.match(workflow, /COMPATIBILITY_RESULT.*success/);
});

test('Firefox lifecycle split retains every slow native scenario once and keeps future coverage in core', () => {
  const lifecycle = ['32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '134', '135']
    .toReversed().map(id => ({ id }));
  const core = [{ id: '31' }, { id: '44' }, { id: 'future-core' }];
  const urls = urlScenarioIds.toReversed().map(id => ({ id }));
  const overdue = { id: '65' };
  const upgrade = [{ id: '67' }, { id: '67-5.5.11', upgrade: true }, { id: 'future-upgrade', upgrade: true }];
  const scenarios = [core[0], ...lifecycle, ...urls, core[1], overdue, ...upgrade, core[2]];
  const groups = Object.fromEntries(['core', 'urls', 'lifecycle', 'overdue', 'upgrade']
    .map(group => [group, selectScenarioGroup(scenarios, group)]));
  assert.deepEqual(groups.lifecycle, lifecycle, 'slow native bodies retain their original order');
  assert.deepEqual(groups.core, core, 'future scenarios remain required in core');
  assert.deepEqual(groups.urls, urls, 'URL bodies retain original ordering in their required lane');
  assert.deepEqual(groups.overdue, [overdue]);
  assert.deepEqual(groups.upgrade, upgrade);
  const partition = Object.values(groups).flat();
  assert.equal(partition.length, scenarios.length, 'no scenario runs in two Linux groups');
  assert.deepEqual(new Set(partition), new Set(scenarios), 'no scenario is omitted');
  assert.deepEqual(selectScenarioGroup(scenarios), scenarios, 'the full local suite remains intact');
});

test('URL lane exactly covers the production-browser URL corpus and rejects partial or duplicate acceptance', () => {
  const corpus = [...urlSafetyScenarios, ...urlSerializationScenarios, ...urlCanonicalizationScenarios,
    ...urlSpecialEncodingScenarios, ...urlBoundaryScenarios, ...urlIpv4Scenarios, ...urlIpv6Scenarios,
    ...urlAuthorityScenarios, ...urlBackslashScenarios, ...urlControlsScenarios, ...urlPaddingScenarios];
  assert.equal(corpus.length, 28);
  assert.deepEqual(new Set(corpus.map(scenario => scenario.id)), new Set(urlScenarioIds));
  assert.deepEqual(selectScenarioGroup(corpus, 'urls'), corpus);
  assert.deepEqual(selectScenarioGroup(corpus, 'core'), []);
  assert.deepEqual(selectScenarioGroup(corpus), corpus);
  for (const altered of [corpus.slice(1), [...corpus, corpus[0]],
    corpus.map((scenario, index) => index === 0 ? { ...scenario, upgrade: true } : scenario)]) {
    assert.throws(() => selectScenarioGroup(altered, 'urls'), /Incomplete, duplicate or misclassified/);
  }
});

test('URL split keeps CI budgets, native commands and complete aggregate acceptance intact', async () => {
  const workflow = await readFile(new URL('../.github/workflows/e2e-firefox.yml', import.meta.url), 'utf8');
  assert.match(workflow, /timeout-minutes: 40/);
  assert.match(workflow, /name: Run Firefox Desktop scenarios\s+timeout-minutes: 25/);
  assert.match(workflow, /run: xvfb-run -a npm run test:headed/);
  assert.ok(workflow.includes('[ "$BD_E2E_GROUP" = urls ]'));
  assert.ok(workflow.includes("if: matrix.group == 'core' || matrix.group == 'urls' || matrix.group == 'upgrade'"));
  assert.match(workflow, /if: matrix\.group == 'core'[\s\S]*?BD_WECG_CASE: '1195'/);
  assert.match(workflow, /needs: \[scenarios, macos, compatibility\]/);
  for (const result of ['SCENARIO_RESULT', 'MACOS_RESULT', 'COMPATIBILITY_RESULT']) {
    assert.ok(workflow.includes(`test "$${result}" = success`));
  }
});

test('macOS smoke covers rules, accounting, paid access, readers and scheduled Focus in original order', () => {
  const scenarios = [...macosSmokeScenarioIds].reverse().map(id => ({ id }));
  scenarios.splice(3, 0, { id: '39', nativeKeyboard: true });
  const selected = selectScenarioGroup(scenarios, 'macos-smoke');
  assert.deepEqual(selected.map(item => item.id), [...macosSmokeScenarioIds].reverse());
  for (const required of ['01', '04', '05', '07', '08', '09', '10', '12', '18', '20', '25', '46']) {
    assert.ok(selected.some(item => item.id === required), `missing acceptance scenario ${required}`);
  }
  assert.equal(selected.length, 24);
  assert.ok(selected.every(item => !item.nativeKeyboard));
  assert.equal(scenarios.length, 25, 'selection does not mutate the suite');
});

test('macOS selection fails on a missing or duplicate scenario instead of reporting partial acceptance', () => {
  const scenarios = macosSmokeScenarioIds.map(id => ({ id }));
  assert.throws(() => selectScenarioGroup(scenarios.slice(1), 'macos-smoke'), /Incomplete/);
  assert.throws(() => selectScenarioGroup([...scenarios, scenarios[0]], 'macos-smoke'), /duplicate/);
  assert.throws(() => selectScenarioGroup([...scenarios.slice(1), scenarios[1]], 'macos-smoke'), /duplicate/);
});

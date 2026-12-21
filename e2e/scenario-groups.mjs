// Initial macOS acceptance reuses production-browser scenarios. Native desktop
// shortcuts, process suspension and audio require separate platform backends.
export const macosSmokeScenarioIds = Object.freeze([
  '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13',
  '18', '19', '20', '21', '22', '23', '24', '25', '27', '28', '46'
]);

// Keep the historical ESR 115 inventory separate from current Firefox 128
// acceptance. Cold DNR must also work before opening extension UI on 128.
export const compatibilityScenarioIds = Object.freeze(['01', '05', '06', '07', '21', '25', '46']);
export const desktop128ScenarioIds = Object.freeze([...compatibilityScenarioIds, '66', '112', '113', '114', '115', '116', '117', '118', '119', '120', '121', '122', '123', '124', '125', '126', '127', '128', '130', '132', '133', '134', '135', '136', '137', '138', '139', '140', '141', '142', '143', '144', '145', '146', '147', '148', '149', '150', '151']);
export const compatibilityIdsFor = group => group === 'esr115' ? compatibilityScenarioIds : desktop128ScenarioIds;

// Calendar boundaries, scheduled expiry and native idle/alarm wake deliberately
// wait for real browser time. Keep them out of the growing core CI lane.
const lifecycleScenarioIds = new Set([
  '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '134', '135'
]);

// Keep native URL normalization and rule-scope coverage in its own required
// lane. The former 127-body core exhausted its aggregate CI budget after PASS.
export const urlScenarioIds = Object.freeze([
  '76', '77', '78', '79', '80', '81', '82', '83', '84', '85', '86', '87',
  '88', '89', '90', '91', '103', '104', '136', '137', '138', '139', '140',
  '141', '142', '143', '144', '145'
]);
const urlIds = new Set(urlScenarioIds);

export function selectScenarioGroup(scenarios, group = 'all') {
  if (!['all', 'core', 'urls', 'lifecycle', 'overdue', 'upgrade', 'macos-smoke', 'compatibility', 'esr115'].includes(group)) throw new Error(`Unknown BD_E2E_GROUP: ${group}`);
  if (group === 'urls') {
    const selected = scenarios.filter(scenario => urlIds.has(scenario.id));
    const ids = selected.map(scenario => scenario.id);
    if (ids.length !== urlScenarioIds.length || new Set(ids).size !== ids.length ||
        urlScenarioIds.some(id => !ids.includes(id)) || selected.some(scenario => scenario.upgrade === true)) {
      throw new Error('Incomplete, duplicate or misclassified Firefox URL scenarios');
    }
    return selected;
  }
  if (group === 'compatibility' || group === 'esr115') {
    const expected = compatibilityIdsFor(group);
    const selected = scenarios.filter(scenario => expected.includes(scenario.id));
    const ids = selected.map(scenario => scenario.id);
    if (ids.length !== expected.length || new Set(ids).size !== ids.length ||
        expected.some(id => !ids.includes(id))) {
      throw new Error('Incomplete or duplicate Firefox compatibility scenarios');
    }
    return selected;
  }
  if (group === 'macos-smoke') {
    const selected = scenarios.filter(scenario => macosSmokeScenarioIds.includes(scenario.id));
    const ids = selected.map(scenario => scenario.id);
    if (ids.length !== macosSmokeScenarioIds.length || new Set(ids).size !== ids.length ||
        macosSmokeScenarioIds.some(id => !ids.includes(id))) {
      throw new Error('Incomplete or duplicate macOS smoke scenarios');
    }
    return selected;
  }
  return scenarios.filter(scenario => {
    if (group === 'all') return true;
    if (scenario.id === '67' || scenario.upgrade === true) return group === 'upgrade';
    if (scenario.id === '65') return group === 'overdue';
    if (urlIds.has(scenario.id)) return false;
    return group === (lifecycleScenarioIds.has(scenario.id) ? 'lifecycle' : 'core');
  });
}

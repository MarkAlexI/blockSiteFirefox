import test from 'node:test';
import assert from 'node:assert/strict';
import { compatibilityIdsFor, selectScenarioGroup } from '../e2e/scenario-groups.mjs';
import { verifyCompatibilityResult } from '../e2e/verify-compatibility-result.mjs';
import { expectedVersion } from '../e2e/target-version.mjs';

const evidence = (group = 'compatibility') => ({ platform: { platform: 'linux' }, group, status: 'passed',
  finishedAt: '2026-11-07T00:00:00Z', expectedVersion, selected: compatibilityIdsFor(group).length,
  tests: compatibilityIdsFor(group).map(id => ({ id, status: 'passed', bodyStarted: true,
    browser: { browserName: 'firefox', browserVersion: '128.0', 'moz:geckodriverVersion': '0.35.0', 'moz:headless': false },
    target: { installation: 'persistent', version: expectedVersion } })),
  stats: { passed: compatibilityIdsFor(group).length, failed: 0, blocked: 0, 'not-run': 0, bodiesStarted: compatibilityIdsFor(group).length } });

test('compatibility selection retains native bodies and rejects partial or duplicate inventory', () => {
  assert.ok(compatibilityIdsFor('compatibility').includes('120'), 'native warm cache must run on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('120'), 'historical unsupported ESR inventory stays separate');
  assert.ok(compatibilityIdsFor('compatibility').includes('121'), 'native frame request types must run on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('121'));
  assert.ok(compatibilityIdsFor('compatibility').includes('122'), 'native cross-API trace must run on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('122'));
  assert.ok(compatibilityIdsFor('compatibility').includes('123'), 'three-ruleset precedence runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('123'));
  assert.ok(compatibilityIdsFor('compatibility').includes('124'), 'main-frame block/redirect arbitration runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('124'));
  assert.ok(compatibilityIdsFor('compatibility').includes('125'), 'allowAllRequests frame scope runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('125'));
  assert.ok(compatibilityIdsFor('compatibility').includes('128'), 'unsupported response-condition boundaries run on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('128'));
  assert.ok(compatibilityIdsFor('compatibility').includes('130'), 'cross-process nested frames run on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('130'));
  assert.ok(compatibilityIdsFor('compatibility').includes('132'), 'native serialization runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('132'));
  assert.ok(compatibilityIdsFor('compatibility').includes('133'), 'first install Popup runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('133'));
  assert.ok(compatibilityIdsFor('compatibility').includes('134'), 'manual Hardcore restart and completion run on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('134'));
  assert.ok(compatibilityIdsFor('compatibility').includes('135'), 'Focus expiry while fully closed runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('135'));
  assert.ok(compatibilityIdsFor('compatibility').includes('136'), 'native FQDN and encoding boundaries run on the supported minimum');
  assert.ok(compatibilityIdsFor('compatibility').includes('137'), 'native IDN and dot-segment boundaries run on the supported minimum');
  assert.ok(compatibilityIdsFor('compatibility').includes('138'), 'native special-encoding decisions run on the supported minimum');
  assert.ok(compatibilityIdsFor('compatibility').includes('139'), 'native final separators run on the supported minimum');
  assert.ok(compatibilityIdsFor('compatibility').includes('140'), 'native numeric IPv4 aliases run on the supported minimum');
  assert.ok(compatibilityIdsFor('compatibility').includes('141'), 'native IPv6 loopback aliases run on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('136'));
  assert.ok(!compatibilityIdsFor('esr115').includes('137'));
  assert.ok(!compatibilityIdsFor('esr115').includes('138'));
  assert.ok(!compatibilityIdsFor('esr115').includes('139'));
  assert.ok(!compatibilityIdsFor('esr115').includes('140'));
  assert.ok(!compatibilityIdsFor('esr115').includes('141'));
  assert.ok(compatibilityIdsFor('compatibility').includes('142'), 'native URL userinfo authority runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('142'));
  assert.ok(compatibilityIdsFor('compatibility').includes('143'), 'native backslash URL scope runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('143'));
  assert.ok(compatibilityIdsFor('compatibility').includes('144'), 'native control-character URL scope runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('144'));
  assert.ok(compatibilityIdsFor('compatibility').includes('145'), 'native C0 padding runs on the supported minimum');
  assert.ok(!compatibilityIdsFor('esr115').includes('145'));
  for (const id of ['146', '147', '148', '149', '150', '151']) {
    assert.ok(compatibilityIdsFor('compatibility').includes(id), 'native UI behavior stays required on Firefox 128');
    assert.ok(!compatibilityIdsFor('esr115').includes(id));
  }
  for (const group of ['compatibility', 'esr115']) {
    const scenarios = compatibilityIdsFor(group).toReversed().map(id => ({ id }));
    assert.deepEqual(selectScenarioGroup([...scenarios, { id: '65' }], group), scenarios);
    assert.throws(() => selectScenarioGroup(scenarios.slice(1), group), /Incomplete/);
    assert.throws(() => selectScenarioGroup([...scenarios, scenarios[0]], group), /duplicate/);
  }
});

const esrEvidence = () => {
  const report = evidence('esr115');
  for (const item of report.tests) {
    item.browser.browserVersion = '115.31.0'; item.observedEvents = ['log.entryAdded'];
    item.hostAccess = [{ before: false, granted: true, restarted: false,
      activation: { type: 'command', trusted: true, detail: 0 } },
      { before: true, granted: true, restarted: true }];
  }
  return report;
};

test('ESR 115 gate accepts trusted native onboarding and persisted permission after restart', () => {
  assert.equal(verifyCompatibilityResult(esrEvidence(), 'esr115').passed, 7);
  assert.throws(() => verifyCompatibilityResult(evidence(), 'esr115'));
  assert.throws(() => verifyCompatibilityResult(esrEvidence(), 'compatibility'));
});

test('ESR 115 gate rejects absent or synthetic grants and permission loss hidden by re-grant', () => {
  const changes = [r => delete r.tests[0].hostAccess,
    r => r.tests[0].hostAccess[0].before = true,
    r => r.tests[0].hostAccess[0].granted = false,
    r => r.tests[0].hostAccess[0].activation.trusted = false,
    r => r.tests[0].hostAccess[0].activation.type = 'custom',
    r => r.tests[0].hostAccess[1].before = false,
    r => r.tests[0].hostAccess[1].activation = { type: 'command', trusted: true, detail: 0 },
    r => r.tests[0].observedEvents.push('browsingContext.userPromptOpened')];
  for (const change of changes) {
    const report = esrEvidence(); change(report);
    assert.throws(() => verifyCompatibilityResult(report, 'esr115'));
  }
});

test('compatibility gate accepts complete Firefox 128 native evidence', () => {
  assert.equal(verifyCompatibilityResult(evidence()).passed, 46);
});

test('compatibility gate rejects a self-consistent report that omits native Popup reopening', () => {
  const report = evidence();
  report.tests = report.tests.filter(item => item.id !== '151');
  report.selected = report.tests.length;
  report.stats.passed = report.tests.length;
  report.stats.bodiesStarted = report.tests.length;
  assert.throws(() => verifyCompatibilityResult(report));
});

test('compatibility gate rejects another browser, driver or release and temporary installation', () => {
  const changes = [r => r.tests[0].browser.browserVersion = '158.0',
    r => r.tests[0].browser.browserName = 'chrome',
    r => r.tests[0].browser['moz:geckodriverVersion'] = '0.37.1',
    r => r.tests[0].browser['moz:headless'] = true,
    r => r.tests[0].target.installation = 'temporary',
    r => r.tests[0].target.version = '0.0.0',
    r => { r.expectedVersion = '0.0.0'; for (const item of r.tests) item.target.version = '0.0.0'; }];
  for (const change of changes) { const report = evidence(); change(report); assert.throws(() => verifyCompatibilityResult(report)); }
});

test('compatibility gate rejects skipped bodies, duplicate results, failed cleanup and unfinished reports', () => {
  const changes = [r => r.tests[0].bodyStarted = false, r => r.tests[0].status = 'blocked',
    r => r.tests[0].cleanupError = 'cleanup failed', r => r.tests[0].id = r.tests[1].id,
    r => r.tests.pop(), r => delete r.finishedAt, r => r.stats.bodiesStarted = 6];
  for (const change of changes) { const report = evidence(); change(report); assert.throws(() => verifyCompatibilityResult(report)); }
});

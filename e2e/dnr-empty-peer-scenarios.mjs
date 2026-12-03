import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createEmptyPeerFixture, readOwnedAddonRegistry, readProfileStartupCaches, requireEmptyPeerEvidence } from './dnr-empty-peer-fixture.mjs';
import { send, poll, basicPayload } from './fixtures.mjs';

async function readApi(page) {
  return page.evaluate(async () => {
    try { return { success: true, rules: await browser.declarativeNetRequest.getDynamicRules() }; }
    catch (error) { return { success: false, error: { name: error.name, message: error.message } }; }
  });
}
async function navigate(e, http, url) {
  const before = http.requests.filter(row => row.url === url.split('#')[0]).length;
  await e.driver.get(url);
  return { requestedUrl: url, url: await e.driver.getCurrentUrl(),
    originHits: http.requests.filter(row => row.url === url.split('#')[0]).length - before };
}
export const dnrEmptyPeerScenarios = [{
  id: '129', persistent: true,
  title: 'persistent empty DNR peer preserves native rule reads and blocking across warm-cache process restart',
  async prepare(e) {
    const fixture = await createEmptyPeerFixture();
    e.emptyPeerFixture = fixture;
    e.config.extraExtensionUuids = { [fixture.id]: fixture.uuid };
    e.config.beforeAddonInstall = async harness => {
      const id = await harness.driver.installAddon(fixture.archive, false);
      assert.equal(id, fixture.id);
      fixture.installations.push({ id, temporary: false });
    };
    const close = e.close.bind(e);
    e.close = async () => { try { await close(); } finally { await fixture.close(); } };
  },
  async run(e) {
    const f = e.emptyPeerFixture, report = e.result.emptyPeer = {
      version: e.manifest.version, mainId: e.id, helper: { id: f.id, manifest: f.manifest, sha256: f.sha256 },
      installations: f.installations, browserVersion: e.result.browser.browserVersion,
      scope: 'persistent desktop warm-cache restart; first controlled navigation before fresh extension UI, not earliest restored-tab traffic'
    };
    try {
      const basic = { id: 1291, blockURL: `${f.http.origin}/pending`, redirectURL: '', category: 'social',
        isWhitelist: false, assignments: [basicPayload('').assignment] };
      const guards = [1297, 1298, 1299].map(id => ({ ...basic, id, blockURL: `${f.http.origin}/unused-${id}` }));
      await e.seed({ pro: false, rules: [basic, ...guards] });
      const seeded = await e.state();
      report.setup = await send(e.probe, 'rules:update', { ruleId: 1291, assignmentListId: 'general',
        blockURL: `${f.http.origin}/protected`, redirectURL: '', assignment: basicPayload('').assignment,
        expectedGeneration: seeded.rulesGeneration ?? null, expectedRevision: seeded.ruleRevisions?.[1291] ?? null,
        expectedListRevisions: seeded.ruleListRevisions || {} });
      assert.equal(report.setup.success, true, JSON.stringify(report.setup));
      await poll(() => readApi(e.probe), value => value.success && value.rules.some(rule => rule.id === 1291),
        'production update intent installs the free Basic rule');
      await e.writeLocal({ dailyRuleUsage: { ...seeded.dailyRuleUsage,
        usageSeconds: { '1299:general': 123, '1298:general': 43, '1297:general': 60 },
        usageRemaindersMs: { '1299:general': 417, '1298:general': 991 }, lastSample: null } });
      const baseline = await e.state();
      report.beforeUsage = baseline.dailyRuleUsage;
      report.registryBefore = await readOwnedAddonRegistry(e, [f.id, e.id]);
      await e.driver.setContext('chrome');
      try {
        e.config.extraExtensionUuids = await e.driver.executeScript(() =>
          JSON.parse(Services.prefs.getStringPref('extensions.webextensions.uuids')));
      } finally { await e.driver.setContext('content'); }
      report.helperUuidBefore = f.uuid;
      report.beforePid = e.result.browser['moz:processID'];
      const reachable = await e.newPage(`${f.http.origin}/allowed`);
      assert.equal(await reachable.text('h1'), 'BD navigation fixture');
      await e.command('browsingContext.close', { context: reachable.context });
      const warm = await e.newPage(`${f.http.origin}/protected#warm%2Ffragment`);
      await poll(() => warm.url(), url => url.includes('/blocked.html'), 'positive native block before restart');
      await e.command('browsingContext.close', { context: warm.context });
      await e.restart({ afterBrowserQuit: async () => {
        report.cacheAfterShutdown = await readProfileStartupCaches(e.profile);
      }, beforeExtensionProbe: async launch => {
        report.afterPid = launch.processId;
        report.firstNavigation = await navigate(e, f.http, `${f.http.origin}/protected#cold%2Ffragment`);
      } });
      report.registryAfter = await readOwnedAddonRegistry(e, [f.id, e.id]);
      e.phase = 'empty-peer-native-dnr-read';
      // Read the native UUID preference without invoking any helper DNR API.
      await e.driver.setContext('chrome');
      try { report.helperUuidAfter = await e.driver.executeScript(id => JSON.parse(Services.prefs.getStringPref('extensions.webextensions.uuids'))[id], f.id); }
      finally { await e.driver.setContext('content'); }
      report.api = await readApi(e.probe);
      await e.driver.setContext('chrome');
      try {
        report.geckoDnrMessages = await e.driver.executeScript(() =>
          Services.console.getMessageArray().map(message => message.message)
            .filter(message => /DNRStore|DNR startupCache/i.test(message)).slice(-20));
      } finally { await e.driver.setContext('content'); }
      if (!report.api.success) {
        report.afterFailureUsage = (await e.probe.evaluate(() => browser.storage.local.get('dailyRuleUsage'))).dailyRuleUsage;
        report.diagnostics = await e.probe.evaluate(() => browser.runtime.sendMessage({ type: 'diagnostics:getReport' }));
        requireEmptyPeerEvidence(report);
      }
      e.phase = 'empty-peer-rule-edit';
      const current = await e.state();
      report.edit = await send(e.probe, 'rules:update', { ruleId: 1291, assignmentListId: 'general',
        blockURL: `${f.http.origin}/edited`, redirectURL: '', assignment: basicPayload('').assignment,
        expectedGeneration: current.rulesGeneration ?? null, expectedRevision: current.ruleRevisions?.[1291] ?? null,
        expectedListRevisions: current.ruleListRevisions || {} });
      assert.equal(report.edit.success, true, JSON.stringify(report.edit));
      await poll(() => e.probe.evaluate(() => browser.declarativeNetRequest.getDynamicRules()),
        rules => rules.some(rule => JSON.stringify(rule.condition).includes('/edited')), 'edited native DNR condition');
      report.editedNavigation = await navigate(e, f.http, `${f.http.origin}/edited#edited%2Ffragment`);
      const released = await e.newPage(`${f.http.origin}/protected?released`);
      assert.equal(await released.text('h1'), 'BD navigation fixture');
      report.oldDestination = { status: f.http.requests.findLast(row => row.path === '/protected')?.status };
      report.afterUsage = (await e.state()).dailyRuleUsage;
      report.diagnostics = await e.probe.evaluate(() => browser.runtime.sendMessage({ type: 'diagnostics:getReport' }));
      requireEmptyPeerEvidence(report);
    } finally {
      await writeFile(path.join(e.config.output, 'empty-peer-evidence.json'), JSON.stringify(report, null, 2));
    }
  }
}];

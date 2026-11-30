import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createDnrStartupProbe, measurementEnvironment } from './dnr-readiness.mjs';
import { observeDnrReadiness } from './dnr-readiness-observer.mjs';

export const dnrReadinessScenarios = [{
  id: '66', persistent: true,
  title: 'cold process DNR navigation is measured before the first extension UI',
  async prepare(e) {
    e.dnrStartupProbe = createDnrStartupProbe();
    e.config.fixtureHtml = url => e.dnrStartupProbe.htmlFor(url);
  },
  async run(e) {
    const probe = e.dnrStartupProbe;
    const report = { schemaVersion: 2, scenario: '66', scope: 'Firefox Desktop persistent process restart; first probe after WebDriver attachment, before extension UI; not earliest restored-tab traffic',
      version: e.manifest.version, environment: measurementEnvironment(),
      browser: e.result.browser.browserVersion, beforePid: e.result.browser['moz:processID'],
      postHttpBlocks: [], stage: 'positive control' };
    assert.ok(Number.isInteger(report.beforePid) && report.beforePid > 0, 'original native Firefox PID');
    const marker = probe.token;
    try {
      const reachable = await e.newPage(probe.urls.reachable);
      assert.equal(await reachable.evaluate(() => document.documentElement.dataset.dnrFixture), marker);
      await e.seed({ rules: [{ id: 991, blockURL: probe.host, redirectURL: '', category: 'social', isWhitelist: false,
        assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] }] });
      const options = await e.openOptions(); await e.reconcile(options);
      await e.assertBlocked(probe.urls.target, 'always');
      await e.probe.evaluate(async token => browser.storage.local.set({ __bdDnrStartupMarker: token }), marker);
      report.stage = 'cold restart before UI';
      await e.restart({ beforeExtensionProbe: async launch => {
        report.launchedAt = launch.launchedAt;
        report.afterPid = launch.processId;
        assert.ok(Number.isInteger(report.afterPid) && report.afterPid > 0, 'new native Firefox PID');
        assert.notEqual(report.afterPid, report.beforePid, 'new Firefox process');
        probe.startColdLaunch(report.launchedAt);
        const observationFloorAt = Date.now();
        const page = await e.newPage();
        report.dnr = await observeDnrReadiness({ probe, extensionOrigin: e.baseUrl, observationFloorAt,
          postHttpBlocks: report.postHttpBlocks,
          readDocument: () => page.evaluate(() => ({ url: location.href, documentOrigin: performance.timeOrigin })),
          navigateControl: () => e.command('browsingContext.navigate', {
            context: page.context, url: probe.urls.control, wait: 'none'
          }) });
        report.stage = 'native DNR observed before extension UI';
      } });
      assert.equal(await e.probe.evaluate(async () =>
        (await browser.storage.local.get('__bdDnrStartupMarker')).__bdDnrStartupMarker), marker,
      'same persistent profile and installation');
      report.stage = 'complete';
    } finally {
      report.partial = probe.snapshot();
      await writeFile(path.join(e.config.output, 'cold-startup-dnr-measurement.json'), JSON.stringify(report, null, 2) + '\n');
    }
  }
}];

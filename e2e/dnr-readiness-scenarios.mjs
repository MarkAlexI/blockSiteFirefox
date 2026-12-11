import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createDnrStartupProbe, measurementEnvironment } from './dnr-readiness.mjs';
import { observeDnrReadiness } from './dnr-readiness-observer.mjs';

export const dnrReadinessScenarios = [{
  id: '66', persistent: true,
  title: 'the first cold Firefox navigation before extension UI is blocked before reaching HTTP',
  async prepare(e) {
    e.dnrStartupProbe = createDnrStartupProbe();
    e.config.fixtureHtml = url => e.dnrStartupProbe.htmlFor(url);
    e.config.restoreSessionOnStartup = process.env.BD_DNR_SESSION_RESTORE === '1';
  },
  async run(e) {
    const probe = e.dnrStartupProbe;
    const restore = e.config.restoreSessionOnStartup;
    const report = { schemaVersion: 3, scenario: '66', mode: restore ? 'session-restore' : 'webdriver-navigation',
      scope: restore ? 'Firefox Desktop persistent process restart; native restore of one ordinary HTTP tab before extension UI'
        : 'Firefox Desktop persistent process restart; first navigation after WebDriver attachment and before extension UI',
      version: e.manifest.version, environment: measurementEnvironment(),
      browser: e.result.browser.browserVersion, beforePid: e.result.browser['moz:processID'],
      stage: 'positive control' };
    assert.ok(Number.isInteger(report.beforePid) && report.beforePid > 0, 'original native Firefox PID');
    const marker = probe.token;
    let firstNavigationError;
    try {
      const reachable = await e.newPage(probe.urls.reachable);
      assert.equal(await reachable.evaluate(() => document.documentElement.dataset.dnrFixture), marker);
      await e.seed({ rules: [{ id: 991, blockURL: probe.host, redirectURL: '', category: 'social', isWhitelist: false,
        assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] }] });
      const options = await e.openOptions(); await e.reconcile(options);
      await e.assertBlocked(probe.urls.target, 'always');
      assert.equal(probe.snapshot().allowedRequests.length, 0, 'warm block must happen before HTTP');
      const before = await e.state();
      const installed = before.dnr.filter(rule => rule.id === 991);
      assert.equal(installed.length, 1, 'production blocking rule installed before shutdown');
      await e.probe.evaluate(async token => browser.storage.local.set({ __bdDnrStartupMarker: token }), marker);
      const control = restore ? await e.newPage(probe.urls.control) : null;
      report.stage = 'cold restart before UI';
      await e.restart({
        beforeBrowserQuit: restore ? async () => {
          await e.keepOnlyTab(control);
          assert.deepEqual(await e.driver.getAllWindowHandles(), [control.context], 'only the HTTP control tab can restore');
          assert.equal(await control.url(), probe.urls.control);
        } : null,
        afterBrowserQuit: restore ? () => probe.startColdLaunch(Date.now()) : null,
        beforeExtensionProbe: async launch => {
          report.launchedAt = launch.launchedAt;
          report.driverAttachedAt = launch.driverAttachedAt;
          report.afterPid = launch.processId;
          assert.ok(Number.isInteger(report.afterPid) && report.afterPid > 0, 'new native Firefox PID');
          assert.notEqual(report.afterPid, report.beforePid, 'new Firefox process');
          if (!restore) probe.startColdLaunch(report.launchedAt);
          const observationFloorAt = Date.now();
          const page = restore ? e.pageForContext(await e.driver.getWindowHandle()) : await e.newPage();
          const navigateControl = restore ? undefined : () => e.command('browsingContext.navigate', {
            context: page.context, url: probe.urls.control, wait: 'none'
          });
          try {
            report.dnr = await observeDnrReadiness({ probe, extensionOrigin: e.baseUrl, observationFloorAt, requireFirst: true,
              readDocument: () => page.evaluate(() => ({ url: location.href, documentOrigin: performance.timeOrigin })),
              navigateControl });
          } catch (error) {
            // Preserve the early HTTP verdict while checking the retained
            // profile and its installed rule after the observation ends.
            if (!probe.snapshot().allowedRequests.length) throw error;
            firstNavigationError = error;
            report.firstNavigationError = error.message;
          } finally {
            report.preUi = probe.snapshot();
          }
          const first = report.preUi.attempts[0];
          assert.ok(first && first.documentOrigin >= report.launchedAt, 'the first document belongs to the new process');
          report.firstProbeBeforeDriverAttachment = first.at < report.driverAttachedAt;
          report.stage = 'first navigation observed before extension UI';
        }
      });
      const after = await e.state(['__bdDnrStartupMarker']);
      assert.equal(after.__bdDnrStartupMarker, marker, 'same persistent profile and installation');
      assert.deepEqual(after.rules, before.rules, 'saved rule retained after restart');
      assert.deepEqual(after.dnr.filter(rule => rule.id === 991), installed, 'native DNR readback after the observation');
      report.retainedRule = true;
      if (firstNavigationError) {
        const beforeWarm = probe.snapshot().reachable.length;
        await e.assertBlocked(probe.urls.reachable, 'always');
        assert.equal(probe.snapshot().reachable.length, beforeWarm, 'warm block after restart must stop the request');
        report.warmBlockAfterRestart = true;
        report.stage = 'first navigation reached HTTP before extension UI';
        throw firstNavigationError;
      }
      report.stage = 'complete';
    } finally {
      report.partial = probe.snapshot();
      await writeFile(path.join(e.config.output, 'cold-startup-dnr-measurement.json'), JSON.stringify(report, null, 2) + '\n');
    }
  }
}];

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import firefox from 'selenium-webdriver/firefox.js';
import { assignment, poll, equalEventually } from './fixtures.mjs';
import { readFocusRestartSnapshot, requireFocusRestartState, requireFocusRestartCompletion,
  readFocusRestartViews, requireFocusOfflineRecovery, requireFocusProcessCycle } from './focus-restart-evidence.mjs';
import { installFocusCompletionObserver, readFocusCompletionObserver, removeFocusCompletionObserver } from './upgrade-focus-completion.mjs';

async function parent(e, fn) {
  await e.driver.setContext(firefox.Context.CHROME);
  try { return await e.driver.executeScript(fn, e.id); }
  finally { await e.driver.setContext(firefox.Context.CONTENT); }
}
const protectedIds = state => state.dnr.map(rule => rule.id).sort((a, b) => a - b);
const preservedCredentials = credentials => Object.fromEntries(
  ['isPro', 'licenseKey', 'installationDate', 'isLegacyUser'].map(key => [key, credentials[key]]));

export const focusRestartScenarios = [{
  id: '134', persistent: true,
  title: 'Manual Hardcore Focus survives a full process restart before UI, completes at its original alarm once and stays completed after another restart',
  async run(e) {
    const token = randomUUID(), focusHost = 'focus-restart.bd-e2e.test', basicHost = 'basic-restart.bd-e2e.test';
    const focusUrl = suffix => `http://${focusHost}/${token}/${suffix}`;
    const basicUrl = `http://${basicHost}/${token}/after-completion`;
    const rule = (id, blockURL, assignments) => ({ id, blockURL, redirectURL: '', category: 'social',
      isWhitelist: false, assignments });
    await e.seed({ rules: [
      rule(21, 'unused-restart-budget.bd-e2e.test', [assignment(), assignment('list-1')]),
      rule(22, focusHost, [{ ...assignment('list-1'), blockingMode: 'always', dailyLimit: null }]),
      rule(23, basicHost, [{ ...assignment(), blockingMode: 'always', dailyLimit: null }])
    ], rawUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null } });
    const options = await e.openOptions(); await e.reconcile(options); // Setup, before either restart.
    const beforeStart = await e.state();
    assert.deepEqual(protectedIds(beforeStart), [23]);
    const control = await e.newPage(focusUrl('allowed-before-focus'));
    assert.equal(await control.url(), focusUrl('allowed-before-focus'));
    assert.equal(e.events.filter(event => event.url === focusUrl('allowed-before-focus') && event.status === 200).length, 1,
      'positive HTTP control reached the same Focus-only host');
    const popup = await e.openPopup();
    await popup.fill('#focus-duration', '2');
    await popup.click('#focus-hardcore-mode'); await popup.click('#start-focus-btn');
    await equalEventually(async () => protectedIds(await e.state()), [21, 22, 23], 'manual UI start installed Focus DNR');
    await e.probe.evaluate(async token => {
      await browser.storage.local.set({ __bdFocusRestartMarker: token });
      await browser.storage.session.set({ __bdFocusRestartSession: token });
    }, token);
    const evidence = e.result.focusRestart = { schemaVersion: 1, token,
      scope: 'persistent full Firefox process restart; passive native state before extension UI; manual Popup reader start' };
    const read = () => parent(e, readFocusRestartSnapshot);
    evidence.before = await read();
    requireFocusRestartState(evidence.before, evidence.before, { active: true });
    assert.deepEqual(evidence.before.dailyRuleUsage, beforeStart.dailyRuleUsage, 'starting Focus did not spend inactive budgets');
    assert.deepEqual(evidence.before.session, { __bdFocusRestartSession: token });
    evidence.credentialsBefore = preservedCredentials(beforeStart.credentials);
    let observerInstalled = false;
    try {
      await e.restart({ beforeExtensionProbe: async launch => {
        // No packaged view, runtime message, reconcile or seed precedes this.
        await parent(e, installFocusCompletionObserver); observerInstalled = true;
        evidence.activeLaunch = launch;
        evidence.restored = await poll(read, state => {
          try { requireFocusRestartState(evidence.before, state, { active: true, restarted: true }); return true; }
          catch { return false; }
        }, 'unconditional active Hardcore restoration before extension UI');
        requireFocusRestartState(evidence.before, evidence.restored, { active: true, restarted: true });
      } });
      assert.deepEqual(preservedCredentials((await e.state()).credentials), evidence.credentialsBefore);
      const restoredOptions = await e.openOptions(), restoredPopup = await e.openPopup();
      await equalEventually(() => restoredOptions.evaluate(() =>
        getComputedStyle(document.querySelector('#focus-session-banner')).display !== 'none'), true, 'Options shows restored Focus');
      await equalEventually(() => restoredPopup.evaluate(() =>
        getComputedStyle(document.querySelector('#focus-active-view')).display !== 'none'), true, 'Popup shows restored Focus');
      evidence.afterReaders = await read();
      requireFocusRestartState(evidence.before, evidence.afterReaders, { active: true, restarted: true });
      await e.assertBlocked(focusUrl('blocked-after-restart'), 'focus');
      assert.equal(e.events.filter(event => event.url === focusUrl('blocked-after-restart')).length, 0,
        'Focus blocks the real navigation before the origin receives it');
      // Poll native storage and the actual alarm delivery. Do not send Stop,
      // shorten the deadline, advance Date or trigger the completion handler.
      evidence.completed = await poll(async () => ({ state: await read(),
        deliveries: await parent(e, readFocusCompletionObserver) }), value => {
        try { requireFocusRestartCompletion(evidence.before, value.state, value.deliveries); return true; }
        catch { return false; }
      }, 'natural original Focus deadline and one native completion',
      Math.max(0, evidence.before.focusSession.focusEndTime - Date.now()) + 15_000);
      requireFocusRestartCompletion(evidence.before, evidence.completed.state, evidence.completed.deliveries);
      const allowed = await e.newPage(focusUrl('allowed-after-completion'));
      assert.equal(await allowed.url(), focusUrl('allowed-after-completion'));
      assert.equal(e.events.filter(event => event.url === focusUrl('allowed-after-completion') && event.status === 200).length, 1);
      await e.assertBlocked(basicUrl);
      assert.equal(e.events.filter(event => event.url === basicUrl).length, 0, 'Basic protection survives Focus completion');
      await parent(e, removeFocusCompletionObserver); observerInstalled = false;
      await e.restart({ beforeExtensionProbe: async launch => {
        await parent(e, installFocusCompletionObserver); observerInstalled = true;
        evidence.completedLaunch = launch;
        evidence.afterSecondRestart = await poll(read, state => {
          try { requireFocusRestartState(evidence.before, state, { active: false, restarted: true }); return true; }
          catch { return false; }
        }, 'completed Focus stays completed before extension UI on a second restart');
        assert.notEqual(evidence.afterSecondRestart.processId, evidence.completed.state.processId);
      } });
      const finalOptions = await e.openOptions(), finalPopup = await e.openPopup();
      await equalEventually(() => finalOptions.evaluate(() =>
        getComputedStyle(document.querySelector('#focus-session-banner')).display === 'none'), true, 'Options clears completed Focus');
      await equalEventually(() => finalPopup.evaluate(() =>
        getComputedStyle(document.querySelector('#focus-active-view')).display === 'none'), true, 'Popup clears completed Focus');
      evidence.final = await read();
      requireFocusRestartState(evidence.before, evidence.final, { active: false, restarted: true });
      assert.deepEqual(preservedCredentials((await e.state()).credentials), evidence.credentialsBefore);
      evidence.secondProcessDeliveries = await parent(e, readFocusCompletionObserver);
      assert.deepEqual(evidence.secondProcessDeliveries, [], 'restart did not deliver or count a second completion');
    } finally {
      evidence.requests = e.events.filter(event => event.url?.includes(token));
      if (observerInstalled) await parent(e, removeFocusCompletionObserver);
    }
  }
}, {
  id: '135', persistent: true, nativeDesktop: true,
  title: 'Manual Hardcore Focus expires while Firefox is fully closed and is recovered once before extension UI',
  async run(e) {
    // Firefox 128 needs an owned live window reference after Focus cleanup.
    // Bind the ordinary startup tab only after the passive pre-reader checks.
    e.config.referenceContextForTabs = true;
    const token = randomUUID(), focusHost = 'focus-offline.bd-e2e.test', basicHost = 'basic-offline.bd-e2e.test';
    const focusUrl = phase => `http://${focusHost}/${token}/${phase}`;
    const basicUrl = `http://${basicHost}/${token}/basic-after-recovery`;
    const rule = (id, blockURL, assignments) => ({ id, blockURL, redirectURL: '', category: 'social', isWhitelist: false, assignments });
    const evidence = e.result.focusOffline = { schemaVersion: 1, token,
      scope: 'persistent normal Firefox process quit across a real deadline; passive pre-reader startup recovery; no alarm persistence assumed' };
    const read = () => parent(e, readFocusRestartSnapshot);
    const readBeforeUI = async () => ({ ...await read(), extensionPages: await parent(e, readFocusRestartViews) });
    await e.seed({ rules: [
      rule(21, 'unused-offline-budget.bd-e2e.test', [assignment(), assignment('list-1')]),
      rule(22, focusHost, [{ ...assignment('list-1'), blockingMode: 'always', dailyLimit: null }]),
      rule(23, basicHost, [{ ...assignment(), blockingMode: 'always', dailyLimit: null }])
    ], rawUsage: { version: 2, usageSeconds: { '21:general': 123, '21:list-1': 43 },
      usageRemaindersMs: { '21:general': 417, '21:list-1': 991 }, lastSample: null } });
    const options = await e.openOptions(); await e.reconcile(options);
    const beforeStart = await e.state();
    assert.deepEqual(protectedIds(beforeStart), [23]);
    evidence.credentialsBefore = preservedCredentials(beforeStart.credentials);
    const allowed = await e.newPage(focusUrl('allowed-before-focus'));
    assert.equal(await allowed.url(), focusUrl('allowed-before-focus'));
    assert.equal(e.events.filter(event => event.url === focusUrl('allowed-before-focus') && event.status === 200).length, 1);
    const popup = await e.openPopup();
    await popup.fill('#focus-duration', '1');
    await popup.click('#focus-hardcore-mode'); await popup.click('#start-focus-btn');
    await equalEventually(async () => protectedIds(await e.state()), [21, 22, 23], 'manual Focus installs native DNR');
    await e.assertBlocked(focusUrl('blocked-before-quit'), 'focus');
    assert.equal(e.events.filter(event => event.url === focusUrl('blocked-before-quit')).length, 0);
    await e.probe.evaluate(async token => {
      await browser.storage.local.set({ __bdFocusRestartMarker: token });
      await browser.storage.session.set({ __bdFocusRestartSession: token });
    }, token);
    evidence.before = await read();
    requireFocusRestartState(evidence.before, evidence.before, { active: true });
    assert.deepEqual(evidence.before.dailyRuleUsage, beforeStart.dailyRuleUsage);
    assert.deepEqual(evidence.before.session, { __bdFocusRestartSession: token });
    let observerInstalled = false;
    const restart = async (before, crossDeadline, accept) => {
      const cycle = { profile: before.profile };
      await e.restart({
        beforeBrowserQuit: async () => {
          assert.equal((await e.driver.getCapabilities()).get('moz:processID'), before.processId);
          cycle.quitStartedAt = Date.now();
        },
        afterBrowserQuit: async () => {
          const absent = await poll(async () => {
            try { process.kill(before.processId, 0); return false; }
            catch (error) { if (error.code === 'ESRCH') return true; throw error; }
          }, value => value === true, 'owned Firefox process fully exited after normal quit', 5000);
          cycle.exit = { pid: before.processId, absent, observedAt: Date.now() };
          if (crossDeadline) assert.ok(cycle.exit.observedAt < evidence.before.focusSession.focusEndTime,
            'the deadline must not expire before the browser exits');
          const closedMs = crossDeadline ? Math.max(8000,
            evidence.before.focusSession.focusEndTime + 1000 - cycle.exit.observedAt) : 8000;
          await new Promise(resolve => setTimeout(resolve, closedMs));
        },
        beforeExtensionProbe: async launch => {
          cycle.launch = launch;
          await parent(e, installFocusCompletionObserver); observerInstalled = true;
          const state = await poll(readBeforeUI, state => {
            evidence.lastObservation = { cycle, state };
            try { accept(state, cycle); return true; }
            catch (error) { evidence.lastPendingAssertion = String(error); return false; }
          }, 'completed Focus and exact state before the first extension reader');
          accept(state, cycle);
          cycle.restored = state;
          const tree = await e.command('browsingContext.getTree', { maxDepth: 0 });
          const reference = tree.contexts.find(context => !context.url.startsWith('moz-extension:'));
          assert.ok(reference?.context, 'a live ordinary startup tab anchors the first BiDi reader');
          cycle.readerReference = { context: reference.context, url: reference.url };
          e.probe = e.pageForContext(reference.context);
        }
      });
      return cycle;
    };
    const readers = async () => {
      const options = await e.openOptions(), popup = await e.openPopup();
      await equalEventually(() => options.evaluate(() =>
        getComputedStyle(document.querySelector('#focus-session-banner')).display === 'none'), true, 'Options clears expired Focus');
      await equalEventually(() => popup.evaluate(() =>
        getComputedStyle(document.querySelector('#focus-active-view')).display === 'none'), true, 'Popup reader clears expired Focus');
      const state = await read();
      requireFocusRestartState(evidence.before, state, { active: false, restarted: true });
      assert.deepEqual(preservedCredentials((await e.state()).credentials), evidence.credentialsBefore);
      return state;
    };
    try {
      evidence.expiryCycle = await restart(evidence.before, true, (state, cycle) =>
        requireFocusOfflineRecovery(evidence.before, state, cycle));
      evidence.afterReaders = await readers();
      const released = await e.newPage(focusUrl('allowed-after-recovery'));
      assert.equal(await released.url(), focusUrl('allowed-after-recovery'));
      assert.equal(e.events.filter(event => event.url === focusUrl('allowed-after-recovery') && event.status === 200).length, 1);
      await e.assertBlocked(basicUrl);
      assert.equal(e.events.filter(event => event.url === basicUrl).length, 0, 'Basic protection blocks before the origin');
      evidence.firstProcessLateDeliveries = await parent(e, readFocusCompletionObserver);
      assert.deepEqual(evidence.firstProcessLateDeliveries, [], 'no late completion callback after native recovery observation');
      await parent(e, removeFocusCompletionObserver); observerInstalled = false;
      evidence.completedCycle = await restart(evidence.afterReaders, false, (state, cycle) => {
        requireFocusRestartState(evidence.before, state, { active: false, restarted: true });
        requireFocusProcessCycle(evidence.afterReaders, state, cycle);
      });
      evidence.final = await readers();
      evidence.secondProcessLateDeliveries = await parent(e, readFocusCompletionObserver);
      assert.deepEqual(evidence.secondProcessLateDeliveries, [], 'another process and both readers do not replay completion');
    } finally {
      evidence.requests = e.events.filter(event => event.url?.includes(token));
      if (observerInstalled) await parent(e, removeFocusCompletionObserver);
    }
  }
}];

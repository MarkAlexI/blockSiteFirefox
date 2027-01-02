import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { delay, poll } from './fixtures.mjs';
import { expectedVersion } from './target-version.mjs';
import { dailyLimitPatchUpgradeBaseline, dailyLimitBfcacheUpgradeBaseline, readUpgradeBaseline } from './prepare-upgrade-baseline.mjs';
import { upgradeTimezone } from './version-upgrade.mjs';
import { installUpgradeObserver, readUpgradeObserver, removeUpgradeObserver, firefoxUpgradeIdentity } from './upgrade-probes.mjs';
import { installFocusCompletionObserver, readFocusCompletionObserver, removeFocusCompletionObserver } from './upgrade-focus-completion.mjs';
import { parent, readColdDailyState } from './daily-limit-upgrade.mjs';
import { dailyKey, dailyBudgetMs, spentMs, owners, deadline, blocked, assertHiddenBudget, assertResumedBudget,
  assertActiveBudget, assertNaturalDailyExpiry } from './daily-limit-upgrade-evidence.mjs';
import { installDailyHistoryObserver, readDailyHistoryObserver, removeDailyHistoryObserver } from './daily-limit-bfcache-observer.mjs';
import { classifyHistory, assertPausedSegment, assertUpgradeHop } from './daily-limit-bfcache-evidence.mjs';
import { startNavigationCacheFixture } from './navigation-cache-fixture.mjs';
import { assertPassiveNavigation } from './passive-upgrade.mjs';

const historyState = () => ({ ...window.__bdDailyHistory, path: location.pathname,
  visibility: document.visibilityState, focused: document.hasFocus(), draft: document.querySelector('#draft')?.value,
  events: JSON.parse(sessionStorage.getItem('bd-daily-history') || '[]') });

export const dailyLimitBfcacheScenarios = [
  {kind:'control', baseline:dailyLimitPatchUpgradeBaseline},
  {kind:'update', baseline:dailyLimitPatchUpgradeBaseline},
  {kind:'update', baseline:dailyLimitBfcacheUpgradeBaseline, suffix:'-from-5.8.1'},
  {kind:'update', baseline:dailyLimitPatchUpgradeBaseline, intermediate:dailyLimitBfcacheUpgradeBaseline, suffix:'-chain-5.8.0-5.8.1'}
].map(({kind, baseline, intermediate, suffix=''}) => ({
  id: '67-daily-bfcache-' + kind + suffix, upgrade: true, persistent: true, nativeDesktop: true, timeout: 120000,
  title: 'native Daily Limit BFCache: ' + kind + suffix,
  prepare: async e => {
    assert.ok(!process.env.BD_SIGNED_XPI, 'requires unsigned development packages');
    e.upgradeBaseline = await readUpgradeBaseline(undefined, baseline);
    e.config.extensionSource = e.upgradeBaseline.runtime;
    e.config.expectedVersion = baseline.fromVersion;
    if (intermediate) e.intermediateUpgrade = await readUpgradeBaseline(undefined, intermediate);
    e.config.verificationVersions = [baseline.fromVersion, ...(intermediate ? [intermediate.fromVersion] : []), expectedVersion];
    e.timezone = upgradeTimezone();
  },
  run: async e => {
    const current = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
    const server = await startNavigationCacheFixture(); e.navigationFixture = server;
    const A = server.origin + '/cache/history/daily-a', B = server.origin + '/cache/history/daily-b';
    const evidence = { kind, from: baseline.fromVersion, to: kind === 'update' ? expectedVersion : baseline.fromVersion,
      phases: [], expiry: [], upgradeHops: [], rawObserverCleanup: 'INCONCLUSIVE (no native listener inspector)' };
    const cold = () => parent(e, readColdDailyState, e.id);
    const active = () => poll(cold, s => owners(s).includes(dailyKey) && !!deadline(s), 'fresh native active deadline');
    const paused = () => poll(cold, s => owners(s).length === 0 && !deadline(s), 'native paused segment');
    const gets = url => server.requests.filter(r => r.url === url && r.method === 'GET').length;
    let keeper, page, upgradeObserver = false, alarmObserver = false, historyObserver = false;
    const alarmEvents = () => parent(e, readFocusCompletionObserver);
    const noViews = async url => {
      const {contexts} = await e.command('browsingContext.getTree', {maxDepth: 0});
      assert.deepEqual(contexts.map(c => [c.context,c.url]).sort(),
        [[keeper.context,'about:blank'],[page.context,url]].sort(), 'no extension view before passive gate');
    };
    const state = (url, since = 0) => poll(() => page.evaluate(historyState), d => d.path === new URL(url).pathname &&
      d.visibility === 'visible' && d.focused && d.events.some(x => x.type === 'pageshow' && x.token === d.token && x.at >= since), 'trusted foreground history document');
    const hold = async (name, before, ms) => {
      const end = Date.now() + ms;
      do {
        const snapshot = await cold();
        evidence.phases.push({name, snapshot});
        assertHiddenBudget(before, snapshot);
        await delay(250);
      } while (Date.now() < end);
    };
    const traversal = async (direction, url, original, allowEviction = false) => {
      const count = gets(url), started = Date.now();
      await page.evaluate(direction => history[direction](), direction);
      const result = await state(url, started);
      const outcome = classifyHistory(original, result, count, gets(url), {allowEviction});
      evidence.phases.push({ name: direction, url, started, result, outcome, getsBefore: count, getsAfter: gets(url) });
      return {result, started, outcome};
    };
    const assertPagehide = (original, later) => {
      const hide = later.events.findLast(x => x.type === 'pagehide' && x.token === original.token);
      assert.ok(hide?.trusted && hide.persisted, 'document entered BFCache via trusted pagehide');
    };
    const observe = async (url, reason = null) => {
      const p = await e.newPage(url);
      const result = {url, finalUrl: await p.url(), requests: server.requests};
      assertPassiveNavigation(result, e.baseUrl, reason, encodeURIComponent(A));
      return {...result, requests: result.requests.filter(r => r.url === url)};
    };
    try {
      await e.seed({ rules: [{ id: 751, blockURL: A, redirectURL: '', category: 'social', isWhitelist: false,
        assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'daily_limit',
          schedule: null, dailyLimit: {minutes: 1} }] }],
        rawUsage: {version: 2, usageSeconds: {[dailyKey]: 40}, usageRemaindersMs: {[dailyKey]: 417}, lastSample: null},
        showNotifications: false });
      await e.reconcile(e.probe);
      keeper = await e.newPage(); page = await e.newPage(A); await keeper.front();
      const {contexts} = await e.command('browsingContext.getTree', {maxDepth: 0});
      for (const c of contexts) if (![keeper.context,page.context].includes(c.context))
        await e.command('browsingContext.close', {context: c.context});
      e.probe = null; e.options = [];
      await noViews(A);
      await parent(e, installDailyHistoryObserver, e.id); historyObserver = true;
      evidence.seed = await cold();
      assert.equal(spentMs(evidence.seed), 40417);
      assertHiddenBudget(evidence.seed, evidence.seed);
      assert.ok(server.requests.some(r => r.url === A && r.method === 'GET' && r.status === 200));
      let started = Date.now(); await page.front();
      assertResumedBudget(evidence.seed, evidence.initial = await active(), started);
      await page.evaluate(() => { document.querySelector('#draft').value = 'retained A'; });
      const originalA = await state(A); evidence.originalA = originalA;
      await delay(2400); started = Date.now();
      await page.goto(B);
      const originalB = await state(B); evidence.originalB = originalB;
      assertPagehide(originalA, originalB);
      const frozen = evidence.frozen = await paused();
      assertPausedSegment(evidence.initial, frozen, started);
      await hold('frozen-before-update', frozen, 2000);
      if (kind === 'update') {
        evidence.identityBefore = await parent(e, firefoxUpgradeIdentity, e.id);
        assert.equal(evidence.identityBefore.version, baseline.fromVersion);
        assert.equal(evidence.identityBefore.temporary, false);
        await parent(e, installUpgradeObserver, e.id); upgradeObserver = true;
        const stages = [
          ...(intermediate ? [{ source: e.intermediateUpgrade.runtime, version: intermediate.fromVersion,
            receipt: e.intermediateUpgrade.receipt }] : []),
          { source: current, version: expectedVersion }
        ];
        const previousVersions = [];
        let before = evidence.identityBefore;
        let previousObservedAt = null;
        const beforeGetsA = gets(A), beforeGetsB = gets(B);
        for (const [index, stage] of stages.entries()) {
          const hop = { before, toVersion: stage.version, startedAt: Date.now(),
            pinnedCommit: stage.receipt?.commit ?? null, archiveSha256: stage.receipt?.sha256 ?? null };
          evidence.upgradeHops.push(hop);
          if (!index) evidence.updateStarted = hop.startedAt;
          previousVersions.push(before.version);
          await e.installUpdatedRuntime(stage.source, {deferProbe: true, targetVersion: stage.version});
          hop.events = await poll(() => parent(e, readUpgradeObserver), events =>
            events.length >= previousVersions.length, 'native onInstalled update hop ' + (index + 1));
          hop.observedAt = Date.now();
          hop.after = await parent(e, firefoxUpgradeIdentity, e.id);
          assertUpgradeHop({ ...hop, expectedPreviousVersions: previousVersions, previousObservedAt });
          const retainedB = hop.retainedB = await state(B);
          assert.equal(retainedB.token, originalB.token);
          assert.equal(retainedB.timeOrigin, originalB.timeOrigin);
          assert.equal(gets(A), beforeGetsA, 'frozen A must not be requested during installation');
          assert.equal(gets(B), beforeGetsB, 'foreground B must not be reloaded during installation');
          await noViews(B);
          hop.snapshot = await cold();
          assertHiddenBudget(frozen, hop.snapshot);
          evidence.events = hop.events;
          evidence.updateObserved = hop.observedAt;
          evidence.identityAfter = hop.after;
          before = hop.after;
          previousObservedAt = hop.observedAt;
          if (index < stages.length - 1) await hold('frozen-between-updates', frozen, 3000);
        }
        // Catch a late duplicate receipt after the second installation too.
        assert.deepEqual(await parent(e, readUpgradeObserver), evidence.events);
      } else {
        evidence.controlIdentity = await parent(e, firefoxUpgradeIdentity, e.id);
        assert.equal(evidence.controlIdentity.version, baseline.fromVersion);
      }
      await hold('frozen-after-fork', frozen, 3000);
      if (upgradeObserver) assert.deepEqual(await parent(e, readUpgradeObserver), evidence.events);
      const back = await traversal('back', A, originalA, kind === 'update');
      evidence.firstBackOutcome = back.outcome;
      const resumed = evidence.firstResume = await active();
      assertResumedBudget(frozen, resumed, back.started);
      await delay(1600);
      const forward = await traversal('forward', B, originalB);
      assertPagehide(back.result, forward.result);
      const secondFrozen = evidence.secondFrozen = await paused();
      assertPausedSegment(resumed, secondFrozen, forward.started);
      await hold('frozen-on-forward', secondFrozen, 1500);
      const secondBack = await traversal('back', A, back.result);
      const secondResume = evidence.secondResume = await active();
      assertResumedBudget(secondFrozen, secondResume, secondBack.started);
      await delay(1600); started = Date.now(); await e.command('browsingContext.activate', {context: keeper.context});
      const hiddenState = await poll(() => page.evaluate(historyState), d => d.visibility === 'hidden', 'native tab hide after restore');
      assert.equal(hiddenState.visibility,'hidden');
      assert.equal(hiddenState.token,secondBack.result.token);
      const hide = hiddenState.events.findLast(x => x.type === 'visibilitychange' && x.token === hiddenState.token);
      assert.ok(hide?.trusted && hide.visibility === 'hidden' && hide.at >= started);
      evidence.hiddenState = hiddenState;
      const hidden = evidence.hidden = await paused();
      assertPausedSegment(secondResume, hidden, started);
      await hold('hidden-after-restore', hidden, 1500);
      started = Date.now(); await e.command('browsingContext.activate', {context: page.context});
      const shown = await state(A); evidence.shown = shown;
      const show = shown.events.findLast(x => x.type === 'visibilitychange' && x.token === shown.token);
      assert.ok(show?.trusted && show.visibility === 'visible' && show.at >= started);
      assert.equal(shown.token, hiddenState.token);
      const finalResume = evidence.finalResume = await active();
      assertResumedBudget(hidden, finalResume, started);
      await parent(e, installFocusCompletionObserver, {id: e.id, names: ['daily_limit_deadline']}); alarmObserver = true;
      const due = deadline(finalResume).scheduledTime;
      const confirmed = await poll(async () => {
        const events = await alarmEvents(), snapshot = await cold();
        evidence.expiry.push(snapshot);
        assertActiveBudget(finalResume, snapshot, due);
        return {events, snapshot};
      }, ({events,snapshot}) => events.length > 0 && spentMs(snapshot) >= dailyBudgetMs &&
        blocked(snapshot) && !deadline(snapshot), 'native expiry after BFCache without repair',
      Math.max(0,due-Date.now())+15000);
      evidence.exhausted = confirmed.snapshot; evidence.deadlineEvents = confirmed.events;
      assertNaturalDailyExpiry({before: finalResume, exhausted: evidence.exhausted,
        deadlineEvents: evidence.deadlineEvents, latestDeadline: due});
      evidence.firstBlocked = await observe(A + '?after-expiry=1', 'daily_limit');
      evidence.firstAllowed = await observe(server.origin + '/cache/history/daily-control');
      assert.deepEqual(await alarmEvents(), evidence.deadlineEvents, 'no duplicate native deadline');
      if (upgradeObserver) assert.deepEqual(await parent(e, readUpgradeObserver), evidence.events, 'no duplicate late native update');
    } finally {
      evidence.network = server.requests;
      try {
        try { if (alarmObserver) { evidence.allDeadlineEvents = await alarmEvents(); await parent(e, removeFocusCompletionObserver); } }
        finally { if (upgradeObserver) await parent(e, removeUpgradeObserver); }
      } finally {
        try { if (historyObserver) evidence.activity = await parent(e, readDailyHistoryObserver); }
        finally { if (historyObserver) await parent(e, removeDailyHistoryObserver); }
        e.navigationFixture = null;
        await server.close();
        e.result.dailyLimitBfcache = evidence;
        await writeFile(path.join(e.config.output,'daily-limit-bfcache.json'), JSON.stringify(evidence,null,2)+'\n');
      }
    }
  }
}));

import assert from 'node:assert/strict';
import { openToolbarPopup, toolbarCount, until } from './popup-probes.mjs';
import { nativeCloseInput } from './close-native-input.mjs';
import { requirePopupReopenEvidence, semanticReopenDnr } from './popup-reopen-evidence.mjs';

export function observePopupReopenToggle(view) {
  view.__bdReopenToggleTrusted = null;
  // Popup rendering can replace the button while native input settles.
  // Observe the first matching click on the stable document, including false.
  const recordClick = event => {
    if (!event.target?.closest?.('.rule-toggle-popup')) return;
    view.__bdReopenToggleTrusted = event.isTrusted;
    view.document.removeEventListener('click', recordClick, true);
  };
  view.document.addEventListener('click', recordClick, true);
}

async function closePage(e, page) {
  if (typeof page.close === 'function') await page.close();
  else await e.command('browsingContext.close', { context: page.context });
  // Retired pages are no longer screenshot targets in fixture teardown.
  e.options = e.options.filter(item => item !== page);
}
async function optionsIdentity(page, afterCycle, previousToken = null) {
  return page.evaluate(({ afterCycle, previousToken }) => {
    window.__bdReopenOptionsToken ||= crypto.randomUUID();
    const api = globalThis.browser || chrome;
    return { token: window.__bdReopenOptionsToken, timeOrigin: performance.timeOrigin, afterCycle,
      ...(previousToken ? { previousToken, previousAbsent: !api.extension.getViews({ type: 'tab' })
        .some(view => view.__bdReopenOptionsToken === previousToken) } : {}) };
  }, { afterCycle, previousToken });
}
const renderedRows = view => view.evaluate(v => [...v.document.querySelectorAll('.rule[data-rule-id]')]
  .filter(row => row.dataset.ruleId !== 'null')
  .map(row => ({ id: Number(row.dataset.ruleId), url: row.querySelector('input')?.value,
    pressed: row.querySelector('.rule-toggle-popup')?.getAttribute('aria-pressed') })));

export const popupReopenScenarios = [{
  id: '151', nativeToolbar: true, nativeDesktop: true, nativeKeyboard: true,
  tags: ['@native-popup-reopen', '@native-visibility'],
  title: 'twenty genuine toolbar Popup cycles and Options reopening preserve saved rule revisions and native blocking',
  async run(e) {
    const id = 151, url = 'popup-reopen.bd-e2e.test';
    const evidence = { schemaVersion: 1, scenario: '151', rule: { id, url }, cycles: [], options: [], navigation: [] };
    let input;
    try {
      await e.seed({ rules: [{ id, blockURL: url, redirectURL: '', category: 'social', isWhitelist: false,
        assignments: [{ listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null }] }] });
      let options = await e.openOptions(); await e.reconcile(options);
      // The automatic install page is setup UI, not an additional test host.
      await options.evaluate(async () => {
        const api = globalThis.browser || chrome;
        const current = await api.tabs.getCurrent(), ownOptions = api.runtime.getURL('options/options.html');
        for (const tab of await api.tabs.query({})) {
          if (tab.id !== current.id && tab.url === ownOptions) await api.tabs.remove(tab.id);
        }
      });
      input = await nativeCloseInput(e, options);
      evidence.inputBackend = input.evidence;
      evidence.blockedPage = await options.evaluate(() => (globalThis.browser || chrome).runtime.getURL('blocked.html'));
      const initial = await e.state();
      evidence.baseline = { revision: initial.ruleRevisions?.[id] ?? null,
        generation: initial.rulesGeneration ?? null, dnr: semanticReopenDnr(initial.dnr) };
      assert.ok(evidence.baseline.dnr.length > 0, 'enabled initial rule has real native DNR');
      evidence.options.push(await optionsIdentity(options, 0));
      let disabled = false;
      for (let cycle = 1; cycle <= 20; cycle++) {
        const before = await e.state(), popupViewsBefore = await toolbarCount(options);
        assert.equal(popupViewsBefore, 0);
        const popup = await openToolbarPopup(options);
        const expected = [{ id, url, pressed: String(!disabled) }];
        const rendered = await until(() => renderedRows(popup), rows => JSON.stringify(rows) === JSON.stringify(expected),
          'fresh native popup reflects the saved assignment');
        const popupViewsOpen = await toolbarCount(options);
        await popup.evaluate(observePopupReopenToggle);
        const toggleInput = await input.click(popup, '.rule-toggle-popup');
        disabled = !disabled;
        const state = await until(() => e.state(), state => state.rules.length === 1 &&
          state.rules[0].assignments[0].disabledByUser === disabled &&
          JSON.stringify(semanticReopenDnr(state.dnr)) === JSON.stringify(disabled ? [] : evidence.baseline.dnr),
        'one native UI toggle persists the rule and actual DNR');
        const toggleTrusted = await popup.evaluate(v => v.__bdReopenToggleTrusted);
        const close = { type: cycle % 5 === 0 ? 'options' : 'escape' };
        if (close.type === 'options') {
          close.input = await input.click(popup, '#options-link');
          await until(() => options.evaluate(async () =>
            (await (globalThis.browser || chrome).tabs.query({ active: true, currentWindow: true }))[0]?.url),
          value => value === new URL('options/options.html', evidence.blockedPage).href,
          'production Options link selects the native Options tab');
          close.optionsActive = true;
        } else close.input = await input.key('Escape');
        close.viewsAfter = await until(() => toolbarCount(options), count => count === 0, 'native popup document destroyed');
        const afterClose = await e.state(), rule = state.rules[0];
        evidence.cycles.push({ cycle, popupToken: popup.token, popupViewsBefore, popupViewsOpen, rendered,
          beforeRevision: before.ruleRevisions?.[id] ?? null, afterRevision: state.ruleRevisions?.[id] ?? null,
          beforeGeneration: before.rulesGeneration ?? null, afterGeneration: state.rulesGeneration ?? null,
          ruleId: rule.id, url: rule.blockURL, ruleCount: state.rules.length, assignmentCount: rule.assignments.length,
          disabled: rule.assignments[0].disabledByUser, savedAfterClose: afterClose.rules[0].assignments[0].disabledByUser,
          dnr: semanticReopenDnr(state.dnr), toggleInput, toggleTrusted, close });
        if (cycle <= 2) {
          const requested = `http://${url}/native-cycle-${cycle}`;
          const page = disabled ? await e.newPage(requested) : await e.assertBlocked(requested);
          const actual = await page.url();
          const heading = await until(() => page.evaluate(() => document.querySelector('h1')?.textContent || ''),
            text => Boolean(text), 'native navigation document ready');
          evidence.navigation.push({ cycle, requested, actual, heading });
          await closePage(e, page);
        }
        if (cycle % 5 === 0) {
          const previousToken = evidence.options.at(-1).token;
          await closePage(e, options);
          options = await e.openOptions();
          evidence.options.push(await optionsIdentity(options, cycle, previousToken));
        }
      }
      const final = await e.state(), rule = final.rules[0];
      evidence.final = { ruleCount: final.rules.length, assignmentCount: rule.assignments.length, ruleId: rule.id,
        url: rule.blockURL, disabled: rule.assignments[0].disabledByUser, revision: final.ruleRevisions?.[id] ?? null,
        generation: final.rulesGeneration ?? null, dnr: semanticReopenDnr(final.dnr) };
      evidence.summary = requirePopupReopenEvidence(evidence);
    } finally {
      try {
        if (e.result) e.result.popupReopenEvidence = evidence;
        if (e.testInfo) await e.testInfo.attach('native-popup-reopen', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
      } finally { await input?.close(); }
    }
  }
}];

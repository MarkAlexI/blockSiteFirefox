import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { installFreshInstallPopupProbe, readFreshInstallPopupProbe } from './fresh-install-popup-probe.mjs';
import { nativeTabWindow } from './native-tab-shortcut.mjs';
import { startNavigationHttpFixture } from './navigation-http-fixture.mjs';
import { openToolbarPopup, until } from './popup-probes.mjs';
import { createStartupGateRuntime } from './startup-gate-runtime.mjs';

const execute = promisify(execFile);
const draft = '.rule[data-rule-id="null"]';
const addButton = '#add-rule';
const input = draft + ' input:first-child';
const saveButton = draft + ' .save-btn';

async function sendNativeInput(windowId, ...args) {
  const active = await nativeTabWindow();
  assert.equal(active.active, BigInt(windowId).toString(), 'Input targets the owned Firefox window');
  const sentAt = Date.now();
  await execute('xdotool', args, { timeout: 3000 });
  return { sentAt, completedAt: Date.now() };
}

async function clickPopupControl(popup, selector, windowId) {
  let lastPoint, stableSince;
  const point = await until(async () => {
    const current = await popup.evaluate((view, selector) => {
      const control = view.document.querySelector(selector);
      if (!control) return null;
      control.scrollIntoView({ block: 'nearest' });
      const rect = control.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      if (!control.contains(view.document.elementFromPoint(x, y))) return null;
      return {
        x: Math.round((view.mozInnerScreenX + x) * view.devicePixelRatio),
        y: Math.round((view.mozInnerScreenY + y) * view.devicePixelRatio),
        hovered: control.matches(':hover'),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        origin: { x: view.mozInnerScreenX, y: view.mozInnerScreenY, dpr: view.devicePixelRatio },
        viewport: { width: view.innerWidth, height: view.innerHeight },
        disabled: control.disabled === true
      };
    }, selector);
    if (!current) { lastPoint = null; return null; }
    // The native panel can resize after inserting the draft. Track the actual
    // pointer target until the panel has settled, then issue a single click.
    if (current.x !== lastPoint?.x || current.y !== lastPoint?.y) {
      lastPoint = current;
      stableSince = Date.now();
      await sendNativeInput(windowId, 'mousemove', String(current.x), String(current.y));
    }
    return current.hovered && Date.now() - stableSince >= 300 ? current : null;
  }, Boolean, `Stable native Popup pointer target ${selector}`);
  return { ...point, ...await sendNativeInput(windowId, 'click', '1') };
}

// Record native input before filtering it to the two required controls. A
// missed Save must remain a failure, but the next artifact can distinguish
// wrong-target input, a missing pointer phase and an absent click entirely.
export function installFreshPopupInputJournal(view, { addButton, saveButton }) {
  view.__bdFirstPopupClicks = [];
  view.__bdFirstPopupPointerEvents = [];
  const describe = target => ({
    tag: target?.tagName || null, id: target?.id || null,
    className: typeof target?.className === 'string' ? target.className : null,
    row: target?.closest?.('.rule')?.dataset.ruleId ?? null
  });
  const identify = target => target?.closest?.(addButton) ? 'add' : target?.closest?.(saveButton) ? 'save' : null;
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) {
    view.addEventListener(type, event => {
      view.__bdFirstPopupPointerEvents.push({
        type, control: identify(event.target), trusted: event.isTrusted, at: Date.now(),
        target: describe(event.target), active: describe(view.document.activeElement),
        button: event.button, buttons: event.buttons, pointerType: event.pointerType ?? null,
        clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY
      });
    }, { capture: true });
  }
  // Retain the existing document-level acceptance oracle unchanged.
  view.document.addEventListener('click', event => {
    const control = identify(event.target);
    if (control) view.__bdFirstPopupClicks.push({ control, trusted: event.isTrusted, at: Date.now() });
  }, { capture: true });
  return { url: view.location.href, surface: view.document.body.dataset.popupSurface,
    rows: view.document.querySelectorAll('.rule[data-rule-id]').length, at: Date.now() };
}

export function readFreshPopupInputJournal(view, { input, saveButton }) {
  const doc = view.document, save = doc.querySelector(saveButton), field = doc.querySelector(input);
  const rect = save?.getBoundingClientRect();
  return {
    clicks: view.__bdFirstPopupClicks, events: view.__bdFirstPopupPointerEvents,
    document: { focused: doc.hasFocus(), visibility: doc.visibilityState,
      active: doc.activeElement?.tagName ?? null, activeId: doc.activeElement?.id ?? null },
    draft: { present: Boolean(field), length: field?.value.length ?? null },
    save: { present: Boolean(save), hovered: save?.matches(':hover') ?? null,
      disabled: save?.disabled ?? null, ariaDisabled: save?.getAttribute('aria-disabled') ?? null,
      rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null }
  };
}

async function readStorage(host) {
  return host.evaluate(async () => {
    const { rules, is_migrated_to_local } = await browser.storage.local.get(['rules', 'is_migrated_to_local']);
    return { rules: rules ?? [], migrated: is_migrated_to_local === true };
  });
}

export const freshInstallPopupScenarios = [{
  id: '133', nativeToolbar: true, nativeKeyboard: true,
  title: 'Fresh install: first native toolbar Popup save during rules initialization is persisted and blocks on first navigation',
  async prepare(e) {
    assert.equal(e.config.headless, false, 'Fresh-install toolbar input requires --headed on Linux');
    assert.ok(!process.env.BD_SIGNED_XPI, 'Fresh-install latency probe requires an owned instrumented XPI');
    const source = path.resolve(process.env.BD_EXTENSION_PATH || fileURLToPath(new URL('..', import.meta.url)));
    const channelName = `bd-fresh-install-popup-${randomUUID()}`;
    const runtime = await createStartupGateRuntime(source, installFreshInstallPopupProbe, channelName);
    const close = e.close.bind(e);
    let server;
    e.close = async () => {
      try { await close(); }
      finally { try { await server?.close(); } finally { await runtime.close(); } }
    };
    e.config.extensionSource = runtime.directory;
    server = await startNavigationHttpFixture();
    const blockURL = new URL(server.origin).host + '/h03/fresh-install';
    const beforeUrl = `${server.origin}/h03/fresh-install?before`;
    const target = `${server.origin}/h03/fresh-install?after`;
    const controlUrl = `${server.origin}/h03/allowed`;
    e.freshInstall = { channelName, blockURL, target, controlUrl, server };
    e.result.freshInstallPopup = { provenance: runtime.provenance, requests: server.requests,
      beforeUrl, target, controlUrl, blockURL };
    e.config.beforeAddonInstall = async () => {
      const control = await e.newPage(beforeUrl);
      assert.equal(await control.url(), beforeUrl, 'Target loads before the add-on is installed');
      const hits = server.requests.filter(request => request.url === beforeUrl);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].status, 200, 'Target has a successful native HTTP response before install');
    };
  },
  async afterFreshInstall(e) {
    const { channelName, blockURL } = e.freshInstall;
    const evidence = e.result.freshInstallPopup;
    const host = await e.newPage(`${e.baseUrl}/manifest.json`);
    const read = release => host.evaluate(readFreshInstallPopupProbe, { channelName, release });
    const assertNoOptions = async () => {
      const { contexts } = await e.command('browsingContext.getTree', { maxDepth: 0 });
      assert.ok(!contexts.some(context => context.url === `${e.baseUrl}/${e.manifest.options_ui.page}`),
        'The native install Options page must still be pending');
    };

    let popup;
    try {
      evidence.held = await until(() => read(false), state => Boolean(state?.read && state.installs.length),
        'Fresh install reached the held native read');
      assert.deepEqual(evidence.held.installs.map(event => event.reason), ['install']);
      assert.equal(evidence.held.releasedAt, null);
      assert.equal(evidence.held.read.migrated, false);
      assert.equal(evidence.held.read.rules, 0);
      await assertNoOptions();
      await host.front({ reselect: true });
      evidence.window = await host.activateNativeWindow();
      popup = await openToolbarPopup(host);
      evidence.popup = await popup.evaluate(installFreshPopupInputJournal, { addButton, saveButton });
      assert.equal(evidence.popup.url, e.popupUrl);
      assert.equal(evidence.popup.surface, 'toolbar');
      assert.equal(evidence.popup.rows, 0);

      evidence.addPoint = await clickPopupControl(popup, addButton, evidence.window.windowId);
      await until(async () => {
        evidence.draft = await popup.evaluate((view, selector) => ({
          present: Boolean(view.document.querySelector(selector)),
          focused: Boolean(view.document.activeElement?.matches(selector)),
          active: view.document.activeElement?.tagName,
          clicks: view.__bdFirstPopupClicks
        }), input);
        return evidence.draft;
      }, value => value.focused, 'First draft obtains native input focus');
      await sendNativeInput(evidence.window.windowId, 'type', '--clearmodifiers', '--delay', '0', blockURL);
      await until(() => popup.evaluate((view, selector) => view.document.querySelector(selector)?.value, input),
        value => value === blockURL, 'First draft receives the address');
      evidence.savePoint = await clickPopupControl(popup, saveButton, evidence.window.windowId);

      evidence.clicks = await until(() => popup.evaluate(view => view.__bdFirstPopupClicks),
        clicks => clicks.length >= 2, 'Trusted native clicks were delivered to Add and Save');
      assert.deepEqual(evidence.clicks.map(({ control, trusted }) => ({ control, trusted })),
        [{ control: 'add', trusted: true }, { control: 'save', trusted: true }]);
      evidence.queued = await until(() => read(false), state => Boolean(state?.adds.length),
        'First Popup Save reached the native event page while initialization was held');
      assert.equal(evidence.queued.adds.length, 1);
      assert.equal(evidence.queued.adds[0].url, blockURL);
      assert.equal(evidence.queued.adds[0].senderUrl, e.popupUrl);
      assert.equal(evidence.queued.releasedAt, null);
      assert.deepEqual(evidence.queued.replies, []);
      evidence.pendingStorage = await readStorage(host);
      assert.deepEqual(evidence.pendingStorage, { migrated: false, rules: [] });
      await assertNoOptions();

      evidence.release = await read(true);
      assert.ok(evidence.release?.releasedAt >= evidence.queued.adds[0].at, 'Release follows the first Save');
      evidence.settled = await until(() => read(false), state => Boolean(state?.replies.length),
        'First Popup Save returns a native response after initialization resumed');
      assert.equal(evidence.settled.adds.length, 1);
      assert.deepEqual(evidence.settled.replies.map(({ request, success }) => ({ request, success })),
        [{ request: 1, success: true }]);
    } catch (error) {
      // Read the existing evidence BEFORE releasing initialization. Never
      // convert a diagnostic read failure into acceptance or mask the cause.
      if (popup) {
        try { evidence.inputFailure = await popup.evaluate(readFreshPopupInputJournal, { input, saveButton }); }
        catch (diagnosticError) { evidence.inputFailure = { error: String(diagnosticError) }; }
        try { evidence.probeAtFailure = await read(false); }
        catch (diagnosticError) { evidence.probeAtFailure = { error: String(diagnosticError) }; }
        try { evidence.pointerAtFailure = (await execute('xdotool', ['getmouselocation', '--shell'], { timeout: 3000 })).stdout.trim(); }
        catch (diagnosticError) { evidence.pointerAtFailure = { error: String(diagnosticError) }; }
      }
      throw error;
    } finally {
      if (!evidence.release?.releasedAt) await read(true);
    }
  },
  async run(e) {
    const { blockURL, target, controlUrl, server } = e.freshInstall;
    const evidence = e.result.freshInstallPopup;
    evidence.completed = await e.state(['is_migrated_to_local']);
    const { rules, dnr, is_migrated_to_local: migrated, credentials } = evidence.completed;
    assert.equal(migrated, true);
    assert.equal(Boolean(credentials?.isPro), false, 'Fresh install follows the free first-rule path');
    assert.equal(rules.length, 1, 'Initialization retains exactly one user-created rule');
    const [rule] = rules;
    assert.equal(rule.blockURL, blockURL);
    assert.deepEqual(rule.assignments.map(({ listId, blockingMode, disabledByUser }) =>
      ({ listId, blockingMode, disabledByUser })), [{ listId: 'general', blockingMode: 'always', disabledByUser: false }]);
    assert.deepEqual(dnr.map(nativeRule => nativeRule.id), [rule.id], 'One matching native dynamic rule');
    assert.equal(dnr[0].action.type, 'redirect');
    assert.equal(dnr[0].condition.urlFilter, `||${blockURL}`);
    assert.equal(server.requests.filter(request => request.url === target).length, 0);
    const blocked = await e.assertBlocked(target, 'always');
    evidence.blockedUrl = await blocked.url();
    assert.equal(evidence.blockedUrl, dnr[0].action.redirect.url,
      'Blocked document matches the installed native rule destination');
    assert.equal(server.requests.filter(request => request.url === target).length, 0,
      'The first post-install navigation is redirected before HTTP');
    const control = await e.newPage(controlUrl);
    assert.equal(await control.url(), controlUrl);
    assert.equal(server.requests.filter(request => request.url === controlUrl && request.status === 200).length, 1,
      'Unrelated native HTTP navigation still succeeds');
  }
}];

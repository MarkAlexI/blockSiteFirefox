import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { until } from './popup-probes.mjs';

// The oracle checks observed state only. It never selects or reloads C to
// repair a failed native successor selection.
export function requireDiscardNeighborEvidence(evidence) {
  assert.deepEqual(evidence.helper.manifest.permissions, ['tabs']);
  assert.equal(evidence.helper.temporary, true);
  assert.deepEqual(evidence.selectionPreferences.tested,
    { 'browser.tabs.selectOwnerOnClose': false, 'browser.tabs.selectMRUOnClose': false });
  assert.equal(evidence.cases.length, 4, 'both production close paths and controls ran');
  const combinations = new Set();
  for (const item of evidence.cases) {
    assert.ok(['blocked-button', 'whitelist-focus'].includes(item.path));
    assert.equal(typeof item.discard, 'boolean');
    const key = `${item.path}:${item.discard}`;
    assert.equal(combinations.has(key), false, 'no duplicate case can replace a missing control');
    combinations.add(key);
    const { before, after, ids } = item;
    assert.equal(new Set(Object.values(ids)).size, 4, 'four distinct native tabs');
    assert.equal(before.activeId, ids.B, 'the removed tab starts active');
    assert.equal(before.c.id, ids.C);
    assert.equal(before.c.active, false);
    assert.equal(before.c.discarded, item.discard, 'the peer really discarded C');
    assert.equal(after.tabs.some(tab => tab.id === ids.B), false, 'B is closed');
    for (const name of ['A', 'C', 'D']) {
      assert.ok(after.tabs.some(tab => tab.id === ids[name]), `${name} is preserved`);
    }
    assert.equal(after.tabs.filter(tab => tab.active).length, 1);
    assert.equal(after.tabs.find(tab => tab.active)?.id, ids.C, 'native close selects C, not D');
    const c = after.tabs.find(tab => tab.id === ids.C);
    assert.equal(c.discarded, false);
    assert.equal(c.status, 'complete');
    assert.equal(c.url, before.c.url);
    assert.equal(c.windowId, before.c.windowId);
    assert.equal(after.ready, true, 'native tab and restored document are ready together');
    assert.ok(typeof after.context === 'string' && after.context.length > 0);
    assert.ok(after.contexts.some(context => context.context === after.context && context.url === c.url),
      'the evaluated native context belongs to restored C');
    assert.equal(after.document.href, c.url);
    assert.equal(after.document.readyState, 'complete');
    assert.equal(after.document.heading, 'BD E2E fixture');
    if (item.discard) {
      assert.ok(after.document.timeOrigin > item.initialDocument.timeOrigin, 'discarded C restored a new document');
      assert.equal(after.document.marker, null, 'old page global did not survive discard');
    } else {
      assert.equal(after.document.timeOrigin, item.initialDocument.timeOrigin);
      assert.equal(after.document.marker, item.initialDocument.marker);
    }
  }
}

async function createDiscardPeer() {
  const { zipSync } = await import('fflate');
  const root = await mkdtemp(path.join(tmpdir(), 'bd-discard-peer-'));
  const id = 'bd-discard-peer@blockdistraction.test', uuid = randomUUID();
  const manifest = { manifest_version: 3, name: 'BlockDistraction discard test peer', version: '1.0',
    permissions: ['tabs'], browser_specific_settings: { gecko: { id, strict_min_version: '128.0' } } };
  const controller = `globalThis.discardOwnedTestTab = async id => {
    const before = await browser.tabs.get(id);
    if (before.active) throw new Error('Discard control requires an inactive tab');
    await browser.tabs.discard(id);
    return await browser.tabs.get(id);
  };`;
  const files = { 'manifest.json': Buffer.from(JSON.stringify(manifest)),
    'control.html': Buffer.from('<!doctype html><title>Discard peer</title><script src="control.js"></script>'),
    'control.js': Buffer.from(controller) };
  const archive = path.join(root, 'discard-peer.xpi'), bytes = zipSync(files);
  await writeFile(archive, bytes);
  return { id, uuid, manifest, archive, sha256: createHash('sha256').update(bytes).digest('hex'),
    close: () => rm(root, { recursive: true, force: true }) };
}

const always = { listId: 'general', disabledByUser: false, blockingMode: 'always', schedule: null, dailyLimit: null };
const command = (e, message) => e.probe.evaluate(message => browser.runtime.sendMessage(message), message);
const nativeTabs = e => e.probe.evaluate(() => browser.tabs.query({ currentWindow: true }));

export async function readDiscardRestoration(e, ids, expectedUrl) {
  const tabs = await nativeTabs(e);
  const state = { tabs, contexts: [], context: null, document: null, ready: false };
  const c = tabs.find(tab => tab.id === ids.C);
  if (tabs.some(tab => tab.id === ids.B) || tabs.filter(tab => tab.active).length !== 1 ||
      !c?.active || c.discarded || c.status !== 'complete' || c.url !== expectedUrl) return state;
  // tabs.status can still be cached as complete while the restored context is
  // publishing its URL. Observe that separate native boundary in the same wait;
  // never activate, navigate or reload a tab to make the expected result appear.
  const { contexts } = await e.command('browsingContext.getTree', { maxDepth: 0 });
  state.contexts = contexts.map(({ context, url }) => ({ context, url }));
  const matching = contexts.filter(context => context.url === expectedUrl);
  assert.ok(matching.length <= 1, 'only one restored C native context may match');
  if (!matching.length) return state;
  state.context = matching[0].context;
  state.document = await e.pageForContext(state.context).evaluate(() => ({
    heading: document.querySelector('h1')?.textContent, marker: window.__bdDiscardMarker ?? null,
    timeOrigin: performance.timeOrigin, href: location.href, readyState: document.readyState
  }));
  state.ready = state.document?.href === expectedUrl && state.document.readyState === 'complete' &&
    state.document.heading === 'BD E2E fixture';
  return state;
}

// This is serialized into an ordinary HTTP fixture. Generate the token in
// Node: crypto.randomUUID is not exposed in an insecure page context.
export function installDiscardMarker(marker) {
  if (typeof marker !== 'string' || !marker) throw new TypeError('A Node-generated document marker is required');
  window.__bdDiscardMarker = marker;
  return { marker, timeOrigin: performance.timeOrigin };
}

export const discardNeighborScenarios = [{
  id: '131',
  title: 'closing a blocked tab or Whitelist Focus target restores its extension-discarded allowed neighbour',
  async prepare(e) {
    const peer = e.discardPeer = await createDiscardPeer();
    e.config.extraExtensionUuids = { [peer.id]: peer.uuid };
    e.config.beforeAddonInstall = async harness => {
      assert.equal(await harness.driver.installAddon(peer.archive, true), peer.id);
    };
    const close = e.close.bind(e);
    e.close = async () => { try { await close(); } finally { await peer.close(); } };
  },
  async run(e) {
    const peer = e.discardPeer;
    const evidence = e.result.discardNeighbour = { browser: e.result.browser,
      helper: { id: peer.id, manifest: peer.manifest, sha256: peer.sha256, temporary: true }, cases: [] };
    await e.driver.setContext('chrome');
    try {
      evidence.selectionPreferences = await e.driver.executeScript(() => {
        const names = ['browser.tabs.selectOwnerOnClose', 'browser.tabs.selectMRUOnClose'];
        const before = Object.fromEntries(names.map(name => [name, Services.prefs.getBoolPref(name, false)]));
        for (const name of names) Services.prefs.setBoolPref(name, false);
        return { before, tested: Object.fromEntries(names.map(name => [name, Services.prefs.getBoolPref(name)])) };
      });
    } finally { await e.driver.setContext('content'); }
    const control = await e.newPage(`moz-extension://${peer.uuid}/control.html`);
    try {
      for (const closePath of ['blocked-button', 'whitelist-focus']) for (const discard of [false, true]) {
        const suffix = `${closePath}-${discard ? 'discard' : 'control'}`;
        const allowed = 'allowed-discard.bd-e2e.test', blocked = 'blocked-discard.bd-e2e.test';
        const urls = { A: `http://${allowed}/A?case=${suffix}`, B: `http://${blocked}/B?case=${suffix}`,
          C: `http://${allowed}/C?case=${suffix}`, D: `http://${allowed}/D?case=${suffix}` };
        const rule = { id: 1311, blockURL: closePath === 'blocked-button' ? blocked : allowed,
          redirectURL: '', category: 'social', isWhitelist: closePath === 'whitelist-focus', assignments: [{ ...always }] };
        await e.seed({ pro: true, rules: [rule] }); await e.reconcile(e.probe);
        const pages = {};
        for (const name of ['A', 'B', 'C', 'D']) pages[name] = await e.newPage(urls[name]);
        if (closePath === 'blocked-button') await until(() => pages.B.url(), url => url.includes('/blocked.html'), 'native B blocking document');
        const ids = {};
        const tabs = await nativeTabs(e);
        for (const name of ['A', 'C', 'D']) ids[name] = tabs.find(tab => tab.url === urls[name])?.id;
        ids.B = closePath === 'blocked-button'
          ? await pages.B.evaluate(async () => (await browser.tabs.getCurrent()).id)
          : tabs.find(tab => tab.url === urls.B)?.id;
        assert.ok(Object.values(ids).every(Number.isInteger), 'all fixture tabs resolved natively');
        const initialDocument = await pages.C.evaluate(installDiscardMarker, randomUUID());
        await pages.B.front({ reselect: true });
        if (discard) await control.evaluate(id => discardOwnedTestTab(id), ids.C);
        const beforeTabs = await nativeTabs(e);
        const item = { path: closePath, discard, ids, initialDocument,
          before: { activeId: beforeTabs.find(tab => tab.active)?.id, c: beforeTabs.find(tab => tab.id === ids.C) } };
        evidence.cases.push(item);
        assert.equal(item.before.activeId, ids.B); assert.equal(item.before.c.discarded, discard);
        if (closePath === 'blocked-button') await pages.B.clickUnsettled('#closeBtn');
        else {
          item.focusReply = await command(e, { type: 'start_focus_session', duration: 5, focusMode: 'whitelist' });
          assert.equal(item.focusReply.success, true, JSON.stringify(item.focusReply));
        }
        const readiness = item.restorationReadiness = { reads: 0, pending: 0, firstPending: null, lastPending: null };
        await until(async () => {
          item.after = await readDiscardRestoration(e, ids, urls.C);
          readiness.reads++;
          if (!item.after.ready) {
            readiness.pending++;
            readiness.firstPending ??= item.after;
            readiness.lastPending = item.after;
          }
          return item.after;
        }, state => state.ready, 'native B removal, C selection and restored document');
        if (closePath === 'whitelist-focus') assert.equal((await command(e, { type: 'stop_focus_session' })).success, true);
        await e.probe.evaluate(ids => browser.tabs.remove(ids), [ids.A, ids.C, ids.D]);
      }
      requireDiscardNeighborEvidence(evidence);
    } finally {
      await writeFile(path.join(e.config.output, 'discard-neighbour.json'), JSON.stringify(evidence, null, 2) + '\n');
    }
  }
}];

import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { startNavigationHttpFixture } from './navigation-http-fixture.mjs';
import { expectedVersion } from './target-version.mjs';

export function emptyPeerManifest(id) {
  return { manifest_version: 3, name: 'Owned QA empty DNR peer', version: '1.0.0',
    permissions: ['declarativeNetRequest'], browser_specific_settings: { gecko: { id } } };
}

export async function createEmptyPeerFixture() {
  const { zipSync } = await import('fflate');
  const root = await mkdtemp(path.join(tmpdir(), 'bd-empty-dnr-peer-'));
  const id = `empty-dnr-${randomUUID()}@blockdistraction.test`, uuid = randomUUID();
  const manifest = emptyPeerManifest(id);
  const bytes = Buffer.from(JSON.stringify(manifest));
  const archive = path.join(root, 'empty-peer.xpi');
  await writeFile(archive, zipSync({ 'manifest.json': bytes }));
  const http = await startNavigationHttpFixture();
  return { root, id, uuid, manifest, archive, http, installations: [],
    sha256: createHash('sha256').update(await readFile(archive)).digest('hex'),
    async close() { try { await http.close(); } finally { await rm(root, { recursive: true, force: true }); } } };
}

export async function readOwnedAddonRegistry(e, ids) {
  await e.driver.setContext('chrome');
  try {
    return await e.driver.executeAsyncScript((ids, done) => {
      const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
      Promise.all(ids.map(async id => {
        const addon = await AddonManager.getAddonByID(id);
        return addon ? { id: addon.id, version: addon.version, isActive: addon.isActive,
          temporarilyInstalled: addon.temporarilyInstalled ?? null, userDisabled: addon.userDisabled,
          appDisabled: addon.appDisabled } : null;
      })).then(done, error => done({ error: String(error) }));
    }, ids);
  } finally { await e.driver.setContext('content'); }
}

export async function readProfileStartupCaches(profile) {
  const files = await readdir(profile, { recursive: true });
  const selected = files.filter(file => /(?:^|\/)(?:startupCache\/(?:extensions-dnr\.sc\.lz4|webext\.sc\.lz4)|extension-store\/data\.safe\.bin)$/.test(file));
  const result = [];
  for (const name of selected) {
    try {
      const bytes = await readFile(path.join(profile, name));
      result.push({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    } catch (error) { if (!['EISDIR','ENOENT'].includes(error.code)) throw error; }
  }
  return result;
}

export function requireEmptyPeerEvidence(value) {
  assert.equal(value.version, expectedVersion);
  assert.ok(Number.isInteger(value.beforePid) && value.beforePid > 0);
  assert.ok(Number.isInteger(value.afterPid) && value.afterPid > 0);
  assert.match(value.helperUuidBefore, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(value.helper.manifest, emptyPeerManifest(value.helper.id));
  assert.equal(value.installations.length, 1, 'persistent peer must not be reinstalled on restart');
  assert.equal(value.installations[0].id, value.helper.id);
  assert.equal(value.installations[0].temporary, false);
  assert.equal(value.helperUuidBefore, value.helperUuidAfter, 'helper UUID remains stable across restart');
  assert.notEqual(value.beforePid, value.afterPid, 'full Firefox process restart');
  assert.ok(value.cacheAfterShutdown.some(file => file.bytes > 0 && file.name === 'startupCache/webext.sc.lz4'), 'real warm extension startup cache exists');
  for (const addons of [value.registryBefore, value.registryAfter]) {
    assert.equal(addons.length, 2);
    assert.deepEqual(addons.map(addon => addon.id), [value.helper.id, value.mainId]);
    for (const addon of addons) { assert.equal(addon.isActive, true); assert.equal(addon.temporarilyInstalled, false); }
  }
  assert.equal(value.api.success, true, 'native getDynamicRules after warm-cache startup');
  assert.ok(value.api.rules.some(rule => rule.id === 1291));
  assert.equal(value.firstNavigation.originHits, 0, 'blocked document cannot reach the HTTP origin');
  assert.ok(value.firstNavigation.url.includes('/blocked.html'));
  assert.deepEqual(value.beforeUsage, value.afterUsage, 'inactive millisecond budgets survive restart and edits');
  assert.equal(value.edit.success, true);
  assert.equal(value.editedNavigation.originHits, 0);
  assert.ok(value.editedNavigation.url.includes('/blocked.html'));
  assert.equal(value.oldDestination.status, 200, 'editing the rule releases its previous destination');
}

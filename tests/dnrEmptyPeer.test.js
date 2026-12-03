import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyPeerManifest, requireEmptyPeerEvidence } from '../e2e/dnr-empty-peer-fixture.mjs';
import { expectedVersion } from '../e2e/target-version.mjs';

function evidence() {
  const helperId = 'owned-empty@blockdistraction.test', mainId = 'main@blockdistraction.test';
  const registry = [helperId, mainId].map(id => ({ id, isActive: true, temporarilyInstalled: false }));
  return { version: expectedVersion, mainId, helper: { id: helperId, manifest: emptyPeerManifest(helperId) },
    installations: [{ id: helperId, temporary: false }],
    helperUuidBefore: '12345678-1234-1234-1234-123456789abc', helperUuidAfter: '12345678-1234-1234-1234-123456789abc',
    beforePid: 10, afterPid: 20,
    cacheAfterShutdown: [{ name: 'startupCache/webext.sc.lz4', bytes: 128 }],
    registryBefore: registry, registryAfter: structuredClone(registry),
    api: { success: true, rules: [{ id: 1291 }] },
    firstNavigation: { originHits: 0, url: 'moz-extension://main/blocked.html' },
    edit: { success: true }, editedNavigation: { originHits: 0, url: 'moz-extension://main/blocked.html' },
    oldDestination: { status: 200 },
    beforeUsage: { usageSeconds: { key: 123 }, usageRemaindersMs: { key: 417 }, lastSample: null },
    afterUsage: { usageSeconds: { key: 123 }, usageRemaindersMs: { key: 417 }, lastSample: null } };
}

test('empty DNR peer has a permission but no rules, execution context or network access', () => {
  const manifest = emptyPeerManifest('owned@blockdistraction.test');
  assert.deepEqual(manifest.permissions, ['declarativeNetRequest']);
  for (const key of ['background', 'content_scripts', 'declarative_net_request', 'host_permissions']) assert.equal(key in manifest, false);
});

test('empty-peer oracle accepts a persistent full-process warm-cache record', () => {
  assert.doesNotThrow(() => requireEmptyPeerEvidence(evidence()));
});

for (const [label, mutate] of [
  ['same process', e => { e.afterPid = e.beforePid; }],
  ['missing process identity', e => { delete e.beforePid; }],
  ['temporary helper', e => { e.registryAfter[0].temporarilyInstalled = true; }],
  ['inactive production add-on', e => { e.registryAfter[1].isActive = false; }],
  ['missing startup cache', e => { e.cacheAfterShutdown = []; }],
  ['wrong cache type', e => { e.cacheAfterShutdown[0].name = 'startupCache/scriptCache.bin'; }],
  ['empty startup cache', e => { e.cacheAfterShutdown[0].bytes = 0; }],
  ['peer reinstalled after restart', e => { e.installations.push(e.installations[0]); }],
  ['temporary initial install', e => { e.installations[0].temporary = true; }],
  ['helper UUID changed', e => { e.helperUuidAfter = 'changed'; }],
  ['missing helper UUID', e => { delete e.helperUuidBefore; }],
  ['unrelated registered add-on', e => { e.registryAfter[0].id = 'other'; }],
  ['helper acquired a ruleset', e => { e.helper.manifest.declarative_net_request = { rule_resources: [] }; }],
  ['DNR API rejected', e => { e.api.success = false; }],
  ['native rule missing', e => { e.api.rules = []; }],
  ['first navigation reached origin', e => { e.firstNavigation.originHits = 1; }],
  ['first navigation remained allowed', e => { e.firstNavigation.url = 'http://127.0.0.1/'; }],
  ['one millisecond lost', e => { e.afterUsage.usageRemaindersMs.key--; }],
  ['edit rejected', e => { e.edit.success = false; }],
  ['edited target reached origin', e => { e.editedNavigation.originHits = 1; }],
  ['edited target remained allowed', e => { e.editedNavigation.url = 'http://127.0.0.1/'; }],
  ['previous destination not released', e => { e.oldDestination.status = 403; }]
]) test(`empty-peer oracle rejects ${label}`, () => {
  const value = evidence(); mutate(value); assert.throws(() => requireEmptyPeerEvidence(value));
});

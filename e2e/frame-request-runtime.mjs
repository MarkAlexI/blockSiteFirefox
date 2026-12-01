import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const runtimePaths = ['_locales', 'backup', 'blocked.html', 'diagnostics', 'dom', 'feedback', 'images',
  'index.html', 'manifest.json', 'onboarding', 'options', 'popup.js', 'pro', 'redirect.html', 'rules',
  'schedules', 'scripts', 'styles', 'telemetry', 'update', 'utils'];
const hash = value => createHash('sha256').update(value).digest('hex');

// Only the owned test copy gains read-only request observation. The product
// manifest and every runtime source file remain untouched.
export async function createFrameRequestRuntime(source) {
  const directory = await mkdtemp(path.join(tmpdir(), 'bd-h06-runtime-'));
  try {
    for (const name of runtimePaths) await cp(path.join(source, name), path.join(directory, name), { recursive: true });
    const originalBytes = await readFile(path.join(source, 'manifest.json'));
    const original = JSON.parse(originalBytes), manifest = structuredClone(original);
    const addedPermissions = manifest.permissions.includes('webRequest') ? [] : ['webRequest'];
    manifest.permissions.push(...addedPermissions);
    const expected = { ...original, permissions: [...original.permissions, ...addedPermissions] };
    assert.deepEqual(manifest, expected);
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const files = [], changes = [];
    async function inspect(relative = '') {
      for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
        const name = path.posix.join(relative, entry.name);
        if (entry.isDirectory()) { await inspect(name); continue; }
        assert.ok(entry.isFile(), 'ordinary owned runtime files only');
        const value = await readFile(path.join(directory, name)), original = await readFile(path.join(source, name));
        if (!value.equals(original)) { assert.equal(name, 'manifest.json'); changes.push(name); }
        files.push(name);
      }
    }
    await inspect();
    const worker = 'scripts/service_worker.js', workerBytes = await readFile(path.join(source, worker));
    const provenance = { version: manifest.version, files: files.length, changes, addedPermissions,
      manifestOnlyAddedPermission: true, sourceManifestSha256: hash(originalBytes),
      testManifestSha256: hash(await readFile(path.join(directory, 'manifest.json'))),
      sourceWorkerSha256: hash(workerBytes), testWorkerSha256: hash(await readFile(path.join(directory, worker))),
      allOtherRuntimeBytesUnchanged: true, scope: 'Read-only webRequest permission in a disposable test copy; no worker instrumentation' };
    return { directory, provenance, close: () => rm(directory, { recursive: true, force: true }) };
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}

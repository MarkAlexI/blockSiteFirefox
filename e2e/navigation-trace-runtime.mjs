import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createFrameRequestRuntime } from './frame-request-runtime.mjs';

// Reuse the verified read-only request copy, without changing scenario 121.
export async function createNavigationTraceRuntime(source) {
  const runtime = await createFrameRequestRuntime(source);
  try {
    const original = JSON.parse(await readFile(path.join(source, 'manifest.json')));
    assert.ok(!original.permissions.includes('webRequest') && !original.permissions.includes('webNavigation'));
    const manifest = JSON.parse(await readFile(path.join(runtime.directory, 'manifest.json')));
    manifest.permissions.push('webNavigation');
    assert.deepEqual(manifest, { ...original, permissions: [...original.permissions, 'webRequest', 'webNavigation'] });
    const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    await writeFile(path.join(runtime.directory, 'manifest.json'), bytes);
    runtime.provenance = { ...runtime.provenance, addedPermissions: ['webRequest', 'webNavigation'],
      testManifestSha256: createHash('sha256').update(bytes).digest('hex'),
      scope: 'Read-only request/navigation observers in a disposable manifest; worker and all other runtime bytes unchanged' };
    return runtime;
  } catch (error) { await runtime.close(); throw error; }
}

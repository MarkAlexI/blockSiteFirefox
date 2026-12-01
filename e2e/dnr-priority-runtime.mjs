import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

export const priorityRulesetId = 'qa_priority_static';
export const priorityRulesPath = 'rules/qaPriorityStaticRules.json';
const paths = ['_locales', 'backup', 'blocked.html', 'diagnostics', 'dom', 'feedback', 'images', 'index.html',
  'manifest.json', 'onboarding', 'options', 'popup.js', 'pro', 'redirect.html', 'rules', 'schedules', 'scripts',
  'styles', 'telemetry', 'update', 'utils'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export async function createDnrPriorityRuntime(source, staticRules) {
  const directory = await mkdtemp(path.join(tmpdir(), 'bd-h02-runtime-'));
  try {
    for (const name of paths) await cp(path.join(source, name), path.join(directory, name), { recursive: true });
    const originalBytes = await readFile(path.join(source, 'manifest.json')), original = JSON.parse(originalBytes);
    const originalResources = original.declarative_net_request?.rule_resources || [];
    assert.ok(!originalResources.some(item => item.id === priorityRulesetId || item.path === priorityRulesPath));
    const descriptor = { id: priorityRulesetId, enabled: true, path: priorityRulesPath };
    const manifest = { ...original, declarative_net_request: { ...original.declarative_net_request,
      rule_resources: [...originalResources, descriptor] } };
    assert.deepEqual(manifest.permissions, original.permissions);
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    const ruleBytes = Buffer.from(JSON.stringify(staticRules, null, 2) + '\n');
    await writeFile(path.join(directory, 'manifest.json'), manifestBytes);
    await writeFile(path.join(directory, priorityRulesPath), ruleBytes);
    let sourceFiles = 0;
    async function verify(relative = '') {
      for (const entry of await readdir(path.join(source, relative), { withFileTypes: true })) {
        const name = path.posix.join(relative, entry.name);
        if (!relative && !paths.includes(entry.name)) continue;
        if (entry.isDirectory()) { await verify(name); continue; }
        assert.ok(entry.isFile()); sourceFiles++;
        if (name !== 'manifest.json') assert.deepEqual(await readFile(path.join(directory, name)), await readFile(path.join(source, name)));
      }
    }
    await verify();
    const worker = 'scripts/service_worker.js';
    return { directory, staticRules, provenance: { version: original.version, sourceFiles, permissionsUnchanged: true,
      manifestOnlyAddsStaticRuleset: true, addedFiles: [priorityRulesPath], staticRulesSha256: hash(ruleBytes),
      sourceManifestSha256: hash(originalBytes), testManifestSha256: hash(manifestBytes),
      sourceWorkerSha256: hash(await readFile(path.join(source, worker))), testWorkerSha256: hash(await readFile(path.join(directory, worker))),
      allOtherSourceBytesUnchanged: true, originalEnabledStatic: originalResources.filter(item => item.enabled).map(item => item.id).sort() },
      close: () => rm(directory, { recursive: true, force: true }) };
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}

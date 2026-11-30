import { mkdtemp, cp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { installNavigationCompletionGate } from './navigation-completion-probe.mjs';

const runtimePaths = ['_locales', 'backup', 'blocked.html', 'diagnostics', 'dom', 'feedback', 'images',
  'index.html', 'manifest.json', 'onboarding', 'options', 'popup.js', 'pro', 'redirect.html', 'rules',
  'schedules', 'scripts', 'styles', 'telemetry', 'update', 'utils'];
const sha256 = value => createHash('sha256').update(value).digest('hex');

export async function createNavigationCompletionRuntime(source) {
  const directory = await mkdtemp(path.join(tmpdir(), 'bd-r09-runtime-'));
  try {
    for (const name of runtimePaths) await cp(path.join(source, name), path.join(directory, name), { recursive: true });
    const worker = 'scripts/service_worker.js', gate = 'scripts/r09-completion-gate.js';
    const original = await readFile(path.join(source, worker));
    const prefix = "import './r09-completion-gate.js';\n";
    const script = `(${installNavigationCompletionGate.toString()})();\n`;
    await writeFile(path.join(directory, gate), script);
    await writeFile(path.join(directory, worker), Buffer.concat([Buffer.from(prefix), original]));
    const files = [];
    async function inspect(relative = '') {
      for (const item of await readdir(path.join(directory, relative), { withFileTypes: true })) {
        const name = path.posix.join(relative, item.name);
        if (item.isDirectory()) { await inspect(name); continue; }
        if (!item.isFile()) throw new Error('Only owned ordinary runtime files are supported');
        const value = await readFile(path.join(directory, name));
        if (name !== gate && name !== worker && !value.equals(await readFile(path.join(source, name)))) {
          throw new Error(`Unexpected completion-runtime mutation: ${name}`);
        }
        files.push(name);
      }
    }
    await inspect();
    const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
    const provenance = { source: path.resolve(source), version: manifest.version, files: files.length,
      manifestUnchanged: true, workerBodyUnchanged: true, worker, prefix,
      sourceWorkerSha256: sha256(original), instrumentedWorkerSha256: sha256(await readFile(path.join(directory, worker))),
      gate, gateSha256: sha256(script), changes: [worker, gate],
      scope: 'Temporary native callback-delivery latency; production body, native arguments and manifest unchanged' };
    return { directory, provenance, close: () => rm(directory, { recursive: true, force: true }) };
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}

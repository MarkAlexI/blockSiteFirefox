import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';

const execute = promisify(execFile);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const noop = async () => {};

function supportingWindowId(text) {
  const id = /window id # (0x[0-9a-f]+)/i.exec(text)?.[1];
  return id && BigInt(id) !== 0n ? BigInt(id).toString(16) : null;
}

// A root property can outlive the window manager on the same Xvfb display.
// EWMH readiness requires the live child to point to itself.
export async function readNativeWindowManager({ run = execute, env = process.env } = {}) {
  const xprop = async (...args) => (await run('xprop', args, { timeout: 1000, env })).stdout;
  const root = await xprop('-root', '_NET_SUPPORTING_WM_CHECK');
  const id = supportingWindowId(root);
  if (!id) return null;
  let child;
  try {
    child = await xprop('-id', `0x${id}`, '_NET_SUPPORTING_WM_CHECK');
  } catch (error) {
    if (error.code === 1 && /\bBadWindow\b/.test(error.stderr)) return null;
    throw error;
  }
  if (supportingWindowId(child) !== id) return null;
  const supported = await xprop('-root', '_NET_SUPPORTED');
  return /\b_NET_ACTIVE_WINDOW\b/.test(supported) ? root.trim() : null;
}

// Linux/Xvfb native windows and action panels needs normal desktop window/focus handling.
// The runner calls this for native desktop scenarios, before launch.
export async function startNativeWindowManager(output) {
  if (process.platform !== 'linux' || (!process.env.DISPLAY && process.env.WAYLAND_DISPLAY)) {
    return { evidence: { source: 'system desktop' }, close: noop };
  }
  if (!process.env.DISPLAY) throw new Error('Native desktop setup requires DISPLAY (use xvfb-run)');
  const existing = await readNativeWindowManager();
  if (existing) return { evidence: { source: 'existing window manager', property: existing }, close: noop };

  await mkdir(output, { recursive: true });
  const log = await open(path.join(output, 'window-manager.log'), 'w');
  let wm, exited, finished = false, spawnError = null;
  try {
    wm = spawn('openbox', ['--sm-disable'], { stdio: ['ignore', log.fd, log.fd] });
    exited = new Promise(resolve => {
      wm.once('exit', () => { finished = true; resolve(); });
      wm.once('error', error => { spawnError = error; finished = true; resolve(); });
    });
  } finally { await log.close(); }
  const close = async () => {
    if (finished) return;
    wm.kill('SIGTERM');
    let timer;
    try {
      await Promise.race([exited, new Promise(resolve => {
        timer = setTimeout(() => { if (!finished) wm.kill('SIGKILL'); resolve(); }, 5000);
      })]);
      await exited;
    } finally { clearTimeout(timer); }
  };
  try {
    const deadline = Date.now() + 5000;
    let property;
    do {
      if (spawnError) throw spawnError;
      if (finished) throw new Error(`Openbox exited during native desktop setup (${wm.exitCode}); see window-manager.log`);
      property = await readNativeWindowManager();
      if (property) break;
      await wait(50);
    } while (Date.now() < deadline);
    if (!property) throw new Error('Window manager did not become ready within 5 seconds');
    return { evidence: { source: 'Openbox', processId: wm.pid, property }, close };
  } catch (error) {
    await close();
    throw error;
  }
}

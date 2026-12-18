import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startNativeWindowManager } from './native-window-manager.mjs';
import { activateNativeWindow } from './native-window-focus.mjs';
import { nativeTabShortcutBackend, nativeTabWindow } from './native-tab-shortcut.mjs';
import { until } from './popup-probes.mjs';
const execute = promisify(execFile);

export async function nativeCloseInput(e, host) {
  const output = e.config?.output || e.testInfo.outputPath('close-native-input');
  const manager = await startNativeWindowManager(output);
  try {
    const backend = await nativeTabShortcutBackend();
    if (host.front) await host.front({ reselect: true }); else await host.bringToFront();
    const processId = e.result?.browser?.['moz:processID'] || (await e.nativeOwner.diagnostics()).pid;
    const window = await activateNativeWindow({ processId });
    const send = async (...args) => {
      const active = await nativeTabWindow();
      assert.equal(active.active, BigInt(window.windowId).toString(), 'native input stays in the owned browser window');
      const sentAt = Date.now(); await execute('xdotool', args, { timeout: 3000 });
      return { backend: 'XTEST', windowId: window.windowId, sentAt, completedAt: Date.now() };
    };
    return { evidence: { ...backend, ...window }, close: manager.close,
      key: async key => { assert.equal(key, 'Escape'); return { ...await send('key', '--clearmodifiers', key), key }; },
      type: text => send('type', '--clearmodifiers', '--delay', '0', text),
      async click(popup, selector) {
        let previous, stableSince, geometry;
        const point = await until(async () => {
          const current = await popup.evaluate((view, selector) => {
            const element = view.document.querySelector(selector); if (!element) return null;
            element.scrollIntoView({ block: 'nearest' }); const rect = element.getBoundingClientRect();
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            if (!element.contains(view.document.elementFromPoint(x, y))) return null;
            const left = Number.isFinite(view.mozInnerScreenX) ? view.mozInnerScreenX : view.screenX + (view.outerWidth - view.innerWidth) / 2;
            const top = Number.isFinite(view.mozInnerScreenY) ? view.mozInnerScreenY : view.screenY + view.outerHeight - view.innerHeight;
            return { x: Math.round((left + x) * view.devicePixelRatio), y: Math.round((top + y) * view.devicePixelRatio), hovered: element.matches(':hover'),
              origin: { left, top, screenX: view.screenX, screenY: view.screenY, innerWidth: view.innerWidth, outerWidth: view.outerWidth, innerHeight: view.innerHeight, outerHeight: view.outerHeight, dpr: view.devicePixelRatio } };
          }, selector);
          geometry = current;
          if (!current) { previous = null; return null; }
          if (previous?.x !== current.x || previous?.y !== current.y) {
            previous = current; stableSince = Date.now(); await send('mousemove', String(current.x), String(current.y));
          }
          return current.hovered && Date.now() - stableSince >= 300 ? current : null;
        }, Boolean, 'stable native toolbar pointer target').catch(error => {
          error.message += ' ' + JSON.stringify({ selector, geometry }); throw error;
        });
        return { ...point, ...await send('click', '1') };
      }
    };
  } catch (error) { await manager.close(); throw error; }
}

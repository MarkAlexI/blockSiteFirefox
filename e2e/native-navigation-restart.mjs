import assert from 'node:assert/strict';
import firefox from 'selenium-webdriver/firefox.js';

// Parent-process inspection does not call getBackgroundPage or wakeup().
async function parent(e, action) {
  await e.driver.setContext(firefox.Context.CHROME);
  try { return await e.driver.executeScript(async ({ id, action }) => {
    const extension = WebExtensionPolicy.getByID(id)?.extension;
    if (!extension || extension.persistentBackground) throw new Error('Expected a Firefox event page');
    if (action === 'stop') {
      // Calling terminateBackground on an already stopped page historically
      // scheduled a shutdown on its next wake (Mozilla bug 1905505).
      if (extension.backgroundState !== 'running') throw new Error('Background must be running before the single native stop');
      await extension.terminateBackground();
    }
    return { at: Date.now(), state: extension.backgroundState,
      contextId: extension.backgroundContext?.contextId ?? null,
      processId: Services.appinfo.processID,
      profile: Services.dirsvc.get('ProfD', Components.interfaces.nsIFile).path };
  }, { id: e.id, action }); }
  finally { await e.driver.setContext(firefox.Context.CONTENT); }
}

export async function navigationRestartBackend(e, observer) {
  // Close all product views before the measurement. The manifest document
  // contains no product script and cannot refresh/reconcile application state.
  for (const handle of await e.driver.getAllWindowHandles()) {
    if (handle === observer.context) continue;
    await e.driver.switchTo().window(handle); await e.driver.close();
  }
  await e.driver.switchTo().window(observer.context);
  e.probe = observer; e.options = [];
  return { method: 'native Extension.terminateBackground (one call, no idle preference changes)',
    read: () => parent(e, 'read'),
    async stop() {
      const value = await parent(e, 'stop');
      assert.equal(value.state, 'stopped'); assert.equal(value.contextId, null);
      return value;
    },
    async finish() {},
    async close() {}
  };
}

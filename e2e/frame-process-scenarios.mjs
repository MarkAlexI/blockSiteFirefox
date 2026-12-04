import { prepareFrameRequestScenario, runFrameRequestScenario } from './frame-request-scenarios.mjs';
import { readNativeFrameProcesses, requireFrameProcessEvidence } from './frame-process-evidence.mjs';

export const frameProcessScenarios = [{ id: '130',
  title: 'Cross-process nested frames preserve native request parents, main-frame blocking and exact budgets',
  async prepare(e) {
    await prepareFrameRequestScenario(e, { hosts: { main: '127.0.0.1', middle: '127.0.0.2', leaf: '127.0.0.3' } });
    e.config.beforeAddonInstall = async () => {
      await e.driver.setContext('chrome');
      try {
        await e.driver.executeScript(() => {
          // Direct access is limited to the three owned loopback fixture sites.
          Services.prefs.setCharPref('network.proxy.no_proxies_on', '127.0.0.1,127.0.0.2,127.0.0.3');
        });
      } finally { await e.driver.setContext('content'); }
    };
  },
  async run(e) {
    await runFrameRequestScenario(e, {
      requireEvidence: requireFrameProcessEvidence,
      async readProcessTree(url) {
        await e.driver.setContext('chrome');
        try { return await e.driver.executeScript(readNativeFrameProcesses, url); }
        finally { await e.driver.setContext('content'); }
      }
    });
  }
}];

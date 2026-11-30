import assert from 'node:assert/strict';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Native tab completion and the background's asynchronous session checkpoint
// cleanup are separate observations. Keep the original 15-second deadline and
// return one final snapshot only after both have actually finished.
export async function waitForStartupGateCompletion(read, { tabId, target, totalRedirects },
  { now = Date.now, sleep = delay } = {}) {
  const end = now() + 15000;
  let value;
  do {
    value = await read();
    if (value.probe.replies.length === 5 &&
        value.probe.events.some(event => event.kind === 'released') &&
        value.tabs.some(tab => tab.id === tabId && tab.url === target && tab.status === 'complete') &&
        value.state.statistics.totalRedirects === totalRedirects &&
        Object.keys(value.chains).length === 0) return value;
    await sleep(50);
  } while (now() < end);
  assert.fail(`first replies, native navigation and checkpoint cleanup after genuine storage results: ${JSON.stringify(value)}`);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import vm from 'node:vm';
import { startFrameRequestFixture } from '../e2e/frame-request-fixture.mjs';
import { installFrameRequestObserver, readFrameRequestObserver } from '../e2e/frame-request-observer.mjs';
import { requireIsolatedFrameTree } from '../e2e/frame-process-evidence.mjs';

function model() {
  const roles = ['main', 'middle', 'leaf'];
  const urls = roles.map((role, i) => `http://127.0.0.${i + 1}:24680/h06/owned/${role}#${role}%2Ffragment`);
  const snapshot = { frames: roles.map((role, i) => ({ role, url: urls[i], top: i === 0,
    children: i < 2 ? [urls[i + 1]] : [] })) };
  const tree = { fissionAutostart: true, frames: urls.map((url, i) => ({ url, contextId: 25769803777 + i,
    parentContextId: i ? 25769803776 + i : null, processId: 100 + i,
    innerWindowId: 34359738369 + i, remoteType: `webIsolated=${new URL(url).origin}` })) };
  return { tree, snapshot };
}

test('process oracle accepts independent raw frame order without equating native context IDs with extension frame IDs', () => {
  const { tree, snapshot } = model();
  tree.frames.reverse(); snapshot.frames.reverse();
  requireIsolatedFrameTree(tree, snapshot);
});

const mutations = {
  'Fission disabled': value => value.tree.fissionAutostart = false,
  'shared parent and child PID': value => value.tree.frames[1].processId = value.tree.frames[0].processId,
  'shared main and leaf PID': value => value.tree.frames[2].processId = value.tree.frames[0].processId,
  'missing process': value => delete value.tree.frames[1].processId,
  'noninteger process': value => value.tree.frames[1].processId = '101',
  'missing native frame': value => value.tree.frames.pop(),
  'duplicate native frame': value => value.tree.frames.push(structuredClone(value.tree.frames[0])),
  'duplicate native context ID': value => value.tree.frames[1].contextId = value.tree.frames[0].contextId,
  'wrong nested parent': value => value.tree.frames[2].parentContextId = value.tree.frames[0].contextId,
  'main has a parent': value => value.tree.frames[0].parentContextId = 9,
  'lost fragment': value => value.tree.frames[1].url = value.tree.frames[1].url.split('#')[0],
  'foreign document': value => value.tree.frames[2].url = 'https://example.com/foreign',
  'nonisolated process type': value => value.tree.frames[1].remoteType = 'web',
  'missing window identity': value => delete value.tree.frames[1].innerWindowId,
  'invalid context identity': value => value.tree.frames[1].contextId = -1,
  'same-site child': value => {
    const url = value.tree.frames[1].url.replace('127.0.0.2', '127.0.0.1');
    value.tree.frames[1].url = url; value.snapshot.frames[1].url = url; value.snapshot.frames[0].children = [url];
  }
};
for (const [name, mutate] of Object.entries(mutations)) test(`process oracle rejects ${name}`, () => {
  const value = model(); mutate(value);
  assert.throws(() => requireIsolatedFrameTree(value.tree, value.snapshot));
});

test('cross-site fixture listens directly on three owned loopback IPs and refuses external hosts', async () => {
  await assert.rejects(startFrameRequestFixture({ hosts: { middle: 'example.com' } }), /owned loopback/);
  const fixture = await startFrameRequestFixture({ hosts: { main: '127.0.0.1', middle: '127.0.0.2', leaf: '127.0.0.3' } });
  try {
    assert.equal(new Set(Object.values(fixture.origins).map(url => new URL(url).hostname)).size, 3);
    const entry = fixture.createCase('independent-network-controls', 'main');
    for (const [role, url] of Object.entries(entry.urls)) {
      const response = await new Promise((resolve, reject) => {
        const request = get(url, { agent: false }, response => {
          let body = ''; response.on('data', chunk => { body += chunk; });
          response.on('end', () => resolve({ status: response.statusCode, body }));
        });
        request.once('error', reject);
      });
      assert.equal(response.status, 200); assert.ok(response.body.includes(`data-frame-role="${role}"`));
    }
    assert.equal(fixture.requests.length, 3);
  } finally { await fixture.close(); }
});

test('cross-site passive observer registers exactly its owned IPs and retains the browser-process roundtrip', async () => {
  let listener, filter, roundtrip = false;
  const api = { runtime: { async getPlatformInfo() { roundtrip = true; } }, webRequest: { onBeforeRequest: {
    addListener(fn, value) { listener = fn; filter = value; }, hasListener(fn) { return listener === fn; }
  } } };
  const context = vm.createContext({ browser: api, URL, structuredClone, Date });
  const urls = model().snapshot.frames.map(frame => frame.url);
  assert.equal(await vm.runInContext(`(${installFrameRequestObserver.toString()})(${JSON.stringify(urls)})`, context), true);
  assert.equal(roundtrip, true);
  assert.deepEqual(structuredClone(filter), { urls: ['http://127.0.0.1/*', 'http://127.0.0.2/*', 'http://127.0.0.3/*'] });
  for (const [i, url] of urls.entries()) listener({ url: url.split('#')[0], requestId: `${i}`, frameId: 25769803777 + i });
  const observed = vm.runInContext(`(${readFrameRequestObserver.toString()})()`, context);
  assert.equal(observed.events.length, 3);
  assert.equal(observed.events[2].frameId, 25769803779);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDnrStartupProbe, assertDnrReadiness } from '../e2e/dnr-readiness.mjs';
import { observeDnrReadiness } from '../e2e/dnr-readiness-observer.mjs';

// Deterministic observer/real fixture-producer controls, not native DNR results.
function model(t) {
  let clock = 1000, navigations = 0, document;
  t.mock.method(Date, 'now', () => clock);
  const probe = createDnrStartupProbe();
  probe.htmlFor(new URL(probe.urls.reachable));
  clock++; probe.startColdLaunch(clock);
  const extensionOrigin = 'moz-extension://owned', postHttpBlocks = [];
  const blocked = () => ({ url: extensionOrigin + '/blocked.html?url=' + probe.host + '&reason=always',
    documentOrigin: ++clock });
  const attempt = (allowed = false) => {
    const next = JSON.parse(probe.htmlFor(new URL(probe.urls.attempt + '?origin=' + ++clock)));
    if (allowed) probe.htmlFor(new URL(next.url));
    document = blocked();
  };
  const options = { probe, extensionOrigin, observationFloorAt: clock, postHttpBlocks,
    readDocument: async () => document,
    navigateControl: async () => { navigations++; attempt(); },
    now: () => clock, wait: async ms => { clock += ms; } };
  return { probe, options, postHttpBlocks, blocked, attempt,
    advance: ms => { clock += ms; }, get navigations() { return navigations; } };
}

test('first native block passes without an extra control navigation', async t => {
  const m = model(t), report = await observeDnrReadiness(m.options);
  assertDnrReadiness(report);
  assert.equal(report.firstAttemptBlocked, true);
  assert.equal(m.navigations, 1);
  assert.deepEqual(m.postHttpBlocks, []);
});

test('first-navigation acceptance fails on an HTTP receipt before a later native block', async t => {
  const m = model(t);
  let navigations = 0;
  m.options.navigateControl = async () => m.attempt(++navigations === 1);
  await assert.rejects(observeDnrReadiness({ ...m.options, requireFirst: true }), /first startup navigation reached HTTP/);
  assert.equal(navigations, 1);
  assert.deepEqual(m.probe.snapshot().allowedRequests.map(row => row.attemptId), [1]);
});

test('the restored document can prove the first block without an automation navigation', async t => {
  const m = model(t);
  m.attempt();
  const report = await observeDnrReadiness({ ...m.options, requireFirst: true, navigateControl: undefined });
  assert.equal(report.firstAttemptBlocked, true);
  assert.equal(report.earlyAllowedRequests, 0);
  assert.equal(m.navigations, 0);
});

test('post-HTTP block resumes a fresh main-frame attempt and retains every early receipt', async t => {
  const m = model(t);
  let navigations = 0;
  m.options.navigateControl = async () => m.attempt(++navigations <= 2);
  const report = await observeDnrReadiness(m.options);
  assertDnrReadiness(report);
  assert.equal(navigations, 3);
  assert.equal(report.firstAttemptBlocked, false);
  assert.equal(report.earlyAllowedRequests, 2);
  assert.deepEqual(report.allowedRequests.map(r => r.attemptId), [1, 2]);
  assert.deepEqual(m.postHttpBlocks.map(r => r.attemptId), [1, 2]);
  assert.deepEqual(m.postHttpBlocks.map(r => r.receivedAt), report.allowedRequests.map(r => r.at));
  assert.ok(report.observation.documentOrigin > m.postHttpBlocks.at(-1).documentOrigin);
});

test('the same replaced document cannot dispatch a second continuation or count as the next block', async t => {
  const m = model(t);
  let navigations = 0, reads = 0, old;
  m.options.navigateControl = async () => {
    navigations++;
    if (navigations === 1) m.attempt(true);
    else if (navigations > 2) assert.fail('replayed a continuation for the old blocked document');
  };
  const read = m.options.readDocument;
  m.options.readDocument = async () => {
    reads++;
    if (reads === 1) old = await read();
    if (reads === 4) m.attempt();
    // Even after the next attempt exists, a delayed old read cannot prove it.
    return reads < 5 ? old : read();
  };
  const report = await observeDnrReadiness(m.options);
  assert.equal(navigations, 2); assert.equal(reads, 5);
  assert.equal(report.attempts.length, 2);
  assert.equal(m.postHttpBlocks.length, 1);
});

test('fallback-only enforcement never passes and does not renew the original 15-second deadline', async t => {
  const m = model(t), started = Date.now();
  let navigations = 0;
  m.options.navigateControl = async () => { navigations++; m.attempt(true); m.advance(1000); };
  await assert.rejects(observeDnrReadiness(m.options), /Timeout.*15000 ms; .*post-HTTP blocks/);
  assert.ok(navigations > 1);
  assert.ok(Date.now() - started < 16500, 'one deadline includes all continuation overhead');
  assert.equal(m.probe.snapshot().allowedRequests.length, navigations);
  assert.ok(m.postHttpBlocks.length > 1);
});

test('an unrelated extension page, reason or host cannot trigger continuation or readiness', async t => {
  for (const replace of [
    url => url.replace('moz-extension://owned', 'moz-extension://other'),
    url => url.replace('/blocked.html?', '/blocked.html/extra?'),
    url => url.replace('reason=always', 'reason=focus'),
    url => url.replace('url=dnr-blocked-', 'url=other-')
  ]) {
    const m = model(t);
    const read = m.options.readDocument;
    m.options.readDocument = async () => { const doc = await read(); return { ...doc, url: replace(doc.url) }; };
    await assert.rejects(observeDnrReadiness(m.options), /Timeout/);
    assert.equal(m.navigations, 1); assert.equal(m.postHttpBlocks.length, 0);
    t.mock.restoreAll();
  }
});

test('the known Firefox 128 actor transition may settle, but other native read failures remain fatal', async t => {
  const m = model(t);
  const read = m.options.readDocument;
  let reads = 0;
  m.options.readDocument = async () => {
    if (++reads === 1) throw new Error("script.evaluate: unknown error: AbortError: Actor 'MessageHandlerFrame' destroyed before query 'MessageHandlerFrameParent:sendCommand' was resolved");
    return read();
  };
  assertDnrReadiness(await observeDnrReadiness(m.options));
  const error = new Error('script.evaluate: JavaScript exception');
  m.options.readDocument = async () => { throw error; };
  await assert.rejects(observeDnrReadiness(m.options), e => e === error);
});

test('a block first observed after the deadline cannot pass', async t => {
  const m = model(t), read = m.options.readDocument;
  m.options.readDocument = async () => { m.advance(15000); return read(); };
  await assert.rejects(observeDnrReadiness(m.options), /Timeout/);
});

test('continuation navigation errors are not swallowed', async t => {
  const m = model(t), error = new Error('unknown browsing context');
  m.options.navigateControl = async () => {
    if (m.probe.snapshot().attempts.length) throw error;
    m.attempt(true);
  };
  await assert.rejects(observeDnrReadiness(m.options), e => e === error);
  assert.equal(m.postHttpBlocks.length, 1);
});

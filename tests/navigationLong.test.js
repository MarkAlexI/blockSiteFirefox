import test from 'node:test';
import assert from 'node:assert/strict';
import { startNavigationLongFixture } from '../e2e/navigation-long-fixture.mjs';
import { requireNavigationLongEvidence } from '../e2e/navigation-long-evidence.mjs';

function evidence() {
  const origin = 'http://127.0.0.1:50000', length = 40;
  const landing = `${origin}/r07/safe/landing?encoded=a%2Fb#final%2Ffragment`;
  const blockedUrl = 'moz-extension://owned/blocked.html';
  const usage = { usageSeconds: { '116999:general': 123, '116999:list-1': 43 },
    usageRemaindersMs: { '116999:general': 417, '116999:list-1': 991 }, lastSample: null };
  const e = { length, landing, blockedUrl, cases: [], requests: [] };
  for (const [group, mode] of ['safe', 'loop'].entries()) {
    const tabId = 11 + group, redirects = 10 + group * 40, blocks = 2;
    const sources = Array.from({ length }, (_, i) => `${origin}/r07/${mode}/blocked/${String(i).padStart(2, '0')}`);
    const targets = sources.map((_, i) => `${origin}/r07/${mode}/target/${String(i).padStart(2, '0')}?encoded=a%2Fb&step=${i}#hop-${String(i).padStart(2, '0')}%2Ffragment`);
    const hops = targets.map((to, i) => JSON.stringify([sources[i], to]));
    const snapshot = (at, count, terminal = false) => ({ at, dailyRuleUsage: structuredClone(usage), events: [],
      chains: terminal || !count ? {} : { [tabId]: { hops: hops.slice(0, count), fingerprint: hops[count - 1],
        document: `document-${mode}-${count}`, blocked: false } },
      statistics: { totalRedirects: redirects + count, redirectsToday: redirects + count,
        totalBlocked: blocks + (terminal && mode === 'loop' ? 1 : 0),
        blockedToday: blocks + (terminal && mode === 'loop' ? 1 : 0), successfulFocusSessions: 5 },
      tabs: [{ id: tabId, status: terminal || !count ? 'complete' : 'loading',
        url: terminal ? mode === 'safe' ? landing : blockedUrl : 'moz-extension://owned/redirect.html' }] });
    const checkpoints = Array.from({ length }, (_, i) => snapshot(group * 1000 + i * 10 + 2, i + 1));
    e.cases.push({ mode, tabId, sources, targets, initial: snapshot(group * 1000, 0),
      checkpoints, final: snapshot(group * 1000 + 500, length, true), navigationErrors: [] });
    e.requests.push(...targets.map((url, i) => ({ mode, step: i, url: url.split('#')[0], path: new URL(url).pathname,
      status: i % 2 ? 302 : 301, at: group * 1000 + i * 10 + 1, finishedAt: group * 1000 + i * 10 + 3 })));
  }
  return e;
}

// Oracle controls use constructed reports; only the native scenario establishes
// that the production extension actually follows all forty HTTP transitions.
test('long-chain oracle accepts forty held native checkpoints and the safe/loop controls', () => {
  requireNavigationLongEvidence(evidence());
});

test('long-chain oracle rejects an unmeasured hop, an arbitrary cap and a reset checkpoint', () => {
  for (const change of [e => e.cases[0].checkpoints.pop(),
    e => e.cases[0].checkpoints[33].chains[11].hops.shift(),
    e => e.cases[1].checkpoints[20].chains = {}]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationLongEvidence(e));
  }
});

test('long-chain oracle rejects repeated calls from one document and a lost target fragment', () => {
  for (const change of [e => { for (const state of e.cases[0].checkpoints) state.chains[11].document = 'same-document'; },
    e => { e.cases[0].targets[0] = e.cases[0].targets[0].split('#')[0]; }]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationLongEvidence(e));
  }
});

test('long-chain oracle rejects duplicated redirect counts, premature blocks and changed Focus statistics', () => {
  for (const change of [e => e.cases[0].checkpoints[20].statistics.totalRedirects++,
    e => e.cases[0].checkpoints[20].statistics.blockedToday++,
    e => e.cases[1].final.statistics.totalBlocked++,
    e => e.cases[1].final.statistics.successfulFocusSessions++]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationLongEvidence(e));
  }
});

test('long-chain oracle rejects one lost millisecond and transient corruption repaired before completion', () => {
  for (const change of [e => e.cases[1].final.dailyRuleUsage.usageRemaindersMs['116999:general']++, e => {
    const usage = structuredClone(e.cases[0].initial.dailyRuleUsage); usage.usageSeconds = {};
    e.cases[0].final.events.push({ type: 'storage:local', value: { dailyRuleUsage: { newValue: usage } } });
  }]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationLongEvidence(e));
  }
});

test('long-chain oracle rejects fixture safety stops and checkpoints observed outside the held response', () => {
  for (const change of [e => e.requests.push({ mode: 'loop', step: 0, status: 508, path: '/r07/loop/target/00' }),
    e => e.requests[20].finishedAt = e.cases[0].checkpoints[20].at - 1,
    e => e.requests[20].at = e.cases[0].checkpoints[20].at + 1,
    e => e.requests[20].status = 200]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationLongEvidence(e));
  }
});

test('long-chain oracle rejects a lost final fragment, a lingering checkpoint and unexpected navigation errors', () => {
  for (const change of [e => e.cases[0].final.tabs[0].url = e.landing.split('#')[0],
    e => e.cases[0].final.chains = e.cases[0].checkpoints[39].chains,
    e => e.cases[1].navigationErrors.push('unexpected native error')]) {
    const e = evidence(); change(e); assert.throws(() => requireNavigationLongEvidence(e));
  }
});

test('long-chain HTTP fixture holds headers, alternates 301/302 and rejects a repeated wire request', async () => {
  const fixture = await startNavigationLongFixture(), pendingRequests = [];
  try {
    assert.equal(fixture.length, 40);
    assert.equal(fixture.owns(new URL(fixture.origin)), true);
    assert.equal(fixture.owns(new URL('http://external.example/r07')), false);
    for (const [mode, step] of [['safe', 0], ['safe', 39], ['loop', 39]]) {
      let completed = false;
      const request = fetch(fixture.target(mode, step), { redirect: 'manual' }).then(response => {
        completed = true; return response;
      });
      pendingRequests.push(request);
      const deadline = Date.now() + 5000;
      while (!fixture.pending.some(held => held.mode === mode && held.step === step) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(fixture.pending.some(held => held.mode === mode && held.step === step));
      assert.equal(completed, false, 'native request has not received headers');
      fixture.release(mode, step);
      const response = await request;
      assert.equal(response.status, step % 2 ? 302 : 301);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const expected = step === 0 ? `${fixture.blocked(mode, 1)}?encoded=a%2Fb#route-01%2Ffragment`
        : mode === 'safe' ? fixture.landing : `${fixture.blocked(mode, 0)}#return%2Ffragment`;
      assert.equal(response.headers.get('location'), expected);
      await response.text();
    }
    const repeated = await fetch(fixture.target('safe', 0), { redirect: 'manual' });
    assert.equal(repeated.status, 508); await repeated.text();
    assert.throws(() => fixture.release('safe', 0), /No held HTTP/);
  } finally { await fixture.close(); await Promise.allSettled(pendingRequests); }
});

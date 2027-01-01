import assert from 'node:assert/strict';
import { spentMs, owners, deadline, blocked, dailyBudgetMs } from './daily-limit-upgrade-evidence.mjs';

// A navigation that happens to use the HTTP cache is not a BFCache restore.
// Eviction on a real extension update is a separate (non-restore) outcome.
export function classifyHistory(before, after, getsBefore, getsAfter, { allowEviction = false } = {}) {
  const show = after.events.findLast(event => event.type === 'pageshow' &&
    event.path === after.path && event.token === after.token);
  assert.ok(show?.trusted, 'trusted pageshow for current document');
  assert.equal(after.path, before.path);
  assert.equal(after.visibility, 'visible');
  assert.equal(after.focused, true);
  if (show.persisted) {
    assert.equal(after.token, before.token, 'same document token');
    assert.equal(after.timeOrigin, before.timeOrigin, 'same performance time origin');
    assert.equal(after.draft, before.draft, 'retained page state');
    assert.equal(getsAfter, getsBefore, 'BFCache never requests the document again');
    return 'BFCACHE_RESTORE';
  }
  assert.ok(allowEviction, 'expected genuine BFCache restoration');
  assert.equal(show.persisted, false);
  assert.notEqual(after.token, before.token, 'eviction must create a new document');
  assert.notEqual(after.timeOrigin, before.timeOrigin, 'eviction must have a new time origin');
  return 'FRESH_DOCUMENT_AFTER_UPDATE';
}

export function assertPausedSegment(active, paused, leaveStarted, minimum = 1000) {
  const delta = spentMs(paused) - spentMs(active);
  const start = active.dailyRuleUsage.lastSample.timestamp;
  assert.equal(paused.dailyRuleUsage.date, active.dailyRuleUsage.date);
  assert.ok(leaveStarted >= start, 'observed active interval precedes navigation');
  assert.ok(delta >= minimum, 'observed active interval is charged');
  assert.ok(delta <= paused.at - start, 'no duplicate or unknown elapsed charge');
  assert.ok(spentMs(paused) < dailyBudgetMs, 'positive remainder');
  assert.deepEqual(owners(paused), []);
  assert.equal(deadline(paused), undefined);
  assert.equal(blocked(paused), false);
}

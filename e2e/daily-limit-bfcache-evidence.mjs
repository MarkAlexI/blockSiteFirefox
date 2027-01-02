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


// Each real installation must have its own receipt, in order, with the same
// persistent browser/profile/add-on. A single event, a reinstall, or a
// duplicated update from an earlier hop cannot satisfy a chained upgrade.
export function assertUpgradeHop({ before, after, events, expectedPreviousVersions, toVersion,
  startedAt, observedAt, previousObservedAt = null }) {
  const previousVersion = expectedPreviousVersions.at(-1);
  assert.ok(previousVersion && previousVersion !== toVersion);
  assert.equal(before.version, previousVersion);
  assert.equal(after.version, toVersion);
  assert.ok(Number.isInteger(before.pid) && before.pid > 0);
  assert.ok(typeof before.profile === 'string' && before.profile);
  assert.ok(typeof before.id === 'string' && before.id);
  for (const key of ['id', 'pid', 'profile', 'temporary']) assert.equal(after[key], before[key]);
  assert.equal(before.temporary, false);
  assert.equal(after.temporary, false);
  assert.deepEqual(events.map(event => event.details),
    expectedPreviousVersions.map(previousVersion => ({ reason: 'update', previousVersion })),
    'exact ordered native update receipts, without missing or duplicate events');
  assert.ok(events.every(event => event.extensionId === before.id && Number.isFinite(event.at)),
    'native update receipt belongs to the installed extension');
  assert.ok(Number.isFinite(startedAt) && Number.isFinite(observedAt) && observedAt >= startedAt);
  if (previousObservedAt !== null) assert.ok(startedAt >= previousObservedAt, 'next install follows previous receipt');
  for (let i = 1; i < events.length; i++) assert.ok(events[i].at >= events[i - 1].at, 'ordered native receipt timestamps');
  assert.ok(events.at(-1).at >= startedAt && events.at(-1).at <= observedAt,
    'the latest native receipt belongs to this installation window');
}

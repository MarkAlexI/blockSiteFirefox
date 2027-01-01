import assert from 'node:assert/strict';
export const dailyKey = '751:general';
export const dailyBudgetMs = 60_000;
export function spentMs(s) {
  const u = s.dailyRuleUsage;
  assert.equal(u.version, 2);
  const seconds = u.usageSeconds[dailyKey];
  const remainder = u.usageRemaindersMs?.[dailyKey] ?? 0;
  assert.ok(Number.isSafeInteger(seconds) && seconds >= 0, 'durable seconds');
  assert.ok(Number.isInteger(remainder) && remainder >= 0 && remainder < 1000, 'durable milliseconds');
  return 1000 * seconds + remainder;
}
export const owners = s => s.dailyRuleUsage.lastSample?.assignmentKeys ?? [];
export const deadline = s => s.alarms.find(a => a.name === 'daily_limit_deadline');
export const blocked = s => s.dnr.some(r => r.id === 751);
export function assertHiddenBudget(before, after) {
  assert.equal(after.dailyRuleUsage.date, before.dailyRuleUsage.date);
  assert.equal(spentMs(after), spentMs(before), 'hidden interval must not change the budget by even one millisecond');
  assert.deepEqual(owners(after), [], 'hidden document must not own an accounting segment');
  assert.equal(deadline(after), undefined, 'hidden document must not have a deadline');
  assert.equal(blocked(after), false, 'hidden interval must not exhaust the limit');
}
export function assertResumedBudget(before, after, frontStarted) {
  assert.equal(after.dailyRuleUsage.date, before.dailyRuleUsage.date);
  const delta = spentMs(after) - spentMs(before);
  const sample = after.dailyRuleUsage.lastSample;
  assert.deepEqual(owners(after), [dailyKey]);
  assert.ok(sample.timestamp >= frontStarted, 'fresh foreground sample');
  assert.ok(delta >= 0 && delta <= sample.timestamp - frontStarted, 'resume must not charge hidden or update time');
  assert.ok(spentMs(after) < dailyBudgetMs, 'positive remaining budget');
  assert.equal(blocked(after), false);
  assert.equal(after.alarmApiReady, true, 'native alarms must be observable');
  assert.ok(deadline(after), 'native Daily Limit deadline required');
  assert.ok(deadline(after).scheduledTime > after.at, 'deadline is still in the future');
  assert.ok(Math.abs(deadline(after).scheduledTime -
    (sample.timestamp + dailyBudgetMs - spentMs(after))) < 1000, 'deadline agrees with remaining milliseconds');
}
export function assertRetainedDocument(before, after, visibility) {
  for (const key of ['url', 'timeOrigin', 'marker', 'value']) assert.equal(after[key], before[key], 'retained document: ' + key);
  assert.equal(after.visibility, visibility);
}

// Exact usage is monotonic within a local day. Only observed foreground time
// can account for growth; a later sample cannot justify an earlier block.
export function assertActiveBudget(before, after, earliestDeadline) {
  assert.equal(after.dailyRuleUsage.date,before.dailyRuleUsage.date,'same local accounting day');
  const prev=before.dailyRuleUsage.lastSample, next=after.dailyRuleUsage.lastSample;
  const delta=spentMs(after)-spentMs(before);
  assert.ok(delta>=0,'no spent budget rollback');
  assert.ok(prev && next && next.timestamp>=prev.timestamp,'no sample timestamp rollback');
  assert.ok(delta<=next.timestamp-prev.timestamp,'no duplicate or unobserved elapsed charge');
  if(blocked(after)) {
    assert.ok(spentMs(after)>=dailyBudgetMs,'DNR requires exhausted budget');
    assert.ok(after.at>=earliestDeadline-1000,'no premature DNR before measured deadline');
  }
  if(deadline(after) && owners(after).includes(dailyKey) && spentMs(after)<dailyBudgetMs) {
    const due=next.timestamp+dailyBudgetMs-spentMs(after);
    assert.ok(Math.abs(deadline(after).scheduledTime-due)<1000,'native deadline agrees with precise remaining time');
  }
}

export function assertNaturalDailyExpiry(evidence) {
  const {before,exhausted,deadlineEvents,latestDeadline}=evidence;
  const due=deadline(before).scheduledTime;
  assertActiveBudget(before,exhausted,due);
  assert.ok(spentMs(exhausted)>=dailyBudgetMs && blocked(exhausted),'durable exhaustion with native DNR');
  assert.equal(deadline(exhausted),undefined,'exhausted rule must not retain its one-shot deadline');
  assert.equal(deadlineEvents.length,1,'exactly one native alarm delivery');
  const {at,alarm}=deadlineEvents[0];
  assert.equal(alarm.name,'daily_limit_deadline');
  assert.ok(alarm.scheduledTime>=due-1000 && alarm.scheduledTime<=latestDeadline+1000,'deadline within comparable foreground/update window');
  assert.ok(at>=alarm.scheduledTime-1000 && at<=exhausted.at,'native delivery precedes the confirmed exhaustion snapshot');
}

export function assertExhaustedBudget(before, after) {
  assert.equal(after.dailyRuleUsage.date,before.dailyRuleUsage.date);
  assert.ok(spentMs(before)>=dailyBudgetMs,'already-exhausted precondition');
  assert.equal(spentMs(after),spentMs(before),'already spent budget must survive update exactly');
  assert.deepEqual(owners(after),[],'no active segment after leaving exhausted origin');
  assert.equal(deadline(after),undefined,'no deadline resurrected for exhausted budget');
  assert.equal(blocked(after),true,'exhausted DNR rule retained');
}

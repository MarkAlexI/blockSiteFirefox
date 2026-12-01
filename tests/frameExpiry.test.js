import test from 'node:test';
import assert from 'node:assert/strict';
import { isFrameExpirySettled, assertFrameUsagePreserved } from '../e2e/frame-scenarios.mjs';

// Reduced native macOS arm64 CI boundary: the final write crossed a whole
// second before the first exhausted-parent tab was created, without any iframe
// accounting. Keep the actual millisecond values, not a rounded tolerance.
const deadline = 1796118888120;
const usage = (seconds, remainder, assignmentKeys) => ({ version: 2, date: '2026-12-01',
  usageSeconds: { '21:general': seconds }, usageRemaindersMs: { '21:general': remainder },
  lastSample: { timestamp: assignmentKeys.length ? 1796118889098 : 1796118889299, assignmentKeys } });
function boundary() {
  return { state: { dailyRuleUsage: usage(60, 978, ['21:general']), dnr: [{ id: 22 }, { id: 21 }] },
    live: false, deadline: null, observation: { history: [
      { kind: 'frame-alarm', at: 1796118889101, alarm: { name: 'daily_limit_deadline', scheduledTime: deadline } },
      { kind: 'removed', at: 1796118889277, tabId: 4 }
    ] } };
}
test('native tab removal and installed DNR cannot freeze an owner that is still charging', () => {
  const value = boundary();
  assert.ok(value.state.dailyRuleUsage.usageSeconds['21:general'] >= 60 && !value.live);
  assert.equal(isFrameExpirySettled(value, deadline, 1796118890000), false);
});
test('the final native close transition supplies the exact 61179ms baseline', () => {
  const value = boundary();value.state.dailyRuleUsage = usage(61, 179, []);
  value.observation.history.push({ kind: 'usage', at: 1796118889347, value: value.state.dailyRuleUsage });
  assert.equal(isFrameExpirySettled(value, deadline, 1796118889400), false, 'the observation has not settled yet');
  assert.equal(isFrameExpirySettled(value, deadline, 1796118889600), true);
  assert.equal(isFrameExpirySettled({ ...value, state: { ...value.state,
    dailyRuleUsage: { ...value.state.dailyRuleUsage, lastSample: null } } }, deadline, 1796118889600), true);
});
test('native deadline, DNR and closed-tab controls remain required', () => {
  const value = boundary();value.state.dailyRuleUsage = usage(61, 179, []);
  const now = 1796118890000;
  for (const mutate of [v => { v.live = true; }, v => { v.deadline = { scheduledTime: deadline }; },
    v => { v.state.dnr.pop(); }, v => { v.observation.history[0].alarm.scheduledTime++; },
    v => { v.state.dailyRuleUsage.usageSeconds['21:general'] = 59; },
    v => { delete v.state.dailyRuleUsage.lastSample; }]) {
    const copy = structuredClone(value);mutate(copy);assert.equal(isFrameExpirySettled(copy, deadline, now), false);
  }
});
test('exhausted iframe snapshots and passive writes preserve exact seconds and remainders', () => {
  const base = usage(61, 179, []), next = structuredClone(base);next.lastSample.timestamp++;
  assert.doesNotThrow(() => assertFrameUsagePreserved(base, [next], [{ kind: 'usage', value: next }]));
  for (const mutate of [v => { v.usageRemaindersMs['21:general']++; },
    v => { v.usageRemaindersMs['21:general']--; }, v => { v.usageSeconds['21:general']--; },
    v => { v.lastSample.assignmentKeys = ['21:general']; }]) {
    const copy = structuredClone(base);mutate(copy);
    assert.throws(() => assertFrameUsagePreserved(base, [copy], []));
    assert.throws(() => assertFrameUsagePreserved(base, [base], [{ kind: 'usage', value: copy }, { kind: 'usage', value: base }]),
      'a later correct snapshot cannot hide an intermediate accounting error');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { settlePopoverPhase } from '../e2e/close-behavior-scenarios.mjs';

// Model the observation boundary only; the native scenario still exercises
// real dialogs, native Escape and a trusted toggle listener in the browser.
const opened = { state: 'open', trusted: true };
const closed = { state: 'closed', trusted: true };
const snapshot = (popoverOpen, popovers) => ({
  step: 'popover', parentOpen: true, childOpen: true, popoverOpen,
  focusReturned: !popoverOpen, trace: { popovers }
});
const page = (...snapshots) => ({
  reads: 0,
  async evaluate() { return structuredClone(snapshots[Math.min(this.reads++, snapshots.length - 1)]); }
});

for (const [name, open, pending, ready] of [
  ['open', true, snapshot(true, []), snapshot(true, [opened])],
  ['closed', false, snapshot(false, [opened]), snapshot(false, [opened, closed])]
]) test('popover ' + name + ' waits for the queued native event as well as visibility', async () => {
  const p = page(pending, ready);
  // Old visibility-only poll would accept pending and miss the event.
  assert.equal(pending.popoverOpen, open);
  assert.equal(pending.trace.popovers.some(e => e.state === name), false);
  assert.deepEqual(await settlePopoverPhase(p, open), ready);
  assert.equal(p.reads, 2);
});

test('closed phase does not accept an event while the popover remains open', async () => {
  const p = page(snapshot(true, [opened, closed]), snapshot(false, [opened, closed]));
  assert.equal((await settlePopoverPhase(p, false)).popoverOpen, false);
  assert.equal(p.reads, 2);
});

test('missing toggle fails without another input or a fabricated event', async () => {
  const p = page(snapshot(false, [opened]));
  await assert.rejects(settlePopoverPhase(p, false, 40), /native popover closed and toggle event settled/);
});

for (const [name, events] of [
  ['synthetic close', [opened, { ...closed, trusted: false }]],
  ['synthetic open', [{ ...opened, trusted: false }, closed]],
  ['coalesced or missing open', [closed]],
  ['out of order', [closed, opened]],
  ['duplicate close', [opened, closed, closed]]
]) test('closed phase rejects ' + name, async () => {
  await assert.rejects(settlePopoverPhase(page(snapshot(false, events)), false),
    /separate native toggle events in transition order/);
});

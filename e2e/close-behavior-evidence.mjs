import assert from 'node:assert/strict';

export function requireCloseBehaviorEvidence(e) {
  assert.equal(e.schemaVersion, 1);
  assert.deepEqual(e.rulesAfter, e.rulesBefore, 'close requests cannot delete a rule');
  assert.equal(e.rulesBefore.length, 1); assert.equal(e.passwordStillEnabled, true);
  if (e.scenario === '146') {
    assert.equal(e.surface, 'options'); assert.equal(e.capabilities.popover, true);
    assert.equal(typeof e.capabilities.closeWatcher, 'boolean');
    if (e.capabilities.closeWatcher) {
      const group = e.watcherGrouping; assert.equal(group.status, 'passed'); assert.equal(group.inputsBefore, 0);
      assert.deepEqual(group.closed, [1, 1]); assert.equal(group.menusHidden, true); assert.equal(group.escapeTrusted, true);
      assert.equal(typeof group.activation.observable, 'boolean');
      if (group.activation.observable) { assert.equal(group.activation.active, false); assert.equal(group.activation.previouslyActive, false); }
    } else assert.deepEqual(e.watcherGrouping, { status: 'unsupported' });
    assert.equal(e.nested.length, 3);
    for (const step of e.nested) {
      assert.equal(step.focusReturned, true, step.step);
      assert.ok(step.trace.keys.length && step.trace.keys.every(key => key.key === 'Escape' && key.trusted));
    }
    const [popover, child, parent] = e.nested;
    assert.equal(popover.step, 'popover'); assert.equal(popover.popoverOpen, false);
    assert.equal(popover.parentOpen, true); assert.equal(popover.childOpen, true);
    assert.equal(popover.trace.parentCancel, 0); assert.equal(popover.trace.childCancel, 0);
    assert.ok(popover.trace.popovers.some(event => event.state === 'closed' && event.trusted));
    assert.equal(child.step, 'child'); assert.equal(child.parentOpen, true); assert.equal(child.childOpen, false);
    assert.equal(child.trace.childCancel, 1); assert.equal(child.trace.childClose, 1); assert.equal(child.trace.parentCancel, 0);
    assert.equal(parent.step, 'parent'); assert.equal(parent.parentOpen, false); assert.equal(parent.childOpen, false);
    assert.equal(parent.trace.parentCancel, 1); assert.equal(parent.trace.parentClose, 1); assert.equal(parent.trace.childClose, 1);
    assert.deepEqual(e.pendingDismiss, { open: false, focusReturned: true, ready: true, released: false, bytes: 32, calls: 1 });
    assert.deepEqual(e.afterRelease, { open: true, draft: 'fresh-draft-146', busy: 'false', released: true, calls: 1 });
    assert.deepEqual(e.fallbackFocus, { openerRemoved: true, open: false, active: 'add-rule' });
    return { nativePopover: 'passed', nestedDialogs: 'passed', lateCryptoCancellation: 'passed', focusRestoration: 'passed', androidBack: 'not-run' };
  }
  assert.equal(e.scenario, '147'); assert.equal(e.surface, 'toolbar'); assert.equal(e.inputBackend.xtest, true);
  assert.equal(e.rounds.length, 2);
  for (const [index, round] of e.rounds.entries()) {
    assert.equal(round.round, index); assert.equal(round.viewCount, 1); assert.ok(round.token?.length > 10);
    assert.equal(round.before.surface, 'toolbar'); assert.equal(round.before.modalOpen, false); assert.equal(round.before.draftLength, 0);
    assert.equal(typeof round.before.closeWatcher, 'boolean');
    for (const input of [round.pointer, round.escape]) {
      assert.equal(input.backend, 'XTEST'); assert.equal(input.windowId, e.inputBackend.windowId);
      assert.ok(Number.isFinite(input.sentAt) && input.completedAt >= input.sentAt);
    }
    assert.equal(round.escape.key, 'Escape');
    assert.equal(e.journal.filter(event => event.round === index && event.type === 'delete-click' && event.trusted).length, 1);
    if (round.after.viewCount === 0) assert.equal(round.after.focus, 'document-destroyed');
    else { assert.equal(round.after.viewCount, 1); assert.deepEqual(round.after.modal, { open: false, draftLength: 0, focusReturned: true }); }
  }
  if (e.rounds[0].after.viewCount === 0) assert.notEqual(e.rounds[0].token, e.rounds[1].token, 'reopen has a new real document');
  return { nativeToolbar: 'passed', safeReopen: 'passed', dismissal: e.rounds.map(r => r.after.viewCount ? 'modal-only' : 'whole-surface'), androidBack: 'not-run' };
}

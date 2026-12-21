import assert from 'node:assert/strict';

export function semanticReopenDnr(rules) {
  assert.ok(Array.isArray(rules), 'native DNR rules are required');
  return rules.map(({ id, ...rule }) => rule)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

export function requirePopupReopenEvidence(evidence) {
  assert.equal(evidence.schemaVersion, 1);
  assert.equal(evidence.scenario, '151');
  const { id, url } = evidence.rule;
  assert.ok(Number.isInteger(id) && typeof url === 'string' && url.length > 0);
  const baseline = evidence.baseline;
  assert.ok(baseline.dnr.length > 0, 'initial enabled rule has native DNR');
  assert.equal(evidence.cycles.length, 20, 'all twenty native cycles completed');
  const tokens = new Set();
  let revision = baseline.revision;
  for (let index = 0; index < 20; index++) {
    const row = evidence.cycles[index], disabled = index % 2 === 0;
    assert.equal(row.cycle, index + 1);
    assert.ok(typeof row.popupToken === 'string' && row.popupToken.length > 0);
    assert.equal(tokens.has(row.popupToken), false, 'every reopened popup is a new document');
    tokens.add(row.popupToken);
    assert.equal(row.popupViewsBefore, 0); assert.equal(row.popupViewsOpen, 1);
    assert.deepEqual(row.rendered, [{ id, url, pressed: String(disabled) }], 'reopened UI reflects the prior saved state');
    assert.equal(row.ruleCount, 1); assert.equal(row.assignmentCount, 1);
    assert.equal(row.ruleId, id); assert.equal(row.url, url);
    assert.equal(row.disabled, disabled); assert.equal(row.savedAfterClose, disabled);
    assert.equal(row.beforeRevision, revision, 'no retired view changed the saved rule');
    assert.ok(typeof row.afterRevision === 'string' && row.afterRevision.length > 0);
    assert.notEqual(row.afterRevision, row.beforeRevision);
    revision = row.afterRevision;
    assert.equal(row.beforeGeneration, baseline.generation);
    assert.equal(row.afterGeneration, baseline.generation, 'ordinary toggle preserves replacement generation');
    assert.deepEqual(row.dnr, disabled ? [] : baseline.dnr);
    assert.equal(row.toggleTrusted, true); assert.equal(row.toggleInput.backend, 'XTEST');
    assert.equal(row.close.type, (index + 1) % 5 === 0 ? 'options' : 'escape');
    assert.equal(row.close.input.backend, 'XTEST'); assert.equal(row.close.viewsAfter, 0);
    if (row.close.type === 'escape') assert.equal(row.close.input.key, 'Escape');
    else assert.equal(row.close.optionsActive, true);
  }
  assert.equal(evidence.options.length, 5, 'initial Options plus four native reopenings');
  assert.equal(new Set(evidence.options.map(row => row.token)).size, 5);
  assert.equal(new Set(evidence.options.map(row => row.timeOrigin)).size, 5);
  for (let index = 0; index < 5; index++) {
    const row = evidence.options[index];
    assert.ok(typeof row.token === 'string' && row.token.length > 0);
    assert.ok(Number.isFinite(row.timeOrigin) && row.timeOrigin > 0);
    assert.equal(row.afterCycle, index * 5);
    if (index) {
      assert.equal(row.previousToken, evidence.options[index - 1].token);
      assert.equal(row.previousAbsent, true, 'retired Options is absent from native extension views');
    }
  }
  assert.equal(evidence.navigation.length, 2, 'allowed and blocked controls both ran');
  const blockedPage = new URL(evidence.blockedPage);
  assert.ok(['chrome-extension:', 'moz-extension:'].includes(blockedPage.protocol));
  assert.equal(blockedPage.pathname, '/blocked.html');
  const [allowed, blocked] = evidence.navigation;
  assert.equal(allowed.cycle, 1); assert.equal(allowed.actual, allowed.requested);
  assert.equal(allowed.heading, 'BD E2E fixture');
  assert.equal(blocked.cycle, 2); assert.notEqual(blocked.actual, blocked.requested);
  assert.ok(blocked.actual.startsWith(evidence.blockedPage + '?'), 'real native extension blocking page');
  for (const row of evidence.navigation) assert.equal(new URL(row.requested).hostname, url);
  assert.deepEqual(evidence.final, { ruleCount: 1, assignmentCount: 1, ruleId: id, url, disabled: false,
    revision, generation: baseline.generation, dnr: baseline.dnr });
  return { cycles: 20, optionsDocuments: 5, nativeEscapeCloses: 16, optionsLinkCloses: 4, navigationControls: 2 };
}

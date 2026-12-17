import test from 'node:test';
import assert from 'node:assert/strict';
import { createDnrUrlFilter, getBlacklistTargetKey } from '../rules/dnrRuleFactory.js';
import { doesUrlMatchBlockRule } from '../rules/urlRuleMatcher.js';
import { RulesManager } from '../rules/rulesManager.js';

for (const scheme of ['http', 'https']) for (const [name, code] of [['TAB', 9], ['LF', 10], ['CR', 13]]) {
  test(`accepted ${name} inside ${scheme} scheme keeps its actual target and duplicate identity`, () => {
    const canonical = `${scheme}://controls144.bd-e2e.test:43144/left`;
    const input = scheme.slice(0, 2) + String.fromCharCode(code) + scheme.slice(2) + '://controls144.bd-e2e.test:43144/left';
    assert.equal(new RulesManager().validateRule(input, '', null, 'social').isValid, true);
    assert.equal(new URL(input).href, canonical);
    assert.equal(createDnrUrlFilter(input), '||controls144.bd-e2e.test:43144/left');
    assert.equal(getBlacklistTargetKey(input), getBlacklistTargetKey(canonical));
    assert.equal(doesUrlMatchBlockRule(canonical, input), true);
  });
}

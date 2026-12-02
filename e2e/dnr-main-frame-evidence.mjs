import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mainFramePriorityCases } from './dnr-main-frame-fixture.mjs';
import { prioritySources } from './dnr-priority-fixture.mjs';
import { priorityRulesetId, priorityRulesPath } from './dnr-priority-runtime.mjs';
import { requirePriorityUsage } from './dnr-priority-evidence.mjs';

const ordered = rules => [...rules].sort((a,b) => a.id - b.id);
const omitNull = value => Array.isArray(value) ? value.map(omitNull) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([, field]) => field != null).map(([key, field]) => [key, omitNull(field)])) : value;
const shape = rule => {
  const condition = omitNull(rule.condition);
  if (condition.isUrlFilterCaseSensitive === false) delete condition.isUrlFilterCaseSensitive;
  return { id: rule.id, priority: rule.priority, action: omitNull(rule.action), condition };
};
export function requireNativeMainFrameBlock(result, userAgent) {
  if (/Firefox\//.test(userAgent)) {
    // Firefox BiDi reports NS_ERROR_ABORT and retains the old document. This
    // signal alone is not proof of DNR: the full oracle additionally requires
    // the same URL to redirect after only its winning block rule is removed.
    if(result.navigationError)assert.match(result.navigationError.message,/\bNS_ERROR_ABORT\b/);
    assert.equal(result.nativeErrors?.length,1);
    const error=result.nativeErrors[0];
    assert.equal(error.errorText,'NS_ERROR_ABORT');assert.ok(error.requestId);
    assert.ok(result.nativeContext);assert.equal(error.context,result.nativeContext);
    assert.equal(error.url.split('#')[0],result.attemptedUrl.split('#')[0]);
  } else {
    assert.equal(result.nativeErrors?.length,1);const error=result.nativeErrors[0];
    assert.equal(error.errorText,'net::ERR_BLOCKED_BY_CLIENT');assert.equal(error.isMainFrame,true);
    assert.equal(error.url.split('#')[0],result.attemptedUrl.split('#')[0]);
    if(result.navigationError)assert.match(result.navigationError.message,/\bnet::ERR_BLOCKED_BY_CLIENT\b/);
  }
}
export function requireMainFramePriorityEvidence(e) {
  const definitions = mainFramePriorityCases(e.origin), ids = definitions.map(item => item.rules.dynamic.id);
  assert.equal(definitions.length,10); assert.deepEqual(e.definitions,definitions);
  assert.equal(e.provenance.permissionsUnchanged,true); assert.equal(e.provenance.manifestOnlyAddsStaticRuleset,true);
  assert.equal(e.provenance.allOtherSourceBytesUnchanged,true);
  assert.equal(e.provenance.sourceWorkerSha256,e.provenance.testWorkerSha256);
  assert.deepEqual(e.provenance.addedFiles,[priorityRulesPath]);
  assert.equal(e.provenance.staticRulesSha256,createHash('sha256').update(JSON.stringify(definitions.map(item=>item.rules.static),null,2)+'\n').digest('hex'));
  assert.deepEqual(e.phases.map(item=>item.name),['forward','reverse']);
  const base = e.baseline, stats = base.statistics;
  assert.equal(e.calendar.date,stats.lastResetDate);assert.match(e.calendar.key,/^\d{4}-\d\d-\d\d$/);
  const blockStatistics=count=>({...stats,totalBlocked:stats.totalBlocked+count,blockedToday:stats.blockedToday+count,
    dailyHistory:{...stats.dailyHistory,[e.calendar.key]:{blocked:0,redirected:0,focusSessions:0,...stats.dailyHistory[e.calendar.key],
      blocked:(stats.dailyHistory[e.calendar.key]?.blocked||0)+count}}});
  const usageAndStats = state => { requirePriorityUsage(state.dailyRuleUsage); assert.deepEqual(state.statistics,stats); };
  usageAndStats(base); assert.deepEqual(base.dynamic.map(rule=>rule.id).sort((a,b)=>a-b),[1231,1232]);
  assert.deepEqual(base.enabledStatic,[...e.provenance.originalEnabledStatic,priorityRulesetId].sort());
  for (const phase of e.phases) {
    assert.deepEqual(phase.order,phase.name === 'forward' ? prioritySources : [...prioritySources].reverse());
    assert.deepEqual(phase.results.map(row=>row.key),definitions.map(row=>row.key));
    const phaseState = state => {
      assert.equal(state.minuteAlarm,null); usageAndStats(state);
      assert.deepEqual(state.enabledStatic,[...e.provenance.originalEnabledStatic,priorityRulesetId].sort());
      for (const source of ['dynamic','session']) {
        assert.deepEqual(ordered(state[source].filter(rule=>ids.includes(rule.id))).map(shape),ordered(definitions.map(item=>item.rules[source])).map(shape));
        assert.deepEqual(ordered(state[source].filter(rule=>!ids.includes(rule.id))),ordered(base[source]));
      }
    };
    phaseState(phase.state);
    for (const [index,result] of phase.results.entries()) {
      const entry = definitions[index], before = result.before, after = result.document;
      assert.equal(result.attemptedUrl,`${entry.target}?order=${phase.name}#source%2Ffragment`);
      assert.equal(before.top,true); assert.ok(before.token); assert.ok(Number.isFinite(before.timeOrigin));
      assert.equal(before.url,`${e.origin}/h02-main-frame/control/${entry.key}?order=${phase.name}#control%2Ffragment`);
      assert.equal(before.kind,'control'); assert.equal(before.key,entry.key); assert.equal(before.source,null);
      assert.equal(before.link,result.attemptedUrl);
      const controls = e.requests.filter(row=>row.phase===phase.name && row.stage==='primary' && row.kind==='control' && row.key===entry.key);
      assert.equal(controls.length,1); assert.equal(controls[0].token,before.token); assert.equal(controls[0].status,200);
      const requests = e.requests.filter(row=>row.phase===phase.name && ['probe','landing'].includes(row.kind) && row.key===entry.key);
      const xhr = requests.filter(row=>new URL(row.url).searchParams.get('channel')==='xhr');
      const hits = requests.filter(row=>new URL(row.url).searchParams.get('channel')!=='xhr'&&row.stage==='primary');
      const differentialHits=requests.filter(row=>row.stage==='without-block');
      assert.deepEqual(result.afterXhr,before,'same-address XHR does not replace the control document');
      assert.equal(xhr.length,1); assert.equal(xhr[0].kind,'probe'); assert.equal(xhr[0].source,null);
      assert.equal(xhr[0].status,200); assert.equal(xhr[0].method,'GET'); assert.ok(xhr[0].token);
      assert.equal(result.xhr.ok,true); assert.equal(result.xhr.status,200);
      assert.equal(result.xhr.url.split('#')[0],`${entry.target}?order=${phase.name}&channel=xhr`);
      assert.ok(result.xhr.body.includes(`data-token="${xhr[0].token}"`));
      phaseState(result.state);
      if (entry.expected === 'block') {
        requireNativeMainFrameBlock(result,before.userAgent); assert.equal(hits.length,0,'block precedes every origin hit');
        if(/Firefox\//.test(before.userAgent))assert.deepEqual(after,before,'aborted Firefox load retains its original control document');
        const control=result.withoutBlock;assert.ok(control);assert.equal(control.winner,entry.winner);
        assert.equal(control.attemptedUrl,result.attemptedUrl,'causal control retries the exact same main-frame URL');
        assert.equal(control.navigationError,null);usageAndStats(control.state);
        assert.equal(control.before.kind,'control');assert.equal(control.before.top,true);
        assert.equal(control.before.url,`${e.origin}/h02-main-frame/control/${entry.key}?order=${phase.name}&control=without-block#control%2Ffragment`);
        assert.equal(control.before.link,result.attemptedUrl);assert.notEqual(control.before.token,before.token);
        const controls=e.requests.filter(row=>row.phase===phase.name&&row.stage==='without-block'&&row.kind==='control'&&row.key===entry.key);
        assert.equal(controls.length,1);assert.equal(controls[0].status,200);assert.equal(controls[0].token,control.before.token);
        assert.equal(control.state.minuteAlarm,null);
        assert.deepEqual(control.state.enabledStatic,entry.winner==='static'?e.provenance.originalEnabledStatic:phase.state.enabledStatic);
        for(const source of ['dynamic','session'])assert.deepEqual(ordered(control.state[source]).map(shape),
          ordered(phase.state[source].filter(rule=>source!==entry.winner||rule.id!==entry.rules[source].id)).map(shape));
        phaseState(result.restoredState);
        const document=control.document;assert.ok(document);assert.equal(document.top,true);
        assert.equal(document.kind,'landing');assert.equal(document.key,entry.key);assert.ok(document.token);
        assert.notEqual(document.token,before.token);assert.notEqual(document.timeOrigin,before.timeOrigin);
        assert.notEqual(document.token,control.before.token);assert.notEqual(document.timeOrigin,control.before.timeOrigin);
        const remaining=prioritySources.filter(source=>source!==entry.winner);assert.ok(remaining.includes(document.source));
        if(/Firefox\//.test(before.userAgent))assert.equal(document.source,remaining.at(-1));
        assert.equal(document.url,entry.rules[document.source].action.redirect.url);assert.equal(document.documentURI,document.url);
        assert.equal(differentialHits.length,1);const hit=differentialHits[0];
        assert.equal(hit.kind,'landing');assert.equal(hit.source,document.source);assert.equal(hit.token,document.token);
        assert.equal(hit.status,200);assert.equal(hit.method,'GET');
      } else {
        assert.equal(result.withoutBlock,undefined);assert.equal(differentialHits.length,0);
        assert.equal(result.navigationError,null); assert.ok(after); assert.equal(after.top,true);
        assert.equal(after.kind,'landing'); assert.equal(after.key,entry.key); assert.ok(after.token);
        assert.notEqual(after.token,before.token); assert.notEqual(after.timeOrigin,before.timeOrigin,'redirect commits a new top-level document');
        assert.ok(prioritySources.includes(after.source));
        if (entry.winner) assert.equal(after.source,entry.winner);
        else if (/Firefox\//.test(before.userAgent)) assert.equal(after.source,'session');
        assert.equal(after.url,entry.rules[after.source].action.redirect.url,'encoded destination fragment is exact');
        assert.equal(after.documentURI,after.url); assert.equal(hits.length,1);
        assert.equal(hits[0].kind,'landing'); assert.equal(hits[0].source,after.source); assert.equal(hits[0].token,after.token);
        assert.equal(hits[0].status,200); assert.equal(hits[0].method,'GET');
      }
    }
  }
  usageAndStats(e.afterCleanup);
  for (const value of [e.afterCleanup,e.final]) {
    requirePriorityUsage(value.dailyRuleUsage);
    assert.deepEqual(ordered(value.dynamic),ordered(base.dynamic)); assert.deepEqual(ordered(value.session),ordered(base.session));
    assert.deepEqual(value.enabledStatic,e.provenance.originalEnabledStatic);
    if (e.minuteBefore) assert.equal(value.minuteAlarm?.periodInMinutes,e.minuteBefore.periodInMinutes);
  }
  assert.deepEqual(e.production.map(row=>row.reason),['always','daily_limit']);
  for (const [index,item] of e.production.entries()) {
    const url = new URL(item.url), extension = new URL(e.extensionBaseUrl);
    assert.equal(url.protocol,extension.protocol); assert.equal(url.hostname,extension.hostname);
    assert.equal(url.pathname,'/blocked.html'); assert.equal(url.searchParams.get('reason'),item.reason); assert.ok(item.heading);
    requirePriorityUsage(item.state.dailyRuleUsage); assert.deepEqual(item.state.statistics,blockStatistics(index+1));
  }
  assert.equal(e.final.statistics.totalBlocked,stats.totalBlocked+2);
  assert.equal(e.final.statistics.totalRedirects,stats.totalRedirects);
  assert.equal(e.final.statistics.successfulFocusSessions,stats.successfulFocusSessions);
  assert.deepEqual(e.final.statistics,blockStatistics(2));
  assert.equal(e.requests.some(row=>row.kind==='production'),false);
  for (const row of e.storageEvents) if (row.type==='storage:local' && row.value.dailyRuleUsage)
    requirePriorityUsage(row.value.dailyRuleUsage.newValue);
}

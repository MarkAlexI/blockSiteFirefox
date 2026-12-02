import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {headerCases,headerRules,headerLevels,headerUrl,headerResponseHeaders} from './dnr-headers-fixture.mjs';
import {prioritySources} from './dnr-priority-fixture.mjs';
import {priorityRulesetId,priorityRulesPath} from './dnr-priority-runtime.mjs';
import {requirePriorityUsage} from './dnr-priority-evidence.mjs';

const ordered=rules=>[...rules].sort((a,b)=>a.id-b.id);
const omitNull=value=>Array.isArray(value)?value.map(omitNull):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).filter(([,v])=>v!=null).map(([k,v])=>[k,omitNull(v)])):value;
const shape=rule=>{
  const condition=omitNull(rule.condition);if(condition.isUrlFilterCaseSensitive===false)delete condition.isUrlFilterCaseSensitive;
  return {id:rule.id,priority:rule.priority,condition,action:omitNull(rule.action)};
};
const withoutHash=value=>{const url=new URL(value);url.hash='';return url.href;};
const list=value=>value==null?null:value.split(',').map(part=>part.trim());

// Expected HTTP outcomes are explicit contract assertions, not a second DNR
// matching implementation. Server records and browser fetch headers are
// independent observations; all three sources use different priorities.
export function requireHeaderOutcome(entry,stage,response,hit) {
  assert.equal(response.ok,true);assert.equal(response.status,200);
  assert.equal(hit.status,200);assert.equal(hit.method,'GET');assert.ok(hit.token);
  assert.equal(response.body.key,entry.key);assert.equal(response.body.token,hit.token);
  assert.deepEqual(response.body.requestHeaders,hit.headers);
  assert.deepEqual(hit.sentHeaders,headerResponseHeaders(),'server sent original response headers before native DNR');
  const observed=response.body.requestHeaders;
  if(entry.kind==='allowance') {
    assert.ok(['granted','without-owner'].includes(stage));
    for(const level of headerLevels) {
      const value=stage==='granted'&&level!=='high'?'original':`modified-${level}`;
      assert.equal(observed[`x-bd-request-${level}`],value,`${entry.key}/${stage}/request/${level}`);
      assert.equal(response.headers[`x-bd-response-${level}`],value,`${entry.key}/${stage}/response/${level}`);
    }
    assert.deepEqual(list(observed.accept),['application/x-bd-base']);
    assert.equal(response.headers['x-bd-collision'],'base');
  } else {
    assert.equal(stage,'collision');
    const values=entry.operation==='remove'?null:entry.operation==='set'?['high','low']:['base','high','low'];
    assert.deepEqual(list(observed.accept??null),values?.map(value=>`application/x-bd-${value}`)??null);
    assert.deepEqual(list(response.headers['x-bd-collision']),values);
    for(const level of headerLevels) {
      assert.equal(observed[`x-bd-request-${level}`],'original');
      assert.equal(response.headers[`x-bd-response-${level}`],'original');
    }
  }
}

export function requireHeaderEvidence(e) {
  const definitions=headerCases(e.origin),base=e.baseline,stats=base.statistics;
  assert.equal(definitions.length,15);assert.deepEqual(e.definitions,definitions);
  for(const key of ['permissionsUnchanged','manifestOnlyAddsStaticRuleset','allOtherSourceBytesUnchanged'])assert.equal(e.provenance[key],true);
  assert.equal(e.provenance.sourceWorkerSha256,e.provenance.testWorkerSha256);
  assert.deepEqual(e.provenance.addedFiles,[priorityRulesPath]);
  assert.equal(e.provenance.staticRulesSha256,createHash('sha256')
    .update(JSON.stringify(headerRules(definitions,'static'),null,2)+'\n').digest('hex'));
  assert.equal(stats.lastResetDate,e.calendar.date);
  assert.deepEqual(stats,e.seededStatistics);
  assert.equal(stats.totalBlocked,7);assert.equal(stats.totalRedirects,6);assert.equal(stats.successfulFocusSessions,4);
  assert.deepEqual(stats.dailyHistory[e.calendar.key],{blocked:2,redirected:1,focusSessions:2});
  const older=Object.entries(stats.dailyHistory).filter(([key])=>key!==e.calendar.key);
  assert.equal(older.length,1);assert.ok(older[0][0]<e.calendar.key);
  assert.deepEqual(older[0][1],{blocked:3,redirected:2,focusSessions:1});
  const usage=value=>{requirePriorityUsage(value);assert.equal(value.version,2);assert.equal(value.date,e.calendar.key);};
  const unchanged=state=>{usage(state.dailyRuleUsage);assert.deepEqual(state.statistics,stats);};
  unchanged(base);assert.deepEqual(base.dynamic.map(rule=>rule.id).sort((a,b)=>a-b),[1231,1232]);
  assert.deepEqual(base.enabledStatic,[...e.provenance.originalEnabledStatic,priorityRulesetId].sort());
  const ids=definitions.flatMap(row=>prioritySources.flatMap(source=>row.rules[source].map(rule=>rule.id)));
  const phaseState=(state,removed=null)=>{
    unchanged(state);assert.equal(state.minuteAlarm,null);
    assert.deepEqual(state.enabledStatic,removed?.source==='static'?e.provenance.originalEnabledStatic:
      [...e.provenance.originalEnabledStatic,priorityRulesetId].sort());
    for(const source of ['dynamic','session']) {
      const expected=headerRules(definitions,source).filter(rule=>source!==removed?.source||rule.id!==removed.ownerRule.id);
      assert.deepEqual(ordered(state[source].filter(rule=>ids.includes(rule.id))).map(shape),ordered(expected).map(shape));
      assert.deepEqual(ordered(state[source].filter(rule=>!ids.includes(rule.id))),ordered(base[source]));
    }
  };
  const seenDocuments=new Set(),seenProbes=new Set();
  const document=(value,entry,phase)=>{
    assert.equal(value.url,entry.control);assert.ok(value.token);assert.ok(value.userAgent);assert.ok(Number.isFinite(value.timeOrigin));
    const hits=e.requests.filter(hit=>hit.kind==='control'&&hit.token===value.token);
    assert.equal(hits.length,1);const hit=hits[0];assert.equal(hit.url,withoutHash(entry.control));
    assert.equal(hit.phase,phase);assert.equal(hit.status,200);assert.equal(hit.method,'GET');seenDocuments.add(value.token);
  };
  assert.deepEqual(e.phases.map(phase=>phase.name),['forward','reverse']);
  for(const phase of e.phases) {
    assert.deepEqual(phase.order,phase.name==='forward'?prioritySources:[...prioritySources].reverse());
    phaseState(phase.state);assert.deepEqual(phase.results.map(row=>row.key),definitions.map(row=>row.key));
    for(const [index,row] of phase.results.entries()) {
      const entry=definitions[index],stages=entry.kind==='allowance'?['granted','without-owner']:['collision'];
      assert.deepEqual(row.steps.map(step=>step.name),stages);phaseState(row.restoredState);
      for(const step of row.steps) {
        const removed=step.name==='without-owner'?entry:null;
        document(step.beforeDocument,entry,phase.name);assert.deepEqual(step.afterDocument,step.beforeDocument,'fetch preserves its document');
        const url=headerUrl(entry,phase.name);assert.equal(step.requestedUrl,url);
        assert.equal(step.response.url,withoutHash(url),'fetch drops only the encoded fragment on the network');
        const hits=e.requests.filter(hit=>hit.kind==='probe'&&hit.token===step.response.body.token);
        assert.equal(hits.length,1);const hit=hits[0];assert.equal(hit.phase,phase.name);assert.equal(hit.url,withoutHash(url));
        assert.equal(hit.key,entry.key);assert.ok(!seenProbes.has(hit.token));seenProbes.add(hit.token);
        requireHeaderOutcome(entry,step.name,step.response,hit);phaseState(step.state,removed);
      }
      if(entry.kind==='allowance') {
        const first=row.steps[0].beforeDocument,second=row.steps[1].beforeDocument;
        if(entry.operation==='allow')assert.deepEqual(second,first,'request-only allow removal does not reload the control document');
        else {assert.notEqual(second.token,first.token);assert.notEqual(second.timeOrigin,first.timeOrigin);}
        assert.equal(row.steps[0].requestedUrl,row.steps[1].requestedUrl,'causal control repeats the exact request URL');
      }
    }
  }
  assert.equal(seenProbes.size,42);assert.equal(seenDocuments.size,36);
  assert.equal(e.requests.filter(hit=>hit.kind==='probe').length,42,'no extra fetch or preflight is hidden');
  assert.equal(e.requests.filter(hit=>hit.kind==='control').length,36,'every document belongs to a recorded observation');
  for(const hit of e.requests) {
    if(hit.kind==='probe')assert.ok(seenProbes.has(hit.token));
    if(hit.kind==='control')assert.ok(seenDocuments.has(hit.token));
  }
  unchanged(e.afterCleanup);
  for(const state of [e.afterCleanup,e.final]) {
    usage(state.dailyRuleUsage);assert.deepEqual(ordered(state.dynamic),ordered(base.dynamic));assert.deepEqual(ordered(state.session),ordered(base.session));
    assert.deepEqual(state.enabledStatic,e.provenance.originalEnabledStatic);
    if(e.minuteBefore)assert.equal(state.minuteAlarm?.periodInMinutes,e.minuteBefore.periodInMinutes);
  }
  const blockStats=count=>({...stats,totalBlocked:stats.totalBlocked+count,blockedToday:stats.blockedToday+count,
    dailyHistory:{...stats.dailyHistory,[e.calendar.key]:{blocked:0,redirected:0,focusSessions:0,...stats.dailyHistory[e.calendar.key],
      blocked:(stats.dailyHistory[e.calendar.key]?.blocked||0)+count}}});
  assert.deepEqual(e.production.map(row=>row.reason),['always','daily_limit']);
  for(const [i,row] of e.production.entries()) {
    const url=new URL(row.url),extension=new URL(e.extensionBaseUrl);
    assert.equal(url.protocol,extension.protocol);assert.equal(url.hostname,extension.hostname);assert.equal(url.pathname,'/blocked.html');
    assert.equal(url.searchParams.get('reason'),row.reason);assert.ok(row.heading);usage(row.state.dailyRuleUsage);
    assert.deepEqual(row.state.statistics,blockStats(i+1));
  }
  assert.deepEqual(e.final.statistics,blockStats(2));assert.equal(e.requests.some(row=>row.kind==='production'),false);
  for(const event of e.storageEvents)if(event.type==='storage:local'&&event.value.dailyRuleUsage)usage(event.value.dailyRuleUsage.newValue);
}

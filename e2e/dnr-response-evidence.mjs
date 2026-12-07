import { defaultExpectedVersion } from './target-version.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {responseCases,responseRules,responseControls,responseUrl,responseBody,sentResponseHeaders} from './dnr-response-fixture.mjs';
import {prioritySources} from './dnr-priority-fixture.mjs';
import {priorityRulesetId,priorityRulesPath} from './dnr-priority-runtime.mjs';
import {requirePriorityUsage} from './dnr-priority-evidence.mjs';

const ordered=rows=>[...rows].sort((a,b)=>a.id-b.id);
const clean=value=>Array.isArray(value)?value.map(clean):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).filter(([k,v])=>v!=null&&!(k==='isUrlFilterCaseSensitive'&&v===false))
    .map(([k,v])=>[k,k==='header'&&typeof v==='string'?v.toLowerCase():clean(v)])):value;
const stripHash=value=>{const url=new URL(value);url.hash='';return url.href;};

export function responseDecision(entry,stage,engine) {
  if(stage==='cleanup')return 'response';
  if(engine==='firefox')return stage.startsWith('disabled-')||stage==='removed'?'response':'early-block';
  assert.ok(['base','control'].includes(stage));
  if(stage==='control')return entry.kind==='excluded-veto'?'late-block':'response';
  if(['early-block','early-block-late-allow'].includes(entry.kind))return 'early-block';
  if(['late-block','allow-high'].includes(entry.kind))return 'late-block';
  if(entry.kind==='late-redirect')return 'redirect';
  if(entry.kind==='late-modify')return 'modified';
  assert.ok(['late-miss','excluded-veto','allow-low','allow-equal'].includes(entry.kind));return 'response';
}
export function requireResponseOutcome(entry,step,hits,engine) {
  const decision=responseDecision(entry,step.name,engine),blocked=decision.endsWith('block');
  assert.equal(hits.length,decision==='early-block'?0:decision==='redirect'?2:1,`${entry.key}/${step.name} network stage`);
  if(blocked){assert.equal(step.response.ok,false);assert.equal(step.response.error.name,'TypeError');}
  else {assert.equal(step.response.ok,true);assert.equal(step.response.status,200);}
  if(!hits.length)return;
  const first=hits[0];assert.equal(first.kind,'probe');assert.equal(first.url,stripHash(step.requestedUrl));
  assert.equal(first.method,entry.method);assert.equal(first.body,entry.method==='POST'?responseBody:'');
  assert.equal(first.headers['x-bd-request-sentinel'],'original','response-stage rule cannot change already sent request headers');
  assert.deepEqual(first.sentHeaders,sentResponseHeaders(step.variant));
  if(decision==='redirect') {
    const last=hits[1],rule=entry.rules[entry.source].find(rule=>rule.action.type==='redirect');
    assert.equal(last.kind,'landing');assert.equal(last.url,stripHash(rule.action.redirect.url));
    assert.equal(last.method,'GET');assert.equal(last.body,'');assert.deepEqual(last.sentHeaders,sentResponseHeaders(step.variant));
  }
  for(const hit of hits){assert.equal(hit.status,200);assert.ok(hit.token);assert.equal(hit.key,entry.key);}
  if(blocked)return;
  const last=hits.at(-1),response=step.response;
  assert.equal(response.url,last.url);
  assert.deepEqual(response.body,{key:entry.key,kind:last.kind,token:last.token,
    requestHeaders:last.headers,requestBody:last.body,requestMethod:last.method});
  assert.equal(response.header,decision==='modified'?'changed':'original');
}

export function requireResponseEvidence(e) {
  const definitions=responseCases(e.origin,e.engine),base=e.baseline,stats=base.statistics;
  assert.deepEqual(e.definitions,definitions);assert.equal(e.provenance.version,defaultExpectedVersion);
  for(const key of ['permissionsUnchanged','manifestOnlyAddsStaticRuleset','allOtherSourceBytesUnchanged'])assert.equal(e.provenance[key],true);
  assert.equal(e.provenance.sourceWorkerSha256,e.provenance.testWorkerSha256);
  assert.deepEqual(e.provenance.addedFiles,[priorityRulesPath]);
  assert.equal(e.provenance.staticRulesSha256,createHash('sha256').update(JSON.stringify(responseRules(definitions,'static'),null,2)+'\n').digest('hex'));
  assert.deepEqual(stats,e.seededStatistics);assert.equal(stats.totalBlocked,7);assert.equal(stats.blockedToday,2);
  assert.equal(stats.totalRedirects,6);assert.equal(stats.successfulFocusSessions,4);assert.equal(stats.lastResetDate,e.calendar.date);
  assert.deepEqual(stats.dailyHistory[e.calendar.key],{blocked:2,redirected:1,focusSessions:2});
  const older=Object.entries(stats.dailyHistory).filter(([key])=>key!==e.calendar.key);
  assert.equal(older.length,1);assert.ok(older[0][0]<e.calendar.key);assert.deepEqual(older[0][1],{blocked:3,redirected:2,focusSessions:1});
  const usage=value=>{requirePriorityUsage(value);assert.equal(value.version,2);assert.equal(value.date,e.calendar.key);};
  const stable=state=>{usage(state.dailyRuleUsage);assert.deepEqual(state.statistics,stats);};
  stable(base);assert.deepEqual(base.dynamic.map(rule=>rule.id).sort((a,b)=>a-b),[1231,1232]);assert.deepEqual(base.session,[]);
  const enabled=[...e.provenance.originalEnabledStatic,priorityRulesetId].sort();
  assert.deepEqual(base.enabledStatic,enabled);assert.deepEqual(base.disabledStatic,[]);assert.equal(e.minuteBefore.periodInMinutes,1);
  const allIds=new Set(definitions.flatMap(entry=>prioritySources.flatMap(source=>entry.rules[source].map(rule=>rule.id))).concat(definitions.flatMap(entry=>entry.invalidRule?[entry.invalidRule.id]:[])));
  const state=(value,{active=[],removed=null,disabled=false}={})=>{
    stable(value);assert.equal(value.minuteAlarm,null);assert.deepEqual(value.enabledStatic,disabled?e.provenance.originalEnabledStatic:enabled);
    assert.deepEqual(value.disabledStatic,removed?.source==='static'?[removed.rule.id]:[]);
    for(const source of ['dynamic','session']) {
      const expected=active.filter(row=>row.source===source&&!(removed?.source===source&&removed.rule.id===row.rule.id)).map(row=>row.rule);
      assert.deepEqual(ordered(value[source].filter(rule=>allIds.has(rule.id))).map(clean),ordered(expected).map(clean));
      assert.deepEqual(ordered(value[source].filter(rule=>!allIds.has(rule.id))),ordered(base[source]));
    }
  };
  const seenDocs=new Set(),seenHits=new Set();let attempts=0,blocks=0,lastEnd=0;
  const check=(entry,step,phase,settings)=>{
    const document=step.beforeDocument;assert.equal(document.url,entry.control);assert.ok(document.token);assert.ok(document.userAgent);assert.ok(Number.isFinite(document.timeOrigin));
    assert.deepEqual(step.afterDocument,document,'native fetch retains the document and encoded control fragment');
    const docs=e.requests.filter(hit=>hit.kind==='control'&&hit.token===document.token);assert.equal(docs.length,1);
    assert.equal(docs[0].phase,phase);assert.equal(docs[0].url,stripHash(entry.control));assert.equal(docs[0].status,200);seenDocs.add(document.token);
    assert.equal(step.requestedUrl,responseUrl(entry,phase==='cleanup'?(e.engine==='chromium'?'forward':'unsupported'):phase));
    assert.ok(Number.isInteger(step.requestStart)&&Number.isInteger(step.requestEnd));
    assert.ok(step.requestStart>=lastEnd&&step.requestEnd>=step.requestStart);lastEnd=step.requestEnd;
    const hits=e.requests.slice(step.requestStart,step.requestEnd).filter(hit=>['probe','landing'].includes(hit.kind));
    for(const hit of hits){assert.equal(hit.phase,phase);assert.ok(!seenHits.has(hit.token));seenHits.add(hit.token);assert.equal(hit.variant,step.variant);}
    requireResponseOutcome(entry,step,hits,e.engine);state(step.state,settings);attempts++;if(!step.response.ok)blocks++;
  };
  if(e.engine==='chromium') {
    assert.equal(definitions.length,30);assert.deepEqual(e.unsupported,[]);
    assert.deepEqual(e.phases.map(row=>row.name),['forward','reverse']);
    const active=prioritySources.flatMap(source=>responseRules(definitions,source).map(rule=>({source,rule})));
    for(const phase of e.phases) {
      assert.deepEqual(phase.order,phase.name==='forward'?prioritySources:[...prioritySources].reverse());state(phase.state,{active});
      assert.deepEqual(phase.results.map(row=>row.key),definitions.map(entry=>entry.key));
      for(const [index,row] of phase.results.entries()) {
        const entry=definitions[index],control=responseControls.includes(entry.kind);
        assert.deepEqual(row.steps.map(step=>step.name),control?['base','control']:['base']);
        for(const step of row.steps) {
          const removed=step.name==='control'&&entry.kind==='early-block-late-allow'?{source:entry.ownerSource,rule:entry.ownerRule}:null;
          const variant=step.name==='base'||removed?entry.baseVariant:entry.kind==='excluded-veto'?'match':'miss';
          assert.equal(step.variant,variant);check(entry,step,phase.name,{active,removed});
        }
        if(control)assert.equal(row.steps[0].requestedUrl,row.steps[1].requestedUrl,'causal control uses the exact URL');
        state(row.restoredState,{active});
      }
    }
  }else {
    assert.equal(e.engine,'firefox');assert.equal(definitions.length,6);assert.deepEqual(e.phases,[]);
    assert.deepEqual(e.unsupported.map(row=>row.key),definitions.map(entry=>entry.key));
    for(const [index,row] of e.unsupported.entries()) {
      const entry=definitions[index];
      if(entry.kind==='ignored-static') {
        assert.deepEqual(row.steps.map(step=>step.name),['enabled-match','enabled-miss','disabled-match','disabled-miss','restored-match','restored-miss']);
        for(const step of row.steps) {
          assert.equal(step.variant,step.name.endsWith('-match')?'match':'miss');
          check(entry,step,'unsupported',{removed:step.name.startsWith('disabled-')?{source:'static',rule:entry.rules.static[0]}:null});
        }
      }else {
        assert.equal(row.batch.accepted,false);assert.equal(row.batch.error.name,'Error');
        assert.ok(row.batch.error.message.includes(`Unexpected property "${entry.field}"`));
        assert.ok(row.batch.error.message.includes(entry.source==='dynamic'?'updateDynamicRules':'updateSessionRules'));
        const active=[{source:entry.ownerSource,rule:entry.ownerRule}];
        state(row.beforeBatch,{active});assert.deepEqual(row.afterBatch,row.beforeBatch,'invalid atomic batch cannot remove its valid sentinel');
        assert.deepEqual(row.steps.map(step=>step.name),['retained','removed','restored']);
        for(const step of row.steps){assert.equal(step.variant,'match');check(entry,step,'unsupported',{active,removed:step.name==='removed'?active[0]:null});}
      }
      state(row.restoredState);
    }
  }
  state(e.afterCleanup,{disabled:true});assert.deepEqual(e.cleanup.map(row=>row.key),definitions.map(entry=>entry.key));
  for(const [i,row] of e.cleanup.entries()){assert.equal(row.step.name,'cleanup');assert.equal(row.step.variant,definitions[i].baseVariant);check(definitions[i],row.step,'cleanup',{disabled:true});}
  const counts=e.engine==='chromium'?{attempts:126,blocks:30,hits:120,docs:90}:{attempts:30,blocks:16,hits:14,docs:12};
  assert.equal(attempts,counts.attempts);assert.equal(blocks,counts.blocks);assert.equal(seenHits.size,counts.hits);assert.equal(seenDocs.size,counts.docs);
  assert.equal(e.requests.filter(hit=>['probe','landing'].includes(hit.kind)).length,seenHits.size);
  assert.equal(e.requests.filter(hit=>hit.kind==='control').length,seenDocs.size);
  const blockStats=count=>({...stats,totalBlocked:stats.totalBlocked+count,blockedToday:stats.blockedToday+count,
    dailyHistory:{...stats.dailyHistory,[e.calendar.key]:{...stats.dailyHistory[e.calendar.key],blocked:stats.dailyHistory[e.calendar.key].blocked+count}}});
  assert.deepEqual(e.production.map(row=>row.reason),['always','daily_limit']);
  for(const [i,row] of e.production.entries()) {
    const url=new URL(row.url),extension=new URL(e.extensionBaseUrl);assert.equal(url.protocol,extension.protocol);assert.equal(url.hostname,extension.hostname);
    assert.equal(url.pathname,'/blocked.html');assert.equal(url.searchParams.get('reason'),row.reason);assert.ok(row.heading);
    usage(row.state.dailyRuleUsage);assert.deepEqual(row.state.statistics,blockStats(i+1));
    for(const key of ['dynamic','session'])assert.deepEqual(row.state[key],base[key]);
    assert.deepEqual(row.state.enabledStatic,e.provenance.originalEnabledStatic);assert.deepEqual(row.state.disabledStatic,[]);
    assert.equal(row.state.minuteAlarm.periodInMinutes,e.minuteBefore.periodInMinutes);
  }
  usage(e.final.dailyRuleUsage);assert.deepEqual(e.final.statistics,blockStats(2));
  for(const key of ['dynamic','session'])assert.deepEqual(e.final[key],base[key]);
  assert.deepEqual(e.final.enabledStatic,e.provenance.originalEnabledStatic);assert.deepEqual(e.final.disabledStatic,[]);
  assert.equal(e.final.minuteAlarm.periodInMinutes,e.minuteBefore.periodInMinutes);
  assert.equal(e.requests.some(hit=>hit.kind==='production'),false);
  for(const event of e.storageEvents)if(event.type==='storage:local'&&event.value.dailyRuleUsage)usage(event.value.dailyRuleUsage.newValue);
}

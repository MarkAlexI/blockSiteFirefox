import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {allowAllCases,allowAllRules,allowAllUrls,allowAllLevels} from './dnr-allow-all-fixture.mjs';
import {prioritySources} from './dnr-priority-fixture.mjs';
import {priorityRulesetId,priorityRulesPath} from './dnr-priority-runtime.mjs';
import {requirePriorityUsage} from './dnr-priority-evidence.mjs';

const ordered=rules=>[...rules].sort((a,b)=>a.id-b.id);
const omitNull=value=>Array.isArray(value)?value.map(omitNull):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).filter(([,field])=>field!=null).map(([key,field])=>[key,omitNull(field)])):value;
const shape=rule=>{
  const condition=omitNull(rule.condition);if(condition.isUrlFilterCaseSensitive===false)delete condition.isUrlFilterCaseSensitive;
  return {id:rule.id,priority:rule.priority,action:omitNull(rule.action),condition};
};
const withoutHash=value=>{const url=new URL(value);url.hash='';return url.href;};
export function allowAllNodes(tree) {
  const nodes=[tree,...tree.children.flatMap(allowAllNodes)];
  assert.equal(new Set(nodes.map(node=>node.before.role)).size,nodes.length,'each actual frame appears once');
  return nodes;
}

export function requireAllowAllEvidence(e) {
  const definitions=allowAllCases(e.origins),ids=definitions.flatMap(row=>prioritySources.flatMap(source=>row.rules[source].map(rule=>rule.id)));
  assert.equal(definitions.length,6);assert.deepEqual(e.definitions,definitions);
  assert.equal(e.provenance.permissionsUnchanged,true);assert.equal(e.provenance.manifestOnlyAddsStaticRuleset,true);
  assert.equal(e.provenance.allOtherSourceBytesUnchanged,true);assert.equal(e.provenance.sourceWorkerSha256,e.provenance.testWorkerSha256);
  assert.deepEqual(e.provenance.addedFiles,[priorityRulesPath]);
  assert.equal(e.provenance.staticRulesSha256,createHash('sha256').update(JSON.stringify(allowAllRules(definitions,'static'),null,2)+'\n').digest('hex'));
  const base=e.baseline,stats=base.statistics;
  assert.equal(e.calendar.date,stats.lastResetDate);
  const usage=value=>{requirePriorityUsage(value);assert.equal(value.version,2);assert.equal(value.date,e.calendar.key);};
  const unchanged=state=>{usage(state.dailyRuleUsage);assert.deepEqual(state.statistics,stats);};
  unchanged(base);assert.deepEqual(base.dynamic.map(rule=>rule.id).sort((a,b)=>a-b),[1231,1232]);
  const fullStatic=[...e.provenance.originalEnabledStatic,priorityRulesetId].sort();
  assert.deepEqual(base.enabledStatic,fullStatic);
  const phaseState=(state,removed=null)=>{
    unchanged(state);assert.equal(state.minuteAlarm,null);
    assert.deepEqual(state.enabledStatic,removed?.source==='static'?e.provenance.originalEnabledStatic:fullStatic);
    for(const source of ['dynamic','session']) {
      const expected=allowAllRules(definitions,source).filter(rule=>source!==removed?.source||rule.id!==removed.ownerRule.id);
      assert.deepEqual(ordered(state[source].filter(rule=>ids.includes(rule.id))).map(shape),ordered(expected).map(shape));
      assert.deepEqual(ordered(state[source].filter(rule=>!ids.includes(rule.id))),ordered(base[source]));
    }
  };
  const seenProbes=new Set(),seenDocuments=new Set();
  const document=(node,expected,entry,role)=>{
    const value=node.before;assert.deepEqual(node.after,value,'fetches preserve the document being observed');
    assert.equal(value.url,expected);assert.equal(value.documentURI,expected);
    assert.equal(value.key,entry.key);assert.equal(value.role,role);assert.equal(value.top,['top','other'].includes(role));
    assert.ok(Number.isFinite(value.timeOrigin));assert.ok(value.token);assert.ok(value.userAgent);
    const hits=e.requests.filter(hit=>hit.kind==='document'&&hit.token===value.token);
    assert.equal(hits.length,1);assert.equal(hits[0].url,withoutHash(expected));assert.equal(hits[0].status,200);
    assert.equal(hits[0].method,'GET');seenDocuments.add(value.token);
  };
  const probes=(node,entry,order,step,allowed,nonce)=>{
    assert.deepEqual(node.probes.map(probe=>probe.level),allowAllLevels);
    for(const probe of node.probes) {
      const role=node.before.role,url=new URL(probe.requestedUrl);
      assert.equal(url.origin,new URL(node.before.url).origin);assert.equal(url.pathname,`/h02-allow-all/probe/${entry.key}/${probe.level}`);
      assert.equal(url.hash,'#probe%2Ffragment');
      assert.deepEqual([...url.searchParams], [['order',order],['nonce',nonce],['role',role],['document',node.before.token]]);
      const key=`${nonce}:${role}:${probe.level}`;assert.ok(!seenProbes.has(key));seenProbes.add(key);
      const hits=e.requests.filter(hit=>hit.kind==='probe'&&hit.nonce===nonce&&hit.role===role&&hit.level===probe.level);
      const pass=probe.level==='free'||(allowed&&['low','equal'].includes(probe.level));
      if(!pass){assert.equal(probe.ok,false,`${entry.key}/${step}/${role}/${probe.level} must block`);assert.equal(probe.error.name,'TypeError');assert.equal(hits.length,0);}
      else {
        assert.equal(probe.ok,true);assert.equal(probe.status,200);assert.equal(probe.url,withoutHash(probe.requestedUrl));
        assert.equal(hits.length,1);const hit=hits[0];assert.equal(hit.status,200);assert.equal(hit.method,'GET');
        assert.equal(hit.phase,order);assert.equal(hit.documentToken,node.before.token);assert.equal(hit.key,entry.key);
        assert.deepEqual(probe.body,{key:entry.key,level:probe.level,role,nonce,token:hit.token});
        if(hit.origin!==null)assert.equal(hit.origin,new URL(node.before.url).origin);
      }
    }
  };
  assert.deepEqual(e.phases.map(phase=>phase.name),['forward','reverse']);
  for(const phase of e.phases) {
    assert.deepEqual(phase.order,phase.name==='forward'?prioritySources:[...prioritySources].reverse());
    phaseState(phase.state);assert.deepEqual(phase.results.map(result=>result.key),definitions.map(entry=>entry.key));
    for(const [index,result] of phase.results.entries()) {
      const entry=definitions[index];assert.deepEqual(result.steps.map(step=>step.name),['granted','history','plain','without-owner']);
      const stages={};
      for(const step of result.steps) {
        const plain=step.name==='plain',urls=allowAllUrls(e.origins,entry,phase.name,plain?'plain':'granted',step.name==='history');
        const nodes=allowAllNodes(step.tree);assert.deepEqual(nodes.map(node=>node.before.role),['top','child','leaf','sibling']);
        assert.equal(step.tree.children.length,2);assert.equal(step.tree.children[0].children.length,1);
        assert.equal(step.tree.children[1].children.length,0);assert.equal(nodes[2].children.length,0);
        stages[step.name]=Object.fromEntries(nodes.map(node=>[node.before.role,node.before]));
        for(const node of nodes) {
          const role=node.before.role;document(node,urls[role],entry,role);
          const permitted=['granted','history'].includes(step.name)&&(entry.scope==='main_frame'||['child','leaf'].includes(role));
          probes(node,entry,phase.name,step.name,permitted,step.nonce);
        }
        phaseState(step.state,step.name==='without-owner'?entry:null);
      }
      for(const role of ['top','child','leaf','sibling']) {
        const initial=stages.granted[role],history=stages.history[role],plain=stages.plain[role],without=stages['without-owner'][role];
        for(const value of [history]){assert.equal(value.token,initial.token);assert.equal(value.timeOrigin,initial.timeOrigin);}
        if(entry.scope==='main_frame'||['child','leaf'].includes(role)) {
          assert.notEqual(plain.token,initial.token);assert.notEqual(plain.timeOrigin,initial.timeOrigin);
          assert.notEqual(without.token,plain.token);assert.notEqual(without.timeOrigin,plain.timeOrigin);
        }else {assert.deepEqual(plain,initial);assert.deepEqual(without,initial);}
      }
      const owner=entry.ownerRole;
      assert.equal(stages['without-owner'][owner].url,stages.granted[owner].url,'causal control retries exactly the same owner URL');
      phaseState(result.restoredState);
      const other=result.other,otherNodes=allowAllNodes(other.tree);assert.equal(otherNodes.length,1);
      document(other.tree,allowAllUrls(e.origins,entry,phase.name).other,entry,'other');
      probes(other.tree,entry,phase.name,'other-tab',false,other.nonce);
      assert.deepEqual(other.finalDocument,other.tree.before,'another tab never inherits or replaces its document');
    }
  }
  for(const hit of e.requests)if(hit.kind==='probe')assert.ok(seenProbes.has(`${hit.nonce}:${hit.role}:${hit.level}`),'no unobserved resource request');
  for(const hit of e.requests)if(hit.kind==='document')assert.ok(seenDocuments.has(hit.token),'every committed fixture document is observed');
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
  for(const [index,row] of e.production.entries()) {
    const url=new URL(row.url),extension=new URL(e.extensionBaseUrl);
    assert.equal(url.protocol,extension.protocol);assert.equal(url.hostname,extension.hostname);assert.equal(url.pathname,'/blocked.html');
    assert.equal(url.searchParams.get('reason'),row.reason);assert.ok(row.heading);usage(row.state.dailyRuleUsage);
    assert.deepEqual(row.state.statistics,blockStats(index+1));
  }
  assert.deepEqual(e.final.statistics,blockStats(2));
  assert.equal(e.requests.some(row=>row.kind==='production'),false,'production blocks precede HTTP');
  for(const event of e.storageEvents)if(event.type==='storage:local'&&event.value.dailyRuleUsage)usage(event.value.dailyRuleUsage.newValue);
}

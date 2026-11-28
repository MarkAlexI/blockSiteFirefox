import test from 'node:test';
import assert from 'node:assert/strict';
import { requireNavigationRestartEvidence } from '../e2e/navigation-restart-evidence.mjs';

function evidence() {
  const blockedUrl = 'moz-extension://owned/blocked.html';
  const hop = '["127*/restart/protected/","http://127.0.0.1/restart/shared"]';
  const chains = Object.fromEntries([11,12].map(id => [id, {
    document: `native-document-${id}`, hops:[hop], fingerprint:hop, blocked:false
  }]));
  const sessionEvent = { at:3, type:'storage:session', value:{ redirectNavigationChainsV1:{ newValue:chains } } };
  const usage = { usageSeconds:{'1122:general':123,'1122:list-1':43},
    usageRemaindersMs:{'1122:general':417,'1122:list-1':991}, lastSample:null };
  const snapshot = (at, redirects, blocks, state) => ({ at, dailyRuleUsage:structuredClone(usage), chains:state,
    statistics:{totalRedirects:redirects,redirectsToday:redirects,totalBlocked:blocks,blockedToday:blocks,successfulFocusSessions:5},
    events:[sessionEvent], tabs:[11,12].map(id => ({id,status:state[id]?'loading':'complete',url:state[id]?'moz-extension://owned/redirect.html':blockedUrl})) });
  const native = (at,state,contextId) => ({at,state,contextId,processId:101,profile:'/owned-profile'});
  return structuredClone({ blockedUrl, tabIds:[11,12], heldRequestsAtStop:1,
    before:native(3,'running','old-worker'),stopped:native(4,'stopped',null),beforeRelease:native(5,'stopped',null),
    firstReleaseAt:6,after:native(9,'running','new-worker'),secondReleaseAt:10,
    snapshots:{initial:snapshot(1,0,0,{}),beforeStop:snapshot(3,2,0,chains),stopped:snapshot(5,2,0,chains),
      firstBlocked:snapshot(8,2,1,{12:chains[12]}),final:snapshot(11,2,2,{})},
    requests:[{path:'/restart/shared',status:301},{path:'/restart/shared',status:301},
      {path:'/restart/bridge/0',status:302},{path:'/restart/bridge/1',status:302}], navigationErrors:[] });
}

test('restart evidence accepts isolated native chains with exact budgets and one block per tab', () => {
  requireNavigationRestartEvidence(evidence());
});

test('restart evidence rejects a warm worker or an unchanged background identity', () => {
  for (const change of [e=>{e.beforeRelease.state='running';},e=>{e.after.contextId=e.before.contextId;}]) {
    const e=evidence();change(e);assert.throws(()=>requireNavigationRestartEvidence(e));
  }
});

test('restart evidence rejects a browser/profile restart and an early second release', () => {
  for (const change of [e=>{e.after.processId++;},e=>{e.after.profile='/different-profile';},e=>{e.secondReleaseAt=6;}]) {
    const e=evidence();change(e);assert.throws(()=>requireNavigationRestartEvidence(e));
  }
});

test('restart evidence rejects shared tab state, lost persistence and clearing the other tab', () => {
  for (const change of [e=>{e.tabIds[1]=11;},e=>{e.snapshots.stopped.chains={};},
    e=>{e.snapshots.firstBlocked.chains={};},e=>{e.snapshots.beforeStop.events=[];}]) {
    const e=evidence();change(e);assert.throws(()=>requireNavigationRestartEvidence(e));
  }
});

test('restart evidence rejects even one changed millisecond and transient budget corruption', () => {
  for (const change of [e=>{e.snapshots.final.dailyRuleUsage.usageRemaindersMs['1122:general']++;},e=>{
    const usage=structuredClone(e.snapshots.initial.dailyRuleUsage);usage.usageSeconds={};
    e.snapshots.final.events.push({type:'storage:local',value:{dailyRuleUsage:{newValue:usage}}});
  }]) { const e=evidence();change(e);assert.throws(()=>requireNavigationRestartEvidence(e)); }
});

test('restart evidence rejects duplicated statistics and an unrelated Focus statistic change', () => {
  for (const change of [e=>{e.snapshots.final.statistics.totalRedirects++;},e=>{e.snapshots.final.statistics.blockedToday++;},
    e=>{e.snapshots.final.statistics.successfulFocusSessions++;}]) {
    const e=evidence();change(e);assert.throws(()=>requireNavigationRestartEvidence(e));
  }
});

test('restart evidence rejects a missing HTTP hop, repeat target or fixture safety stop', () => {
  for (const change of [e=>{e.requests[2].status=200;},e=>{e.requests.push({path:'/restart/shared',status:508});},
    e=>{e.snapshots.final.tabs[0].url='http://unblocked/';}]) {
    const e=evidence();change(e);assert.throws(()=>requireNavigationRestartEvidence(e));
  }
});

test('restart evidence rejects an alarm wake before the cold navigation outcome', () => {
  const e=evidence();e.snapshots.firstBlocked.events.push({at:7,type:'alarm',value:{name:'scheduled'}});
  assert.throws(()=>requireNavigationRestartEvidence(e));
});

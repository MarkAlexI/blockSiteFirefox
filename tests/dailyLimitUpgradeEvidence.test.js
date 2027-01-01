import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dailyKey,spentMs,assertHiddenBudget,assertResumedBudget,assertRetainedDocument} from '../e2e/daily-limit-upgrade-evidence.mjs';

const snapshot = () => ({
  at:100000,alarmApiReady:true,alarms:[],dnr:[],
  dailyRuleUsage:{version:2,date:'2026-12-31',usageSeconds:{[dailyKey]:43},usageRemaindersMs:{[dailyKey]:417},
    lastSample:{timestamp:90000,assignmentKeys:[]}}
});
const resumed=()=>{
  const s=snapshot();
  s.dailyRuleUsage.lastSample={timestamp:100000,assignmentKeys:[dailyKey]};
  s.alarms=[{name:'daily_limit_deadline',scheduledTime:116583}];
  return s;
};
test('hidden-update oracle preserves exact durable usage and resumes the real deadline',()=>{
  const before=snapshot(),after=snapshot();
  after.at+=7000;
  assert.equal(spentMs(before),43417);
  assertHiddenBudget(before,after);
  assertResumedBudget(before,resumed(),99900);
});
for(const [name,change] of [
  ['reset',s=>s.dailyRuleUsage.usageSeconds[dailyKey]=0],
  ['hidden charge',s=>s.dailyRuleUsage.usageSeconds[dailyKey]+=6],
  ['lost one millisecond',s=>s.dailyRuleUsage.usageRemaindersMs[dailyKey]--],
  ['wrong date',s=>s.dailyRuleUsage.date='2027-01-01'],
  ['stale owner',s=>s.dailyRuleUsage.lastSample.assignmentKeys=[dailyKey]],
  ['unexpected deadline',s=>s.alarms.push({name:'daily_limit_deadline',scheduledTime:110000})],
  ['premature block',s=>s.dnr.push({id:751})],
])test('hidden-update oracle rejects '+name,()=>{
  const after=snapshot();change(after);
  assert.throws(()=>assertHiddenBudget(snapshot(),after));
});
for(const [name,change] of [
  ['lost fraction',s=>s.dailyRuleUsage.usageRemaindersMs[dailyKey]--],
  ['downtime charge',s=>s.dailyRuleUsage.usageSeconds[dailyKey]+=6],
  ['stale sample',s=>s.dailyRuleUsage.lastSample.timestamp=90000],
  ['wrong owner',s=>s.dailyRuleUsage.lastSample.assignmentKeys=['752:general']],
  ['missing native alarm',s=>s.alarms=[]],
  ['unavailable alarm API',s=>s.alarmApiReady=false],
  ['wrong deadline',s=>s.alarms[0].scheduledTime-=6000],
  ['premature block',s=>s.dnr.push({id:751})],
])test('resume oracle rejects '+name,()=>{
  const after=resumed();change(after);
  assert.throws(()=>assertResumedBudget(snapshot(),after,99900));
});
test('document oracle detects a reload even when URL and marker match',()=>{
  const doc={url:'http://example.test/',timeOrigin:123,marker:'same-document',value:'retained input',visibility:'visible'};
  assertRetainedDocument(doc,{...doc,visibility:'hidden'},'hidden');
  assert.throws(()=>assertRetainedDocument(doc,{...doc,timeOrigin:124},'visible'));
  assert.throws(()=>assertRetainedDocument(doc,{...doc,value:''},'visible'));
});

import {assertActiveBudget,assertNaturalDailyExpiry,assertExhaustedBudget} from '../e2e/daily-limit-upgrade-evidence.mjs';
const active=()=>{
  const s=snapshot();s.dailyRuleUsage.usageSeconds[dailyKey]=48;
  s.dailyRuleUsage.lastSample={timestamp:100000,assignmentKeys:[dailyKey]};
  s.alarms=[{name:'daily_limit_deadline',scheduledTime:111583}];return s;
};
const complete=()=>{
  const s=active();s.at=111700;s.dailyRuleUsage.lastSample.timestamp=111600;
  s.dailyRuleUsage.usageSeconds[dailyKey]=60;s.dailyRuleUsage.usageRemaindersMs[dailyKey]=17;
  s.alarms=[];s.dnr=[{id:751}];return s;
};
const natural=()=>({before:active(),exhausted:complete(),latestDeadline:112000,
  deadlineEvents:[{at:111600,alarm:{name:'daily_limit_deadline',scheduledTime:111583}}]});
test('near-expiry oracle accepts exact accounting and one native delivery',()=>assertNaturalDailyExpiry(natural()));
for(const [label,change] of [
  ['budget reset',e=>e.exhausted.dailyRuleUsage.usageSeconds[dailyKey]=0],
  ['overcharge by 1ms',e=>e.exhausted.dailyRuleUsage.usageRemaindersMs[dailyKey]++],
  ['wrong local day',e=>e.exhausted.dailyRuleUsage.date='2027-01-01'],
  ['premature DNR',e=>e.exhausted.at=110000],
  ['missing DNR',e=>e.exhausted.dnr=[]],
  ['resurrected deadline',e=>e.exhausted.alarms=e.before.alarms],
  ['missing alarm callback',e=>e.deadlineEvents=[]],
  ['duplicate alarm callback',e=>e.deadlineEvents.push(e.deadlineEvents[0])],
  ['wrong callback name',e=>e.deadlineEvents[0].alarm.name='update_scheduled_rules'],
  ['early callback deadline',e=>e.deadlineEvents[0].alarm.scheduledTime-=1001],
  ['late replacement deadline',e=>e.deadlineEvents[0].alarm.scheduledTime=e.latestDeadline+1001],
  ['delivery after confirmed exhaustion snapshot',e=>e.deadlineEvents[0].at=e.exhausted.at+1],
])test('near-expiry oracle rejects '+label,()=>{const e=natural();change(e);assert.throws(()=>assertNaturalDailyExpiry(e));});
test('active oracle rejects inexact rearmed deadline, stale sample and early rule',()=>{
  const before=active();assertActiveBudget(before,structuredClone(before),111583);
  for(const change of [s=>s.alarms[0].scheduledTime+=1000,s=>s.dailyRuleUsage.lastSample.timestamp--,s=>s.dnr=[{id:751}]]){
    const after=structuredClone(before);change(after);assert.throws(()=>assertActiveBudget(before,after,111583));
  }
});
const exhaustedInactive=()=>{const s=complete();s.dailyRuleUsage.lastSample.assignmentKeys=[];return s;};
test('exhausted upgrade oracle preserves the precise old spent budget',()=>assertExhaustedBudget(exhaustedInactive(),exhaustedInactive()));
for(const [label,change] of [
  ['lost one millisecond',s=>s.dailyRuleUsage.usageRemaindersMs[dailyKey]--],
  ['overcounted one millisecond',s=>s.dailyRuleUsage.usageRemaindersMs[dailyKey]++],
  ['reset',s=>s.dailyRuleUsage.usageSeconds[dailyKey]=0],
  ['wrong date',s=>s.dailyRuleUsage.date='2027-01-01'],
  ['lost DNR',s=>s.dnr=[]],
  ['revived owner',s=>s.dailyRuleUsage.lastSample.assignmentKeys=[dailyKey]],
  ['revived deadline',s=>s.alarms=active().alarms],
])test('exhausted upgrade oracle rejects '+label,()=>{const after=exhaustedInactive();change(after);assert.throws(()=>assertExhaustedBudget(exhaustedInactive(),after));});

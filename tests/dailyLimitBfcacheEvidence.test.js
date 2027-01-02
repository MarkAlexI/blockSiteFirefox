import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyHistory, assertPausedSegment, assertUpgradeHop } from '../e2e/daily-limit-bfcache-evidence.mjs';
import { dailyKey } from '../e2e/daily-limit-upgrade-evidence.mjs';

const original = {path:'/a', token:'a', timeOrigin:123, draft:'retained'};
const restored = () => ({...original, visibility:'visible', focused:true,
  events:[{path:'/a',type:'pageshow',token:'a',persisted:true,trusted:true}]});
test('genuine BFCache needs document identity, trusted persisted pageshow and no new GET', () =>
  assert.equal(classifyHistory(original,restored(),1,1),'BFCACHE_RESTORE'));
for (const [name,mutate,gets] of [
  ['lost token', d=>{d.token='b';d.events[0].token='b';},1],
  ['changed timeOrigin', d=>{d.timeOrigin++;},1],
  ['lost draft', d=>{d.draft='';},1],
  ['synthetic pageshow', d=>{d.events[0].trusted=false;},1],
  ['non-persisted pageshow', d=>{d.events[0].persisted=false;},1],
  ['wrong page', d=>{d.path='/b';},1],
  ['hidden page', d=>{d.visibility='hidden';},1],
  ['unfocused page', d=>{d.focused=false;},1],
  ['new origin GET', ()=>{},2],
]) test('BFCache oracle rejects '+name, () => {
  const after=restored();mutate(after);
  assert.throws(()=>classifyHistory(original,after,1,gets));
});
test('real update eviction is fresh even with an HTTP cache hit, never a restore', () => {
  const fresh=restored();fresh.token='b';fresh.timeOrigin++;fresh.draft='';
  Object.assign(fresh.events[0],{token:'b',persisted:false});
  assert.throws(()=>classifyHistory(original,fresh,1,1));
  assert.equal(classifyHistory(original,fresh,1,1,{allowEviction:true}),'FRESH_DOCUMENT_AFTER_UPDATE');
  fresh.timeOrigin=original.timeOrigin;
  assert.throws(()=>classifyHistory(original,fresh,1,1,{allowEviction:true}));
});
const active = () => ({at:10000,alarms:[{name:'daily_limit_deadline'}],dnr:[],
  dailyRuleUsage:{version:2,date:'2026-12-31',usageSeconds:{[dailyKey]:40},
    usageRemaindersMs:{[dailyKey]:417},lastSample:{timestamp:10000,assignmentKeys:[dailyKey]}}});
const paused = () => {
  const s=active();s.at=12000;s.alarms=[];
  s.dailyRuleUsage.usageSeconds[dailyKey]=42;
  s.dailyRuleUsage.lastSample={timestamp:12000,assignmentKeys:[]};
  return s;
};
test('paused segment accounts for observed runnable time',()=>assertPausedSegment(active(),paused(),11800));
for (const [name,mutate] of [
  ['one millisecond overcharge',s=>s.dailyRuleUsage.usageRemaindersMs[dailyKey]++],
  ['missing charge',s=>s.dailyRuleUsage.usageSeconds[dailyKey]--],
  ['stale owner',s=>s.dailyRuleUsage.lastSample.assignmentKeys=[dailyKey]],
  ['stale alarm',s=>s.alarms=active().alarms],
  ['premature DNR',s=>s.dnr=[{id:751}]],
  ['changed day',s=>s.dailyRuleUsage.date='2027-01-01'],
]) test('paused segment rejects '+name,()=>{
  const s=paused();mutate(s);
  if(name==='missing charge')s.dailyRuleUsage.usageRemaindersMs[dailyKey]--;
  assert.throws(()=>assertPausedSegment(active(),s,11800));
});

const nativeIdentity = version => ({version, pid: 123, profile: '/owned', id: 'bd@test', temporary: false});
const chainHop = () => ({
  before: nativeIdentity('5.8.1'), after: nativeIdentity('5.8.2'),
  expectedPreviousVersions: ['5.8.0','5.8.1'], toVersion: '5.8.2',
  previousObservedAt: 1200, startedAt: 1300, observedAt: 1450,
  events: [{extensionId:'bd@test',at:1100,details:{reason:'update',previousVersion:'5.8.0'}},
    {extensionId:'bd@test',at:1400,details:{reason:'update',previousVersion:'5.8.1'}}]
});
test('second native hop must have its own ordered receipt in the same persistent browser', () => {
  assertUpgradeHop(chainHop());
  const first = chainHop();
  first.before = nativeIdentity('5.8.0'); first.after = nativeIdentity('5.8.1');
  first.expectedPreviousVersions = ['5.8.0']; first.toVersion = '5.8.1';
  first.previousObservedAt = null; first.startedAt = 1000; first.observedAt = 1200; first.events.pop();
  assertUpgradeHop(first);
});
for (const [name, mutate] of [
  ['missing preceding receipt',h=>h.events.shift()],
  ['duplicate receipt',h=>h.events.push(h.events[1])],
  ['wrong order',h=>h.events.reverse()],
  ['install instead of update',h=>h.events[1].details.reason='install'],
  ['wrong previous version',h=>h.events[1].details.previousVersion='5.8.0'],
  ['stale receipt',h=>h.events[1].at=1250],
  ['future receipt',h=>h.events[1].at=1500],
  ['next hop before previous receipt',h=>h.startedAt=1000],
  ['changed PID',h=>h.after.pid++],
  ['changed profile',h=>h.after.profile='/other'],
  ['changed add-on ID',h=>h.after.id='other@test'],
  ['event from other add-on',h=>h.events[1].extensionId='other@test'],
  ['same version or wrong target',h=>h.after.version='5.8.1'],
  ['temporary install',h=>h.after.temporary=true]
]) test('upgrade hop rejects '+name, () => {
  const hop=chainHop();mutate(hop);assert.throws(()=>assertUpgradeHop(hop));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, access } from 'node:fs/promises';
import { installStartupGate } from '../e2e/startup-gate-probe.mjs';
import { createStartupGateRuntime } from '../e2e/startup-gate-runtime.mjs';
import { requireStartupGateEvidence } from '../e2e/startup-gate-evidence.mjs';
import { waitForStartupGateCompletion } from '../e2e/startup-gate-completion.mjs';
import { createRedirectNavigationGuard } from '../utils/redirectAuthorization.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function probeFixture() {
  let resolvePlan;
  const nativePlan = new Promise(resolve => { resolvePlan = resolve; });
  const value = { saved: { count: 123, remainder: 417 } }, calls = [];
  const event = () => ({ listeners: new Set(), addListener(fn) { this.listeners.add(fn); },
    removeListener(fn) { this.listeners.delete(fn); }, hasListener(fn) { return this.listeners.has(fn); },
    fire(...args) { return [...this.listeners].map(fn => fn(...args)); } });
  const area = name => ({ get(keys, callback) {
    calls.push({ area: name, keys });
    if (keys === '__bdH03StartupGate') return nativePlan;
    if (callback) { callback(value); return undefined; }
    return Promise.resolve(value);
  } });
  const api = { storage: { local: area('local'), sync: area('sync'), session: area('session') },
    runtime: { onMessage: event() }, tabs: { onUpdated: event() } };
  class Channel { constructor() { this.sent = []; } postMessage(value) { this.sent.push(structuredClone(value)); } }
  const scope = { browser: api, BroadcastChannel: Channel, structuredClone, crypto: { randomUUID: () => 'modeled-realm' } };
  const probe = vm.runInNewContext(`(${installStartupGate.toString()})()`, scope);
  return { api, probe, value, calls, resolvePlan };
}

test('startup gate holds successful native Promise and callback values without replacing their contents', async () => {
  const f = probeFixture(); let callback;
  const promise = f.api.storage.local.get('rules');
  assert.equal(f.api.storage.sync.get('credentials', value => { callback = value; }), undefined);
  f.resolvePlan({ __bdH03StartupGate: { token: 'owned' } }); await f.probe.plan; await tick();
  assert.equal(callback, undefined); assert.equal(f.probe.state.pending.length, 2);
  f.probe.channel.onmessage({ data: { token: 'wrong', command: 'release' } }); await tick();
  assert.equal(f.probe.state.pending.length, 2);
  f.probe.channel.onmessage({ data: { token: 'owned', command: 'release' } });
  assert.equal(await promise, f.value); await tick(); assert.equal(callback, f.value);
  assert.equal(f.value.saved.remainder, 417);
});

test('startup probe preserves early native callbacks, literal returns and listener identity before plan readiness', async () => {
  const f = probeFixture(), response = { success: true };
  const listener = (message, sender, reply) => { reply(response); return true; };
  f.api.runtime.onMessage.addListener(listener);
  assert.equal(f.api.runtime.onMessage.hasListener(listener), true);
  let received;
  assert.deepEqual(f.api.runtime.onMessage.fire({ type:'warm' }, { url:'owned' }, value => { received=value; }), [true]);
  assert.equal(received, response); assert.equal(f.probe.state.early.length, 2);
  f.resolvePlan({ __bdH03StartupGate: { token:'owned' } }); await f.probe.plan;
  assert.deepEqual(f.probe.channel.sent.map(item=>item.kind), ['message-event','message-reply','armed']);
  f.api.runtime.onMessage.removeListener(listener); assert.equal(f.api.runtime.onMessage.hasListener(listener), false);
  const promise=Promise.resolve('unchanged');const asyncListener=()=>promise;
  f.api.runtime.onMessage.addListener(asyncListener);
  assert.equal(f.api.runtime.onMessage.fire({}, {}, ()=>{})[0], promise, 'native Promise return is not converted to true or undefined');
});

test('unarmed startup fixture passes the real stored values through and creates no held reads', async () => {
  const f=probeFixture(); f.resolvePlan({}); await f.probe.plan;
  assert.equal(await f.api.storage.session.get('application-key'), f.value);
  assert.equal(f.probe.state.closed,false); assert.equal(f.probe.state.pending.length,0);
  assert.deepEqual(f.probe.channel.sent,[]);
});

test('temporary startup runtime preserves the exact production worker body, manifest and cleanup ownership', async () => {
  const source=fileURLToPath(new URL('..',import.meta.url));const fixture=await createStartupGateRuntime(source);
  try {
    assert.equal(fixture.provenance.manifestUnchanged,true);
    assert.deepEqual(await readFile(path.join(fixture.directory,'manifest.json')),await readFile(path.join(source,'manifest.json')));
    const worker=await readFile(path.join(fixture.directory,'scripts/service_worker.js'));
    assert.equal(worker.subarray(0,Buffer.byteLength(fixture.provenance.prefix)).toString(),fixture.provenance.prefix);
    assert.deepEqual(worker.subarray(Buffer.byteLength(fixture.provenance.prefix)),await readFile(path.join(source,'scripts/service_worker.js')));
    assert.notEqual(fixture.provenance.sourceWorkerSha256,fixture.provenance.instrumentedWorkerSha256);
  } finally { await fixture.close(); }
  await assert.rejects(access(fixture.directory));
});

test('startup final observation waits for production guard cleanup after the tab already reports complete', async () => {
  const saved = {}, key = 'redirectNavigationChainsV1', runtimeApi = { getURL: name => 'chrome-extension://owned/' + name };
  const target = 'https://allowed.example/landing#cold%2Ffragment';
  const tab = { id: 7, url: runtimeApi.getURL('redirect.html?from=blocked&to=allowed'), status: 'complete' };
  let holdRead = false, entered, release;
  const captured = new Promise(resolve => { entered = resolve; });
  const pendingNativeRead = new Promise(resolve => { release = resolve; });
  const guard = createRedirectNavigationGuard({ runtimeApi,
    tabsApi: { async get() { if (holdRead) { entered(); await pendingNativeRead; } return { ...tab }; } },
    sessionStorage: { async get(name) { return { [name]: structuredClone(saved[name]) }; },
      async set(patch) { Object.assign(saved, structuredClone(patch)); } } });
  await guard.authorize({ tab: { id: tab.id }, url: tab.url, documentId: 'real-guard-model-document' },
    { from: 'blocked', to: target });
  tab.url = target; holdRead = true;
  const completion = guard.completed(tab.id, target);
  let reads = 0, elapsed = 0;
  try {
    await captured;
    const final = await waitForStartupGateCompletion(async () => {
      if (++reads === 2) { release(); await completion; }
      return { probe: { replies: [1, 2, 3, 4, 5], events: [{ kind: 'released' }] },
        tabs: [{ ...tab }], state: { statistics: { totalRedirects: 1 } }, chains: structuredClone(saved[key]) };
    }, { tabId: tab.id, target, totalRedirects: 1 },
    { now: () => elapsed, sleep: async ms => { elapsed += ms; } });
    assert.equal(reads, 2, 'a complete native-style tab cannot make the unfinished production guard final');
    assert.equal(elapsed, 50, 'only ordinary bounded observation is repeated');
    assert.deepEqual(final.chains, {}); assert.deepEqual(saved[key], {});
  } finally { release(); await completion; }
});

test('startup completion keeps the original deadline and fails if a checkpoint never clears', async () => {
  let elapsed = 0, reads = 0;
  const target = 'https://allowed.example/landing#cold%2Ffragment';
  await assert.rejects(waitForStartupGateCompletion(async () => {
    reads++;
    return { probe: { replies: [1, 2, 3, 4, 5], events: [{ kind: 'released' }] },
      tabs: [{ id: 7, url: target, status: 'complete' }], state: { statistics: { totalRedirects: 1 } },
      chains: { 7: { hops: ['unfinished'] } } };
  }, { tabId: 7, target, totalRedirects: 1 },
  { now: () => elapsed, sleep: async ms => { elapsed += ms; } }), /checkpoint cleanup/);
  assert.equal(elapsed, 15000, 'no new timeout or scenario retry budget');
  assert.equal(reads, 300); assert.equal(elapsed / reads, 50);
});

// Constructed report controls validate the oracle, not a native extension.
function evidence() {
  const e={provenance:{manifestUnchanged:true,changes:['scripts/service_worker.js','scripts/h03-startup-gate.js']},cases:[],requests:[]};
  const orders=['messages-first','navigation-first','same-task'];
  for(const [g,order] of orders.entries()) {
    const base=1000*(g+1),token='case-'+g,tabId=11+g,target=`http://127.0.0.1/h03/landing?case=${token}#cold%2Ffragment`;
    const messageAt=base+(order==='navigation-first'?4:2),navigationAt=base+(order==='messages-first'?4:2),release=base+8;
    const rule={id:22,condition:{resourceTypes:['main_frame']},action:{type:'redirect',redirect:{url:`moz-extension://owned/redirect.html?to=${encodeURIComponent(target)}`}}};
    const before={rules:[{id:21},{id:22}],rulesGeneration:'saved',ruleRevisions:{21:'a',22:'b'},activeRuleListId:'general',
      ruleLists:[{id:'general',name:'General'},{id:'list-1',name:'Study'},{id:'list-2',name:'Work'}],ruleListRevisions:{general:'g','list-1':'s','list-2':'w'},
      focusSession:{focusActive:false},credentials:{isPro:true},dnr:[rule],
      alarms:[{name:'check_pro_expiry',periodInMinutes:1440,scheduledTime:base+60000},
        {name:'update_scheduled_rules',periodInMinutes:1,scheduledTime:base+90000}],
      dailyRuleUsage:{usageSeconds:{'21:general':123,'21:list-1':43},usageRemaindersMs:{'21:general':417,'21:list-1':991},lastSample:null},
      statistics:{totalRedirects:0,redirectsToday:0,totalBlocked:0,blockedToday:0,successfulFocusSessions:7}};
    const ids=['pro','schedule','rename','stale-generation','stale-revision'];
    const responses={pro:{isPro:true},schedule:{success:true,config:{enabled:false,days:[1,3,5],startTime:'11:37',durationMinutes:5},revision:7,hasAccess:true,next:null,skipped:null,restorable:null},
      rename:{success:true,rules:before.rules,ruleLists:before.ruleLists.map(l=>l.id==='list-1'?{...l,name:'Cold Study'}:l),activeRuleListId:'general',list:{name:'Cold Study'}},
      'stale-generation':{success:false,error:{code:'rules_state_changed'}},'stale-revision':{success:false,error:{code:'rules_state_changed'}}};
    const events=['local','session','sync'].map(area=>({at:base+3,kind:'read-held',area,realm:'new-'+g}));
    events.push(...ids.map(request=>({at:messageAt+1,kind:'message-event',coldToken:token,request,realm:'new-'+g})),
      {at:navigationAt+1,kind:'message-event',type:'record_redirect',realm:'new-'+g},
      {at:navigationAt+1,kind:'tab-event',tabId,realm:'new-'+g});
    const tasks=order==='same-task'?[{messages:5,navigation:true}]:order==='messages-first'?[{messages:5,navigation:false},{messages:0,navigation:true}]:[{messages:0,navigation:true},{messages:5,navigation:false}];
    const packet={token,events,sent:ids.map(id=>({id,at:messageAt})),replies:[],errors:[],triggerAt:messageAt,navigationAt,tasks};
    const final=structuredClone(packet);final.completedAt=release+4;
    final.replies=ids.map(id=>({id,sentAt:messageAt,repliedAt:release+2,response:responses[id],error:null}));
    final.events.push({at:release,kind:'released',realm:'new-'+g},...ids.map(request=>({at:release+1,kind:'message-reply',request,coldToken:token,realm:'new-'+g})),{at:release+1,kind:'message-reply',type:'record_redirect',response:{success:true,to:target},realm:'new-'+g});
    const state=structuredClone(before);state.ruleLists=responses.rename.ruleLists;state.ruleListRevisions['list-1']='new-s';state.statistics.totalRedirects=state.statistics.redirectsToday=1;
    e.cases.push({order,token,tabId,target,earliestAlarm:base+60000,before,
      beforeNative:{state:'running',contextId:'old-'+g,processId:1,profile:'/owned'},stopped:{at:base+1,state:'stopped',contextId:null,processId:1,profile:'/owned'},
      afterNative:{state:'running',contextId:'new-'+g,processId:1,profile:'/owned'},
      held:{probe:packet,state:structuredClone(before),tabs:[{id:tabId,url:rule.action.redirect.url}]},
      final:{probe:final,state,chains:{},tabs:[{id:tabId,url:target,status:'complete'}],events:[]}});
    e.requests.push({path:'/h03/landing',url:target.split('#')[0],at:release+2});
  }
  return e;
}

test('startup oracle accepts three native first-action orders with exact state and budgets',()=>requireStartupGateEvidence(evidence()));

test('startup oracle rejects a warm realm, a missing callback and a response before storage release',()=>{
  for(const change of [e=>e.cases[0].afterNative.contextId=e.cases[0].beforeNative.contextId,e=>e.cases[0].held.probe.events.splice(3,1),
    e=>e.cases[0].held.probe.replies.push({}),e=>e.cases[0].final.probe.events.find(v=>v.kind==='message-reply').at=0]){
    const e=evidence();change(e);assert.throws(()=>requireStartupGateEvidence(e));
  }
});

test('startup oracle rejects a mislabeled trigger order, an absent storage area and a lost native navigation',()=>{
  for(const change of [e=>e.cases[0].held.probe.tasks.reverse(),e=>e.cases[0].held.probe.events.splice(0,1),
    e=>e.cases[0].held.probe.events=e.cases[0].held.probe.events.filter(v=>v.kind!=='tab-event')]){
    const e=evidence();change(e);assert.throws(()=>requireStartupGateEvidence(e));
  }
});

test('startup oracle rejects stale paid/rule state and even transient millisecond budget loss',()=>{
  for(const change of [e=>e.cases[0].final.state.credentials.isPro=false,e=>e.cases[0].final.state.rules=[],
    e=>e.cases[0].final.state.dailyRuleUsage.usageRemaindersMs['21:general']++,e=>{
      const usage=structuredClone(e.cases[0].before.dailyRuleUsage);usage.usageSeconds={};
      e.cases[0].final.events.push({type:'storage:local',value:{dailyRuleUsage:{newValue:usage}}});
    }]){const e=evidence();change(e);assert.throws(()=>requireStartupGateEvidence(e));}
});

test('startup oracle rejects double counters, repeated wire targets and a missing final fragment',()=>{
  for(const change of [e=>e.cases[0].final.state.statistics.totalRedirects++,e=>e.requests.push(e.requests[0]),
    e=>e.cases[0].final.tabs[0].url=e.cases[0].target.split('#')[0]]){
    const e=evidence();change(e);assert.throws(()=>requireStartupGateEvidence(e));
  }
});

// These mutations model broken receipts. They must fail the same oracle used
// by the native scenario, even when all navigation/storage checks still pass.
for (const phase of ['before', 'held', 'final']) {
  const stateOf = item => phase === 'before' ? item.before : item[phase].state;
  for (const [name, mutate] of [
    ['absent alarm observation', state => { delete state.alarms; }],
    ['empty alarm inventory', state => { state.alarms = []; }],
    ['missing expiry alarm', state => { state.alarms.shift(); }],
    ['missing minute alarm', state => { state.alarms.pop(); }],
    ['wrong expiry period', state => { state.alarms[0].periodInMinutes = 1; }],
    ['wrong minute period', state => { state.alarms[1].periodInMinutes = 1440; }],
    ['duplicate alarm name', state => { state.alarms.push({ ...state.alarms[0] }); }],
    ['missing native scheduled time', state => { delete state.alarms[0].scheduledTime; }]
  ]) test(`startup alarm oracle rejects ${name} at ${phase}`, () => {
    const value = evidence();
    mutate(stateOf(value.cases[0]));
    assert.throws(() => requireStartupGateEvidence(value), /alarm/i);
  });
}
for (const phase of ['held', 'final']) test(`startup alarm oracle rejects a postponed periodic deadline at ${phase}`, () => {
  const value = evidence();
  value.cases[0][phase].state.alarms[1].scheduledTime += 1000;
  assert.throws(() => requireStartupGateEvidence(value), /alarm/i);
});
test('startup alarm oracle rejects an infinite timing fence even with valid alarms', () => {
  const value = evidence(); value.cases[0].earliestAlarm = Infinity;
  assert.throws(() => requireStartupGateEvidence(value), /alarm/i);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { createHash } from 'node:crypto';
import { mainFramePriorityCases, startMainFramePriorityFixture } from '../e2e/dnr-main-frame-fixture.mjs';
import { requireMainFramePriorityEvidence, requireNativeMainFrameBlock } from '../e2e/dnr-main-frame-evidence.mjs';
import { priorityUsage } from '../e2e/dnr-priority-evidence.mjs';
import { prioritySources } from '../e2e/dnr-priority-fixture.mjs';
import { priorityRulesPath, priorityRulesetId } from '../e2e/dnr-priority-runtime.mjs';
import { setMainFrameBlockWinner, observeMainFrameErrors } from '../e2e/dnr-main-frame-probes.mjs';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';

test('main-frame fixture covers explicit winners and block/redirect ties without allow masking the result', () => {
  const definitions=mainFramePriorityCases('http://127.0.0.1:23456');assert.equal(definitions.length,10);
  assert.equal(new Set(definitions.map(row=>row.rules.static.id)).size,10);
  for(const entry of definitions) {
    assert.equal(new Set(prioritySources.map(source=>entry.rules[source].id)).size,1);
    for(const rule of Object.values(entry.rules)) {
      assert.deepEqual(rule.condition.resourceTypes,['main_frame']);assert.notEqual(rule.action.type,'allow');
    }
    if(entry.key.includes('-priority-')) {
      assert.equal(entry.rules[entry.winner].priority,30);assert.equal(entry.rules[entry.winner].action.type,entry.expected);
      assert.ok(prioritySources.filter(source=>source!==entry.winner).every(source=>entry.rules[source].priority===20));
    } else if(entry.key.startsWith('block-action-tie-')) {
      assert.equal(entry.rules[entry.winner].action.type,'block');assert.ok(Object.values(entry.rules).every(rule=>rule.priority===20));
    } else assert.ok(Object.values(entry.rules).every(rule=>rule.priority===20&&rule.action.type==='redirect'));
  }
  for(const source of prioritySources)for(const action of ['block','redirect'])
    assert.ok(definitions.some(row=>row.key===`${action}-priority-${source}`));
});

test('main-frame HTTP fixture uses fresh no-store HTML tokens and distinct XHR/navigation journals', async () => {
  const f=await startMainFramePriorityFixture();
  const request=url=>new Promise((resolve,reject)=>get(url,{agent:false},response=>{
    let body='';response.on('data',chunk=>body+=chunk);response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body}));
  }).on('error',reject));
  try {
    f.phase('forward');const entry=f.cases[0];
    const control=await request(f.controlUrl(entry.key,'forward'));assert.equal(control.status,200);
    assert.equal(control.headers['cache-control'],'no-store');assert.ok(control.body.includes(f.requests.at(-1).token));
    const xhr=await request(entry.target+'?order=forward&channel=xhr');assert.equal(xhr.status,200);
    assert.ok(xhr.body.includes('data-kind="probe"'));assert.ok(f.requests.at(-1).url.includes('channel=xhr'));
    const landing=await request(entry.rules.dynamic.action.redirect.url);assert.equal(landing.status,200);
    assert.ok(landing.body.includes('data-source="dynamic"'));assert.ok(landing.body.includes(f.requests.at(-1).token));
    assert.equal(new Set(f.requests.map(row=>row.token)).size,3);
    assert.equal((await request(f.origin+'/h02-main-frame/landing/unknown/session')).status,404);
  } finally {await f.close();await f.close();}
});

function model(userAgent='Chrome/151.0') {
  const origin='http://127.0.0.1:23456',definitions=mainFramePriorityCases(origin),firefox=/Firefox\//.test(userAgent);
  const originalEnabledStatic=firefox?['dnr_bootstrap']:[],alarm={name:'update_scheduled_rules',scheduledTime:1234,periodInMinutes:1};
  const dynamic=[1231,1232].map(id=>({id,priority:100,condition:{urlFilter:'production',resourceTypes:['main_frame']},action:{type:'redirect'}}));
  const calendar={key:'2026-12-02',date:'Wed Dec 02 2026'};
  const statistics={totalBlocked:0,totalRedirects:0,successfulFocusSessions:0,blockedToday:0,redirectsToday:0,
    creationDate:calendar.date,lastResetDate:calendar.date,dailyHistory:{}};
  const state=blocks=>({dynamic:structuredClone(dynamic),session:[],enabledStatic:[...originalEnabledStatic],minuteAlarm:alarm,
    statistics:{...statistics,totalBlocked:blocks,blockedToday:blocks,dailyHistory:blocks?{[calendar.key]:{blocked:blocks,redirected:0,focusSessions:0}}:{}},
    dailyRuleUsage:{...structuredClone(priorityUsage),lastSample:null}});
  const e={origin,calendar,extensionBaseUrl:'moz-extension://owned',definitions,provenance:{permissionsUnchanged:true,manifestOnlyAddsStaticRuleset:true,
    allOtherSourceBytesUnchanged:true,sourceWorkerSha256:'same',testWorkerSha256:'same',addedFiles:[priorityRulesPath],originalEnabledStatic,
    staticRulesSha256:createHash('sha256').update(JSON.stringify(definitions.map(row=>row.rules.static),null,2)+'\n').digest('hex')},
    baseline:{...state(0),enabledStatic:[...originalEnabledStatic,priorityRulesetId].sort()},minuteBefore:alarm,phases:[],requests:[],
    production:[],storageEvents:[],afterCleanup:state(0),final:state(2)};
  for(const name of ['forward','reverse']) {
    const phaseState={...state(0),minuteAlarm:null,enabledStatic:[...originalEnabledStatic,priorityRulesetId].sort(),
      dynamic:[...structuredClone(dynamic),...definitions.map(row=>row.rules.dynamic)],session:definitions.map(row=>row.rules.session)};
    const phase={name,order:name==='forward'?[...prioritySources]:[...prioritySources].reverse(),state:phaseState,results:[]};e.phases.push(phase);
    for(const entry of definitions) {
      const before={url:`${origin}/h02-main-frame/control/${entry.key}?order=${name}#control%2Ffragment`,
        documentURI:'control',timeOrigin:1000,top:true,kind:'control',key:entry.key,source:null,token:name+entry.key+'control',userAgent,
        link:`${entry.target}?order=${name}#source%2Ffragment`};
      e.requests.push({phase:name,kind:'control',key:entry.key,source:null,url:before.url,token:before.token,status:200,method:'GET'});
      const xhrUrl=`${entry.target}?order=${name}&channel=xhr`,xhrToken=name+entry.key+'xhr';
      e.requests.push({phase:name,kind:'probe',key:entry.key,source:null,url:xhrUrl,token:xhrToken,status:200,method:'GET'});
      const result={key:entry.key,before,afterXhr:structuredClone(before),attemptedUrl:`${entry.target}?order=${name}#source%2Ffragment`,
        xhr:{ok:true,status:200,url:xhrUrl,body:`<body data-token="${xhrToken}">`},navigationError:null,document:null,state:structuredClone(phaseState)};
      if(entry.expected==='block') {
        result.navigationError={name:'Error',message:firefox?'Navigation failed: NS_ERROR_ABORT':'page.goto: net::ERR_BLOCKED_BY_CLIENT'};
        result.document=structuredClone(before);result.nativeContext='context-'+name+entry.key;
        result.nativeErrors=firefox?[{context:result.nativeContext,url:result.attemptedUrl,requestId:'request-'+name+entry.key,errorText:'NS_ERROR_ABORT'}]:
          [{url:result.attemptedUrl,errorText:'net::ERR_BLOCKED_BY_CLIENT',isMainFrame:true}];
        const controlState=structuredClone(phaseState),remaining=prioritySources.filter(source=>source!==entry.winner);
        if(entry.winner==='static')controlState.enabledStatic=[...originalEnabledStatic];
        else controlState[entry.winner]=controlState[entry.winner].filter(rule=>rule.id!==entry.rules[entry.winner].id);
        const source=firefox?remaining.at(-1):remaining[0],url=entry.rules[source].action.redirect.url,token=name+entry.key+'without-block';
        const withoutBefore={...before,url:before.url.replace('#control','&control=without-block#control'),token:before.token+'new-control',timeOrigin:1500};
        e.requests.push({phase:name,stage:'without-block',kind:'control',key:entry.key,source:null,url:withoutBefore.url,token:withoutBefore.token,status:200,method:'GET'});
        result.withoutBlock={winner:entry.winner,attemptedUrl:result.attemptedUrl,navigationError:null,state:controlState,before:withoutBefore,
          document:{url,documentURI:url,timeOrigin:2000,top:true,token,key:entry.key,kind:'landing',source,userAgent,link:null}};
        result.restoredState=structuredClone(phaseState);
        e.requests.push({phase:name,stage:'without-block',kind:'landing',key:entry.key,source,url:url.split('#')[0],token,status:200,method:'GET'});
      }
      else {
        const source=entry.winner||(firefox?'session':name==='forward'?'static':'dynamic');
        const url=entry.rules[source].action.redirect.url,token=name+entry.key+'landing';
        result.document={url,documentURI:url,timeOrigin:2000,top:true,token,key:entry.key,kind:'landing',source,userAgent,link:null};
        e.requests.push({phase:name,kind:'landing',key:entry.key,source,url:url.split('#')[0],token,status:200,method:'GET'});
      }
      phase.results.push(result);
    }
  }
  for(const row of e.requests)row.stage||='primary';
  e.production=['always','daily_limit'].map((reason,index)=>({reason,url:`moz-extension://owned/blocked.html?reason=${reason}`,heading:'Blocked',state:state(index+1)}));
  return e;
}

test('native block evidence rejects network failures, timeouts and unrelated browser error documents', () => {
  requireNativeMainFrameBlock(model().phases[0].results[0],'Chrome/151');
  const native=model('Firefox/128').phases[0].results[0];requireNativeMainFrameBlock(native,'Firefox/128');
  for(const message of ['Timeout exceeded','net::ERR_CONNECTION_REFUSED','NS_ERROR_UNKNOWN_HOST','network error'])
    for(const browser of ['Chrome/151','Firefox/128'])assert.throws(()=>requireNativeMainFrameBlock({navigationError:{message}},browser));
  assert.throws(()=>requireNativeMainFrameBlock({document:{documentURI:'about:neterror?e=dnsNotFound'}},'Firefox/128'));
  assert.throws(()=>requireNativeMainFrameBlock({document:{documentURI:'chrome-error://chromewebdata/'}},'Chrome/151'));
  assert.throws(()=>requireNativeMainFrameBlock({navigationError:{message:'NS_ERROR_ABORT'}},'Firefox/158'),'generic abort alone is insufficient');
  const wrong=structuredClone(native);wrong.nativeErrors[0].context='foreign';assert.throws(()=>requireNativeMainFrameBlock(wrong,'Firefox/128'));
});

test('main-frame oracle accepts Chromium tie variation and Firefox session precedence with exact document and usage proofs', () => {
  requireMainFramePriorityEvidence(model());requireMainFramePriorityEvidence(model('Firefox/158.0'));requireMainFramePriorityEvidence(model('Firefox/128.0'));
});

test('main-frame oracle rejects per-case rule drift, wrong winners, stale documents, origin leaks and one-millisecond corruption', () => {
  const redirect=e=>e.phases[0].results.find(row=>row.key==='redirect-priority-static');
  const changes=[e=>e.phases.pop(),e=>e.phases[1].order.reverse(),e=>e.phases[0].results.pop(),
    e=>e.phases[0].state.dynamic.at(-1).condition.resourceTypes=['xmlhttprequest'],
    e=>e.phases[0].results[0].state.session.pop(),e=>e.phases[0].results[0].state.dynamic.at(-1).priority++,
    e=>e.phases[0].results[0].state.minuteAlarm=e.minuteBefore,
    e=>e.phases[0].results[0].attemptedUrl+='x',e=>e.phases[0].results[0].before.top=false,
    e=>e.phases[0].results[0].afterXhr.timeOrigin++,e=>e.phases[0].results[0].xhr.ok=false,
    e=>e.phases[0].results[0].xhr.body='wrong token',e=>e.phases[0].results[0].xhr.url='http://wrong.example',
    e=>e.phases[0].results[0].navigationError={message:'net::ERR_CONNECTION_REFUSED'},
    e=>delete e.phases[0].results[0].withoutBlock,
    e=>e.phases[0].results[0].withoutBlock.attemptedUrl+='different',
    e=>e.phases[0].results[0].withoutBlock.state.dynamic.pop(),
    e=>e.phases[0].results[0].withoutBlock.document.token=e.phases[0].results[0].before.token,
    e=>e.phases[0].results[0].restoredState.session.pop(),
    e=>e.requests.push({...e.requests.find(row=>row.kind==='probe'),url:'http://127.0.0.1:23456/received'}),
    e=>redirect(e).document.source='session',e=>redirect(e).document.url=redirect(e).before.url,
    e=>redirect(e).document.timeOrigin=redirect(e).before.timeOrigin,e=>redirect(e).document.token=redirect(e).before.token,
    e=>redirect(e).document.url=redirect(e).document.url.replace('%2F','/'),e=>redirect(e).document.top=false,
    e=>e.requests.find(row=>row.kind==='landing').token='wrong',e=>e.requests.push({...e.requests.find(row=>row.kind==='landing')}),
    e=>e.phases[0].results[0].state.dailyRuleUsage.usageRemaindersMs['1239:general']--,
    e=>e.phases[0].results[0].state.dailyRuleUsage.usageSeconds['1239:list-1']++,
    e=>e.storageEvents.push({type:'storage:local',value:{dailyRuleUsage:{newValue:{...structuredClone(priorityUsage),lastSample:null,
      usageRemaindersMs:{...priorityUsage.usageRemaindersMs,'1239:general':416}}}}}),
    e=>e.final.dailyRuleUsage.lastSample={assignmentKeys:['1239:general']},e=>e.afterCleanup.enabledStatic.push(priorityRulesetId),
    e=>e.afterCleanup.session.push(e.definitions[0].rules.session),e=>e.production.pop(),
    e=>e.production[1].state.statistics.totalBlocked++,e=>e.final.statistics.totalRedirects++,
    e=>e.production[0].state.statistics.blockedToday++,
    e=>e.production[1].state.statistics.dailyHistory[e.calendar.key].blocked--,
    e=>e.final.statistics.dailyHistory[e.calendar.key].redirected++,
    e=>e.requests.push({kind:'production'}),e=>e.provenance.testWorkerSha256='changed',e=>e.provenance.staticRulesSha256='changed'];
  for(const [index,change] of changes.entries()){const e=model();change(e);assert.throws(()=>requireMainFramePriorityEvidence(e),`mutation ${index}`);}
  const e=model('Firefox/128.0'),result=e.phases[0].results.at(-1);result.document.source='static';
  result.document.url=e.definitions.at(-1).rules.static.action.redirect.url;result.document.documentURI=result.document.url;
  assert.throws(()=>requireMainFramePriorityEvidence(e),'Firefox ruleset tie cannot be normalized into Chromium ambiguity');
  for(const change of [e=>e.phases[0].results[0].nativeErrors[0].url='http://foreign.example',
    e=>e.phases[0].results[0].nativeErrors[0].errorText='NS_ERROR_UNKNOWN_HOST',
    e=>delete e.phases[0].results[0].nativeErrors,e=>e.phases[0].results[0].document.timeOrigin++]) {
    const e=model('Firefox/158');change(e);assert.throws(()=>requireMainFramePriorityEvidence(e));
  }
});

test('causal rule control removes and restores only the selected manual source', async () => {
  for(const source of prioritySources) {
    const calls=[],rule=mainFramePriorityCases('http://127.0.0.1:23456')[0].rules[source];
    const api={declarativeNetRequest:{updateEnabledRulesets:async value=>calls.push(['static',structuredClone(value)]),
      updateDynamicRules:async value=>calls.push(['dynamic',structuredClone(value)]),updateSessionRules:async value=>calls.push(['session',structuredClone(value)])}};
    const context=vm.createContext({browser:api});
    for(const enabled of [false,true])await vm.runInContext(`(${setMainFrameBlockWinner.toString()})(${JSON.stringify({source,rule,enabled})})`,context);
    assert.deepEqual(calls.map(row=>row[0]),[source,source]);
    if(source==='static')assert.deepEqual(calls.map(row=>row[1]),[
      {enableRulesetIds:[],disableRulesetIds:[priorityRulesetId]},{enableRulesetIds:[priorityRulesetId],disableRulesetIds:[]}]);
    else assert.deepEqual(calls.map(row=>row[1]),[{removeRuleIds:[rule.id],addRules:[]},{removeRuleIds:[rule.id],addRules:[rule]}]);
  }
});

test('passive native error subscriptions clean up using actual modern IDs or the legacy selector', async () => {
  for(const reply of [{subscription:'owned-subscription'},{}]) {
    const calls=[],bidi=new EventEmitter(),e={bidi,async command(name,value){calls.push([name,value]);return reply;}};
    const listener=await observeMainFrameErrors(e);
    bidi.emit('network.fetchError',{context:'owned',request:{url:'http://fixture/probe',request:'request-1'},navigation:'nav-1',errorText:'NS_ERROR_ABORT'});
    assert.deepEqual(listener.events,[{context:'owned',url:'http://fixture/probe',requestId:'request-1',navigation:'nav-1',errorText:'NS_ERROR_ABORT'}]);
    await listener.close();await listener.close();assert.equal(bidi.listenerCount('network.fetchError'),0);
    assert.deepEqual(calls.at(-1),['session.unsubscribe',reply.subscription?{subscriptions:['owned-subscription']}:{events:['network.fetchError']}]);
    assert.equal(calls.length,2);
  }
  const bidi=new EventEmitter();await assert.rejects(observeMainFrameErrors({bidi,command:async()=>{throw new Error('subscribe failed');}}));
  assert.equal(bidi.listenerCount('network.fetchError'),0);
});

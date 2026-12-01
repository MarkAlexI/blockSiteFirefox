import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { get } from 'node:http';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { priorityCases, prioritySources, startDnrPriorityFixture } from '../e2e/dnr-priority-fixture.mjs';
import { createDnrPriorityRuntime, priorityRulesetId, priorityRulesPath } from '../e2e/dnr-priority-runtime.mjs';
import { priorityUsage, requireDnrPriorityEvidence } from '../e2e/dnr-priority-evidence.mjs';
import { installDnrPriorityPhase, pauseDnrPriorityReconcile, restoreDnrPriorityReconcile,
  resetDnrPriorityFixture } from '../e2e/dnr-priority-probes.mjs';

test('priority fixture covers every source/action winner and separates documented and ambiguous ties', () => {
  const cases = priorityCases('http://127.0.0.1:23456'); assert.equal(cases.length, 16);
  assert.equal(new Set(cases.map(item => item.rules.static.id)).size, 16);
  for (const item of cases) {
    assert.equal(new Set(prioritySources.map(source => item.rules[source].id)).size, 1, 'IDs are scoped to each ruleset');
    if (item.key.startsWith('action-tie-')) {
      assert.equal(item.rules[item.winner].action.type, 'allow');
      assert.ok(prioritySources.every(source => item.rules[source].priority === 20));
    } else if (item.winner) {
      assert.equal(item.rules[item.winner].action.type, item.expected);
      assert.ok(prioritySources.filter(source => source !== item.winner)
        .every(source => item.rules[source].priority < item.rules[item.winner].priority));
    } else assert.ok(prioritySources.every(source => item.rules[source].priority === 20 && item.rules[source].action.type === 'redirect'));
  }
  for (const source of prioritySources) for (const action of ['allow','block','redirect'])
    assert.ok(cases.some(item => item.key === `${action}-${source}` && item.winner === source));
});
test('disposable priority package only appends one static ruleset and preserves permissions and source bytes', async () => {
  const source = fileURLToPath(new URL('..', import.meta.url)), originalBytes = await readFile(new URL('../manifest.json', import.meta.url));
  const original = JSON.parse(originalBytes), rules = priorityCases('http://127.0.0.1:23456').map(item => item.rules.static);
  const runtime = await createDnrPriorityRuntime(source, rules);
  try {
    const manifest = JSON.parse(await readFile(`${runtime.directory}/manifest.json`));
    assert.deepEqual(manifest, { ...original, declarative_net_request: { ...original.declarative_net_request,
      rule_resources: [...(original.declarative_net_request?.rule_resources || []), { id: priorityRulesetId, enabled: true, path: priorityRulesPath }] } });
    assert.deepEqual(JSON.parse(await readFile(`${runtime.directory}/${priorityRulesPath}`)), rules);
    assert.deepEqual(await readFile(new URL('../manifest.json', import.meta.url)), originalBytes);
    assert.deepEqual(await readFile(`${runtime.directory}/scripts/service_worker.js`), await readFile(new URL('../scripts/service_worker.js', import.meta.url)));
    assert.equal(runtime.provenance.permissionsUnchanged, true); assert.equal(runtime.provenance.allOtherSourceBytesUnchanged, true);
  } finally { await runtime.close(); }
  await assert.rejects(stat(runtime.directory), { code: 'ENOENT' });
});
test('priority HTTP fixture serves real no-store decision tokens and encoded control fragments', async () => {
  const fixture = await startDnrPriorityFixture();
  const fetch = url => new Promise((resolve,reject) => get(url,{agent:false},response => {
    let body='';response.on('data',chunk=>{body+=chunk;});response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body}));
  }).on('error',reject));
  try {
    const control=await fetch(fixture.controlUrl);assert.equal(control.status,200);assert.equal(control.headers['cache-control'],'no-store');
    assert.ok(control.body.includes(fixture.requests[0].token)); fixture.phase('forward');
    const entry=fixture.cases[0], source=await fetch(entry.target+'?order=forward#request%2Ffragment');
    assert.equal(JSON.parse(source.body).kind,'probe');assert.equal(JSON.parse(source.body).token,fixture.requests.at(-1).token);
    const landing=await fetch(entry.rules.session.action.redirect.url);assert.equal(JSON.parse(landing.body).source,'session');
    assert.equal((await fetch(fixture.origin+'/unknown')).status,404);assert.equal(fixture.owns(new URL('https://example.com')),false);
  } finally { await fixture.close(); await fixture.close(); }
});
test('native API adapter preserves install order, scopes removals and restores only the owned minute alarm', async () => {
  const calls=[],alarm={name:'update_scheduled_rules',scheduledTime:1234,periodInMinutes:1};
  const api={alarms:{async get(){return alarm;},async clear(name){calls.push(['clear',name]);},async create(name,value){calls.push(['restore',name,value]);}},
    declarativeNetRequest:{async updateDynamicRules(value){calls.push(['dynamic',value]);},async updateSessionRules(value){calls.push(['session',value]);},
      async updateEnabledRulesets(value){calls.push(['static',value]);}}};
  const context=vm.createContext({chrome:api});
  await vm.runInContext(`(${pauseDnrPriorityReconcile.toString()})()`,context);
  await vm.runInContext(`(${installDnrPriorityPhase.toString()})({order:['session','dynamic','static'],dynamic:[{id:1}],session:[{id:1}]})`,context);
  assert.deepEqual(calls.slice(1).map(row=>row[0]),['session','dynamic','static']);
  await vm.runInContext(`(${resetDnrPriorityFixture.toString()})([900000])`,context);
  assert.deepEqual(structuredClone(calls.at(-3)[1]),{removeRuleIds:[900000],addRules:[]});
  await vm.runInContext(`(${restoreDnrPriorityReconcile.toString()})(${JSON.stringify(alarm)})`,context);
  assert.deepEqual(structuredClone(calls.at(-1)),['restore','update_scheduled_rules',{when:1234,periodInMinutes:1}]);
  assert.ok(calls.every(row=>row[1]!=='daily_limit_deadline'));
});
function model(userAgent='Chrome/136.0') {
  const origin='http://127.0.0.1:23456',definitions=priorityCases(origin), originalEnabledStatic=userAgent.startsWith('Firefox/')?['dnr_bootstrap']:[];
  const usage=()=>({...structuredClone(priorityUsage),lastSample:null}), statistics=totalBlocked=>({totalBlocked,totalRedirects:0,successfulFocusSessions:0});
  const dynamic=[1231,1232].map(id=>({id,priority:100,action:{type:'redirect'},condition:{urlFilter:'production',resourceTypes:['main_frame']}}));
  const alarm={name:'update_scheduled_rules',periodInMinutes:1,scheduledTime:1234};
  const state=blocks=>({dailyRuleUsage:usage(),statistics:statistics(blocks),dynamic:structuredClone(dynamic),session:[],enabledStatic:[...originalEnabledStatic],minuteAlarm:alarm});
  const beforeDocument={url:origin+'/h02/control#control%2Ffragment',timeOrigin:1000,token:'control',userAgent};
  const e={origin,extensionBaseUrl:'moz-extension://owned',definitions,provenance:{permissionsUnchanged:true,manifestOnlyAddsStaticRuleset:true,
    allOtherSourceBytesUnchanged:true,sourceWorkerSha256:'same',testWorkerSha256:'same',addedFiles:[priorityRulesPath],originalEnabledStatic,
    staticRulesSha256:createHash('sha256').update(JSON.stringify(definitions.map(item=>item.rules.static),null,2)+'\n').digest('hex')},
    baseline:{...state(0),enabledStatic:[...originalEnabledStatic,priorityRulesetId].sort()},minuteBefore:alarm,
    beforeDocument,afterDocument:structuredClone(beforeDocument),phases:[],requests:[],production:[],storageEvents:[],afterCleanup:state(0),final:state(2)};
  for(const name of ['forward','reverse']) {
    const phase={name,order:name==='forward'?[...prioritySources]:[...prioritySources].reverse(),state:{...state(0),minuteAlarm:null,
      dynamic:[...structuredClone(dynamic),...definitions.map(item=>item.rules.dynamic)],session:definitions.map(item=>item.rules.session),
      enabledStatic:[...originalEnabledStatic,priorityRulesetId].sort()},results:[]};e.phases.push(phase);
    for(const entry of definitions) {
      let response;
      if(entry.expected==='block') response={ok:false,error:{name:'TypeError',message:'Native blocked'}};
      else {
        const source=entry.expected==='allow'?null:entry.winner||(userAgent.startsWith('Firefox/')?'session':name==='forward'?'static':'dynamic');
        const kind=source?'landing':'probe',url=source?entry.rules[source].action.redirect.url:entry.target+'?order='+name,token=name+entry.key;
        response={ok:true,status:200,url,body:{key:entry.key,kind,source,token}};
        e.requests.push({phase:name,key:entry.key,kind,source,token,status:200,method:'GET'});
      }
      phase.results.push({key:entry.key,response});
    }
  }
  for(const [i,reason] of ['always','daily_limit'].entries())e.production.push({reason,url:`moz-extension://owned/blocked.html?reason=${reason}`,heading:'Blocked',state:state(i+1)});
  return e;
}
test('priority oracle accepts explicit winners and Chromium tie variation but rejects precedence, isolation and accounting regressions', () => {
  requireDnrPriorityEvidence(model());requireDnrPriorityEvidence(model('Firefox/158.0'));requireDnrPriorityEvidence(model('Firefox/128.0'));
  const mutations=[e=>e.phases.pop(),e=>e.phases[1].order.reverse(),e=>e.phases[0].state.dynamic.at(-1).priority++,
    e=>e.phases[0].state.dynamic.at(-1).condition.resourceTypes=['main_frame'],e=>e.phases[0].state.enabledStatic.pop(),
    e=>e.afterDocument.timeOrigin++,e=>e.phases[0].state.dailyRuleUsage.usageRemaindersMs['1239:general']--,
    e=>e.phases[0].state.statistics.totalRedirects++,e=>e.phases[0].results[0].response.body.token='wrong',
    e=>e.phases[0].results.find(row=>row.key==='block-static').response={ok:true},
    e=>e.phases[0].results.find(row=>row.key==='redirect-static').response.body.source='dynamic',
    e=>e.phases[0].results.find(row=>row.key==='ambiguous-redirect').response.body.source='unknown',
    e=>e.requests.push({...e.requests[0]}),e=>e.afterCleanup.session.push(e.definitions[0].rules.session),
    e=>e.afterCleanup.enabledStatic.push(priorityRulesetId),e=>e.final.dailyRuleUsage.lastSample={at:1},
    e=>e.production.pop(),e=>e.production[1].url='moz-extension://owned/blocked.html?reason=always',
    e=>e.requests.push({kind:'production'}),e=>e.provenance.permissionsUnchanged=false,e=>e.provenance.testWorkerSha256='changed',
    e=>e.provenance.addedFiles.push('scripts/probe.js'),e=>e.provenance.staticRulesSha256='changed'];
  for(const mutate of mutations){const e=model();mutate(e);assert.throws(()=>requireDnrPriorityEvidence(e));}
});
test('Firefox equal-action tie is checked independently of Chromium, and the minute alarm must be restored', () => {
  const e=model('Firefox/128.0');e.phases[0].results.at(-1).response.body.source='static';
  assert.throws(()=>requireDnrPriorityEvidence(e));
  const c=model();c.afterCleanup.minuteAlarm={...c.minuteBefore,periodInMinutes:2};assert.throws(()=>requireDnrPriorityEvidence(c));
});

test('nullable Firefox API serialization is accepted while extra effective conditions and header actions are rejected', () => {
  const e=model('Firefox/128.0');
  for(const phase of e.phases)for(const key of ['dynamic','session']) {
    phase.state[key]=structuredClone(phase.state[key]);
    for(const rule of phase.state[key].filter(rule=>rule.id>=900000)) {
      rule.action.requestHeaders=null;rule.action.responseHeaders=null;
      if(rule.action.redirect)rule.action.redirect.transform=null;else rule.action.redirect=null;
      rule.condition.requestDomains=null;rule.condition.isUrlFilterCaseSensitive=false;
    }
  }
  requireDnrPriorityEvidence(e);
  const extraCondition=structuredClone(e);extraCondition.phases[0].state.session[0].condition.requestDomains=['unrelated.test'];
  assert.throws(()=>requireDnrPriorityEvidence(extraCondition));
  const extraAction=structuredClone(e);extraAction.phases[0].state.session[0].action.requestHeaders=[{header:'x-test',operation:'remove'}];
  assert.throws(()=>requireDnrPriorityEvidence(extraAction));
});

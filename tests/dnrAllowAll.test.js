import test from 'node:test';
import assert from 'node:assert/strict';
import {get} from 'node:http';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {allowAllCases,allowAllRules,allowAllUrls,startAllowAllFixture} from '../e2e/dnr-allow-all-fixture.mjs';
import {requireAllowAllEvidence} from '../e2e/dnr-allow-all-evidence.mjs';
import {setAllowAllOwner} from '../e2e/dnr-allow-all-probes.mjs';
import {prioritySources} from '../e2e/dnr-priority-fixture.mjs';
import {priorityUsage} from '../e2e/dnr-priority-evidence.mjs';
import {priorityRulesetId,priorityRulesPath} from '../e2e/dnr-priority-runtime.mjs';

const origins=['http://127.0.0.1:12341','http://127.0.0.1:12342','http://127.0.0.1:12343'];
test('allowAllRequests covers both frame scopes and three rule sources with explicit cross-source priorities',()=>{
  const rows=allowAllCases(origins);assert.equal(rows.length,6);
  const rules=rows.flatMap(row=>prioritySources.flatMap(source=>row.rules[source]));
  assert.equal(rules.length,66);assert.equal(new Set(rules.map(rule=>rule.id)).size,66);
  for(const row of rows) {
    assert.notEqual(row.source,row.blockSource);
    assert.deepEqual(row.ownerRule.condition.resourceTypes,[row.scope]);assert.equal(row.ownerRule.action.type,'allowAllRequests');
    assert.equal(row.plainRule.action.type,'allow');assert.equal(row.plainRule.priority,row.ownerRule.priority);
    for(const [index,origin] of origins.entries())for(const [i,level] of ['low','equal','high'].entries()) {
      const rule=row.rules[row.blockSource][index*3+i];assert.equal(rule.priority,[10,20,30][i]);
      assert.equal(rule.condition.urlFilter,`|${origin}/h02-allow-all/probe/${row.key}/${level}?`);
      assert.deepEqual(rule.condition.resourceTypes,['xmlhttprequest']);
    }
  }
  for(const source of prioritySources)assert.equal(allowAllRules(rows,source).length,22);
});

test('three owned origins serve fresh document tokens, native frame links and no-store resource journals',async()=>{
  const f=await startAllowAllFixture();
  const request=url=>new Promise((resolve,reject)=>get(url,{agent:false},response=>{
    let body='';response.on('data',data=>body+=data);response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body}));
  }).on('error',reject));
  try {
    f.phase('forward');const row=f.cases.find(row=>row.scope==='sub_frame'),urls=allowAllUrls(f.origins,row,'forward');
    const a=await request(urls.top),b=await request(urls.top);
    assert.equal(a.status,200);assert.equal(a.headers['cache-control'],'no-store');assert.notEqual(a.body,b.body);
    assert.ok(a.body.includes('name="owned-child"'));assert.ok(a.body.includes(urls.child));
    assert.ok(a.body.includes('owner-plain'));assert.ok(a.body.includes('event.source!==window.parent'));
    const probe=await request(`${f.origins[1]}/h02-allow-all/probe/${row.key}/free?order=forward&nonce=test&role=child&document=owner`);
    assert.equal(probe.status,200);assert.equal(probe.headers['cache-control'],'no-store');
    assert.deepEqual(JSON.parse(probe.body),{key:row.key,level:'free',role:'child',nonce:'test',token:f.requests.at(-1).token});
    assert.equal(f.requests.at(-1).documentToken,'owner');
  }finally{await f.close();await f.close();}
});

test('causal removal changes only the owned allow rule or disposable static ruleset',async()=>{
  for(const source of prioritySources)for(const enabled of [false,true]) {
    const calls=[],api={declarativeNetRequest:Object.fromEntries(['updateDynamicRules','updateSessionRules','updateEnabledRulesets']
      .map(method=>[method,async value=>calls.push({method,value})]))};
    const rule=allowAllCases(origins).find(row=>row.source===source).ownerRule;
    await vm.runInNewContext(`(${setAllowAllOwner.toString()})(${JSON.stringify({source,rule,enabled})})`,{browser:api});
    const plain=JSON.parse(JSON.stringify(calls));assert.equal(plain.length,1);
    if(source==='static')assert.deepEqual(plain,[{method:'updateEnabledRulesets',value:{
      enableRulesetIds:enabled?[priorityRulesetId]:[],disableRulesetIds:enabled?[]:[priorityRulesetId]}}]);
    else assert.deepEqual(plain,[{method:source==='dynamic'?'updateDynamicRules':'updateSessionRules',
      value:{removeRuleIds:[rule.id],addRules:enabled?[rule]:[]}}]);
  }
});

// Synthetic reports test the evidence contract and its negative controls. The
// installed-browser runs supply independent native documents and HTTP results.
function report() {
  const definitions=allowAllCases(origins),calendar={key:'2026-12-02',date:'Wed Dec 02 2026'};
  const statistics={totalBlocked:3,totalRedirects:4,blockedToday:2,redirectsToday:1,successfulFocusSessions:2,
    lastResetDate:calendar.date,dailyHistory:{'2026-12-01':{blocked:1,redirected:3,focusSessions:1},
      [calendar.key]:{blocked:2,redirected:1,focusSessions:1}}};
  const dynamic=[1231,1232].map(id=>({id,priority:100,action:{type:'redirect'},condition:{urlFilter:'production'}}));
  const alarm={name:'update_scheduled_rules',scheduledTime:10000,periodInMinutes:1};
  const state=()=>({dynamic:structuredClone(dynamic),session:[],enabledStatic:['dnr_bootstrap'],minuteAlarm:alarm,
    dailyRuleUsage:{version:2,date:calendar.key,...structuredClone(priorityUsage),lastSample:null},statistics:structuredClone(statistics)});
  const phaseState=removed=>{
    const value=state();value.minuteAlarm=null;
    if(removed?.source!=='static')value.enabledStatic.push(priorityRulesetId);
    for(const source of ['dynamic','session'])value[source].push(...structuredClone(allowAllRules(definitions,source)
      .filter(rule=>source!==removed?.source||rule.id!==removed.ownerRule.id)));
    return value;
  };
  const e={origins,definitions,calendar,extensionBaseUrl:'moz-extension://owned',requests:[],phases:[],production:[],storageEvents:[],
    provenance:{permissionsUnchanged:true,manifestOnlyAddsStaticRuleset:true,allOtherSourceBytesUnchanged:true,
      sourceWorkerSha256:'same-worker',testWorkerSha256:'same-worker',originalEnabledStatic:['dnr_bootstrap'],addedFiles:[priorityRulesPath],
      staticRulesSha256:createHash('sha256').update(JSON.stringify(allowAllRules(definitions,'static'),null,2)+'\n').digest('hex')}};
  e.baseline=state();e.baseline.enabledStatic.push(priorityRulesetId);e.minuteBefore=alarm;let sequence=0;
  for(const name of ['forward','reverse']) {
    const phase={name,order:name==='forward'?prioritySources:[...prioritySources].reverse(),state:phaseState(),results:[]};e.phases.push(phase);
    for(const entry of definitions) {
      const cache=new Map(),make=(stage,role,nonce)=>{
        const affected=entry.scope==='main_frame'||['child','leaf'].includes(role);
        const generation=role==='other'||!affected?'granted':stage==='history'?'granted':stage;
        const key=`${generation}:${role}`,urls=allowAllUrls(origins,entry,name,stage==='plain'?'plain':'granted',stage==='history');
        if(!cache.has(key)) {
          const document={url:urls[role],documentURI:urls[role],token:`document-${++sequence}`,timeOrigin:sequence,
            key:entry.key,role,top:['top','other'].includes(role),userAgent:'Firefox/158.0'};cache.set(key,document);
          e.requests.push({phase:name,kind:'document',key:entry.key,role,url:urls[role].split('#')[0],token:document.token,status:200,method:'GET'});
        }
        const before={...cache.get(key),url:urls[role],documentURI:urls[role]},probes=[];
        const permitted=role!=='other'&&['granted','history'].includes(stage)&&(entry.scope==='main_frame'||['child','leaf'].includes(role));
        for(const level of ['low','equal','high','free']) {
          const url=new URL(`${new URL(before.url).origin}/h02-allow-all/probe/${entry.key}/${level}`);
          for(const [key,value] of [['order',name],['nonce',nonce],['role',role],['document',before.token]])url.searchParams.set(key,value);
          url.hash='probe%2Ffragment';
          if(level==='free'||permitted&&level!=='high') {
            const token=`response-${++sequence}`,body={key:entry.key,level,role,nonce,token};
            probes.push({level,requestedUrl:url.href,ok:true,status:200,url:url.href.split('#')[0],body});
            e.requests.push({phase:name,kind:'probe',key:entry.key,role,level,nonce,documentToken:before.token,origin:null,
              status:200,method:'GET',token,url:url.href.split('#')[0]});
          }else probes.push({level,requestedUrl:url.href,ok:false,error:{name:'TypeError',message:'blocked'}});
        }
        const children=role==='top'?[make(stage,'child',nonce),make(stage,'sibling',nonce)]:role==='child'?[make(stage,'leaf',nonce)]:[];
        return {before,after:{...before},probes,children};
      };
      const otherNonce=`${name}-${entry.key}-other`,tree=make('granted','other',otherNonce);
      const row={key:entry.key,other:{nonce:otherNonce,tree,finalDocument:structuredClone(tree.before)},steps:[],restoredState:phaseState()};
      phase.results.push(row);
      for(const stage of ['granted','history','plain','without-owner']) {
        const nonce=`${name}-${entry.key}-${stage}`;
        row.steps.push({name:stage,nonce,tree:make(stage,'top',nonce),state:phaseState(stage==='without-owner'?entry:null)});
      }
    }
  }
  e.afterCleanup=state();
  const blocks=count=>{const value=state();value.statistics.totalBlocked+=count;value.statistics.blockedToday+=count;
    value.statistics.dailyHistory[calendar.key].blocked+=count;return value;};
  e.production=['always','daily_limit'].map((reason,index)=>({reason,url:`moz-extension://owned/blocked.html?reason=${reason}`,
    heading:'Blocked',state:blocks(index+1)}));e.final=blocks(2);
  e.storageEvents=[{type:'storage:local',value:{dailyRuleUsage:{newValue:structuredClone(e.final.dailyRuleUsage)}}}];
  return e;
}
const first=e=>e.phases[0].results[0];
test('evidence accepts complete frame inheritance, lifetime and production accounting reports',()=>requireAllowAllEvidence(report()));
for(const [label,change] of [
  ['equal-priority allowance lost',e=>{first(e).steps[0].tree.probes[1].ok=false;}],
  ['higher-priority block hidden by an allow',e=>{first(e).steps[0].tree.probes[2].ok=true;}],
  ['sibling frame borrowing a child exemption',e=>{e.phases[0].results[1].steps[0].tree.children[1].probes[0].ok=true;}],
  ['plain allow inheriting a resource exemption',e=>{first(e).steps[2].tree.probes[0].ok=true;}],
  ['removed owner rule retaining its exemption',e=>{first(e).steps[3].tree.probes[0].ok=true;}],
  ['hash change replacing a document',e=>{const n=first(e).steps[1].tree;n.before.timeOrigin++;n.after.timeOrigin++;}],
  ['decoded URL fragment',e=>{const n=first(e).steps[1].tree;n.before.url=n.after.url=n.before.documentURI=n.after.documentURI=n.before.url.replace('%2F','/');}],
  ['lost fractional milliseconds',e=>{first(e).steps[0].state.dailyRuleUsage.usageRemaindersMs['1239:list-1']=0;}],
  ['inactive sample gaining an owner',e=>{first(e).steps[0].state.dailyRuleUsage.lastSample={tabId:1};}],
  ['spent Daily Limit cleared',e=>{e.final.dailyRuleUsage.usageSeconds['1232:list-1']=0;}],
  ['old statistics history removed',e=>{delete e.final.statistics.dailyHistory['2026-12-01'];}],
  ['static fixture left enabled',e=>{e.afterCleanup.enabledStatic.push(priorityRulesetId);}],
  ['intermediate usage write losing precision',e=>{e.storageEvents[0].value.dailyRuleUsage.newValue.usageRemaindersMs['1239:general']=0;}],
  ['failed fetch after an origin hit',e=>{const step=first(e).steps[0],p=step.tree.probes[2];e.requests.push({kind:'probe',nonce:step.nonce,role:'top',level:p.level});}],
  ['production request reaching HTTP',e=>{e.requests.push({kind:'production'});}]
])test(`evidence rejects ${label}`,()=>{const e=report();change(e);assert.throws(()=>requireAllowAllEvidence(e));});

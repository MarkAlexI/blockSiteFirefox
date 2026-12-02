import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {startAllowAllFixture,allowAllUrls,allowAllRules,collectAllowAllTree} from './dnr-allow-all-fixture.mjs';
import {requireAllowAllEvidence,allowAllNodes} from './dnr-allow-all-evidence.mjs';
import {setAllowAllOwner} from './dnr-allow-all-probes.mjs';
import {createDnrPriorityRuntime} from './dnr-priority-runtime.mjs';
import {prioritySources} from './dnr-priority-fixture.mjs';
import {priorityUsage,requirePriorityUsage} from './dnr-priority-evidence.mjs';
import {readMainFrameCalendar} from './dnr-main-frame-fixture.mjs';
import {readDnrPriorityState,pauseDnrPriorityReconcile,restoreDnrPriorityReconcile,
  resetDnrPriorityFixture,installDnrPriorityPhase} from './dnr-priority-probes.mjs';
import {installNavigationRestartObserver,readNavigationRestartObserver,removeNavigationRestartObserver} from './navigation-restart-observer.mjs';

async function until(read,check,label) {
  const deadline=Date.now()+15000;let value;
  do {value=await read();if(check(value))return value;await new Promise(resolve=>setTimeout(resolve,100));}
  while(Date.now()<deadline);assert.fail(`${label}: ${JSON.stringify(value)}`);
}
async function closePage(e,page) {
  if(page.close)await page.close();else await e.command('browsingContext.close',{context:page.context});
}
async function click(page,id) {
  if(page.click)await page.click(`#${id}`);else await page.locator(`#${id}`).click({noWaitAfter:true});
}
async function readyTree(page,urls) {
  return until(async()=>{
    try{return await page.evaluate(collectAllowAllTree,{nonce:randomUUID(),probe:false});}
    catch(error){if(/Owned frame observation timed out/.test(error.message))return null;throw error;}
  },tree=>tree&&allowAllNodes(tree).every(node=>node.before.url===urls[node.before.role]),'owned document tree committed exact URLs');
}
export async function createAllowAllResources(source) {
  const server=await startAllowAllFixture();let runtime;
  try{runtime=await createDnrPriorityRuntime(source,allowAllRules(server.cases,'static'));}
  catch(error){await server.close();throw error;}
  return {server,runtime,async close(){
    const results=await Promise.allSettled([server.close(),runtime.close()]);
    const errors=results.filter(result=>result.status==='rejected').map(result=>result.reason);
    if(errors.length)throw new AggregateError(errors,'allowAllRequests resources cleanup');
  }};
}
async function run(e) {
  const server=e.dnrPriorityFixture,provenance=e.dnrPriorityRuntime?.provenance;assert.ok(server&&provenance);
  const base=e.baseUrl||`chrome-extension://${e.id}`;
  const ids=server.cases.flatMap(entry=>prioritySources.flatMap(source=>entry.rules[source].map(rule=>rule.id)));
  const evidence={origins:server.origins,extensionBaseUrl:base,definitions:server.cases,provenance,
    requests:server.requests,phases:[],production:[],storageEvents:[]};
  if(!e.testInfo)e.result.dnrAllowAllEvidence=evidence;
  let observer,paused=false,restored=false,primary;
  try {
    const assignment=daily=>({listId:'list-1',disabledByUser:false,schedule:null,blockingMode:daily?'daily_limit':'always',
      dailyLimit:daily?{minutes:1}:null});
    await e.seed({pro:true,active:'list-1',rawUsage:{version:2,...priorityUsage,lastSample:null},rules:[
      ...['always','daily_limit'].map((reason,index)=>({id:1231+index,
        blockURL:`${server.origins[0]}/h02-allow-all/production/${reason}`,redirectURL:'',isWhitelist:false,
        category:'social',assignments:[assignment(index===1)]})),
      {id:1239,blockURL:'unrelated-h02-allow-all.bd-e2e.test',redirectURL:'',isWhitelist:false,category:'social',
        assignments:['general','list-1'].map(listId=>({...assignment(true),listId,dailyLimit:{minutes:10}}))}
    ]});
    const options=await e.openOptions();await e.reconcile(options);
    observer=await e.newPage(`${base}/manifest.json`);await observer.evaluate(installNavigationRestartObserver);
    const state=async()=>{const value=await observer.evaluate(readDnrPriorityState);requirePriorityUsage(value.dailyRuleUsage);return value;};
    evidence.baseline=await until(state,value=>JSON.stringify(value.dynamic.map(rule=>rule.id).sort((a,b)=>a-b))==='[1231,1232]','production DNR installed');
    evidence.calendar=await observer.evaluate(readMainFrameCalendar);
    evidence.minuteBefore=await observer.evaluate(pauseDnrPriorityReconcile);paused=true;await e.reconcile(options);
    for(const name of ['forward','reverse']) {
      server.phase(name);await observer.evaluate(resetDnrPriorityFixture,ids);
      const order=name==='forward'?[...prioritySources]:[...prioritySources].reverse();
      const phase={name,order,results:[]};evidence.phases.push(phase);
      const rules=source=>{const value=allowAllRules(server.cases,source);return name==='forward'?value:value.reverse();};
      await observer.evaluate(installDnrPriorityPhase,{order,dynamic:rules('dynamic'),session:rules('session')});
      phase.state=await state();
      for(const entry of server.cases) {
        const urls=allowAllUrls(server.origins,entry,name),target=await e.newPage(urls.top);let other;
        const result={key:entry.key,steps:[]};phase.results.push(result);
        try {
          other=await e.newPage(urls.other);
          const nonce=randomUUID();await readyTree(other,urls);
          result.other={nonce,tree:await other.evaluate(collectAllowAllTree,{nonce,probe:true})};
          const observe=async(stage,expected)=>{
            await readyTree(target,expected);const nonce=randomUUID();
            const value={name:stage,nonce,tree:await target.evaluate(collectAllowAllTree,{nonce,probe:true}),state:await state()};
            result.steps.push(value);return value;
          };
          await observe('granted',urls);
          await click(target,'owner-hash');await observe('history',allowAllUrls(server.origins,entry,name,'granted',true));
          await click(target,'owner-plain');await observe('plain',allowAllUrls(server.origins,entry,name,'plain'));
          try {
            await observer.evaluate(setAllowAllOwner,{source:entry.source,rule:entry.ownerRule,enabled:false});
            await click(target,'owner-granted');await observe('without-owner',urls);
          }finally{await observer.evaluate(setAllowAllOwner,{source:entry.source,rule:entry.ownerRule,enabled:true});}
          result.restoredState=await state();
          result.other.finalDocument=(await other.evaluate(collectAllowAllTree,{nonce:randomUUID(),probe:false})).before;
        }finally{if(other)await closePage(e,other);await closePage(e,target);}
      }
    }
    await observer.evaluate(resetDnrPriorityFixture,ids);
    await observer.evaluate(restoreDnrPriorityReconcile,evidence.minuteBefore);restored=true;
    evidence.afterCleanup=await state();server.phase('production');
    for(const reason of ['always','daily_limit']) {
      const target=await e.newPage();
      try {
        try{await target.goto(`${server.origins[0]}/h02-allow-all/production/${reason}#production%2Ffragment`);}
        catch(error){if(!(await target.url()).startsWith(`${base}/blocked.html`))throw error;}
        await until(()=>target.url(),url=>url.startsWith(`${base}/blocked.html`),'production blocked document');
        if(target.element)await target.element('#blockedHeading');else await target.locator('#blockedHeading').waitFor();
        await until(async()=>(await state()).statistics.totalBlocked,value=>value===evidence.baseline.statistics.totalBlocked+evidence.production.length+1,'one production block');
        evidence.production.push({reason,url:await target.url(),heading:await target.evaluate(()=>document.querySelector('#blockedHeading').textContent),state:await state()});
      }finally{await closePage(e,target);}
    }
    evidence.final=await state();evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;
    requireAllowAllEvidence(evidence);
  }catch(error){primary=error;}
  finally {
    if(observer)for(const cleanup of [()=>observer.evaluate(resetDnrPriorityFixture,ids),
      ()=>paused&&!restored?observer.evaluate(restoreDnrPriorityReconcile,evidence.minuteBefore):undefined,
      async()=>{evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;},
      ()=>observer.evaluate(removeNavigationRestartObserver)]) {
      try{await cleanup();}catch(error){(evidence.cleanupErrors||=[]).push(String(error));primary||=error;}
    }
    if(primary)evidence.primaryError=String(primary);
    if(e.testInfo)await e.testInfo.attach('native-dnr-allow-all',{contentType:'application/json',body:JSON.stringify(evidence)});
  }
  if(primary)throw primary;
}
export const dnrAllowAllScenarios=[{id:'125',title:'DNR allowAllRequests: frame ancestry priorities document lifetime and tab isolation preserve exact budgets',
  async prepare(e){
    const source=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    const resources=await createAllowAllResources(source);e.dnrPriorityRuntime=resources.runtime;e.dnrPriorityFixture=resources.server;
    e.config.extensionSource=resources.runtime.directory;const close=e.close.bind(e);
    e.close=async()=>{let primary;try{await close();}catch(error){primary=error;}
      try{await resources.close();}catch(error){e.result.priorityResourceCleanupError=String(error);primary||=error;}if(primary)throw primary;};
  },run}];

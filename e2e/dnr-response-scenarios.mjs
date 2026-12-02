import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {prioritySources} from './dnr-priority-fixture.mjs';
import {startResponseFixture,responseRules,responseControls,responseUrl,fetchResponseCase} from './dnr-response-fixture.mjs';
import {readResponseState,resetResponseRules,setResponseRule,rejectResponseBatch} from './dnr-response-probes.mjs';
import {requireResponseEvidence} from './dnr-response-evidence.mjs';
import {createDnrPriorityRuntime} from './dnr-priority-runtime.mjs';
import {installDnrPriorityPhase,pauseDnrPriorityReconcile,restoreDnrPriorityReconcile,dnrPriorityDocument} from './dnr-priority-probes.mjs';
import {priorityUsage,requirePriorityUsage} from './dnr-priority-evidence.mjs';
import {seedHeaderStatistics} from './dnr-headers-fixture.mjs';
import {readMainFrameCalendar} from './dnr-main-frame-fixture.mjs';
import {installNavigationRestartObserver,readNavigationRestartObserver,removeNavigationRestartObserver} from './navigation-restart-observer.mjs';

async function until(read,check,label) {
  const deadline=Date.now()+15000;let value;
  do{value=await read();if(check(value))return value;await new Promise(resolve=>setTimeout(resolve,100));}
  while(Date.now()<deadline);assert.fail(`${label}: ${JSON.stringify(value)}`);
}
async function closePage(e,page){if(page.close)await page.close();else await e.command('browsingContext.close',{context:page.context});}
export async function createResponseResources(source) {
  const manifest=JSON.parse(await readFile(path.join(source,'manifest.json'))),engine=manifest.background.service_worker?'chromium':'firefox';
  const server=await startResponseFixture(engine);let runtime;
  try{runtime=await createDnrPriorityRuntime(source,responseRules(server.cases,'static'));}
  catch(error){await server.close();throw error;}
  return {server,runtime,async close(){const r=await Promise.allSettled([server.close(),runtime.close()]);
    const errors=r.filter(x=>x.status==='rejected');if(errors.length)throw new AggregateError(errors.map(x=>x.reason),'response fixture cleanup');}};
}
async function run(e) {
  const server=e.dnrPriorityFixture,provenance=e.dnrPriorityRuntime?.provenance;assert.ok(server&&provenance);
  const base=e.baseUrl||`chrome-extension://${e.id}`;
  const ids=server.cases.flatMap(entry=>prioritySources.flatMap(source=>entry.rules[source].map(rule=>rule.id))).concat(server.cases.flatMap(entry=>entry.invalidRule?[entry.invalidRule.id]:[]));
  const reset={ids,staticIds:responseRules(server.cases,'static').map(rule=>rule.id)};
  const evidence={engine:server.engine,origin:server.origin,extensionBaseUrl:base,provenance,definitions:server.cases,
    requests:server.requests,phases:[],unsupported:[],cleanup:[],production:[],storageEvents:[]};
  if(!e.testInfo)e.result.dnrResponseEvidence=evidence;
  let observer,paused=false,restored=false,primary;
  try {
    const assignment=daily=>({listId:'list-1',disabledByUser:false,schedule:null,blockingMode:daily?'daily_limit':'always',dailyLimit:daily?{minutes:1}:null});
    await e.seed({pro:true,active:'list-1',rawUsage:{version:2,...priorityUsage,lastSample:null},rules:[
      ...['always','daily_limit'].map((reason,index)=>({id:1231+index,blockURL:`${server.origin}/h02-response/production/${reason}`,
        redirectURL:'',isWhitelist:false,category:'social',assignments:[assignment(index===1)]})),
      {id:1239,blockURL:'unrelated-h02-response.bd-e2e.test',redirectURL:'',isWhitelist:false,category:'social',
        assignments:['general','list-1'].map(listId=>({...assignment(true),listId,dailyLimit:{minutes:10}}))}
    ]});
    const options=await e.openOptions();await e.reconcile(options);
    observer=await e.newPage(`${base}/manifest.json`);await observer.evaluate(installNavigationRestartObserver);
    const state=async()=>{const value=await observer.evaluate(readResponseState);requirePriorityUsage(value.dailyRuleUsage);return value;};
    evidence.calendar=await observer.evaluate(readMainFrameCalendar);evidence.seededStatistics=await observer.evaluate(seedHeaderStatistics);
    evidence.baseline=await until(state,value=>JSON.stringify(value.dynamic.map(rule=>rule.id).sort((a,b)=>a-b))==='[1231,1232]','production rules installed');
    evidence.minuteBefore=await observer.evaluate(pauseDnrPriorityReconcile);paused=true;await e.reconcile(options);
    const observe=async(page,entry,phase,name,variant)=>{
      server.variant(entry.key,variant);
      const step={name,variant,requestedUrl:responseUrl(entry,phase),beforeDocument:await page.evaluate(dnrPriorityDocument)};
      step.requestStart=server.requests.length;step.response=await page.evaluate(fetchResponseCase,{url:step.requestedUrl,method:entry.method});
      step.requestEnd=server.requests.length;step.afterDocument=await page.evaluate(dnrPriorityDocument);step.state=await state();return step;
    };
    if(server.engine==='chromium') {
      for(const name of ['forward','reverse']) {
        server.phase(name);await observer.evaluate(resetResponseRules,reset);
        const order=name==='forward'?[...prioritySources]:[...prioritySources].reverse();
        const rules=source=>{const list=responseRules(server.cases,source);return name==='reverse'?list.reverse():list;};
        await observer.evaluate(installDnrPriorityPhase,{order,dynamic:rules('dynamic'),session:rules('session')});
        const phase={name,order,state:await state(),results:[]};evidence.phases.push(phase);
        for(const entry of server.cases) {
          const page=await e.newPage(entry.control),row={key:entry.key,steps:[]};phase.results.push(row);
          try {
            if(page.front)await page.front();else await page.bringToFront();
            row.steps.push(await observe(page,entry,name,'base',entry.baseVariant));
            if(responseControls.includes(entry.kind)) {
              if(entry.kind==='early-block-late-allow') {
                const owner={source:entry.ownerSource,rule:entry.ownerRule};
                try{await observer.evaluate(setResponseRule,{...owner,enabled:false});row.steps.push(await observe(page,entry,name,'control',entry.baseVariant));}
                finally{await observer.evaluate(setResponseRule,{...owner,enabled:true});}
              }else row.steps.push(await observe(page,entry,name,'control',entry.kind==='excluded-veto'?'match':'miss'));
            }
            server.variant(entry.key,entry.baseVariant);row.restoredState=await state();
          }finally{await closePage(e,page);}
        }
      }
    }else {
      server.phase('unsupported');
      for(const entry of server.cases) {
        const page=await e.newPage(entry.control),row={key:entry.key,steps:[]};evidence.unsupported.push(row);
        try {
          if(page.front)await page.front();else await page.bringToFront();
          if(entry.kind==='ignored-static') {
            const owner={source:'static',rule:entry.rules.static[0]};
            try {
              for(const name of ['enabled','disabled','restored']) {
                if(name!=='enabled')await observer.evaluate(setResponseRule,{...owner,enabled:name==='restored'});
                for(const variant of ['match','miss'])row.steps.push(await observe(page,entry,'unsupported',`${name}-${variant}`,variant));
              }
            }finally{await observer.evaluate(setResponseRule,{...owner,enabled:true});}
          }else {
            const owner={source:entry.ownerSource,rule:entry.ownerRule};
            try {
              await observer.evaluate(setResponseRule,{...owner,enabled:true});row.beforeBatch=await state();
              row.batch=await observer.evaluate(rejectResponseBatch,entry);row.afterBatch=await state();
              assert.equal(row.batch.accepted,false,'Firefox must reject the unsupported property instead of silently broadening an API rule');
              assert.deepEqual(row.afterBatch,row.beforeBatch,'a rejected batch preserves its valid native guard');
              row.steps.push(await observe(page,entry,'unsupported','retained','match'));
              await observer.evaluate(setResponseRule,{...owner,enabled:false});row.steps.push(await observe(page,entry,'unsupported','removed','match'));
              await observer.evaluate(setResponseRule,{...owner,enabled:true});row.steps.push(await observe(page,entry,'unsupported','restored','match'));
            }finally{await observer.evaluate(setResponseRule,{...owner,enabled:false});}
          }
          row.restoredState=await state();
        }finally{await closePage(e,page);}
      }
    }
    await observer.evaluate(resetResponseRules,reset);server.phase('cleanup');evidence.afterCleanup=await state();
    for(const entry of server.cases) {
      const page=await e.newPage(entry.control);
      try{evidence.cleanup.push({key:entry.key,step:await observe(page,entry,server.engine==='chromium'?'forward':'unsupported','cleanup',entry.baseVariant)});}
      finally{await closePage(e,page);}
    }
    await observer.evaluate(restoreDnrPriorityReconcile,evidence.minuteBefore);restored=true;server.phase('production');
    for(const reason of ['always','daily_limit']) {
      const page=await e.newPage();
      try {
        try{await page.goto(`${server.origin}/h02-response/production/${reason}#production%2Ffragment`);}
        catch(error){if(!(await page.url()).startsWith(`${base}/blocked.html`))throw error;}
        await until(()=>page.url(),url=>url.startsWith(`${base}/blocked.html`),'production blocked document');
        if(page.element)await page.element('#blockedHeading');else await page.locator('#blockedHeading').waitFor();
        await until(async()=>(await state()).statistics.totalBlocked,value=>value===evidence.baseline.statistics.totalBlocked+evidence.production.length+1,'one production block');
        evidence.production.push({reason,url:await page.url(),heading:await page.evaluate(()=>document.querySelector('#blockedHeading').textContent),state:await state()});
      }finally{await closePage(e,page);}
    }
    evidence.final=await state();evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;requireResponseEvidence(evidence);
  }catch(error){primary=error;}
  finally {
    if(observer)for(const cleanup of [()=>observer.evaluate(resetResponseRules,reset),
      ()=>paused&&!restored?observer.evaluate(restoreDnrPriorityReconcile,evidence.minuteBefore):undefined,
      async()=>{evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;},
      ()=>observer.evaluate(removeNavigationRestartObserver)])try{await cleanup();}catch(error){(evidence.cleanupErrors||=[]).push(String(error));primary||=error;}
    if(primary)evidence.primaryError=String(primary);
    if(e.testInfo)await e.testInfo.attach('native-dnr-response',{contentType:'application/json',body:JSON.stringify(evidence)});
  }
  if(primary)throw primary;
}
export const dnrResponseScenarios=[{id:'128',title:'DNR response conditions: native response stages and Firefox unsupported boundaries preserve exact budgets',
  async prepare(e) {
    const source=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    const resources=await createResponseResources(source);e.dnrPriorityRuntime=resources.runtime;e.dnrPriorityFixture=resources.server;e.config.extensionSource=resources.runtime.directory;
    const close=e.close.bind(e);e.close=async()=>{let primary;try{await close();}catch(error){primary=error;}
      try{await resources.close();}catch(error){e.result.responseResourceCleanupError=String(error);primary||=error;}if(primary)throw primary;};
  },run}];

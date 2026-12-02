import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMainFramePriorityFixture, readMainFramePriorityDocument, fetchMainFramePriorityControl, readMainFrameCalendar } from './dnr-main-frame-fixture.mjs';
import { createDnrPriorityRuntime } from './dnr-priority-runtime.mjs';
import { prioritySources } from './dnr-priority-fixture.mjs';
import { priorityUsage, requirePriorityUsage } from './dnr-priority-evidence.mjs';
import { requireMainFramePriorityEvidence } from './dnr-main-frame-evidence.mjs';
import { setMainFrameBlockWinner, observeMainFrameErrors } from './dnr-main-frame-probes.mjs';
import { readDnrPriorityState, pauseDnrPriorityReconcile, restoreDnrPriorityReconcile,
  resetDnrPriorityFixture, installDnrPriorityPhase } from './dnr-priority-probes.mjs';
import { installNavigationRestartObserver, readNavigationRestartObserver, removeNavigationRestartObserver } from './navigation-restart-observer.mjs';

async function until(read, check, label) {
  const deadline = Date.now()+15000; let value;
  do { value=await read(); if(check(value)) return value; await new Promise(resolve=>setTimeout(resolve,100)); }
  while(Date.now()<deadline); assert.fail(`${label}: ${JSON.stringify(value)}`);
}
async function closePage(e,page) {
  if(page.close) await page.close(); else await e.command('browsingContext.close',{context:page.context});
}
async function navigateLink(page) {
  if(page.click)await page.click('#navigate');
  else await page.locator('#navigate').click({noWaitAfter:true});
}
export async function createMainFramePriorityResources(source) {
  const server=await startMainFramePriorityFixture(); let runtime;
  try { runtime=await createDnrPriorityRuntime(source,server.cases.map(item=>item.rules.static)); }
  catch(error) { await server.close(); throw error; }
  return {server,runtime,async close() {
    const results=await Promise.allSettled([server.close(),runtime.close()]);
    const errors=results.filter(item=>item.status==='rejected').map(item=>item.reason);
    if(errors.length) throw new AggregateError(errors,'Main-frame priority cleanup');
  }};
}
async function run(e) {
  const server=e.dnrPriorityFixture, provenance=e.dnrPriorityRuntime?.provenance; assert.ok(server&&provenance);
  const base=e.baseUrl||`chrome-extension://${e.id}`,ids=server.cases.map(item=>item.rules.dynamic.id);
  const evidence={origin:server.origin,extensionBaseUrl:base,definitions:server.cases,provenance,
    requests:server.requests,phases:[],production:[],storageEvents:[]};
  if(!e.testInfo) e.result.dnrMainFrameEvidence=evidence;
  let observer,network,paused=false,restored=false,primary;
  try {
    const assignment=daily=>({listId:'list-1',disabledByUser:false,schedule:null,
      blockingMode:daily?'daily_limit':'always',dailyLimit:daily?{minutes:1}:null});
    await e.seed({pro:true,active:'list-1',rawUsage:{version:2,...priorityUsage,lastSample:null},rules:[
      ...['always','daily_limit'].map((reason,index)=>({id:1231+index,blockURL:`${server.origin}/h02-main-frame/production/${reason}`,
        redirectURL:'',isWhitelist:false,category:'social',assignments:[assignment(index===1)]})),
      {id:1239,blockURL:'unrelated-h02-main-frame.bd-e2e.test',redirectURL:'',isWhitelist:false,category:'social',
        assignments:['general','list-1'].map(listId=>({...assignment(true),listId,dailyLimit:{minutes:10}}))}
    ]});
    const options=await e.openOptions(); await e.reconcile(options);
    observer=await e.newPage(`${base}/manifest.json`); await observer.evaluate(installNavigationRestartObserver);
    network=await observeMainFrameErrors(e);
    const state=async()=>{const value=await observer.evaluate(readDnrPriorityState);requirePriorityUsage(value.dailyRuleUsage);return value;};
    evidence.baseline=await until(state,value=>JSON.stringify(value.dynamic.map(rule=>rule.id).sort((a,b)=>a-b))==='[1231,1232]','production DNR installed');
    evidence.calendar=await observer.evaluate(readMainFrameCalendar);
    evidence.minuteBefore=await observer.evaluate(pauseDnrPriorityReconcile);paused=true;await e.reconcile(options);
    for(const name of ['forward','reverse']) {
      server.phase(name);await observer.evaluate(resetDnrPriorityFixture,ids);
      const order=name==='forward'?[...prioritySources]:[...prioritySources].reverse();
      const rules=source=>{const rows=server.cases.map(item=>item.rules[source]);return name==='reverse'?rows.reverse():rows;};
      await observer.evaluate(installDnrPriorityPhase,{order,dynamic:rules('dynamic'),session:rules('session')});
      const phase={name,order,state:await state(),results:[]};evidence.phases.push(phase);
      for(const entry of server.cases) {
        server.stage('primary');
        const target=await e.newPage(server.controlUrl(entry.key,name));
        const chromiumErrors=[];
        const failed=request=>{if(request.isNavigationRequest()&&request.frame()===target.mainFrame())
          chromiumErrors.push({url:request.url(),errorText:request.failure()?.errorText,isMainFrame:true});};
        if(!e.bidi)target.on('requestfailed',failed);
        try {
          if(target.front) await target.front();else await target.bringToFront();
          const result={key:entry.key,nativeContext:target.context||null,before:await target.evaluate(readMainFramePriorityDocument),
            attemptedUrl:`${entry.target}?order=${name}#source%2Ffragment`,navigationError:null,document:null};
          phase.results.push(result);
          result.xhr=await target.evaluate(fetchMainFramePriorityControl,`${entry.target}?order=${name}&channel=xhr#xhr%2Ffragment`);
          result.afterXhr=await target.evaluate(readMainFramePriorityDocument);
          assert.equal(result.before.link,result.attemptedUrl);
          try {await navigateLink(target);}catch(error){result.navigationError={name:error.name,message:error.message};}
          if(entry.expected==='block') {
            result.nativeErrors=await until(async()=>(e.bidi?network.events.filter(row=>row.context===target.context):chromiumErrors)
              .filter(row=>row.url?.split('#')[0]===result.attemptedUrl.split('#')[0]),rows=>rows.length===1,'native main-frame navigation error');
            try {result.document=await target.evaluate(readMainFramePriorityDocument);}catch(error){result.documentReadError=String(error);}
            result.state=await state();
            const change={source:entry.winner,rule:entry.rules[entry.winner]};
            const control={winner:entry.winner,attemptedUrl:result.attemptedUrl,navigationError:null,document:null};result.withoutBlock=control;
            try {
              await observer.evaluate(setMainFrameBlockWinner,{...change,enabled:false});control.state=await state();
              server.stage('without-block');
              await target.goto(server.controlUrl(entry.key,name,'without-block'));control.before=await target.evaluate(readMainFramePriorityDocument);
              assert.equal(control.before.link,control.attemptedUrl);
              try{await navigateLink(target);}catch(error){control.navigationError={name:error.name,message:error.message};}
              control.document=await until(()=>target.evaluate(readMainFramePriorityDocument),value=>value.kind==='landing'&&value.key===entry.key,'causal control committed a landing');
            }finally{await observer.evaluate(setMainFrameBlockWinner,{...change,enabled:true});server.stage('primary');}
            result.restoredState=await state();
          }else{
            result.document=await until(()=>target.evaluate(readMainFramePriorityDocument),value=>value.kind==='landing'&&value.key===entry.key,'redirect committed a landing');
            result.state=await state();
          }
        } finally {if(!e.bidi)target.off('requestfailed',failed);await closePage(e,target);}
      }
      phase.state=await state();
    }
    await observer.evaluate(resetDnrPriorityFixture,ids);
    await observer.evaluate(restoreDnrPriorityReconcile,evidence.minuteBefore);restored=true;
    evidence.afterCleanup=await state();server.phase('production');
    for(const reason of ['always','daily_limit']) {
      const target=await e.newPage();
      try {
        try {await target.goto(`${server.origin}/h02-main-frame/production/${reason}#production%2Ffragment`);}
        catch(error){if(!(await target.url()).startsWith(`${base}/blocked.html`))throw error;}
        await until(()=>target.url(),value=>value.startsWith(`${base}/blocked.html`),'production blocked document');
        if(target.element)await target.element('#blockedHeading');else await target.locator('#blockedHeading').waitFor();
        await until(async()=>(await state()).statistics.totalBlocked,value=>value===evidence.baseline.statistics.totalBlocked+evidence.production.length+1,'one production block');
        evidence.production.push({reason,url:await target.url(),heading:await target.evaluate(()=>document.querySelector('#blockedHeading').textContent),state:await state()});
      } finally {await closePage(e,target);}
    }
    evidence.final=await state();evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;
    requireMainFramePriorityEvidence(evidence);
  } catch(error){primary=error;}
  finally {
    if(observer)for(const cleanup of [()=>observer.evaluate(resetDnrPriorityFixture,ids),
      ()=>paused&&!restored?observer.evaluate(restoreDnrPriorityReconcile,evidence.minuteBefore):undefined,
      async()=>{evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;},()=>observer.evaluate(removeNavigationRestartObserver)]) {
      try{await cleanup();}catch(error){(evidence.cleanupErrors||=[]).push(String(error));primary||=error;}
    }
    try{await network?.close();}catch(error){(evidence.cleanupErrors||=[]).push(String(error));primary||=error;}
    if(primary)evidence.primaryError=String(primary);
    if(e.testInfo)await e.testInfo.attach('native-dnr-main-frame',{contentType:'application/json',body:JSON.stringify(evidence)});
  }
  if(primary)throw primary;
}
export const dnrMainFrameScenarios=[{id:'124',title:'DNR main frame: block and redirect priorities preserve documents fragments and exact budgets',
  async prepare(e){
    const source=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    const resources=await createMainFramePriorityResources(source);e.dnrPriorityRuntime=resources.runtime;e.dnrPriorityFixture=resources.server;
    e.config.extensionSource=resources.runtime.directory;const close=e.close.bind(e);
    e.close=async()=>{let primary;try{await close();}catch(error){primary=error;}
      try{await resources.close();}catch(error){e.result.priorityResourceCleanupError=String(error);primary||=error;}if(primary)throw primary;};
  },run}];

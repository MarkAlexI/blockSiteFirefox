import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPeerResources,peerNames,peerUrl,fetchPeerCase} from './dnr-peers-fixture.mjs';
import {OwnedPeers} from './dnr-peers-install.mjs';
import {requirePeerEvidence} from './dnr-peers-evidence.mjs';
import {priorityUsage,requirePriorityUsage} from './dnr-priority-evidence.mjs';
import {readDnrPriorityState,dnrPriorityDocument} from './dnr-priority-probes.mjs';
import {seedHeaderStatistics} from './dnr-headers-fixture.mjs';
import {readMainFrameCalendar} from './dnr-main-frame-fixture.mjs';
import {installNavigationRestartObserver,readNavigationRestartObserver,removeNavigationRestartObserver} from './navigation-restart-observer.mjs';

async function until(read,check,label) {
  const deadline=Date.now()+15000;let value;
  do{value=await read();if(check(value))return value;await new Promise(resolve=>setTimeout(resolve,100));}
  while(Date.now()<deadline);assert.fail(`${label}: ${JSON.stringify(value)}`);
}
async function closePage(e,page){if(page.close)await page.close();else await e.command('browsingContext.close',{context:page.context});}
export const peerControlKeys=['block-a-allow-b','redirect-a-redirect-b-high','headers-set-set'];
async function run(e) {
  const resources=e.dnrPeerResources;assert.ok(resources);
  const base=e.baseUrl||`chrome-extension://${e.id}`;
  const evidence={origin:resources.origin,extensionBaseUrl:base,mainManifest:e.manifest,provenance:resources.provenance,
    browserSemantics:{engine:resources.engine,extensionOrder:resources.engine==='firefox'?'last-rule-manager-created':'most-recently-installed',
      crossExtensionAppend:resources.engine==='firefox'?'first-extension-only':'append-across-extensions'},
    definitions:resources.cases,requests:resources.requests,registrations:resources.registrations,lifecycle:[],phases:[],cleanup:[],production:[],storageEvents:[]};
  if(!e.testInfo)e.result.dnrPeerEvidence=evidence;
  const peers=new OwnedPeers(e,resources,evidence.lifecycle);let observer,primary;
  try {
    const assignment=daily=>({listId:'list-1',disabledByUser:false,schedule:null,blockingMode:daily?'daily_limit':'always',dailyLimit:daily?{minutes:1}:null});
    await e.seed({pro:true,active:'list-1',rawUsage:{version:2,...priorityUsage,lastSample:null},rules:[
      ...['always','daily_limit'].map((reason,index)=>({id:1231+index,blockURL:`${resources.origin}/h02-peers/production/${reason}`,
        redirectURL:'',isWhitelist:false,category:'social',assignments:[assignment(index===1)]})),
      {id:1239,blockURL:'unrelated-h02-peers.bd-e2e.test',redirectURL:'',isWhitelist:false,category:'social',
        assignments:['general','list-1'].map(listId=>({...assignment(true),listId,dailyLimit:{minutes:10}}))}
    ]});
    const options=await e.openOptions();await e.reconcile(options);
    observer=await e.newPage(`${base}/manifest.json`);await observer.evaluate(installNavigationRestartObserver);
    const state=async()=>{const value=await observer.evaluate(readDnrPriorityState);requirePriorityUsage(value.dailyRuleUsage);return value;};
    evidence.calendar=await observer.evaluate(readMainFrameCalendar);
    evidence.seededStatistics=await observer.evaluate(seedHeaderStatistics);
    evidence.baseline=await until(state,value=>JSON.stringify(value.dynamic.map(rule=>rule.id).sort((a,b)=>a-b))==='[1231,1232]','production rules installed');
    await peers.install('a');await peers.install('b');
    const peerStates=async()=>Object.fromEntries(await Promise.all(peerNames.map(async name=>[name,await peers.state(name)])));
    const observe=async(page,entry,phase,stage,disabled=null)=>{
      const value={name:stage,disabled,requestedUrl:peerUrl(entry,phase),beforeDocument:await page.evaluate(dnrPriorityDocument)};
      value.requestStart=resources.requests.length;
      value.response=await page.evaluate(fetchPeerCase,value.requestedUrl);
      value.requestEnd=resources.requests.length;
      value.afterDocument=await page.evaluate(dnrPriorityDocument);value.mainState=await state();
      if(stage!=='cleanup')value.peerStates=await peerStates();return value;
    };
    for(const [name,recent] of [['b-newer','b'],['a-newer','a']]) {
      if(recent==='a'){await peers.uninstall('a');await peers.install('a');}
      resources.phase(name);const phase={name,recent,peerStates:await peerStates(),results:[]};evidence.phases.push(phase);
      for(const entry of resources.cases) {
        const page=await e.newPage(entry.control),row={key:entry.key,steps:[]};phase.results.push(row);
        try {
          if(page.front)await page.front();else await page.bringToFront();
          row.steps.push(await observe(page,entry,name,'both'));
          if(peerControlKeys.includes(entry.key)) {
            const disabled=entry.key==='block-a-allow-b'?'a':recent;
            try{await peers.enabled(disabled,false);row.steps.push(await observe(page,entry,name,'without-winner',disabled));}
            finally{await peers.enabled(disabled,true);}
          }
          row.restoredPeerStates=await peerStates();
        }finally{await closePage(e,page);}
      }
    }
    await peers.uninstall('a');await peers.uninstall('b');resources.phase('cleanup');
    for(const entry of resources.cases) {
      const page=await e.newPage(entry.control);
      try{evidence.cleanup.push({key:entry.key,step:await observe(page,entry,'cleanup','cleanup')});}
      finally{await closePage(e,page);}
    }
    evidence.afterCleanup=await state();resources.phase('production');
    for(const reason of ['always','daily_limit']) {
      const page=await e.newPage();
      try {
        try{await page.goto(`${resources.origin}/h02-peers/production/${reason}#production%2Ffragment`);}
        catch(error){if(!(await page.url()).startsWith(`${base}/blocked.html`))throw error;}
        await until(()=>page.url(),url=>url.startsWith(`${base}/blocked.html`),'production blocked document');
        if(page.element)await page.element('#blockedHeading');else await page.locator('#blockedHeading').waitFor();
        await until(async()=>(await state()).statistics.totalBlocked,value=>value===evidence.baseline.statistics.totalBlocked+evidence.production.length+1,'one production block');
        evidence.production.push({reason,url:await page.url(),heading:await page.evaluate(()=>document.querySelector('#blockedHeading').textContent),state:await state()});
      }finally{await closePage(e,page);}
    }
    evidence.final=await state();evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;
    requirePeerEvidence(evidence);
  }catch(error){primary=error;}
  finally {
    try{await peers.close();}catch(error){evidence.peerCleanupError=String(error);primary||=error;}
    if(observer)for(const cleanup of [async()=>{evidence.storageEvents=(await observer.evaluate(readNavigationRestartObserver)).events;},
      ()=>observer.evaluate(removeNavigationRestartObserver)])try{await cleanup();}catch(error){(evidence.cleanupErrors||=[]).push(String(error));primary||=error;}
    if(primary)evidence.primaryError=String(primary);
    if(e.testInfo)await e.testInfo.attach('native-dnr-peers',{contentType:'application/json',body:JSON.stringify(evidence)});
  }
  if(primary)throw primary;
}
export const dnrPeerScenarios=[{id:'127',title:'DNR peers: independent extensions preserve action precedence header ownership and exact budgets',
  async prepare(e) {
    const source=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    const resources=await createPeerResources(source);e.dnrPeerResources=resources;const close=e.close.bind(e);
    e.close=async()=>{let primary;try{await close();}catch(error){primary=error;}
      try{await resources.close();}catch(error){e.result.peerResourceCleanupError=String(error);primary||=error;}if(primary)throw primary;};
  },run}];

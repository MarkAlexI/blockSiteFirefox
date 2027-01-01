import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import firefox from 'selenium-webdriver/firefox.js';
import {poll,delay} from './fixtures.mjs';
import {expectedVersion} from './target-version.mjs';
import {passiveUpgradeBaseline,readUpgradeBaseline} from './prepare-upgrade-baseline.mjs';
import {upgradeTimezone} from './version-upgrade.mjs';
import {installUpgradeObserver,readUpgradeObserver,removeUpgradeObserver,firefoxUpgradeIdentity} from './upgrade-probes.mjs';
import {assertPassiveNavigation} from './passive-upgrade.mjs';
import {dailyKey,dailyBudgetMs,spentMs,owners,deadline,blocked,assertHiddenBudget,assertResumedBudget,assertRetainedDocument} from './daily-limit-upgrade-evidence.mjs';

export const parent=async(e,fn,arg)=>{
  await e.driver.setContext(firefox.Context.CHROME);
  try{return await e.driver.executeScript(fn,arg);}finally{await e.driver.setContext(firefox.Context.CONTENT);}
};

// Browser parent process only: no extension pages, messages, or synthetic alarms.
export async function readColdDailyState(id) {
  const extension=WebExtensionPolicy.getByID(id)?.extension;
  if(!extension)throw new Error('Extension missing during native state observation');
  const {ExtensionStorageIDB}=ChromeUtils.importESModule('resource://gre/modules/ExtensionStorageIDB.sys.mjs');
  const {ExtensionDNR}=ChromeUtils.importESModule('resource://gre/modules/ExtensionDNR.sys.mjs');
  const db=await ExtensionStorageIDB.open(ExtensionStorageIDB.getStoragePrincipal(extension),false);
  const local=await db.get(['dailyRuleUsage']);
  const api=extension.apiManager.apis?.get(extension)?.get('alarms');
  return JSON.parse(JSON.stringify({...local,at:Date.now(),alarmApiReady:!!api,
    alarms:api?[...api.alarms.values()].map(a=>a.data):[],
    dnr:ExtensionDNR.getRuleManager(extension).getDynamicRules()}));
}
// Read the native callback without dispatching, wrapping or keeping an
// extension view alive. Register only against the new version's alarms API.
function installDeadlineObserver(id) {
  const extension=WebExtensionPolicy.getByID(id)?.extension;
  const api=extension?.apiManager.apis?.get(extension)?.get('alarms');
  if(window.__bdDailyDeadlineObserver||typeof api?.callbacks?.add!=='function')
    throw new Error('Native deadline observer unavailable');
  const record={api,events:[]};
  record.listener=alarm=>{
    if(alarm.data.name==='daily_limit_deadline')
      record.events.push({at:Date.now(),alarm:{...alarm.data}});
  };
  api.callbacks.add(record.listener);
  window.__bdDailyDeadlineObserver=record;
}
function readDeadlineObserver() {
  const r=window.__bdDailyDeadlineObserver;
  if(!r?.api.callbacks.has(r.listener))throw new Error('Native deadline observer disappeared');
  return JSON.parse(JSON.stringify(r.events));
}
function removeDeadlineObserver() {
  const r=window.__bdDailyDeadlineObserver;
  if(r){r.api.callbacks.delete(r.listener);delete window.__bdDailyDeadlineObserver;}
}
export const documentState=()=>({url:location.href,timeOrigin:performance.timeOrigin,
  marker:window.__bdDailyUpgradeMarker,value:document.querySelector('#bd-daily-marker')?.value,
  visibility:document.visibilityState,focused:document.hasFocus()});

export const dailyLimitUpgradeScenario={
  id:'67-daily-hidden-update',upgrade:true,persistent:true,nativeDesktop:true,timeout:120000,
  title:'native hidden Daily Limit update retains milliseconds and rearms a real deadline',
  prepare:async e=>{
    assert.ok(!process.env.BD_SIGNED_XPI,'requires unsigned development packages');
    e.upgradeBaseline=await readUpgradeBaseline(undefined,passiveUpgradeBaseline);
    e.config.extensionSource=e.upgradeBaseline.runtime;e.config.expectedVersion=passiveUpgradeBaseline.fromVersion;
    e.config.verificationVersions=[passiveUpgradeBaseline.fromVersion,expectedVersion];
    e.timezone=upgradeTimezone();
  },
  run:async e=>{
    const current=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    const host='daily-upgrade.bd-e2e.test',url='http://'+host+'/retained';
    const evidence={from:passiveUpgradeBaseline.fromVersion,to:expectedVersion,hidden:[],expiry:[]};
    const cold=()=>parent(e,readColdDailyState,e.id);
    let observing=false,deadlineObserving=false;
    try{
      await e.seed({rules:[{id:751,blockURL:host,redirectURL:'',category:'social',isWhitelist:false,
        assignments:[{listId:'general',disabledByUser:false,blockingMode:'daily_limit',schedule:null,dailyLimit:{minutes:1}}]}],
        rawUsage:{version:2,usageSeconds:{[dailyKey]:40},usageRemaindersMs:{[dailyKey]:417},lastSample:null},showNotifications:false});
      await e.reconcile(e.probe);
      const keeper=await e.newPage(),page=await e.newPage(url);
      await keeper.front();
      const {contexts}=await e.command('browsingContext.getTree',{maxDepth:0});
      for(const c of contexts)if(![keeper.context,page.context].includes(c.context))
        await e.command('browsingContext.close',{context:c.context});
      e.probe=null;e.options=[];
      const noViews=async()=>{
        const {contexts}=await e.command('browsingContext.getTree',{maxDepth:0});
        assert.deepEqual(contexts.map(c=>c.context).sort(),[keeper.context,page.context].sort());
        assert.equal(contexts.find(c=>c.context===keeper.context).url,'about:blank');
        assert.equal(contexts.find(c=>c.context===page.context).url,url);
      };
      await noViews();
      await page.evaluate(()=>{window.__bdDailyUpgradeMarker='same-document';const input=document.createElement('input');
        input.id='bd-daily-marker';input.value='retained input';document.body.append(input);});
      evidence.seed=await cold();
      assert.equal(spentMs(evidence.seed),40417);assert.deepEqual(owners(evidence.seed),[]);
      assertPassiveNavigation({url,finalUrl:await page.url(),requests:e.events},e.baseUrl);
      const initialFront=Date.now();await page.front();
      evidence.document=await poll(()=>page.evaluate(documentState),d=>d.visibility==='visible'&&d.focused,'foreground document');
      evidence.active=await poll(cold,s=>owners(s).includes(dailyKey)&&!!deadline(s),'pre-update foreground deadline');
      assertResumedBudget(evidence.seed,evidence.active,initialFront);
      await delay(2200);
      const hideStarted=Date.now();await keeper.front();
      const hiddenDoc=await poll(()=>page.evaluate(documentState),d=>d.visibility==='hidden','native hidden document');
      assertRetainedDocument(evidence.document,hiddenDoc,'hidden');
      evidence.paused=await poll(cold,s=>owners(s).length===0&&!deadline(s),'pre-update pause');
      const charged=spentMs(evidence.paused)-spentMs(evidence.seed);
      assert.ok(charged>=1500&&charged<=evidence.paused.at-initialFront,'only the measured foreground segment is charged');
      assert.equal(blocked(evidence.paused),false);
      assert.ok(spentMs(evidence.paused)<dailyBudgetMs);
      evidence.hideStarted=hideStarted;
      evidence.identityBefore=await parent(e,firefoxUpgradeIdentity,e.id);
      assert.equal(evidence.identityBefore.version,evidence.from);
      assert.equal(evidence.identityBefore.temporary,false);
      await parent(e,installUpgradeObserver,e.id);observing=true;
      await e.installUpdatedRuntime(current,{deferProbe:true});
      evidence.events=await poll(()=>parent(e,readUpgradeObserver),events=>events.some(x=>x.details.reason==='update'),'native onInstalled update');
      assert.deepEqual(evidence.events.map(x=>x.details),[{reason:'update',previousVersion:evidence.from}]);
      evidence.identityAfter=await parent(e,firefoxUpgradeIdentity,e.id);
      for(const field of ['pid','profile','id','temporary'])assert.equal(evidence.identityAfter[field],evidence.identityBefore[field]);
      assert.equal(evidence.identityAfter.version,evidence.to);
      await poll(cold,s=>s.alarmApiReady,'new version native alarm cache ready');
      await parent(e,installDeadlineObserver,e.id);deadlineObserving=true;
      const hiddenStart=Date.now();evidence.hiddenStart=hiddenStart;
      do {
        await noViews();
        assertRetainedDocument(evidence.document,await page.evaluate(documentState),'hidden');
        const state=await cold();evidence.hidden.push(state);
        assertHiddenBudget(evidence.paused,state);
        await delay(250);
      } while(Date.now()-hiddenStart<6500);
      evidence.hiddenEnd=Date.now();
      assert.deepEqual(await parent(e,readDeadlineObserver),[],'no Daily Limit alarm fired while hidden');
      evidence.resumeStarted=Date.now();await page.front();
      const doc=await poll(()=>page.evaluate(documentState),d=>d.visibility==='visible'&&d.focused,'retained foreground document');
      assertRetainedDocument(evidence.document,doc,'visible');
      evidence.resumedDocument=doc;
      evidence.resumed=await poll(cold,s=>owners(s).includes(dailyKey)&&!!deadline(s),'post-update foreground deadline');
      assertResumedBudget(evidence.paused,evidence.resumed,evidence.resumeStarted);
      const due=deadline(evidence.resumed).scheduledTime;
      // The old hidden interval must not trigger a premature rule. Observe
      // until the real native deadline applies DNR; never ask the worker to sample.
      evidence.exhausted=await poll(async()=>{
        const state=await cold();evidence.expiry.push(state);
        if(blocked(state))assert.ok(state.at>=due-1000,'no early DNR activation');
        return state;
      },s=>spentMs(s)>=dailyBudgetMs&&blocked(s),'natural Daily Limit exhaustion',Math.max(0,due-Date.now())+15000);
      evidence.deadlineEvents=await parent(e,readDeadlineObserver);
      assert.equal(evidence.deadlineEvents.length,1,'one native deadline callback');
      const delivered=evidence.deadlineEvents[0];
      assert.ok(Math.abs(delivered.alarm.scheduledTime-due)<1000,'callback corresponds to the resumed deadline');
      assert.ok(delivered.at>=due-1000&&delivered.at<=evidence.exhausted.at,'native delivery precedes exhaustion observation');
      const observe=async(target,reason)=>{
        const p=await e.newPage(target);
        const result={url:target,finalUrl:await p.url(),requests:e.events.filter(r=>r.url===target)};
        assertPassiveNavigation(result,e.baseUrl,reason);return result;
      };
      evidence.blocked=await observe('http://'+host+'/blocked-after','daily_limit');
      evidence.allowed=await observe('http://daily-upgrade-control.bd-e2e.test/allowed',null);
      assertPassiveNavigation({...evidence.blocked,requests:e.events},e.baseUrl,'daily_limit');
    }finally{
      evidence.network=e.events;
      try{
        try{if(deadlineObserving){
          evidence.deadlineEvents=await parent(e,readDeadlineObserver);
          await parent(e,removeDeadlineObserver);
        }}finally{if(observing)await parent(e,removeUpgradeObserver);}
      }
      finally{e.result.dailyLimitUpgrade=evidence;
        await writeFile(path.join(e.config.output,'daily-limit-upgrade.json'),JSON.stringify(evidence,null,2)+'\n');}
    }
  }
};

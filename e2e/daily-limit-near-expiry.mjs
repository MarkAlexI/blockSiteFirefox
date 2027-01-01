import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {poll} from './fixtures.mjs';
import {expectedVersion} from './target-version.mjs';
import {passiveUpgradeBaseline,dailyLimitPatchUpgradeBaseline,readUpgradeBaseline} from './prepare-upgrade-baseline.mjs';
import {upgradeTimezone} from './version-upgrade.mjs';
import {installUpgradeObserver,readUpgradeObserver,removeUpgradeObserver,firefoxUpgradeIdentity} from './upgrade-probes.mjs';
import {installFocusCompletionObserver,readFocusCompletionObserver,removeFocusCompletionObserver} from './upgrade-focus-completion.mjs';
import {assertPassiveNavigation} from './passive-upgrade.mjs';
import {parent,readColdDailyState,documentState} from './daily-limit-upgrade.mjs';
import {dailyKey,dailyBudgetMs,spentMs,owners,deadline,blocked,assertRetainedDocument,assertResumedBudget,
  assertActiveBudget,assertNaturalDailyExpiry,assertExhaustedBudget} from './daily-limit-upgrade-evidence.mjs';

const cases=[
  ...['near-expiry-control','near-expiry-update','exhausted-update'].map(kind=>({kind,baseline:passiveUpgradeBaseline})),
  {kind:'near-expiry-update',baseline:dailyLimitPatchUpgradeBaseline,suffix:'-from-5.8.0'}
];
export const dailyLimitNearExpiryScenarios=cases.map(({kind,baseline,suffix=''})=>({
  id:`67-daily-${kind}${suffix}`,upgrade:true,persistent:true,nativeDesktop:true,timeout:120000,
  title:`native Daily Limit near-expiry: ${kind}${suffix}`,
  prepare:async e=>{
    assert.ok(!process.env.BD_SIGNED_XPI,'requires unsigned development packages');
    e.upgradeBaseline=await readUpgradeBaseline(undefined,baseline);
    e.config.extensionSource=e.upgradeBaseline.runtime;e.config.expectedVersion=baseline.fromVersion;
    e.config.verificationVersions=[baseline.fromVersion,expectedVersion];
    e.timezone=upgradeTimezone();
  },
  run:async e=>{
    const current=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    const host='daily-near-expiry.bd-e2e.test',url='http://'+host+'/retained';
    const evidence={kind,from:baseline.fromVersion,to:kind==='near-expiry-control'?baseline.fromVersion:expectedVersion,expiry:[]};
    const cold=()=>parent(e,readColdDailyState,e.id);
    const alarmEvents=()=>parent(e,readFocusCompletionObserver);
    let observing=false,alarmsObserving=false;
    let keeper,page;
    const noViews=async expected=>{
      const {contexts}=await e.command('browsingContext.getTree',{maxDepth:0});
      assert.deepEqual(contexts.map(c=>[c.context,c.url]).sort(),expected.sort(),'no extension view ahead of passive gate');
    };
    const observe=async(target,reason)=>{
      const p=await e.newPage(target);
      const result={url:target,finalUrl:await p.url(),requests:e.events.filter(r=>r.url===target)};
      assertPassiveNavigation(result,e.baseUrl,reason);return result;
    };
    const update=async()=>{
      evidence.identityBefore=await parent(e,firefoxUpgradeIdentity,e.id);
      assert.equal(evidence.identityBefore.version,evidence.from);
      assert.equal(evidence.identityBefore.temporary,false);
      await parent(e,installUpgradeObserver,e.id);observing=true;
      evidence.updateStarted=Date.now();
      await e.installUpdatedRuntime(current,{deferProbe:true});
      evidence.updateReturned=Date.now();
      evidence.events=await poll(()=>parent(e,readUpgradeObserver),events=>events.some(x=>x.details.reason==='update'),'native onInstalled update');
      assert.deepEqual(evidence.events.map(x=>x.details),[{reason:'update',previousVersion:evidence.from}]);
      evidence.identityAfter=await parent(e,firefoxUpgradeIdentity,e.id);
      for(const field of ['pid','profile','id','temporary'])assert.equal(evidence.identityAfter[field],evidence.identityBefore[field]);
      assert.equal(evidence.identityAfter.version,evidence.to);
      evidence.updateObserved=Date.now();
    };
    try {
      await e.seed({rules:[{id:751,blockURL:host,redirectURL:'',category:'social',isWhitelist:false,
        assignments:[{listId:'general',disabledByUser:false,blockingMode:'daily_limit',schedule:null,dailyLimit:{minutes:1}}]}],
        rawUsage:{version:2,usageSeconds:{[dailyKey]:48},usageRemaindersMs:{[dailyKey]:417},lastSample:null},showNotifications:false});
      await e.reconcile(e.probe);
      keeper=await e.newPage();page=await e.newPage(url);await keeper.front();
      const {contexts}=await e.command('browsingContext.getTree',{maxDepth:0});
      for(const c of contexts)if(![keeper.context,page.context].includes(c.context))await e.command('browsingContext.close',{context:c.context});
      e.probe=null;e.options=[];
      await noViews([[keeper.context,'about:blank'],[page.context,url]]);
      await page.evaluate(()=>{window.__bdDailyUpgradeMarker='same-document';const input=document.createElement('input');
        input.id='bd-daily-marker';input.value='retained input';document.body.append(input);});
      evidence.seed=await cold();
      assert.equal(spentMs(evidence.seed),48417);assert.deepEqual(owners(evidence.seed),[]);
      assertPassiveNavigation({url,finalUrl:await page.url(),requests:e.events},e.baseUrl);
      await parent(e,installFocusCompletionObserver,{id:e.id,names:['daily_limit_deadline']});alarmsObserving=true;
      const frontStarted=Date.now();await page.front();
      evidence.document=await poll(()=>page.evaluate(documentState),d=>d.visibility==='visible'&&d.focused,'foreground document');
      evidence.before=await poll(cold,s=>owners(s).includes(dailyKey)&&!!deadline(s),'native active deadline');
      assertResumedBudget(evidence.seed,evidence.before,frontStarted);
      const due=deadline(evidence.before).scheduledTime;
      // The update begins with a positive, short native deadline, not an alarm
      // manufactured by the test. The control forks at the same point.
      evidence.forkedAt=Date.now();
      assert.ok(due-evidence.forkedAt>3000 && due-evidence.forkedAt<=12000,'genuinely near-expiry active deadline');
      evidence.latestDeadline=due;
      if(kind==='near-expiry-update'){
        await update();
        assert.ok(evidence.updateStarted<due,'version update must begin before native deadline');
        evidence.latestDeadline+=evidence.updateObserved-evidence.updateStarted;
        assertRetainedDocument(evidence.document,await page.evaluate(documentState),'visible');
        await noViews([[keeper.context,'about:blank'],[page.context,url]]);
        evidence.afterUpdate=await cold();
        assertActiveBudget(evidence.before,evidence.afterUpdate,due);
      }else{
        evidence.controlIdentity=await parent(e,firefoxUpgradeIdentity,e.id);
        assert.equal(evidence.controlIdentity.version,evidence.from);
      }
      const confirmed=await poll(async()=>{
        // ActivityLog delivery and native storage/DNR reads are independent.
        // Read the event journal first, then the state: an asynchronously
        // logged callback may otherwise appear newer than the first DNR read.
        // Check every snapshot for early DNR, even before delivery is logged.
        const events=await alarmEvents();
        const state=await cold();evidence.expiry.push(state);
        assertActiveBudget(evidence.before,state,due);
        return {state,events};
      },({state,events})=>spentMs(state)>=dailyBudgetMs&&blocked(state)&&!deadline(state)&&events.length>0,
      'natural near-expiry DNR without repair',Math.max(0,evidence.latestDeadline-Date.now())+15000);
      evidence.exhausted=confirmed.state;
      evidence.deadlineEvents=confirmed.events;
      assertNaturalDailyExpiry(evidence);
      evidence.firstBlocked=await observe('http://'+host+'/first-blocked','daily_limit');
      evidence.firstAllowed=await observe('http://daily-near-control.bd-e2e.test/first-allowed',null);
      if(kind==='exhausted-update'){
        // Close every matching/blocked tab while keeping an unrelated page.
        // This gate starts with already-exhausted durable state, not a seed.
        await keeper.front();await e.keepOnlyTab(keeper);e.probe=null;e.options=[];
        await noViews([[keeper.context,'about:blank']]);
        evidence.exhaustedBeforeUpdate=await poll(cold,s=>blocked(s)&&!deadline(s)&&owners(s).length===0,'exhausted inactive rule');
        await update();
        await noViews([[keeper.context,'about:blank']]);
        // The first HTTP request is the independent post-update gate; do not
        // ask the extension to reconcile or open its own view beforehand.
        evidence.afterBlocked=await observe('http://'+host+'/after-exhausted-update','daily_limit');
        evidence.afterAllowed=await observe('http://daily-near-control.bd-e2e.test/after-exhausted-update',null);
        evidence.exhaustedAfterUpdate=await cold();
        assertExhaustedBudget(evidence.exhaustedBeforeUpdate,evidence.exhaustedAfterUpdate);
      }
      assert.deepEqual(await alarmEvents(),evidence.deadlineEvents,'no duplicate delivery after exhaustion or update');
      for(const key of ['firstBlocked','afterBlocked'])if(evidence[key])assertPassiveNavigation({...evidence[key],requests:e.events},e.baseUrl,'daily_limit');
    }finally{
      evidence.network=e.events;
      try{
        try{if(alarmsObserving){evidence.allDeadlineEvents=await alarmEvents();await parent(e,removeFocusCompletionObserver);}}
        finally{if(observing)await parent(e,removeUpgradeObserver);}
      }finally{e.result.dailyLimitNearExpiry=evidence;
        await writeFile(path.join(e.config.output,'daily-limit-near-expiry.json'),JSON.stringify(evidence,null,2)+'\n');}
    }
  }
}));

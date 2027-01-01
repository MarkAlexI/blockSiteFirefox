import { dailyLimitBfcacheScenarios } from "./daily-limit-bfcache.mjs";
import { dailyLimitUpgradeScenario } from './daily-limit-upgrade.mjs';
import { dailyLimitNearExpiryScenarios } from "./daily-limit-near-expiry.mjs";
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import firefox from 'selenium-webdriver/firefox.js';
import { expectedVersion } from './target-version.mjs';
import { retainedViewBaselines,passiveUpgradeBaseline,readUpgradeBaseline } from './prepare-upgrade-baseline.mjs';
import { passiveUrls, passiveSnapshot, runPassiveUpgrade, passiveKinds, NATURAL_ALARMS } from './passive-upgrade.mjs';
import { passivePomodoroUpgradeKinds, passiveReadyKind, runPassiveBreakUpgrade } from './passive-break-upgrade.mjs';
import { runVersionUpgrade, upgradeTimezone } from './version-upgrade.mjs';
import { installUpgradeObserver, readUpgradeObserver, removeUpgradeObserver, firefoxUpgradeIdentity } from './upgrade-probes.mjs';
import { installSoundObservation,readSoundObservation } from './sound-observation.mjs';
import { installFocusCompletionObserver,readFocusCompletionObserver,removeFocusCompletionObserver } from './upgrade-focus-completion.mjs';

const parent=async(e,fn,arg)=>{
  await e.driver.setContext(firefox.Context.CHROME);
  try{return await e.driver.executeScript(fn,arg);}finally{await e.driver.setContext(firefox.Context.CONTENT);}
};

export const upgradeScenarios=retainedViewBaselines.map((baseline,index)=>({
  id:index===0?'67':`67-${baseline.fromVersion}`,upgrade:true,persistent:true,nativeDesktop:true,timeout:120000,
  title:`native ${baseline.fromVersion} to current version update preserves paid state, Focus and spent Daily Limit`,
  prepare:async e=>{
    assert.ok(!process.env.BD_SIGNED_XPI,'this development-package update scenario requires both unsigned runtime packages');
    e.upgradeBaseline=await readUpgradeBaseline(undefined,baseline);
    e.config.extensionSource=e.upgradeBaseline.runtime;e.config.expectedVersion=baseline.fromVersion;
    e.config.verificationVersions=[baseline.fromVersion,expectedVersion];
    e.timezone=upgradeTimezone();
  },
  run:async e=>{
    const natural=index!==0;
    let audioPage;
    const readAudio=async()=>({alarms:await parent(e,readFocusCompletionObserver),
      sound:await audioPage.evaluate(readSoundObservation)});
    const current=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    await runVersionUpgrade(e,{
      identity:()=>parent(e,firefoxUpgradeIdentity,e.id),
      installObserver:async()=>{
        await parent(e,installUpgradeObserver,e.id);
        if(natural)await parent(e,installFocusCompletionObserver,e.id);
      },
      update:()=>e.installUpdatedRuntime(current),
      events:()=>parent(e,readUpgradeObserver),
      baseUrl:e.baseUrl,
      tabUrls:async()=>{
        const {contexts}=await e.command('browsingContext.getTree',{maxDepth:0});
        return contexts.map(context=>context.url);
      },
      retainedOptionsState:async page=>(await e.driver.getAllWindowHandles()).includes(page.context)?'open':'closed_by_browser',
      startAudioObservation:async page=>{
        audioPage=page;
        return page.evaluate(installSoundObservation);
      },
      readCompletionAudio:readAudio,
      reloadRetainedOptions:async page=>{
        const handles=await e.driver.getAllWindowHandles();
        if(!handles.includes(page.context))return 'closed_by_browser';
        await e.command('browsingContext.reload',{context:page.context,wait:'complete'});
        e.options.push(page);
        return 'reloaded';
      },
      removeObserver:async()=>{
        try {
          if(audioPage) {
            try {
              e.result.upgradeFocusAudio=await readAudio();
              await writeFile(path.join(e.config.output,'upgrade-focus-audio.json'),JSON.stringify(e.result.upgradeFocusAudio,null,2)+'\n');
            } finally {await audioPage.evaluate(()=>{
              window.__bdSoundObservation?.restore();delete window.__bdSoundObservation;
            });}
          }
        } finally {
          try {if(natural)await parent(e,removeFocusCompletionObserver);}
          finally {await parent(e,removeUpgradeObserver);}
        }
      },
      evidence:async value=>{
        e.result.upgrade=value;
        await writeFile(path.join(e.config.output,'native-version-upgrade.json'),JSON.stringify(value,null,2)+'\n');
      }
    },{completion:natural?'alarm':'stop'});
  }
}));

for(const kind of [...passiveKinds,...passivePomodoroUpgradeKinds])upgradeScenarios.push({
  id:`67-passive-${kind}`,upgrade:true,persistent:true,nativeDesktop:true,timeout:(kind==='pro-pomodoro-break-auto'||kind===passiveReadyKind)?270000:
    kind==='pro-pomodoro-natural'||passivePomodoroUpgradeKinds.includes(kind)?210000:120000,
  title:`native 5.7.12 update: first HTTP before any extension view (${kind})`,
  prepare:async e=>{
    assert.ok(!process.env.BD_SIGNED_XPI,'this development-package update scenario requires both unsigned runtime packages');
    e.upgradeBaseline=await readUpgradeBaseline(undefined,passiveUpgradeBaseline);
    e.config.extensionSource=e.upgradeBaseline.runtime;e.config.expectedVersion=passiveUpgradeBaseline.fromVersion;
    e.config.verificationVersions=[passiveUpgradeBaseline.fromVersion,expectedVersion];
    e.timezone=upgradeTimezone();
  },
  run:async e=>{
    const current=path.resolve(process.env.BD_EXTENSION_PATH||fileURLToPath(new URL('..',import.meta.url)));
    const run=passivePomodoroUpgradeKinds.includes(kind)?runPassiveBreakUpgrade:runPassiveUpgrade;
    await run(e,{
      urls:passiveUrls(),blockedBase:e.baseUrl,requests:()=>e.events,
      navigate:(keeper,url)=>keeper.goto(url),
      url:async keeper=>{
        const {contexts}=await e.command('browsingContext.getTree',{root:keeper.context,maxDepth:0});
        assert.equal(contexts.length,1);return contexts[0].url;
      },
      identity:()=>parent(e,firefoxUpgradeIdentity,e.id),
      closeViews:async keeper=>{
        await e.keepOnlyTab(keeper);
        assert.deepEqual(await e.driver.getAllWindowHandles(),[keeper.context]);
        e.probe=null;e.options=[];
      },
      installObserver:async()=>{
        await parent(e,installUpgradeObserver,e.id);
        if((kind.endsWith('-natural')||passivePomodoroUpgradeKinds.includes(kind))){
          try {await parent(e,installFocusCompletionObserver,{id:e.id,names:NATURAL_ALARMS});}
          catch(error){await parent(e,removeUpgradeObserver);throw error;}
        }
      },
      update:()=>e.installUpdatedRuntime(current,{deferProbe:true}),
      events:()=>parent(e,readUpgradeObserver),
      phaseAlarms:()=>parent(e,readFocusCompletionObserver),
      removeObserver:async()=>{
        try {if((kind.endsWith('-natural')||passivePomodoroUpgradeKinds.includes(kind)))await parent(e,removeFocusCompletionObserver);}
        finally {await parent(e,removeUpgradeObserver);}
      },
      assertNoViews:async keeper=>{
        const {contexts}=await e.command('browsingContext.getTree',{maxDepth:0});
        assert.deepEqual(contexts.map(c=>[c.context,c.url]),[[keeper.context,'about:blank']]);
        return contexts.map(c=>c.url);
      },
      // Only after every actual HTTP gate, acquire a new extension document.
      snapshot:async()=>{
        assert.equal(e.probe,null);
        e.probe=await e.newPage(e.popupUrl);return e.probe.evaluate(passiveSnapshot);
      },
      evidence:async value=>{
        e.result.passiveUpgrade=value;
        await writeFile(path.join(e.config.output,'native-passive-version-upgrade.json'),JSON.stringify(value,null,2)+'\n');
      }
    },kind);
  }
});

upgradeScenarios.push(dailyLimitUpgradeScenario,...dailyLimitNearExpiryScenarios,...dailyLimitBfcacheScenarios);

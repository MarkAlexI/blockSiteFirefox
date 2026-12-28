import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { runInNewContext } from 'node:vm';
import { assertPassiveNavigation, assertPassiveState, assertUpdateReceipt,
  createPassiveUpgradeOrigin, enableFreeBasicRule, passiveUrls, runPassiveUpgrade } from '../e2e/passive-upgrade.mjs';
import { expectedVersion } from '../e2e/target-version.mjs';

const base='chrome-extension://test-owner';
const id='test-owner';
const urls=passiveUrls('', 'fixture');
const result=(url,reason='focus')=>`${base}/blocked.html?url=${new URL(url).hostname}&reason=${reason}`;
const event={at:Date.now(),extensionId:id,details:{reason:'update',previousVersion:'5.7.12'}};
const hit=url=>({url,method:'GET',status:200,at:Date.now()});

test('first HTTP oracle rejects late redirects, wrong owner/rule/reason and missing allowed control',()=>{
  const blocked={url:urls.firstPro,finalUrl:result(urls.firstPro),requests:[]};
  assertPassiveNavigation(blocked,base,'focus');
  for(const bad of [
    {...blocked,requests:[hit(urls.firstPro)]},
    {...blocked,requests:[{...hit(urls.firstPro),method:'HEAD'}]},
    {...blocked,finalUrl:blocked.finalUrl.replace(id,'different-owner')},
    {...blocked,finalUrl:result(urls.basic)},
    {...blocked,finalUrl:result(urls.firstPro,'always')},
    {...blocked,finalUrl:urls.firstPro}
  ])assert.throws(()=>assertPassiveNavigation(bad,base,'focus'));
  const allowed={url:urls.control,finalUrl:urls.control,requests:[hit(urls.control)]};
  assertPassiveNavigation(allowed,base);
  for(const requests of [[],[hit(urls.control),hit(urls.control)],[{...hit(urls.control),status:503}]])
    assert.throws(()=>assertPassiveNavigation({...allowed,requests},base));
});

test('update receipt cannot be replaced by install, browser update, wrong version, or duplicate callback',()=>{
  assertUpdateReceipt([event],id,'5.7.12');
  for(const events of [[],[event,event],[{...event,extensionId:'other'}],
    ...['install','browser_update','chrome_update'].map(reason=>[{...event,details:{...event.details,reason}}]),
    [{...event,details:{...event.details,previousVersion:'5.6.9'}}]])
    assert.throws(()=>assertUpdateReceipt(events,id,'5.7.12'));
});

function states(kind) {
  const pro=kind==='pro-pomodoro',now=Date.now(),deadline=now+(pro?5:25)*60000;
  const before={id,version:'5.7.12',now,credentials:{isPro:pro},settings:{mode:'normal'},
    __bdUpgradeToken:'token',rules:[{id:901},...(pro?[{id:902}]:[])],ruleLists:[{id:'general'}],
    activeRuleListId:'general',rulesGeneration:3,ruleRevisions:{901:1},ruleListRevisions:{general:1},
    focusSession:{focusActive:true,focusEndTime:deadline},pomodoroSession:pro?{
      id:'cycle',phase:'work',phaseEndTime:deadline,completedRounds:0,workMinutes:5,breakMinutes:1}:null,
    pendingDailyUsageRemaps:[],dailyRuleUsage:{date:'2026-12-28',usageSeconds:pro?{'902:general':45}:{}},
    statistics:{successfulFocusSessions:4},alarms:[{name:'end_focus_session',scheduledTime:deadline}],
    dnr:[{id:901,action:{redirect:{url:result(urls.basic)}}},...(pro?[{id:902,action:{redirect:{url:result(urls.firstPro)}}}]:[])]};
  const after={...structuredClone(before),version:expectedVersion,now:now+1000};
  const native={before:{pid:1,profile:'/test',id,version:before.version},after:{pid:1,profile:'/test',id,version:after.version}};
  return {before,after,native};
}

for(const kind of ['free-focus','pro-pomodoro'])test(`${kind}: state oracle rejects deadline/identity/usage/phase/statistics corruption`,()=>{
  const {before,after,native}=states(kind);
  assertPassiveState(before,after,native,kind);
  const mutations=[
    s=>s.focusSession.focusEndTime++,s=>s.alarms[0].scheduledTime++,
    s=>s.now=s.focusSession.focusEndTime,s=>s.dnr.pop(),
    s=>s.statistics.successfulFocusSessions++,s=>s.rulesGeneration++,
    s=>s.dailyRuleUsage.usageSeconds={'902:general':0},s=>s.__bdUpgradeToken='reset',
    s=>s.credentials.isPro=!s.credentials.isPro,s=>s.settings.mode='off'
  ];
  if(kind==='pro-pomodoro')mutations.push(s=>s.pomodoroSession.completedRounds++,s=>s.pomodoroSession.id='new-cycle');
  for(const change of mutations) {
    const altered=structuredClone(after);change(altered);
    assert.throws(()=>assertPassiveState(before,altered,native,kind));
  }
  assert.throws(()=>assertPassiveState(before,after,{...native,after:{...native.after,pid:2}},kind));
});

test('loopback records actual HTTP request and does not serve an unmatched URL',async()=>{
  const origin=await createPassiveUpgradeOrigin();
  const get=url=>new Promise((resolve,reject)=>{
    const u=new URL(url);
    const req=request({host:'127.0.0.1',port:u.port,path:u.pathname,headers:{host:u.host}},res=>{
      res.resume();res.on('end',()=>resolve(res.statusCode));
    });
    req.on('error',reject);req.end();
  });
  try {
    assert.equal(await get(origin.urls.control),200);
    assert.equal(await get(origin.urls.control+'-unknown'),404);
    assert.equal(origin.owns(new URL(origin.urls.control)),true);
    assert.equal(origin.owns(new URL(origin.urls.control+'-unknown')),false);
    assertPassiveNavigation({url:origin.urls.control,finalUrl:origin.urls.control,requests:origin.requests},base);
  } finally {await origin.close();}
});

test('serialized Free setup only sends the supported toggle with current revisions',async()=>{
  const calls=[],credentials={isPro:false,isLegacyUser:false};
  const assignment={listId:'general',disabledByUser:true,blockingMode:'always'};
  const storage={rules:[{id:901,assignments:[assignment]}],rulesGeneration:'generation',ruleRevisions:{901:'revision'}};
  const api={storage:{sync:{get:async()=>({credentials})},local:{get:async()=>storage}},
    runtime:{sendMessage:async message=>{calls.push(JSON.parse(JSON.stringify(message)));return {success:true};}}};
  // Execute the actual function in an isolated extension-like JS context,
  // just as the browser adapters serialize it into an extension document.
  const enable=()=>runInNewContext('('+enableFreeBasicRule.toString()+')(901)',{browser:api});
  assert.equal((await enable()).success,true);
  assert.deepEqual(calls,[{type:'rules:toggle',payload:{ruleId:901,listId:'general',
    expectedGeneration:'generation',expectedRevision:'revision'}}]);
  for(const change of [
    ()=>{credentials.isPro=true;},()=>{credentials.isLegacyUser=true;},
    ()=>{assignment.disabledByUser=false;},()=>{assignment.blockingMode='schedule';}
  ]) {
    credentials.isPro=credentials.isLegacyUser=false;
    assignment.disabledByUser=true;assignment.blockingMode='always';
    change();await assert.rejects(enable(),/expected a disabled Free Basic rule/);
  }
  assert.equal(calls.length,1,'no mutation on a wrong setup state');
});

// Exercise the real orchestration, with the browser boundary replaced by a
// strict test double. This is a model check, not native update evidence.
for(const kind of ['free-focus','pro-pomodoro'])test(`${kind}: orchestration never probes new runtime before first HTTP; leak fails without repair`,async()=>{
  const pro=kind==='pro-pomodoro';
  for(const leak of [false,true]) {
    const {before,after,native}=states(kind),calls=[],requests=[];
    let finalUrl='about:blank',updated=false,viewsClosed=false,firstAttempt=false,saved;
    let seeded,started=false,freeEnabled=false,paidReconciles=0;
    const freeBasic={...before,focusSession:{focusActive:false},
      dnr:[{id:901,action:{redirect:{url:result(urls.basic,'always')}}}]};
    const keeper={front:async()=>{}};
    const page={front:async()=>{},click:async(selector)=>{
      assert.equal(selector,'#start-focus-btn');
      assert.equal(freeEnabled,!pro);assert.equal(paidReconciles,pro?1:0);started=true;
    },fill:async()=>{},select:async()=>{},
      evaluate:async(fn,arg)=>{
        if(updated)throw Error('early extension evaluation');
        if(fn.name==='enableFreeBasicRule'){
          assert.equal(pro,false);assert.equal(arg,901);assert.equal(started,false);
          assert.equal(seeded.rules[0].assignments[0].disabledByUser,true);
          assert.equal(freeEnabled,false);freeEnabled=true;
          return {success:true,syncPending:false,assignment:{disabledByUser:false}};
        }
        if(fn.name==='readFocusActionReadiness')return {ready:true};
        if(fn.name==='passiveSnapshot')return started?before:freeBasic;
      }};
    const e={upgradeBaseline:{receipt:{version:'5.7.12'}},seed:async input=>{
      assert.equal(input.pro,pro);seeded=input;
    },openOptions:async()=>page,reconcile:async()=>{
      // Real rules:activateList rejects Free; never let a permissive stub
      // hide the same mistake as the first hosted native run.
      assert.equal(pro,true,'pro_required');paidReconciles++;
    },newPage:async()=>keeper,openPopup:async()=>page};
    const backend={urls,blockedBase:base,requests:()=>requests,identity:async()=>updated?native.after:native.before,
      closeViews:async()=>{viewsClosed=true;calls.push('closeViews');},installObserver:async()=>{},update:async()=>{
        assert.ok(viewsClosed);updated=true;calls.push('update');
      },events:async()=>[event],assertNoViews:async()=>{assert.ok(updated&&viewsClosed);return ['about:blank'];},navigate:async(_keeper,url)=>{
        finalUrl=url;
        if(updated&&!firstAttempt){
          assert.equal(url,pro?urls.firstPro:urls.firstFree);firstAttempt=true;calls.push('first');
          finalUrl=result(url);
          if(leak)requests.push(hit(url));
        } else if(url===urls.basic)finalUrl=result(url);
        else if(url!=='about:blank')requests.push(hit(url));
      },url:async()=>finalUrl,snapshot:async()=>{
        assert.ok(firstAttempt);calls.push('probe');return after;
      },evidence:async value=>{saved=value;}};
    if(leak){
      await assert.rejects(runPassiveUpgrade(e,backend,kind),/conceal any first matching origin request/);
      assert.deepEqual(calls,['closeViews','update','first']);assert.equal(saved.stage,'first matching native HTTP navigation');
    }else{
      await runPassiveUpgrade(e,backend,kind);
      assert.deepEqual(calls,['closeViews','update','first','probe']);assert.equal(saved.stage,'complete');
      assert.ok(saved.firstProbeAt>=saved.navigations.find(n=>n.url===(pro?urls.firstPro:urls.firstFree)).finishedAt);
    }
  }
});

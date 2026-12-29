import test from 'node:test';
import assert from 'node:assert/strict';
import { passiveUrls, passiveSnapshot, NATURAL_ALARMS } from '../e2e/passive-upgrade.mjs';
import { runPassiveBreakUpgrade, assertBreakUpgradeEvidence } from '../e2e/passive-break-upgrade.mjs';
import { expectedVersion } from '../e2e/target-version.mjs';

const id='owner',base='chrome-extension://owner',urls=passiveUrls('', 'break-fixture');
const minute=60000,[workAlarm,breakAlarm]=NATURAL_ALARMS;
const blocked=(url,reason)=>base+'/blocked.html?url='+new URL(url).hostname+'&reason='+reason;
const clone=structuredClone;

function modelStates(auto) {
  const now=1800000000020,workEnd=now+minute,breakEnd=workEnd+minute,secondStart=breakEnd+250,secondEnd=secondStart+minute;
  const cycle={id:'original-cycle',schemaVersion:1,completedRounds:0,phase:'work',phaseEndTime:workEnd,
    workMinutes:1,breakMinutes:1,longBreakMinutes:15,rounds:2,autoContinue:auto,isHardcore:false,focusMode:'blacklist'};
  const active=deadline=>({focusActive:true,focusEndTime:deadline,focusMode:'blacklist',isHardcore:false,pomodoroId:cycle.id});
  const inactive={focusActive:false,focusEndTime:0,focusMode:'blacklist',isHardcore:false};
  const basic={id:901,priority:101,condition:{urlFilter:'||basic'},action:{redirect:{url:blocked(urls.basic,'focus')}}};
  const daily={id:902,priority:100,condition:{urlFilter:'||focus'},action:{redirect:{url:blocked(urls.firstPro,'focus')}}};
  const basicOnly=[{...clone(basic),priority:100}];basicOnly[0].action.redirect.url=blocked(urls.basic,'always');
  const work={now,id,version:'5.7.12',credentials:{isPro:true},settings:{mode:'normal'},
    rules:[{id:901},{id:902}],ruleLists:[{id:'general'}],activeRuleListId:'general',rulesGeneration:3,
    ruleRevisions:{901:3},ruleListRevisions:{general:3},pendingDailyUsageRemaps:[],__bdUpgradeToken:'token',
    focusSession:active(workEnd),pomodoroSession:cycle,statistics:{successfulFocusSessions:4},
    dailyRuleUsage:{date:'2026-12-29',usageSeconds:{'902:general':45}},dnr:[basic,daily],
    alarms:[{name:workAlarm,scheduledTime:workEnd}]};
  const before={...clone(work),focusSession:inactive,pomodoroSession:{...cycle,phase:'break',completedRounds:1,phaseEndTime:breakEnd},
    statistics:{successfulFocusSessions:5},dnr:basicOnly,alarms:[{name:breakAlarm,scheduledTime:breakEnd}]};
  const afterUpdate={...clone(before),version:expectedVersion};
  const next={...clone(afterUpdate),focusSession:auto?active(secondEnd):inactive,
    pomodoroSession:{...cycle,phase:auto?'work':'ready',completedRounds:1,phaseEndTime:auto?secondEnd:0},
    dnr:auto?clone(work.dnr):clone(basicOnly),alarms:auto?[{name:workAlarm,scheduledTime:secondEnd}]:[]};
  const after=auto?{...clone(next),focusSession:inactive,pomodoroSession:null,statistics:{successfulFocusSessions:6},
    dnr:clone(basicOnly),alarms:[]}:next;
  const alarms=[[workAlarm,workEnd],[breakAlarm,breakEnd],...(auto?[[workAlarm,secondEnd]]:[])].map(([name,deadline])=>
    ({at:deadline+100,extensionId:id,alarm:{name,scheduledTime:deadline}}));
  const identity=version=>({pid:1,profile:'/same',id,version});
  return {work,before,afterUpdate,next,after,alarms,identity};
}

// The model replaces the browser boundary and clock only in this Node file.
// The production E2E helper always waits real elapsed time and native alarms.
async function simulate(t,auto,fault='none'){
  const state=modelStates(auto);
  let now=state.work.now-20,finalUrl='about:blank',updated=false,updatedAt,closed=false,observing=false,saved;
  const trace=[],requests=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{now+=ms;fn(...args);return 0;});
  try{
    const keeper={front:async()=>{},evaluate:async fn=>{
      assert.equal(fn,passiveSnapshot);
      assert.ok(finalUrl.startsWith(base+'/blocked.html'));
      const label=trace.at(-1);
      let snapshot;
      if(label==='workBasic')snapshot=state.before;
      else if(label==='breakUpdateProbe')snapshot=state.afterUpdate;
      else if(label==='readyBasic')snapshot=state.next;
      else if(label==='cycleDoneBasic')snapshot=state.after;
      else throw Error('unexpected state probe '+label);
      trace.push('snapshot:'+label);
      const value={...clone(snapshot),now};
      if(fault==='reset-break'&&label==='breakUpdateProbe')value.pomodoroSession.phaseEndTime+=1000;
      if(fault==='wrong-next'&&label==='readyBasic')value.statistics.successfulFocusSessions++;
      if(fault==='double-final'&&label==='cycleDoneBasic')value.statistics.successfulFocusSessions++;
      return value;
    }};
    let autoClicked=false;
    const page={front:async()=>{},select:async(s,v)=>{assert.equal(s,'#focus-cycle-type');assert.equal(v,'pomodoro');},
      fill:async(s,v)=>assert.equal(v,s==='#pomodoro-rounds'?'2':'1'),
      click:async s=>{if(s==='#pomodoro-autoContinue')autoClicked=true;else{assert.equal(s,'#start-focus-btn');assert.equal(autoClicked,auto);}},
      evaluate:async fn=>{
        assert.ok(!updated,'old page cannot be evaluated after update');
        if(fn.name==='readFocusActionReadiness')return {ready:true};
        if(fn===passiveSnapshot)return state.work;
      }};
    const e={upgradeBaseline:{receipt:{version:'5.7.12'}},seed:async v=>{assert.equal(v.pro,true);assert.equal(v.usage['902:general'],45);},
      openOptions:async()=>page,reconcile:async()=>{},newPage:async()=>keeper,openPopup:async()=>page};
    const backend={urls,blockedBase:base,requests:()=>requests,
      identity:async()=>state.identity(updated?expectedVersion:'5.7.12'),
      closeViews:async()=>{closed=true;},
      installObserver:async()=>{assert.ok(closed);observing=true;},
      removeObserver:async()=>{observing=false;},
      update:async()=>{assert.ok(observing&&closed&&finalUrl==='about:blank');now+=500;updatedAt=now;updated=true;trace.push('update');},
      events:async()=>updated?[{extensionId:id,at:updatedAt,details:{reason:'update',previousVersion:'5.7.12'}}]:[],
      phaseAlarms:async()=>{
        assert.ok(observing);
        const alarms=state.alarms.filter(a=>a.at<=now&&!(fault==='missing-break'&&a.alarm.name===breakAlarm));
        return fault==='duplicate'&&alarms.length>1?[alarms[0],...alarms]:alarms;
      },
      assertNoViews:async()=>{assert.equal(finalUrl,'about:blank');return ['about:blank'];},
      navigate:async(_keeper,url)=>{
        now+=10;finalUrl=url;if(url==='about:blank')return;
        const label=Object.keys(urls).find(key=>urls[key]===url);trace.push(label);
        const reason=label==='firstPro'?'focus':
          ['workBasic','breakUpdateBasic','breakUpdateProbe','cycleDoneBasic'].includes(label)?'always':
          label==='readyBasic'?(auto?'focus':'always'):label==='readyAllowed'&&auto?'focus':null;
        if(reason)finalUrl=blocked(url,reason);
        if(!reason||(fault==='leak'&&label==='breakUpdateBasic'))requests.push({url,method:'GET',status:200,at:now});
      },
      url:async()=>finalUrl,snapshot:async()=>{throw Error('fresh Popup/worker probe forbidden');},
      evidence:async value=>{saved=value;}};
    const run=()=>runPassiveBreakUpgrade(e,backend,auto?'pro-pomodoro-break-auto':'pro-pomodoro-break-manual');
    if(fault==='none'){
      await run();
      assert.equal(saved.stage,'complete');
      assert.equal(observing,false);
      assert.ok(trace.indexOf('snapshot:workBasic')<trace.indexOf('update'));
      assert.deepEqual(trace.slice(trace.indexOf('update')+1,trace.indexOf('snapshot:breakUpdateProbe')),
        ['breakUpdateBasic','breakUpdateAllowed','breakUpdateProbe']);
      assert.equal(trace.includes('cycleDoneBasic'),auto);
      return saved;
    }
    const errors={leak:/conceal any first matching origin request/,'reset-break':/deep-equal/,
      'missing-break':/await native pomodoro_break_end/,'wrong-next':/break expiry must not count/,
      duplicate:/exact native phase callback count/,'double-final':/each real work round counted exactly once/};
    await assert.rejects(run(),errors[fault]);
    assert.notEqual(saved.stage,'complete');assert.equal(observing,false);
    if(fault==='leak')assert.ok(!trace.includes('breakUpdateAllowed')&&!trace.includes('snapshot:breakUpdateProbe'));
    if(['reset-break','missing-break','duplicate'].includes(fault))assert.ok(!trace.includes('readyAllowed'));
    if(fault==='wrong-next')assert.ok(!trace.includes('cycleDoneAllowed'));
  }finally{t.mock.restoreAll();}
}

for(const auto of [false,true])test('update in actual Pomodoro break: '+(auto?'automatic second work and final completion':'manual ready')+' model',async t=>{
  const receipt=await simulate(t,auto);
  assertBreakUpgradeEvidence(receipt,base,auto);
  for(const mutate of [
    e=>e.afterUpdate.pomodoroSession.phaseEndTime++,
    e=>e.afterUpdate.statistics.successfulFocusSessions++,
    e=>e.afterUpdate.dailyRuleUsage.usageSeconds['902:general']=0,
    e=>e.next.statistics.successfulFocusSessions++,
    e=>e.before.dnr[0].priority=101,
    e=>e.native.after.pid++,
    e=>e.gates[3].startedAt=e.receiptObservedAt-1,
    e=>e.network.push({url:e.gates[3].url,method:'GET',status:200}),
    e=>e.alarms.push(clone(e.alarms[0])),
    e=>e.alarms[1].alarm.scheduledTime++,
    e=>e.phaseWaits[1].views.push('chrome-extension://bad/index.html'),
    e=>e.finalAlarms.push(clone(e.alarms[0])),
    ...(auto?[e=>e.next.focusSession.focusEndTime--,e=>e.after.pomodoroSession=clone(e.next.pomodoroSession),
      e=>e.after.statistics.successfulFocusSessions++]:[e=>e.next.pomodoroSession.phase='work'])
  ]){
    const wrong=clone(receipt);mutate(wrong);
    assert.throws(()=>assertBreakUpgradeEvidence(wrong,base,auto));
  }
});

test('break upgrade rejects leak, changed deadline, missing/duplicate alarm and false completion before proceeding',async t=>{
  for(const fault of ['leak','reset-break','missing-break','duplicate','wrong-next','double-final'])
    await simulate(t,true,fault);
});

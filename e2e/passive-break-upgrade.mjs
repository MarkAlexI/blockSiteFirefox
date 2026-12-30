import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { upgradeUntil } from './version-upgrade.mjs';
import { readFocusActionReadiness } from './focus-action-readiness.mjs';
import { expectedVersion } from './target-version.mjs';
import { assertNaturalAlarm, assertPassiveIdentity, assertPassiveNavigation,
  assertUpdateReceipt, NATURAL_ALARMS, passiveSnapshot } from './passive-upgrade.mjs';

export const passiveBreakKinds=['pro-pomodoro-break-manual','pro-pomodoro-break-auto'];
export const passiveReadyKind='pro-pomodoro-ready';
export const passivePomodoroUpgradeKinds=[...passiveBreakKinds,passiveReadyKind];
const minute=60_000, [workAlarm,breakAlarm]=NATURAL_ALARMS;
const settingsKeys=['credentials','settings','rules','ruleLists','activeRuleListId','rulesGeneration',
  'ruleRevisions','ruleListRevisions','pendingDailyUsageRemaps','__bdUpgradeToken'];
const count=state=>state.statistics?.successfulFocusSessions??0;
const phaseAlarms=state=>state.alarms.filter(a=>NATURAL_ALARMS.includes(a.name));
const reasons=state=>state.dnr.map(rule=>new URL(rule.action.redirect.url).searchParams.get('reason'));
const allowedUsage=state=>state.dailyRuleUsage.usageSeconds['902:general'];

function assertCommonState(work,state,version) {
  assert.equal(state.id,work.id);assert.equal(state.version,version);
  assert.equal(work.credentials.isPro,true);
  assert.ok(work.__bdUpgradeToken);
  for(const key of settingsKeys)assert.deepEqual(state[key],work[key],key+' remains unchanged');
  assert.equal(state.dailyRuleUsage.date,work.dailyRuleUsage.date);
  assert.ok(allowedUsage(work)>=45&&allowedUsage(work)<600);
  assert.ok(allowedUsage(state)>=allowedUsage(work)&&allowedUsage(state)<600,'spent Daily budget survives');
  const others=s=>Object.fromEntries(Object.entries(s.dailyRuleUsage.usageSeconds).filter(([key])=>key!=='902:general'));
  assert.deepEqual(others(state),others(work));
}

function basicAfterWork(work) {
  const basic=structuredClone(work.dnr[0]);basic.priority=100;
  const redirect=new URL(basic.action.redirect.url);
  redirect.searchParams.set('reason','always');basic.action.redirect.url=redirect.href;
  return [basic];
}

function assertPhaseAlarmState(state,name,deadline) {
  assert.deepEqual(phaseAlarms(state).map(a=>({name:a.name,scheduledTime:a.scheduledTime})),
    name?[{name,scheduledTime:deadline}]:[]);
}

export function assertInitialWork(work,auto) {
  assert.equal(work.version,'5.7.12');
  assert.equal(work.settings.showNotifications,false,'old version has update notifications disabled');
  assert.equal(work.credentials.isPro,true);
  const cycle=work.pomodoroSession,deadline=work.focusSession.focusEndTime;
  assert.ok(cycle?.id);assert.equal(cycle.phase,'work');assert.equal(cycle.completedRounds,0);
  assert.equal(cycle.phaseEndTime,deadline);assert.equal(cycle.workMinutes,1);
  assert.equal(cycle.breakMinutes,1);assert.equal(cycle.rounds,2);
  assert.equal(cycle.autoContinue,auto);assert.equal(cycle.isHardcore,false);
  assert.equal(cycle.focusMode,'blacklist');
  assert.equal(work.focusSession.focusActive,true);assert.equal(work.focusSession.pomodoroId,cycle.id);
  assert.equal(work.focusSession.isHardcore,false);assert.equal(work.focusSession.focusMode,'blacklist');
  assert.ok(deadline-work.now>45000&&deadline-work.now<=minute,'actual one-minute UI interval');
  assertPhaseAlarmState(work,workAlarm,deadline);
  assert.deepEqual(work.dnr.map(r=>r.id),[901,902]);assert.deepEqual(reasons(work),['focus','focus']);
  assert.ok(allowedUsage(work)>=45&&allowedUsage(work)<600);
}

export function assertBreakState(work,state,version) {
  assertCommonState(work,state,version);
  const deadline=work.focusSession.focusEndTime+minute;
  assert.ok(state.now>=work.focusSession.focusEndTime&&state.now<deadline,'still in original break');
  assert.deepEqual(state.pomodoroSession,{...work.pomodoroSession,phase:'break',completedRounds:1,phaseEndTime:deadline});
  assert.equal(state.focusSession.focusActive,false);assert.equal(state.focusSession.focusEndTime,0);
  assertPhaseAlarmState(state,breakAlarm,deadline);
  assert.deepEqual(state.dnr,basicAfterWork(work));
  assert.equal(count(state),count(work)+1,'one completed first round, no extra work');
}

export function assertAfterBreak(work,state,auto,firstGateAt,version=expectedVersion) {
  assertCommonState(work,state,version);
  const breakEnd=work.focusSession.focusEndTime+minute;
  assert.ok(state.now>=breakEnd);
  assert.equal(count(state),count(work)+1,'break expiry must not count as completed work');
  if(auto){
    const deadline=state.focusSession.focusEndTime,start=deadline-minute;
    // Non-Hardcore autoContinue starts a real new one-minute interval from
    // the actual activation time, not from a test-fabricated old timestamp.
    assert.ok(start>=breakEnd&&start<=firstGateAt&&start<=breakEnd+17000,'one new work interval starts after break');
    assert.ok(state.now<deadline,'second work interval still active');
    assert.equal(state.focusSession.focusActive,true);
    assert.equal(state.focusSession.isHardcore,false);assert.equal(state.focusSession.focusMode,'blacklist');
    assert.equal(state.focusSession.pomodoroId,work.pomodoroSession.id);
    assert.deepEqual(state.pomodoroSession,{...work.pomodoroSession,phase:'work',completedRounds:1,phaseEndTime:deadline});
    assertPhaseAlarmState(state,workAlarm,deadline);
    assert.deepEqual(state.dnr,work.dnr);
  }else{
    assert.deepEqual(state.pomodoroSession,{...work.pomodoroSession,phase:'ready',completedRounds:1,phaseEndTime:0});
    assert.equal(state.focusSession.focusActive,false);assert.equal(state.focusSession.focusEndTime,0);
    assertPhaseAlarmState(state,null);
    assert.deepEqual(state.dnr,basicAfterWork(work));
  }
}

export function assertAutoFinished(work,next,state) {
  assertCommonState(work,state,expectedVersion);
  assert.ok(state.now>=next.focusSession.focusEndTime);
  assert.equal(state.pomodoroSession,null,'two-round cycle naturally finishes');
  assert.equal(state.focusSession.focusActive,false);assert.equal(state.focusSession.focusEndTime,0);
  assertPhaseAlarmState(state,null);
  assert.deepEqual(state.dnr,basicAfterWork(work));
  assert.equal(count(state),count(work)+2,'each real work round counted exactly once');
}

// This oracle is also rerun against archived receipts. The first and last
// end_focus_session deliveries deliberately share a name but not a deadline.
export function assertBreakUpgradeEvidence(evidence,blockedBase,auto) {
  const {work,before,afterUpdate,next,after,native,events,alarms,network,gates}=evidence;
  assertInitialWork(work,auto);assertBreakState(work,before,'5.7.12');
  assertBreakState(work,afterUpdate,expectedVersion);
  assertPassiveIdentity(before,afterUpdate,native);
  assert.deepEqual(afterUpdate.focusSession,before.focusSession,'inactive Focus state survives update');
  assert.deepEqual(afterUpdate.pomodoroSession,before.pomodoroSession,'same break and deadline');
  assert.equal(count(afterUpdate),count(before));
  assertUpdateReceipt(events,before.id,before.version);
  assert.deepEqual(evidence.preGateViews,['about:blank']);
  const breakEnd=before.pomodoroSession.phaseEndTime;
  const expected=[['work-before','focus'],['break-before-allowed',null],['break-before-basic','always'],
    ['update-first-basic','always'],['update-allowed',null],['update-probe-basic','always'],
    ['after-break-focus-host',auto?'focus':null],['after-break-basic',auto?'focus':'always'],
    ...(auto?[['cycle-done-allowed',null],['cycle-done-basic','always']]:[])];
  assert.deepEqual(gates.map(g=>[g.label,g.reason]),expected);
  assert.equal(new Set(gates.map(g=>g.url)).size,gates.length,'unique origin URL for every gate');
  assertPassiveNavigation({...evidence.preflight,requests:network},blockedBase);
  for(const gate of gates)assertPassiveNavigation({...gate,requests:network},blockedBase,gate.reason);
  for(let i=1;i<gates.length;i++)assert.ok(gates[i].startedAt>=gates[i-1].finishedAt);
  assert.ok(gates[0].finishedAt<work.focusSession.focusEndTime);
  assert.ok(gates[1].startedAt>=work.focusSession.focusEndTime&&before.now>=gates[2].finishedAt);
  assert.ok(evidence.updateStartedAt>=before.now&&evidence.receiptObservedAt>=evidence.updateStartedAt);
  assert.ok(gates[3].startedAt>=evidence.receiptObservedAt&&gates[5].finishedAt<breakEnd);
  assert.ok(evidence.firstProbeAt>=gates[5].finishedAt&&afterUpdate.now>=evidence.firstProbeAt);
  assert.ok(afterUpdate.now<breakEnd);
  assert.ok(gates[6].startedAt>=breakEnd&&next.now>=gates[7].finishedAt);
  assertAfterBreak(work,next,auto,gates[6].startedAt);
  if(auto){
    assert.ok(gates[8].startedAt>=next.focusSession.focusEndTime&&after.now>=gates[9].finishedAt);
    assertAutoFinished(work,next,after);
  }else assert.deepEqual(after,next);
  const deliveries=[[workAlarm,work.focusSession.focusEndTime],[breakAlarm,breakEnd],
    ...(auto?[[workAlarm,next.focusSession.focusEndTime]]:[])];
  assert.equal(alarms.length,deliveries.length,'no duplicate or extra phase callbacks');
  assert.equal(evidence.phaseWaits.length,deliveries.length);
  const boundaryGates=[gates[1],gates[6],...(auto?[gates[8]]:[])];
  for(let i=0;i<deliveries.length;i++){
    const event=assertNaturalAlarm([alarms[i]],work.id,...deliveries[i]);
    assert.deepEqual(evidence.phaseWaits[i],{name:deliveries[i][0],deadline:deliveries[i][1],views:['about:blank'],delivery:event});
    assert.ok(boundaryGates[i].startedAt>=event.at,'HTTP follows native alarm delivery');
  }
  assert.deepEqual(evidence.finalAlarms,alarms,'no callback induced by final identity probe');
  // Every allowed visit to the Daily origin is immediately followed by a
  // Basic blocked document. Allow only the measured time + rounding slack.
  let spent=allowedUsage(work),visitMs=0;
  for(const [state,gateIndex] of [[before,2],[afterUpdate,5],[next,7],...(auto?[[after,9]]:[])]){
    const allowed=gates[gateIndex-1];
    if(allowed.reason===null)visitMs+=gates[gateIndex].finishedAt-allowed.startedAt;
    assert.ok(allowedUsage(state)>=spent,'no budget reset across phases');
    assert.ok(allowedUsage(state)<=allowedUsage(work)+Math.ceil(visitMs/1000)+2,
      'no idle-minute billing');
    spent=allowedUsage(state);
  }
}

// Read the first new Popup without issuing a recovery message or changing UI.
// The normal Popup initialization may run its own production logic.
export function readReadyContinuation() {
  const api=globalThis.browser||globalThis.chrome,get=id=>document.getElementById(id);
  const visible=element=>Boolean(element&&!element.hidden&&!element.classList.contains('hidden')&&element.getClientRects().length);
  const panel=get('pomodoro-panel'),next=get('pomodoro-next'),stop=get('pomodoro-stop'),controls=get('focus-controls');
  const nextLabel=next?.textContent??'',label=get('pomodoro-label')?.textContent??'';
  const timer=get('pomodoro-timer')?.textContent??'';
  const readyLabel=api.i18n.getMessage('pomodoro_ready'),expectedNext=api.i18n.getMessage('pomodoro_next');
  const observation={panelVisible:visible(panel),nextVisible:visible(next),stopVisible:visible(stop),
    startVisible:visible(get('focus-start-view')),activeVisible:visible(get('focus-active-view')),
    busy:panel?.getAttribute('aria-busy')==='true'||controls?.getAttribute('aria-busy')==='true',
    nextDisabled:next?.disabled??true,nextLabel,label,timer,expectedNext,readyLabel};
  return {...observation,ready:observation.panelVisible&&observation.nextVisible&&observation.stopVisible&&
    !observation.startVisible&&!observation.activeVisible&&!observation.busy&&!observation.nextDisabled&&
    Boolean(expectedNext&&readyLabel)&&nextLabel===expectedNext&&label.includes(readyLabel)&&label.endsWith('1/2')&&timer===''};
}

export async function replayReadyContinuation(snapshot) {
  const api=globalThis.browser||globalThis.chrome;
  return api.runtime.sendMessage({type:'continue_pomodoro',id:snapshot.id,
    completedRounds:snapshot.completedRounds,phase:snapshot.phase});
}

function assertReadyPopup(view) {
  assert.equal(view.ready,true,'first new Popup renders the preserved ready cycle');
  for(const key of ['panelVisible','nextVisible','stopVisible'])assert.equal(view[key],true,key);
  for(const key of ['startVisible','activeVisible','busy','nextDisabled'])assert.equal(view[key],false,key);
  assert.ok(view.expectedNext&&view.readyLabel);
  assert.equal(view.nextLabel,view.expectedNext);assert.ok(view.label.includes(view.readyLabel)&&view.label.endsWith('1/2'));
  assert.equal(view.timer,'');
}

export function assertManualWork(work,state,clickStartedAt,firstGateAt) {
  assertCommonState(work,state,expectedVersion);
  const deadline=state.focusSession.focusEndTime,start=deadline-minute;
  assert.ok(start>=clickStartedAt&&start<=firstGateAt,'manual work interval starts only after the user action');
  assert.ok(state.now<deadline,'second work is still active');
  assert.equal(state.focusSession.focusActive,true);
  assert.equal(state.focusSession.isHardcore,false);assert.equal(state.focusSession.focusMode,'blacklist');
  assert.equal(state.focusSession.pomodoroId,work.pomodoroSession.id);
  assert.deepEqual(state.pomodoroSession,{...work.pomodoroSession,phase:'work',completedRounds:1,phaseEndTime:deadline});
  assertPhaseAlarmState(state,workAlarm,deadline);
  assert.deepEqual(state.dnr,work.dnr);
  assert.equal(count(state),count(work)+1,'manual continue does not count a completed round');
}

function assertReplayUnchanged(work,next,afterReplay,reply) {
  assert.equal(reply?.success,false);assert.equal(reply?.code,'focus_active');
  assertCommonState(work,afterReplay,expectedVersion);
  for(const key of ['focusSession','pomodoroSession','dnr'])assert.deepEqual(afterReplay[key],next[key],key+' survives stale replay');
  assertPhaseAlarmState(afterReplay,workAlarm,next.focusSession.focusEndTime);
  assert.equal(count(afterReplay),count(next));
  assert.ok(afterReplay.now<next.focusSession.focusEndTime);
}

export const READY_HOLD_MS=5000;

// Ready has no deadline. A real old baseline work/break must finish before
// replacement; continued protection and lack of automatic work are checked
// twice before the first fresh Popup. No test writes a Pomodoro state.
export function assertReadyUpgradeEvidence(evidence,blockedBase) {
  const {work,breakBefore,before,afterUpdate,afterHold,beforeClick,next,afterReplay,after,native,events,alarms,network,gates,action}=evidence;
  assertInitialWork(work,false);assertBreakState(work,breakBefore,'5.7.12');
  for(const [state,version] of [[before,'5.7.12'],[afterUpdate,expectedVersion],[afterHold,expectedVersion],[beforeClick,expectedVersion]]){
    assertAfterBreak(work,state,false,0,version);
    assert.deepEqual(state.pomodoroSession,before.pomodoroSession);
    assert.deepEqual(state.focusSession,before.focusSession);
  }
  assertPassiveIdentity(before,afterUpdate,native);
  assertUpdateReceipt(events,before.id,before.version);assert.deepEqual(evidence.preGateViews,['about:blank']);
  const expected=[['work-before','focus'],['break-before-allowed',null],['break-before-basic','always'],
    ['ready-before-allowed',null],['ready-before-basic','always'],['ready-update-first-basic','always'],
    ['ready-update-allowed',null],['ready-update-probe-basic','always'],['ready-hold-allowed',null],
    ['ready-hold-basic','always'],['manual-work-focus','focus'],['manual-work-basic','focus'],
    ['cycle-done-allowed',null],['cycle-done-basic','always']];
  assert.deepEqual(gates.map(g=>[g.label,g.reason]),expected);
  assert.equal(new Set(gates.map(g=>g.url)).size,gates.length);
  assertPassiveNavigation({...evidence.preflight,requests:network},blockedBase);
  for(const gate of gates)assertPassiveNavigation({...gate,requests:network},blockedBase,gate.reason);
  for(let i=1;i<gates.length;i++)assert.ok(gates[i].startedAt>=gates[i-1].finishedAt);
  const workEnd=work.focusSession.focusEndTime,breakEnd=workEnd+minute;
  assert.ok(gates[0].finishedAt<workEnd);
  assert.ok(gates[1].startedAt>=workEnd&&breakBefore.now>=gates[2].finishedAt);
  assert.ok(gates[3].startedAt>=breakEnd&&before.now>=gates[4].finishedAt);
  assert.ok(evidence.updateStartedAt>=before.now&&events[0].at>=evidence.updateStartedAt&&
    evidence.receiptObservedAt>=events[0].at&&gates[5].startedAt>=evidence.receiptObservedAt);
  assert.ok(evidence.firstProbeAt>=gates[7].finishedAt&&afterUpdate.now>=evidence.firstProbeAt);
  assert.ok(evidence.holdStartedAt>=afterUpdate.now&&gates[8].startedAt>=evidence.holdStartedAt+READY_HOLD_MS);
  assert.deepEqual(evidence.holdViews,['about:blank']);
  assert.ok(afterHold.now>=gates[9].finishedAt&&action.popupOpenedAt>=afterHold.now&&beforeClick.now>=action.popupOpenedAt);
  assertReadyPopup(action.firstPopup);
  assert.ok(action.clickStartedAt>=beforeClick.now&&action.acknowledgedAt>=action.clickStartedAt&&gates[10].startedAt>=action.acknowledgedAt);
  assert.equal(action.acknowledgement.ready,true);assert.equal(action.acknowledgement.kind,'stop');
  assert.ok(next.now>=gates[11].finishedAt);
  assertManualWork(work,next,action.clickStartedAt,gates[10].startedAt);
  assert.ok(action.replayStartedAt>=next.now&&afterReplay.now>=action.replayStartedAt);
  assert.deepEqual(action.replayed,{id:before.pomodoroSession.id,completedRounds:1,phase:'ready'});
  assertReplayUnchanged(work,next,afterReplay,action.replayReply);
  assert.ok(gates[12].startedAt>=next.focusSession.focusEndTime&&after.now>=gates[13].finishedAt);
  assertAutoFinished(work,next,after);
  const deliveries=[[workAlarm,workEnd],[breakAlarm,breakEnd],[workAlarm,next.focusSession.focusEndTime]];
  assert.equal(alarms.length,3);assert.equal(evidence.phaseWaits.length,3);
  for(let i=0;i<3;i++){
    const event=assertNaturalAlarm([alarms[i]],work.id,...deliveries[i]);
    assert.deepEqual(evidence.phaseWaits[i],{name:deliveries[i][0],deadline:deliveries[i][1],views:['about:blank'],delivery:event});
    assert.ok(gates[[1,3,12][i]].startedAt>=event.at);
  }
  assert.deepEqual(evidence.holdAlarms,alarms.slice(0,2),'ready must not have a third callback before continuing');
  assert.deepEqual(evidence.finalAlarms,alarms);
  let spent=allowedUsage(work),visitMs=0;
  for(const [state,index] of [[breakBefore,2],[before,4],[afterUpdate,7],[afterHold,9],[beforeClick,null],
    [next,11],[afterReplay,null],[after,13]]){
    if(index!==null&&gates[index-1].reason===null)visitMs+=gates[index].finishedAt-gates[index-1].startedAt;
    assert.ok(allowedUsage(state)>=spent&&allowedUsage(state)<=allowedUsage(work)+Math.ceil(visitMs/1000)+2,
      'no lost budget or idle-minute billing');
    spent=allowedUsage(state);
  }
}

const rule=(id,url,mode)=>({id,blockURL:new URL(url).hostname,redirectURL:'',category:'social',
  isWhitelist:false,assignments:[{listId:'general',disabledByUser:false,blockingMode:mode,schedule:null,
    dailyLimit:mode==='daily_limit'?{minutes:10}:null}]});
const click=(page,selector)=>page.locator?page.locator(selector).click():page.click(selector);
const fill=(page,selector,value)=>page.locator?page.locator(selector).fill(value):page.fill(selector,value);
const select=(page,selector,value)=>page.locator?page.locator(selector).selectOption(value):page.select(selector,value);
const front=page=>page.bringToFront?page.bringToFront():page.front();

export async function runPassiveBreakUpgrade(e,backend,kind) {
  assert.ok(passivePomodoroUpgradeKinds.includes(kind));
  const auto=kind.endsWith('-auto'),ready=kind===passiveReadyKind,urls=backend.urls;
  const evidence={scenario:'67-passive-'+kind,scope:ready?'native development-package replacement in established ready state':'native development-package replacement during original break',
    baseline:e.upgradeBaseline.receipt,stage:'seed',gates:[],phaseWaits:[]};
  let installed=false;
  const navigate=async(keeper,label,url,reason=null,record=true)=>{
    const gate={label,url,reason,startedAt:Date.now(),requests:[]};
    if(record)evidence.gates.push(gate);else evidence.preflight=gate;
    try {await backend.navigate(keeper,url);gate.finalUrl=await backend.url(keeper);}
    finally {gate.finishedAt=Date.now();gate.requests=backend.requests().filter(r=>r.url===url);}
    assertPassiveNavigation(gate,backend.blockedBase,reason);return gate;
  };
  const blank=keeper=>backend.navigate(keeper,'about:blank');
  const waitForPhase=async(keeper,index,name,deadline)=>{
    evidence.stage='await native '+name+' #'+(index+1);
    const entry={name,deadline,views:await backend.assertNoViews(keeper)};
    evidence.phaseWaits.push(entry);
    const events=await upgradeUntil(backend.phaseAlarms,events=>events.length>index,
      evidence.stage,Math.max(0,deadline-Date.now())+15000);
    assert.equal(events.length,index+1,'exact native phase callback count');
    entry.delivery=assertNaturalAlarm([events[index]],evidence.work.id,name,deadline);
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,deadline-Date.now())+2000));
  };
  try {
    await e.seed({pro:true,rules:[rule(901,urls.basic,'always'),rule(902,urls.firstPro,'daily_limit')],usage:{'902:general':45},showNotifications:false});
    const options=await e.openOptions();await e.reconcile(options);
    await options.evaluate(async token=>{
      await (globalThis.browser||chrome).storage.local.set({__bdUpgradeToken:token});
    },randomUUID());
    const keeper=await e.newPage('about:blank');await front(keeper);
    await navigate(keeper,'preflight',urls.preflight,null,false);await blank(keeper);
    const popup=await e.openPopup();await front(popup);
    await upgradeUntil(()=>popup.evaluate(readFocusActionReadiness,'start'),v=>v.ready,'previous Start ready');
    await select(popup,'#focus-cycle-type','pomodoro');
    await fill(popup,'#focus-duration','1');await fill(popup,'#pomodoro-breakMinutes','1');await fill(popup,'#pomodoro-rounds','2');
    if(auto)await click(popup,'#pomodoro-autoContinue');
    await click(popup,'#start-focus-btn');
    await upgradeUntil(()=>popup.evaluate(readFocusActionReadiness,'stop'),v=>v.ready,'previous Start acknowledged');
    await front(keeper);
    evidence.work=await upgradeUntil(()=>options.evaluate(passiveSnapshot),v=>v.focusSession.focusActive&&
      v.dnr.length===2&&reasons(v).every(reason=>reason==='focus')&&
      v.alarms.some(a=>a.name===workAlarm&&a.scheduledTime===v.focusSession.focusEndTime),
      'previous work and native DNR committed');
    assertInitialWork(evidence.work,auto);
    evidence.native={before:await backend.identity()};
    await backend.closeViews(keeper);
    await backend.installObserver();installed=true;
    evidence.stage='old work first HTTP';
    const first=await navigate(keeper,'work-before',urls.firstPro,'focus');
    const workEnd=evidence.work.focusSession.focusEndTime,breakEnd=workEnd+minute;
    assert.ok(first.finishedAt<workEnd);await blank(keeper);
    await waitForPhase(keeper,0,workAlarm,workEnd);
    evidence.stage='old break HTTP';
    await navigate(keeper,'break-before-allowed',urls.workAllowed);
    await navigate(keeper,'break-before-basic',urls.workBasic,'always');
    evidence.before=await keeper.evaluate(passiveSnapshot);
    assertBreakState(evidence.work,evidence.before,'5.7.12');
    await blank(keeper);
    if(ready){
      evidence.breakBefore=evidence.before;
      await waitForPhase(keeper,1,breakAlarm,breakEnd);
      evidence.stage='old ready HTTP before replacement';
      const gate=await navigate(keeper,'ready-before-allowed',urls.readyAllowed);
      await navigate(keeper,'ready-before-basic',urls.readyBasic,'always');
      evidence.before=await keeper.evaluate(passiveSnapshot);
      assertAfterBreak(evidence.work,evidence.before,false,gate.startedAt,'5.7.12');
      await blank(keeper);
    }else assert.ok(breakEnd-Date.now()>35000,'enough original break remains before replacement');
    await backend.assertNoViews(keeper);
    assert.equal(evidence.before.settings.showNotifications,false,'opt-out still set before replacement');
    evidence.stage=ready?'native replacement while ready':'native replacement during original break';
    evidence.updateStartedAt=Date.now();await backend.update();
    evidence.events=await upgradeUntil(backend.events,events=>events.length>0,'native version-update event');
    assertUpdateReceipt(evidence.events,evidence.before.id,evidence.before.version);
    evidence.receiptObservedAt=Date.now();
    evidence.preGateViews=await backend.assertNoViews(keeper);
    if(ready){
      evidence.stage='first matching HTTP while inherited ready';
      await navigate(keeper,'ready-update-first-basic',urls.readyUpdateBasic,'always');
      await navigate(keeper,'ready-update-allowed',urls.readyUpdateAllowed);
      await navigate(keeper,'ready-update-probe-basic',urls.readyUpdateProbe,'always');
      evidence.firstProbeAt=Date.now();evidence.afterUpdate=await keeper.evaluate(passiveSnapshot);
      assertAfterBreak(evidence.work,evidence.afterUpdate,false,0);
      assert.deepEqual(evidence.afterUpdate.pomodoroSession,evidence.before.pomodoroSession);
      await blank(keeper);
      evidence.stage='passive ready hold before first Popup';
      evidence.holdViews=await backend.assertNoViews(keeper);
      evidence.holdStartedAt=Date.now();
      const holdEnd=evidence.holdStartedAt+READY_HOLD_MS;
      while(Date.now()<holdEnd)await new Promise(resolve=>setTimeout(resolve,holdEnd-Date.now()));
      evidence.holdAlarms=await backend.phaseAlarms();assert.equal(evidence.holdAlarms.length,2);
      await navigate(keeper,'ready-hold-allowed',urls.readyHoldAllowed);
      await navigate(keeper,'ready-hold-basic',urls.readyHoldBasic,'always');
      evidence.afterHold=await keeper.evaluate(passiveSnapshot);
      assertAfterBreak(evidence.work,evidence.afterHold,false,0);
      await blank(keeper);await backend.assertNoViews(keeper);
      evidence.stage='first new Popup ready and manual continuation';
      const action=evidence.action={popupOpenedAt:Date.now()};
      const fresh=await e.openPopup();await front(fresh);
      action.firstPopup=await upgradeUntil(()=>fresh.evaluate(readReadyContinuation),v=>v.ready,'first new ready Popup');
      assertReadyPopup(action.firstPopup);
      evidence.beforeClick=await fresh.evaluate(passiveSnapshot);assertAfterBreak(evidence.work,evidence.beforeClick,false,0);
      action.clickStartedAt=Date.now();await click(fresh,'#pomodoro-next');
      action.acknowledgement=await upgradeUntil(()=>fresh.evaluate(readFocusActionReadiness,'stop'),v=>v.ready,'manual continue acknowledged');
      action.acknowledgedAt=Date.now();
      await front(keeper);await backend.closeViews(keeper);
      await backend.assertNoViews(keeper);
      evidence.stage='first HTTP after manual continue';
      const gate=await navigate(keeper,'manual-work-focus',urls.manualWorkFocus,'focus');
      await navigate(keeper,'manual-work-basic',urls.manualWorkBasic,'focus');
      evidence.next=await keeper.evaluate(passiveSnapshot);
      assertManualWork(evidence.work,evidence.next,action.clickStartedAt,gate.startedAt);
      // Replay only AFTER real UI acknowledgement and independent HTTP/state.
      // A stale ready command must not replace the now active work deadline.
      evidence.stage='stale ready command rejected';
      action.replayed={id:evidence.before.pomodoroSession.id,completedRounds:1,phase:'ready'};
      action.replayStartedAt=Date.now();
      action.replayReply=await keeper.evaluate(replayReadyContinuation,action.replayed);
      evidence.afterReplay=await keeper.evaluate(passiveSnapshot);
      assertReplayUnchanged(evidence.work,evidence.next,evidence.afterReplay,action.replayReply);
      await blank(keeper);
      await waitForPhase(keeper,2,workAlarm,evidence.next.focusSession.focusEndTime);
      evidence.stage='manual second round natural completion';
      await navigate(keeper,'cycle-done-allowed',urls.cycleDoneAllowed);
      await navigate(keeper,'cycle-done-basic',urls.cycleDoneBasic,'always');
      evidence.after=await keeper.evaluate(passiveSnapshot);
      assertAutoFinished(evidence.work,evidence.next,evidence.after);
      await blank(keeper);
    }else{
      assert.ok(Date.now()<breakEnd,'update applied in original break');
      evidence.stage='first matching HTTP during inherited break';
      await navigate(keeper,'update-first-basic',urls.breakUpdateBasic,'always');
      await navigate(keeper,'update-allowed',urls.breakUpdateAllowed);
      await navigate(keeper,'update-probe-basic',urls.breakUpdateProbe,'always');
      // No fresh Popup/Options or worker acquisition. Only read the document
      // naturally reached by the third independent navigation.
      evidence.firstProbeAt=Date.now();evidence.afterUpdate=await keeper.evaluate(passiveSnapshot);
      assertBreakState(evidence.work,evidence.afterUpdate,expectedVersion);
      assert.deepEqual(evidence.afterUpdate.pomodoroSession,evidence.before.pomodoroSession);
      await blank(keeper);
      await waitForPhase(keeper,1,breakAlarm,breakEnd);
      evidence.stage=auto?'automatic second work HTTP':'manual ready HTTP';
      const nextFirst=await navigate(keeper,'after-break-focus-host',urls.readyAllowed,auto?'focus':null);
      await navigate(keeper,'after-break-basic',urls.readyBasic,auto?'focus':'always');
      evidence.next=await keeper.evaluate(passiveSnapshot);
      assertAfterBreak(evidence.work,evidence.next,auto,nextFirst.startedAt);
      await blank(keeper);
      if(auto){
        await waitForPhase(keeper,2,workAlarm,evidence.next.focusSession.focusEndTime);
        evidence.stage='completed automatic cycle HTTP';
        await navigate(keeper,'cycle-done-allowed',urls.cycleDoneAllowed);
        await navigate(keeper,'cycle-done-basic',urls.cycleDoneBasic,'always');
        evidence.after=await keeper.evaluate(passiveSnapshot);
        assertAutoFinished(evidence.work,evidence.next,evidence.after);
        await blank(keeper);
      }else evidence.after=evidence.next;
    }
    await backend.assertNoViews(keeper);
    evidence.alarms=await backend.phaseAlarms();
    evidence.native.after=await backend.identity();
    evidence.finalAlarms=await backend.phaseAlarms();
    evidence.events=await backend.events();
    evidence.network=backend.requests();
    if(ready)assertReadyUpgradeEvidence(evidence,backend.blockedBase);
    else assertBreakUpgradeEvidence(evidence,backend.blockedBase,auto);
    evidence.stage='complete';
  }finally{
    evidence.network=backend.requests();
    try {await backend.evidence(evidence);}finally{if(installed)await backend.removeObserver?.();}
  }
}

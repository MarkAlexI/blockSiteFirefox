import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { upgradeUntil } from './version-upgrade.mjs';
import { readFocusActionReadiness } from './focus-action-readiness.mjs';
import { expectedVersion } from './target-version.mjs';

export function passiveUrls(port='', token=randomUUID()) {
  const url=(host,phase)=>`http://passive-upgrade-${host}.bd-e2e.test${port?':'+port:''}/${phase}-${token}`;
  return {firstFree:url('basic','first'),firstPro:url('focus','first'),
    preflight:url('focus','before-focus'),basic:url('basic','basic'),control:url('control','allowed'),
    workAllowed:url('focus','after-work'),workBasic:url('basic','after-work'),
    readyAllowed:url('focus','after-break'),readyBasic:url('basic','after-break'),
    breakUpdateBasic:url('basic','break-update-first'),breakUpdateAllowed:url('focus','break-update-allowed'),
    breakUpdateProbe:url('basic','break-update-probe'),cycleDoneAllowed:url('focus','cycle-done'),
    cycleDoneBasic:url('basic','cycle-done'),
    readyUpdateBasic:url('basic','ready-update-first'),readyUpdateAllowed:url('focus','ready-update-allowed'),
    readyUpdateProbe:url('basic','ready-update-probe'),readyHoldAllowed:url('focus','ready-hold'),
    readyHoldBasic:url('basic','ready-hold'),manualWorkFocus:url('focus','manual-work'),
    manualWorkBasic:url('basic','manual-work')};
}

// Actual HTTP origin, not route.fulfill or a URL-only redirect assertion.
export async function createPassiveUpgradeOrigin() {
  const requests=[];
  let urls;
  const server=createServer((req,res)=>{
    const url=new URL(req.url,`http://${req.headers.host}`).href;
    const status=Object.values(urls).includes(url)?200:404;
    requests.push({url,method:req.method,status,at:Date.now()});
    res.writeHead(status,{'content-type':'text/html','cache-control':'no-store'});
    res.end('<!doctype html><title>Passive upgrade origin</title>');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  urls=passiveUrls(server.address().port);
  return {urls,requests,owns:url=>Object.values(urls).includes(url.href),close:async()=>{
    const closed=once(server,'close');server.close();server.closeAllConnections();await closed;
  }};
}

export function assertUpdateReceipt(events,id,previousVersion) {
  assert.deepEqual(events.map(e=>e.details),[{reason:'update',previousVersion}]);
  assert.ok(events.every(e=>e.extensionId===id&&Number.isFinite(e.at)));
}

export function assertPassiveNavigation(observation,blockedBase,reason=null,expectedRule=new URL(observation.url).hostname) {
  const {url,finalUrl,requests}=observation;
  const hits=requests.filter(r=>r.url===url);
  if(reason) {
    const final=new URL(finalUrl),base=new URL(blockedBase);
    assert.equal(final.protocol,base.protocol);
    assert.equal(final.host,base.host);
    assert.equal(final.pathname,'/blocked.html');
    assert.equal(final.searchParams.get('reason'),reason);
    assert.equal(final.searchParams.get('url'),expectedRule,'matching rule, not another block');
    assert.equal(hits.length,0,'a redirect must not conceal any first matching origin request');
  } else {
    assert.equal(finalUrl,url,'allowed navigation must reach its actual origin');
    assert.deepEqual(hits.map(r=>[r.method,r.status]),[['GET',200]],'positive HTTP control');
  }
}

export async function passiveSnapshot() {
  // Self-contained for Playwright/BiDi serialization.
  const api=globalThis.browser||globalThis.chrome;
  const local=await api.storage.local.get(['rules','ruleLists','activeRuleListId','rulesGeneration',
    'ruleRevisions','ruleListRevisions','focusSession','pomodoroSession','dailyRuleUsage',
    'pendingDailyUsageRemaps','statistics','__bdUpgradeToken']);
  const sync=await api.storage.sync.get(['credentials','settings']);
  return {...local,...sync,id:api.runtime.id,version:api.runtime.getManifest().version,
    alarms:await api.alarms.getAll(),dnr:(await api.declarativeNetRequest.getDynamicRules()).sort((a,b)=>a.id-b.id),now:Date.now()};
}

export function assertPassiveIdentity(before,after,native) {
  assert.equal(before.version,'5.7.12');assert.equal(after.version,expectedVersion);
  assert.equal(before.settings.showNotifications,false,'passive upgrade requires an existing opt-out');
  assert.equal(after.settings.showNotifications,false,'update notification opt-out survives');
  assert.equal(before.id,after.id);assert.equal(native.before.id,before.id);assert.equal(native.after.id,after.id);
  assert.equal(native.before.version,before.version);assert.equal(native.after.version,after.version);
  assert.ok(Number.isInteger(native.before.pid)&&native.before.pid>0);
  assert.equal(native.before.pid,native.after.pid);assert.equal(native.before.profile,native.after.profile);
  if(native.before.installDate!==undefined)assert.equal(native.before.installDate,native.after.installDate);
  if(native.after.temporary!==undefined)assert.equal(native.after.temporary,false);
  assert.ok(before.__bdUpgradeToken);
}

export function assertPassiveState(before,after,native,kind) {
  const pro=kind==='pro-pomodoro';
  assertPassiveIdentity(before,after,native);
  assert.equal(before.credentials.isPro,pro);
  for(const key of ['credentials','settings','rules','ruleLists','activeRuleListId','rulesGeneration',
    'ruleRevisions','ruleListRevisions','focusSession','pomodoroSession','pendingDailyUsageRemaps','__bdUpgradeToken','dnr']) {
    assert.deepEqual(after[key],before[key],key+' survives the update');
  }
  assert.ok(before.__bdUpgradeToken);
  assert.equal(before.focusSession.focusActive,true);
  const deadline=before.focusSession.focusEndTime;
  assert.ok(deadline>after.now,'still within the original work interval');
  for(const state of [before,after]) {
    assert.equal(state.alarms.find(a=>a.name==='end_focus_session')?.scheduledTime,deadline);
    assert.deepEqual(state.dnr.map(r=>r.id),pro?[901,902]:[901]);
    for(const r of state.dnr)assert.equal(new URL(r.action.redirect.url).searchParams.get('reason'),'focus');
  }
  if(pro) {
    const cycle=before.pomodoroSession;
    assert.ok(cycle?.id);assert.equal(cycle.phase,'work');assert.equal(cycle.phaseEndTime,deadline);
    assert.equal(cycle.completedRounds,0);assert.equal(cycle.workMinutes,5);
    assert.equal(cycle.breakMinutes,1);
    assert.ok(before.dailyRuleUsage.usageSeconds['902:general']>=45&&before.dailyRuleUsage.usageSeconds['902:general']<600);
  } else assert.ok(!before.pomodoroSession);
  assert.deepEqual(after.dailyRuleUsage.usageSeconds,before.dailyRuleUsage.usageSeconds);
  assert.equal(after.dailyRuleUsage.date,before.dailyRuleUsage.date);
  assert.equal(after.statistics?.successfulFocusSessions??0,before.statistics?.successfulFocusSessions??0);
}

export const NATURAL_ALARMS=['end_focus_session','pomodoro_break_end'];
export const passiveKinds=['free-focus','pro-pomodoro','pro-focus-natural','pro-pomodoro-natural'];
const naturalKind=kind=>kind.endsWith('-natural');
const pomodoroKind=kind=>kind.includes('pomodoro');

// Only browser/parent-process activity is sampled while waiting. The real
// inherited deadline, not a test-written clock or storage value, is the oracle.
export function assertNaturalAlarm(alarms,id,name,deadline) {
  const matches=alarms.filter(event=>event.alarm.name===name);
  assert.equal(matches.length,1,'one native delivery: '+name);
  const [event]=matches;
  assert.equal(event.extensionId,id);
  assert.deepEqual(event.alarm,{name,scheduledTime:deadline});
  assert.ok(Number.isFinite(event.at)&&event.at>=deadline-1000,'no premature completion alarm');
  assert.ok(event.at<=deadline+15000,'native delivery within deadline tolerance');
  return event;
}

export function assertNaturalPassiveState(before,after,native,kind,phases,alarms) {
  assertPassiveIdentity(before,after,native);
  const pomodoro=pomodoroKind(kind),deadline=before.focusSession.focusEndTime;
  assert.ok(naturalKind(kind));
  assert.equal(before.credentials.isPro,true);
  assert.equal(before.focusSession.focusActive,true);
  assert.equal(before.focusSession.isHardcore,false);
  assert.equal(before.focusSession.focusMode,'blacklist');
  assert.deepEqual(before.dnr.map(rule=>rule.id),[901,902]);
  for(const rule of before.dnr)assert.equal(new URL(rule.action.redirect.url).searchParams.get('reason'),'focus');
  assert.equal(before.alarms.find(alarm=>alarm.name===NATURAL_ALARMS[0])?.scheduledTime,deadline);
  for(const key of ['credentials','settings','rules','ruleLists','activeRuleListId','rulesGeneration',
    'ruleRevisions','ruleListRevisions','pendingDailyUsageRemaps','__bdUpgradeToken']) {
    assert.deepEqual(after[key],before[key],key+' survives the update and natural completion');
  }
  const expected=[{name:NATURAL_ALARMS[0],deadline},...(pomodoro?
    [{name:NATURAL_ALARMS[1],deadline:deadline+60000}]:[])];
  assert.equal(alarms.length,expected.length,'no extra phase callbacks');
  assert.equal(phases.length,expected.length);
  for(let i=0;i<expected.length;i++){
    const {name,deadline}=expected[i],phase=phases[i];
    const event=assertNaturalAlarm(alarms,before.id,name,deadline);
    assert.equal(phase.name,name);
    assert.equal(phase.deadline,deadline);
    assert.deepEqual(phase.delivery,event);
    assert.ok(phase.allowed.startedAt>=Math.max(deadline,event.at),'HTTP gate follows native deadline');
    assert.ok(phase.basic.startedAt>=phase.allowed.finishedAt);
    assert.ok(phase.blankAt>=phase.basic.finishedAt);
    assert.ok(phase.blankAt<deadline+60000,'both HTTP gates observe this phase, not a later one');
    assert.ok(after.now>=phase.basic.finishedAt,'snapshot follows all independent HTTP gates');
  }
  assert.equal(after.focusSession.focusActive,false);
  assert.equal(after.alarms.some(alarm=>NATURAL_ALARMS.includes(alarm.name)),false);
  const basic=structuredClone(before.dnr[0]);
  // Priorities are compacted when the Daily rule leaves the dynamic set.
  basic.priority=100;
  const redirect=new URL(basic.action.redirect.url);
  redirect.searchParams.set('reason','always');basic.action.redirect.url=redirect.href;
  assert.deepEqual(after.dnr,[basic],'the original Basic rule survives; below-limit Daily protection is released');
  if(pomodoro){
    const cycle=before.pomodoroSession;
    assert.ok(cycle?.id);
    assert.equal(cycle.phase,'work');assert.equal(cycle.phaseEndTime,deadline);
    assert.equal(cycle.completedRounds,0);assert.equal(cycle.workMinutes,1);
    assert.equal(cycle.breakMinutes,1);assert.equal(cycle.rounds,2);
    assert.equal(cycle.autoContinue,false);assert.equal(cycle.isHardcore,false);
    assert.equal(before.focusSession.pomodoroId,cycle.id);
    assert.deepEqual(after.pomodoroSession,{...cycle,phase:'ready',phaseEndTime:0,completedRounds:1});
  }else{
    assert.ok(!before.pomodoroSession);assert.ok(!after.pomodoroSession);
  }
  assert.equal(after.statistics?.successfulFocusSessions??0,(before.statistics?.successfulFocusSessions??0)+1,
    'exactly one completed work interval; break completion is not another Focus session');
  assert.equal(after.dailyRuleUsage.date,before.dailyRuleUsage.date);
  const key='902:general',usageBefore=before.dailyRuleUsage.usageSeconds[key],
    usageAfter=after.dailyRuleUsage.usageSeconds[key];
  assert.ok(usageBefore>=45&&usageBefore<600);
  // Only brief, measured post-work foreground requests to this origin can
  // spend additional budget. Preserve the previously spent assignment time.
  const visitMs=phases.reduce((sum,phase)=>sum+phase.blankAt-phase.allowed.startedAt,0);
  assert.ok(usageAfter>=usageBefore&&usageAfter<=usageBefore+Math.ceil(visitMs/1000)+1&&usageAfter<600,
    'Daily Limit spent budget cannot reset or charge idle minutes');
  const otherUsage=state=>Object.fromEntries(Object.entries(state.dailyRuleUsage.usageSeconds).filter(([id])=>id!==key));
  assert.deepEqual(otherUsage(after),otherUsage(before));
}

const rule=(id,url,mode)=>({id,blockURL:new URL(url).hostname,redirectURL:'',category:'social',
  isWhitelist:false,assignments:[{listId:'general',disabledByUser:false,blockingMode:mode,schedule:null,
    dailyLimit:mode==='daily_limit'?{minutes:10}:null}]});
// Serialized into the previous Options page. Unlike rules:activateList, this
// is a Free operation and commits the seeded disabled Basic rule normally.
export async function enableFreeBasicRule(ruleId) {
  const api=globalThis.browser||globalThis.chrome;
  const {credentials}=await api.storage.sync.get('credentials');
  const {rules,rulesGeneration,ruleRevisions}=await api.storage.local.get(['rules','rulesGeneration','ruleRevisions']);
  const assignment=rules.find(rule=>rule.id===ruleId)?.assignments.find(a=>a.listId==='general');
  if(credentials?.isPro!==false||credentials?.isLegacyUser!==false||
    assignment?.disabledByUser!==true||assignment.blockingMode!=='always') {
    throw new Error('expected a disabled Free Basic rule before enabling it');
  }
  return api.runtime.sendMessage({type:'rules:toggle',payload:{ruleId,listId:'general',
    expectedGeneration:rulesGeneration??null,expectedRevision:ruleRevisions?.[ruleId]??null}});
}

const click=(page,selector)=>page.locator?page.locator(selector).click():page.click(selector);
const fill=(page,selector,value)=>page.locator?page.locator(selector).fill(value):page.fill(selector,value);
const select=(page,selector,value)=>page.locator?page.locator(selector).selectOption(value):page.select(selector,value);
const front=page=>page.bringToFront?page.bringToFront():page.front();

// Deliberately separate from retained-view scenario 67. No extension view,
// background evaluation, health message or reconciliation between update and
// the first matching navigation. The block page may naturally run afterwards.
export async function runPassiveUpgrade(e,backend,kind) {
  assert.ok(passiveKinds.includes(kind));
  const pro=kind!=='free-focus',natural=naturalKind(kind),pomodoro=pomodoroKind(kind),urls=backend.urls;
  const evidence={scenario:'67-passive-'+kind,baseline:e.upgradeBaseline.receipt,
    scope:'native development-package replacement; not automatic or signed store update',stage:'seed',navigations:[]};
  let installedObserver=false;
  const navigate=async (keeper,url,reason)=>{
    const observation={url,startedAt:Date.now(),requests:[]};
    evidence.navigations.push(observation);
    try {await backend.navigate(keeper,url);observation.finalUrl=await backend.url(keeper);}
    finally {observation.finishedAt=Date.now();observation.requests=backend.requests().filter(r=>r.url===url);}
    assertPassiveNavigation(observation,backend.blockedBase,reason);
    return observation;
  };
  try {
    const rules=[rule(901,urls.basic,'always'),...(pro?[rule(902,urls.firstPro,'daily_limit')]:[])];
    // Paid profiles can reconcile via list activation. Free cannot, even
    // for General. Start with a disabled Basic rule and enable it through
    // the supported Free rules intent before starting the real Focus UI.
    if(!pro) rules[0].assignments[0].disabledByUser=true;
    // Minor releases can legitimately open What's New. Model a user who
    // already opted out, rather than closing or ignoring a new extension view.
    await e.seed({pro,rules,usage:pro?{'902:general':45}:{},showNotifications:false});
    const options=await e.openOptions();
    if(pro) await e.reconcile(options);
    else {
      evidence.stage='enable Free Basic rule before Focus';
      const reply=await options.evaluate(enableFreeBasicRule,901);
      assert.equal(reply.success,true,JSON.stringify(reply));
      assert.equal(reply.syncPending,false,'Free Basic protection committed');
      assert.equal(reply.assignment?.disabledByUser,false);
      evidence.freeBasicBeforeFocus=await options.evaluate(passiveSnapshot);
      const state=evidence.freeBasicBeforeFocus;
      assert.equal(state.focusSession.focusActive,false);
      assert.equal(state.credentials.isPro,false);
      assert.deepEqual(state.dnr.map(rule=>rule.id),[901]);
      const target=new URL(state.dnr[0].action.redirect.url);
      assert.equal(target.searchParams.get('reason'),'always');
      assert.equal(target.searchParams.get('url'),new URL(urls.basic).hostname);
    }
    await options.evaluate(async token=>{
      await (globalThis.browser||chrome).storage.local.set({__bdUpgradeToken:token});
    },randomUUID());
    const keeper=await e.newPage('about:blank');await front(keeper);
    if(pro) {
      evidence.stage='pre-Focus HTTP positive control';
      await navigate(keeper,urls.preflight);
      await backend.navigate(keeper,'about:blank');
    }
    const popup=await e.openPopup();await front(popup);
    await upgradeUntil(()=>popup.evaluate(readFocusActionReadiness,'start'),v=>v.ready,'previous Start ready');
    await select(popup,'#focus-cycle-type',pomodoro?'pomodoro':'single');
    if(pro) await fill(popup,'#focus-duration',natural?'1':'5');
    if(pomodoro) {
      await fill(popup,'#pomodoro-breakMinutes','1');
      await fill(popup,'#pomodoro-rounds','2');
    }
    await click(popup,'#start-focus-btn');
    await upgradeUntil(()=>popup.evaluate(readFocusActionReadiness,'stop'),v=>v.ready,'previous Start acknowledged');
    await front(keeper);
    evidence.before=await upgradeUntil(()=>options.evaluate(passiveSnapshot),v=>v.focusSession.focusActive&&
      v.dnr.length===(pro?2:1)&&v.dnr.every(r=>new URL(r.action.redirect.url).searchParams.get('reason')==='focus')&&
      v.alarms.some(a=>a.name==='end_focus_session'&&a.scheduledTime===v.focusSession.focusEndTime),
    'previous Focus work and native rules committed');
    assert.equal(evidence.before.settings.showNotifications,false,'old version has update notifications disabled');
    const duration=natural?1:pro?5:25;
    assert.ok(evidence.before.focusSession.focusEndTime-evidence.before.now>(natural?45000:duration*60000-60000)&&
      evidence.before.focusSession.focusEndTime-evidence.before.now<=duration*60000,'actual UI duration, no clock edits');
    evidence.native={before:await backend.identity()};
    await backend.closeViews(keeper);
    await backend.installObserver();installedObserver=true;
    evidence.stage='native replacement with only a non-extension tab';
    evidence.updateStartedAt=Date.now();
    await backend.update();
    evidence.events=await upgradeUntil(backend.events,events=>events.length>0,'native version-update event');
    assertUpdateReceipt(evidence.events,evidence.before.id,evidence.before.version);
    evidence.receiptObservedAt=Date.now();
    // Browser tab inventory only; do not execute any extension document.
    evidence.preGateViews=await backend.assertNoViews(keeper);
    // The first matching navigation uses a never-before-requested URL. No
    // retries, UI probes or worker evaluation are allowed before this gate.
    evidence.stage='first matching native HTTP navigation';
    const first=await navigate(keeper,pro?urls.firstPro:urls.firstFree,'focus');
    assert.ok(first.startedAt>=evidence.receiptObservedAt);
    assert.ok(first.finishedAt<evidence.before.focusSession.focusEndTime);
    evidence.stage='allowed HTTP control';
    await navigate(keeper,urls.control);
    // The first gate already ran; a Basic-only check is now supplementary.
    if(pro) {
      await navigate(keeper,urls.basic,'focus');
      await backend.navigate(keeper,'about:blank');
    }
    if(natural) {
      const deadline=evidence.before.focusSession.focusEndTime;
      assert.ok(Date.now()<deadline,'initial HTTP gates completed during the inherited work interval');
      const boundaries=[{name:NATURAL_ALARMS[0],deadline,allowed:urls.workAllowed,basic:urls.workBasic},
        ...(pomodoro?[{name:NATURAL_ALARMS[1],deadline:deadline+60000,allowed:urls.readyAllowed,basic:urls.readyBasic}]:[])];
      evidence.phases=[];
      for(const boundary of boundaries){
        evidence.stage='await native '+boundary.name;
        const phase={name:boundary.name,deadline:boundary.deadline,views:await backend.assertNoViews(keeper)};
        evidence.phases.push(phase);
        const alarms=await upgradeUntil(backend.phaseAlarms,events=>events.some(event=>event.alarm.name===boundary.name),
          'native '+boundary.name,Math.max(0,boundary.deadline-Date.now())+15000);
        phase.delivery=assertNaturalAlarm(alarms,evidence.before.id,boundary.name,boundary.deadline);
        // Callback delivery precedes asynchronous storage/DNR reconciliation.
        // Allow a fixed 2s settle, then ONE real HTTP observation; never retry
        // a failed navigation or open a view to repair a phase.
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,boundary.deadline-Date.now())+2000));
        evidence.stage='HTTP after '+boundary.name;
        phase.allowed=await navigate(keeper,boundary.allowed);
        phase.basic=await navigate(keeper,boundary.basic,'always');
        if(boundary===boundaries.at(-1)){
          // Use the naturally reached block document, not a new Popup.
          // Opening Popup on Firefox could reconcile an overdue cycle and
          // hide a missing native ready transition. No UI intent is sent.
          evidence.stage='read-only state in the final native block document';
          evidence.phaseAlarms=await backend.phaseAlarms();
          evidence.firstProbeAt=Date.now();
          evidence.after=await keeper.evaluate(passiveSnapshot);
        }
        await backend.navigate(keeper,'about:blank');
        phase.blankAt=Date.now();
      }
      evidence.postGateBlankViews=await backend.assertNoViews(keeper);
    }else{
      evidence.stage='post-gate read-only state';
      evidence.firstProbeAt=Date.now();
      evidence.after=await backend.snapshot();
    }
    evidence.native.after=await backend.identity();
    if(natural) {
      evidence.finalPhaseAlarms=await backend.phaseAlarms();
      assert.deepEqual(evidence.finalPhaseAlarms,evidence.phaseAlarms,'no phase callback caused by the final probe');
      assertNaturalPassiveState(evidence.before,evidence.after,evidence.native,kind,evidence.phases,evidence.phaseAlarms);
      for(const phase of evidence.phases){
        assertPassiveNavigation({...phase.allowed,requests:backend.requests()},backend.blockedBase);
        assertPassiveNavigation({...phase.basic,requests:backend.requests()},backend.blockedBase,'always');
      }
    }else assertPassiveState(evidence.before,evidence.after,evidence.native,kind);
    evidence.events=await backend.events();
    assertUpdateReceipt(evidence.events,evidence.before.id,evidence.before.version);
    // Also catch late requests for the first URL, not just the initial sample.
    assertPassiveNavigation({...first,requests:backend.requests()},backend.blockedBase,'focus');
    evidence.stage='complete';
  } finally {
    evidence.network=backend.requests();
    try {await backend.evidence(evidence);}finally{if(installedObserver)await backend.removeObserver?.();}
  }
}

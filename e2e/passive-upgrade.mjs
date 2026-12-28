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
    preflight:url('focus','before-focus'),basic:url('basic','basic'),control:url('control','allowed')};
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

export function assertPassiveNavigation(observation,blockedBase,reason=null) {
  const {url,finalUrl,requests}=observation;
  const hits=requests.filter(r=>r.url===url);
  if(reason) {
    const final=new URL(finalUrl),base=new URL(blockedBase);
    assert.equal(final.protocol,base.protocol);
    assert.equal(final.host,base.host);
    assert.equal(final.pathname,'/blocked.html');
    assert.equal(final.searchParams.get('reason'),reason);
    assert.equal(final.searchParams.get('url'),new URL(url).hostname,'matching rule, not another block');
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

export function assertPassiveState(before,after,native,kind) {
  const pro=kind==='pro-pomodoro';
  assert.equal(before.version,'5.7.12');assert.equal(after.version,expectedVersion);
  assert.equal(before.id,after.id);assert.equal(native.before.id,before.id);assert.equal(native.after.id,after.id);
  assert.equal(native.before.version,before.version);assert.equal(native.after.version,after.version);
  assert.ok(Number.isInteger(native.before.pid)&&native.before.pid>0);
  assert.equal(native.before.pid,native.after.pid);assert.equal(native.before.profile,native.after.profile);
  if(native.before.installDate!==undefined)assert.equal(native.before.installDate,native.after.installDate);
  if(native.after.temporary!==undefined)assert.equal(native.after.temporary,false);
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
  assert.ok(['free-focus','pro-pomodoro'].includes(kind));
  const pro=kind==='pro-pomodoro',urls=backend.urls;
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
    await e.seed({pro,rules,usage:pro?{'902:general':45}:{}});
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
    await select(popup,'#focus-cycle-type',pro?'pomodoro':'single');
    if(pro) {
      await fill(popup,'#focus-duration','5');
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
    const duration=pro?5:25;
    assert.ok(evidence.before.focusSession.focusEndTime-evidence.before.now>duration*60000-60000&&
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
    evidence.stage='post-gate read-only state';
    evidence.firstProbeAt=Date.now();
    evidence.after=await backend.snapshot();
    evidence.native.after=await backend.identity();
    assertPassiveState(evidence.before,evidence.after,evidence.native,kind);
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

import { defaultExpectedVersion } from './target-version.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {peerNames,peerCases,peerUrl} from './dnr-peers-fixture.mjs';
import {requirePriorityUsage} from './dnr-priority-evidence.mjs';

const stripHash=value=>{const url=new URL(value);url.hash='';return url.href;};
const list=value=>value==null?null:value.split(',').map(part=>part.trim());
const other=name=>name==='a'?'b':'a';
const controls=['block-a-allow-b','redirect-a-redirect-b-high','headers-set-set'];

export function requirePeerOutcome(entry,recent,step,hits,engine='chromium') {
  assert.ok(['chromium','firefox'].includes(engine));
  let result='probe',peer=null,headers=['base'];
  if(step.name==='without-winner') {
    const disabled=entry.key==='block-a-allow-b'?'a':recent;assert.equal(step.disabled,disabled);
    if(entry.key==='redirect-a-redirect-b-high'){result='landing';peer=other(recent);}
    else if(entry.key==='headers-set-set')headers=[other(recent)];
    else assert.equal(entry.key,'block-a-allow-b');
  } else if(step.name!=='cleanup') {
    assert.equal(step.name,'both');assert.equal(step.disabled,null);
    if(['block-a-allow-b','allow-a-block-b','block-a-redirect-b','redirect-a-block-b','inherited-a-block-b','block-a-inherited-b'].includes(entry.key))result='block';
    else if(['redirect-a-allow-b','allow-a-redirect-b','redirect-a-redirect-b-high','redirect-a-high-redirect-b'].includes(entry.key)) {
      result='landing';peer=entry.key==='redirect-a-allow-b'?'a':entry.key==='allow-a-redirect-b'?'b':recent;
    }else if(entry.key==='headers-set-set')headers=[recent];
    // Pinned Firefox 128/158 ModifyHeadersBase requires the same ruleManager
    // for every later append, even after append. Chrome permits another
    // extension's later append. Keep these outcomes distinct and strict.
    else if(entry.key==='headers-append-append')headers=engine==='firefox'?['base',recent]:['base',recent,other(recent)];
    else if(entry.key==='headers-set-append')headers=recent==='a'?['a']:['base','b'];
    else if(entry.key==='headers-remove-set')headers=recent==='a'?null:['b'];
    else assert.equal(entry.key,'allow-a-allow-b');
  }
  const response=step.response;
  if(result==='block') {
    assert.equal(response.ok,false,`${entry.key} must be blocked by the other extension`);
    assert.equal(response.error.name,'TypeError');assert.equal(hits.length,0,'blocked fetch cannot reach an origin');return;
  }
  assert.equal(response.ok,true);assert.equal(response.status,200);assert.equal(hits.length,1);
  const hit=hits[0];assert.equal(hit.status,200);assert.equal(hit.method,'GET');assert.ok(hit.token);
  assert.deepEqual(response.body,{key:entry.key,kind:result,peer,token:hit.token,requestAccept:hit.headers.accept??null});
  assert.equal(hit.kind,result);assert.equal(hit.name,peer);assert.equal(hit.sentHeader,'base','server sent original response header');
  const expected=result==='landing'?entry.rules[peer].action.redirect.url:step.requestedUrl;
  assert.equal(hit.url,stripHash(expected));assert.equal(response.url,stripHash(expected));
  assert.deepEqual(list(hit.headers.accept??null),headers?.map(name=>`application/x-bd-${name}`)??null);
  assert.deepEqual(list(response.header),headers);
}

export function requirePeerEvidence(e) {
  const definitions=peerCases(e.origin),base=e.baseline,stats=base.statistics;
  assert.equal(definitions.length,15);assert.deepEqual(e.definitions,definitions);
  assert.equal(e.provenance.mainManifestUnchanged,true);
  const engine=e.mainManifest.background.service_worker?'chromium':'firefox';assert.equal(e.provenance.engine,engine);
  assert.deepEqual(e.browserSemantics,{engine,
    extensionOrder:engine==='firefox'?'last-rule-manager-created':'most-recently-installed',
    crossExtensionAppend:engine==='firefox'?'first-extension-only':'append-across-extensions'});
  assert.equal(e.mainManifest.version,defaultExpectedVersion);assert.equal(e.mainManifest.permissions.includes('management'),false);
  assert.equal(e.mainManifest.permissions.includes('webRequest'),false);
  for(const name of peerNames) {
    const p=e.provenance.peers[name];assert.deepEqual(p.permissions,['declarativeNetRequestWithHostAccess']);
    assert.deepEqual(p.origins,['http://127.0.0.1/*']);
    assert.equal(p.hashes['rules.json'],createHash('sha256').update(JSON.stringify(definitions.map(entry=>entry.rules[name]),null,2)+'\n').digest('hex'));
    assert.deepEqual(Object.keys(p.hashes).sort(),['control.html','manifest.json','register.js','rules.json']);
  }
  assert.deepEqual(stats,e.seededStatistics);assert.equal(stats.totalBlocked,7);assert.equal(stats.totalRedirects,6);
  assert.equal(stats.successfulFocusSessions,4);assert.equal(stats.lastResetDate,e.calendar.date);
  assert.deepEqual(stats.dailyHistory[e.calendar.key],{blocked:2,redirected:1,focusSessions:2});
  const old=Object.entries(stats.dailyHistory).filter(([key])=>key!==e.calendar.key);
  assert.equal(old.length,1);assert.ok(old[0][0]<e.calendar.key);assert.deepEqual(old[0][1],{blocked:3,redirected:2,focusSessions:1});
  assert.deepEqual(base.dynamic.map(rule=>rule.id).sort((a,b)=>a-b),[1231,1232]);assert.deepEqual(base.session,[]);
  const usage=value=>{requirePriorityUsage(value);assert.equal(value.version,2);assert.equal(value.date,e.calendar.key);};
  const main=(state,unchangedStats=true)=>{
    usage(state.dailyRuleUsage);if(unchangedStats)assert.deepEqual(state.statistics,stats);
    for(const key of ['dynamic','session','enabledStatic'])assert.deepEqual(state[key],base[key],'main extension rules remain unchanged');
    assert.equal(state.minuteAlarm?.periodInMinutes,base.minuteAlarm?.periodInMinutes);
  };main(base);
  assert.deepEqual(e.lifecycle.map(row=>[row.operation,row.name]),[
    ['install','a'],['install','b'],['uninstall','a'],['install','a'],['uninstall','a'],['uninstall','b']]);
  const installations=e.lifecycle.filter(row=>row.operation==='install'),ids={a:installations[0].id,b:installations[1].id};
  assert.notEqual(ids.a,ids.b);assert.equal(installations[2].id,ids.a);
  assert.equal(new Set(installations.map(row=>row.registration.generation)).size,3);
  for(const row of installations) {
    assert.equal(row.registration.id,row.id);assert.equal(row.registration.name,row.name);
    assert.equal(e.registrations.filter(value=>value.generation===row.registration.generation).length,1);
    assert.equal(new URL(row.registration.url).pathname,'/control.html');
    assert.notEqual(new URL(row.registration.url).hostname,new URL(e.extensionBaseUrl).hostname);
  }
  const peers=(states,disabled=null,phase='b-newer')=>{
    assert.deepEqual(Object.keys(states),peerNames);
    for(const name of peerNames) {
      const state=states[name];assert.equal(state.id,ids[name]);assert.equal(state.version,'1.0.0');
      assert.deepEqual(state.rules,definitions.map(entry=>entry.rules[name]));
      assert.deepEqual(state.enabled,name===disabled?[]:['qa_peer']);assert.deepEqual(state.dynamic,[]);assert.deepEqual(state.session,[]);
      const installation=installations[name==='b'?1:phase==='a-newer'?2:0];
      assert.equal(state.url,installation.registration.url,'readback belongs to this phase installation');
    }
  };
  const seenHttp=new Set(),seenDocuments=new Set();let attempts=0,blocked=0;
  const document=(value,entry,phase)=>{
    assert.equal(value.url,entry.control);assert.ok(value.token);assert.ok(value.userAgent);assert.ok(Number.isFinite(value.timeOrigin));
    const rows=e.requests.filter(hit=>hit.kind==='control'&&hit.token===value.token);assert.equal(rows.length,1);
    assert.equal(rows[0].url,stripHash(entry.control));assert.equal(rows[0].phase,phase);assert.equal(rows[0].status,200);
    seenDocuments.add(value.token);
  };
  let lastEnd=0;
  const check=(entry,phase,recent,step)=>{
    document(step.beforeDocument,entry,phase);assert.deepEqual(step.afterDocument,step.beforeDocument);
    assert.equal(step.requestedUrl,peerUrl(entry,phase));
    assert.ok(Number.isInteger(step.requestStart)&&Number.isInteger(step.requestEnd));
    assert.ok(step.requestStart>=lastEnd&&step.requestEnd>=step.requestStart);lastEnd=step.requestEnd;
    const hits=e.requests.slice(step.requestStart,step.requestEnd).filter(hit=>['probe','landing'].includes(hit.kind));
    for(const hit of hits){assert.equal(hit.phase,phase);assert.equal(hit.key,entry.key);assert.ok(!seenHttp.has(hit.token));seenHttp.add(hit.token);}
    requirePeerOutcome(entry,recent,step,hits,engine);main(step.mainState);attempts++;if(!step.response.ok)blocked++;
    if(step.name!=='cleanup')peers(step.peerStates,step.disabled,phase);
  };
  assert.deepEqual(e.phases.map(phase=>[phase.name,phase.recent]),[['b-newer','b'],['a-newer','a']]);
  for(const phase of e.phases) {
    peers(phase.peerStates,null,phase.name);assert.deepEqual(phase.results.map(row=>row.key),definitions.map(entry=>entry.key));
    for(const [index,row] of phase.results.entries()) {
      const entry=definitions[index];assert.deepEqual(row.steps.map(step=>step.name),controls.includes(entry.key)?['both','without-winner']:['both']);
      for(const step of row.steps)check(entry,phase.name,phase.recent,step);
      if(row.steps.length===2)assert.equal(row.steps[0].requestedUrl,row.steps[1].requestedUrl,'causal control reuses the exact URL');
      peers(row.restoredPeerStates,null,phase.name);
    }
  }
  assert.deepEqual(e.cleanup.map(row=>row.key),definitions.map(entry=>entry.key));
  for(const [index,row] of e.cleanup.entries()){assert.equal(row.step.name,'cleanup');check(definitions[index],'cleanup',null,row.step);}
  assert.equal(attempts,51);assert.equal(blocked,12);assert.equal(seenHttp.size,39);assert.equal(seenDocuments.size,45);
  assert.equal(e.requests.filter(hit=>['probe','landing'].includes(hit.kind)).length,39);
  assert.equal(e.requests.filter(hit=>hit.kind==='control').length,45);main(e.afterCleanup);
  const blockStats=count=>({...stats,totalBlocked:stats.totalBlocked+count,blockedToday:stats.blockedToday+count,
    dailyHistory:{...stats.dailyHistory,[e.calendar.key]:{...stats.dailyHistory[e.calendar.key],blocked:stats.dailyHistory[e.calendar.key].blocked+count}}});
  assert.deepEqual(e.production.map(row=>row.reason),['always','daily_limit']);
  for(const [i,row] of e.production.entries()) {
    const url=new URL(row.url),extension=new URL(e.extensionBaseUrl);assert.equal(url.protocol,extension.protocol);assert.equal(url.hostname,extension.hostname);
    assert.equal(url.pathname,'/blocked.html');assert.equal(url.searchParams.get('reason'),row.reason);assert.ok(row.heading);
    main(row.state,false);assert.deepEqual(row.state.statistics,blockStats(i+1));
  }
  main(e.final,false);assert.deepEqual(e.final.statistics,blockStats(2));assert.equal(e.requests.some(row=>row.kind==='production'),false);
  for(const event of e.storageEvents)if(event.type==='storage:local'&&event.value.dailyRuleUsage)usage(event.value.dailyRuleUsage.newValue);
}

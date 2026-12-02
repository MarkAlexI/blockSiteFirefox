import test from 'node:test';
import assert from 'node:assert/strict';
import {get} from 'node:http';
import {headerCases,headerRules,headerLevels,headerRequestHeaders,headerResponseHeaders,startHeaderFixture} from '../e2e/dnr-headers-fixture.mjs';
import {requireHeaderOutcome} from '../e2e/dnr-headers-evidence.mjs';
import {prioritySources} from '../e2e/dnr-priority-fixture.mjs';

const origin='http://127.0.0.1:12926';
test('header fixture uses explicit priorities, every source, and an independent source for owner-removal controls',()=>{
  const rows=headerCases(origin);assert.equal(rows.length,15);
  const rules=prioritySources.flatMap(source=>headerRules(rows,source));
  assert.equal(rules.length,51);assert.equal(new Set(rules.map(rule=>rule.id)).size,51);
  for(const source of prioritySources)assert.equal(headerRules(rows,source).length,17);
  for(const row of rows) {
    if(row.kind==='allowance') {
      assert.equal(row.ownerRule.priority,20);assert.deepEqual(row.rules[row.source],[row.ownerRule]);
      assert.deepEqual(row.ownerRule.condition.resourceTypes,[row.operation==='allow'?'xmlhttprequest':'main_frame']);
      const modifiers=prioritySources.filter(source=>source!==row.source).flatMap(source=>row.rules[source]);
      assert.deepEqual(modifiers.map(rule=>rule.priority),[10,20,30]);
      assert.equal(modifiers.every(rule=>rule.action.type==='modifyHeaders'),true);
    }else {
      const rules=prioritySources.flatMap(source=>row.rules[source]).sort((a,b)=>b.priority-a.priority);
      assert.deepEqual(rules.map(rule=>rule.priority),[40,20,10]);
      assert.equal(rules[0].action.requestHeaders[0].operation,row.operation);
      for(const rule of rules)assert.equal(rule.action.requestHeaders[0].header,'accept','Chrome request append allowlist is lower-case');
    }
  }
});

test('HTTP fixture echoes native incoming headers and sends distinct original response values with fresh tokens',async()=>{
  const f=await startHeaderFixture();
  const request=url=>new Promise((resolve,reject)=>get(url,{agent:false,headers:headerRequestHeaders()},response=>{
    let body='';response.on('data',chunk=>body+=chunk);response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body}));
  }).on('error',reject));
  try {
    f.phase('forward');const entry=f.cases[0],url=`${entry.target}?order=forward`;
    const a=await request(url),b=await request(url);assert.equal(a.status,200);assert.notEqual(JSON.parse(a.body).token,JSON.parse(b.body).token);
    assert.equal(a.headers['cache-control'],'no-store');
    for(const [name,value] of Object.entries(headerResponseHeaders()))assert.equal(a.headers[name],value);
    assert.deepEqual(JSON.parse(a.body).requestHeaders,f.requests[0].headers);
    for(const [name,value] of Object.entries(headerRequestHeaders()))assert.equal(f.requests[0].headers[name],value);
    assert.equal(f.requests.length,2);assert.equal(f.requests.every(row=>row.method==='GET'&&row.status===200),true);
  }finally{await f.close();await f.close();}
});

function outcome(entry,stage) {
  const requestHeaders=headerRequestHeaders(),headers=headerResponseHeaders();
  if(entry.kind==='allowance') {
    for(const level of headerLevels)if(stage==='without-owner'||level==='high') {
      requestHeaders[`x-bd-request-${level}`]=`modified-${level}`;headers[`x-bd-response-${level}`]=`modified-${level}`;
    }
  }else if(entry.operation==='remove') {delete requestHeaders.accept;headers['x-bd-collision']=null;}
  else {
    const values=entry.operation==='set'?['high','low']:['base','high','low'];
    requestHeaders.accept=values.map(value=>`application/x-bd-${value}`).join(', ');headers['x-bd-collision']=values.join(', ');
  }
  const hit={status:200,method:'GET',token:'owned-network-token',headers:requestHeaders,sentHeaders:headerResponseHeaders()};
  const response={ok:true,status:200,headers,body:{key:entry.key,token:hit.token,requestHeaders:structuredClone(requestHeaders)}};
  return {response,hit};
}
test('oracle accepts explicit HTTP outcomes for all owner sources, cutoffs, and header collision operations',()=>{
  for(const entry of headerCases(origin))for(const stage of entry.kind==='allowance'?['granted','without-owner']:['collision']) {
    const {response,hit}=outcome(entry,stage);requireHeaderOutcome(entry,stage,response,hit);
  }
});
for(const [label,key,stage,change] of [
  ['lower-priority request modification bypassing allow','allow-static','granted',(r,h)=>{r.body.requestHeaders['x-bd-request-low']=h.headers['x-bd-request-low']='modified-low';}],
  ['equal-priority response modification bypassing allowance','allowAllRequests-session','granted',r=>{r.headers['x-bd-response-equal']='modified-equal';}],
  ['higher-priority response incorrectly exempted','allow-dynamic','granted',r=>{r.headers['x-bd-response-high']='original';}],
  ['removed allow retaining lower-priority exemption','allow-session','without-owner',r=>{r.headers['x-bd-response-low']='original';}],
  ['set losing a permitted lower append','set-static','collision',r=>{r.headers['x-bd-collision']='high';}],
  ['append admitting lower set','append-dynamic','collision',r=>{r.headers['x-bd-collision']='middle';}],
  ['remove admitting lower append','remove-session','collision',r=>{r.headers['x-bd-collision']='low';}],
  ['echo detached from the actual HTTP request','set-dynamic','collision',r=>{r.body.requestHeaders.accept='application/fabricated';}],
  ['fabricated network token','append-static','collision',r=>{r.body.token='different';}],
  ['server pre-applying the expected response','allow-static','granted',(r,h)=>{h.sentHeaders['x-bd-response-high']='modified-high';}]
])test(`oracle rejects ${label}`,()=>{
  const entry=headerCases(origin).find(row=>row.key===key),{response,hit}=outcome(entry,stage);
  change(response,hit);assert.throws(()=>requireHeaderOutcome(entry,stage,response,hit));
});

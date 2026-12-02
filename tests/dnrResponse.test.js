import test from 'node:test';
import assert from 'node:assert/strict';
import {responseCases,responseUrl,responseBody,sentResponseHeaders,startResponseFixture,fetchResponseCase} from '../e2e/dnr-response-fixture.mjs';
import {requireResponseOutcome} from '../e2e/dnr-response-evidence.mjs';

const origin='http://127.0.0.1:12928',chrome=responseCases(origin,'chromium'),firefox=responseCases(origin,'firefox');
test('response-stage definitions keep explicit source ownership and POST-before-response boundaries',()=>{
  assert.equal(chrome.length,30);
  for(const source of ['static','dynamic','session']) {
    const rows=chrome.filter(row=>row.source===source);assert.equal(rows.length,10);
    const early=rows.find(row=>row.kind==='early-block'),late=rows.find(row=>row.kind==='late-block');
    assert.equal(early.method,'POST');assert.equal(late.method,'POST');
    assert.equal(early.rules[source][0].condition.responseHeaders,undefined);
    assert.deepEqual(late.rules[source][0].condition.responseHeaders,[{header:'X-BD-Match',values:['yes']}]);
    for(const row of rows)for(const rules of Object.values(row.rules))for(const rule of rules) {
      assert.deepEqual(rule.condition.resourceTypes,['xmlhttprequest']);assert.ok(rule.condition.urlFilter.startsWith('|'+origin+'/h02-response/probe/'));
    }
  }
  const ids=chrome.flatMap(row=>Object.values(row.rules).flat().map(rule=>rule.id));assert.equal(new Set(ids).size,ids.length);
});
test('Firefox negative coverage distinguishes ignored static keys from rejected atomic API batches',()=>{
  assert.equal(firefox.length,6);assert.equal(firefox.filter(row=>row.kind==='ignored-static').length,2);
  for(const row of firefox.filter(row=>row.kind==='rejected-api')) {
    assert.ok(row.invalidRule.condition[row.field]);assert.equal(row.ownerRule.condition[row.field],undefined);
    assert.notEqual(row.ownerRule.id,row.invalidRule.id);assert.equal(row.ownerSource,row.source);
    assert.ok(row.invalidRule.condition.urlFilter.includes('/h02-response/probe/'));
  }
});
for(const engine of ['chromium','firefox'])test(`${engine} fixture records actual POST bytes and independently chosen response headers`,async()=>{
  const f=await startResponseFixture(engine);
  try {
    const entry=f.cases.find(row=>row.kind===(engine==='chromium'?'late-modify':'ignored-static'));
    f.phase('forward');f.variant(entry.key,'veto');
    const url=responseUrl(entry,'forward'),response=await fetchResponseCase({url,method:'POST'});
    assert.equal(response.ok,true);assert.equal(response.body.requestBody,responseBody);
    assert.equal(response.body.requestMethod,'POST');assert.equal(response.body.requestHeaders['x-bd-request-sentinel'],'original');
    assert.equal(response.header,'original');const hits=f.requests.filter(row=>row.kind==='probe');assert.equal(hits.length,1);
    assert.equal(hits[0].url,url.split('#')[0]);assert.deepEqual(hits[0].sentHeaders,sentResponseHeaders('veto'));
    assert.equal(response.body.token,hits[0].token);assert.equal(hits[0].body,responseBody);
  }finally{await f.close();}
});

function sample(kind,decision,{stage='base',engine='chromium'}={}) {
  const entry=(engine==='chromium'?chrome:firefox).find(row=>row.kind===kind),requestedUrl=responseUrl(entry,'unit');
  const variant=kind==='late-miss'?'miss':kind==='excluded-veto'&&stage==='base'?'veto':'match';
  const step={name:stage,variant,requestedUrl},hits=[];
  if(decision!=='early-block') {
    hits.push({kind:'probe',key:entry.key,url:requestedUrl.split('#')[0],method:entry.method,
      body:entry.method==='POST'?responseBody:'',headers:{'x-bd-request-sentinel':'original'},sentHeaders:sentResponseHeaders(variant),status:200,token:'original-token'});
    if(decision==='redirect')hits.push({...hits[0],kind:'landing',token:'landing-token',method:'GET',body:'',
      url:entry.rules[entry.source].find(row=>row.action.type==='redirect').action.redirect.url.split('#')[0]});
  }
  if(decision.endsWith('block'))step.response={ok:false,error:{name:'TypeError',message:'native blocked response'}};
  else {
    const last=hits.at(-1);step.response={ok:true,status:200,url:last.url,header:decision==='modified'?'changed':'original',
      body:{key:entry.key,kind:last.kind,token:last.token,requestHeaders:last.headers,requestBody:last.body,requestMethod:last.method}};
  }
  return {entry,step,hits,engine};
}
test('outcome oracle accepts explicit before/after-response decisions and Firefox unsupported controls',()=>{
  for(const [kind,decision] of [['early-block','early-block'],['late-block','late-block'],['late-miss','response'],
    ['excluded-veto','response'],['late-redirect','redirect'],['late-modify','modified'],['allow-low','response'],
    ['allow-equal','response'],['allow-high','late-block'],['early-block-late-allow','early-block']]) {
    const s=sample(kind,decision);requireResponseOutcome(s.entry,s.step,s.hits,s.engine);
  }
  for(const [kind,stage,decision] of [['ignored-static','enabled-match','early-block'],['ignored-static','enabled-miss','early-block'],
    ['ignored-static','disabled-match','response'],['rejected-api','retained','early-block'],['rejected-api','removed','response'],['rejected-api','restored','early-block']]) {
    const s=sample(kind,decision,{stage,engine:'firefox'});requireResponseOutcome(s.entry,s.step,s.hits,s.engine);
  }
});
for(const [label,kind,decision,change] of [
  ['early block leaking a request','early-block','early-block',s=>s.hits.push({kind:'probe'})],
  ['late block falsely reported as pre-request','late-block','late-block',s=>s.hits.length=0],
  ['lost POST body before late block','late-block','late-block',s=>s.hits[0].body=''],
  ['late request-header rewriting','late-modify','modified',s=>s.hits[0].headers['x-bd-request-sentinel']='too-late'],
  ['missing response-header modification','late-modify','modified',s=>s.step.response.header='original'],
  ['server fabricating a modified response header','late-modify','modified',s=>s.hits[0].sentHeaders['x-bd-response-sentinel']='changed'],
  ['redirect missing its original HTTP request','late-redirect','redirect',s=>s.hits.shift()],
  ['response-header exclusion ignored','excluded-veto','response',s=>s.step.response.ok=false],
  ['equal allowance cutoff ignored','allow-equal','response',s=>s.step.response.ok=false],
  ['late allowance undoing an early block','early-block-late-allow','early-block',s=>s.step.response.ok=true],
  ['response detached from the HTTP token','late-miss','response',s=>s.step.response.body.token='fabricated'],
  ['blocked fetch reported as a successful response','late-block','late-block',s=>s.step.response.ok=true]
])test(`response outcome oracle rejects ${label}`,()=>{
  const s=sample(kind,decision);change(s);assert.throws(()=>requireResponseOutcome(s.entry,s.step,s.hits,s.engine));
});

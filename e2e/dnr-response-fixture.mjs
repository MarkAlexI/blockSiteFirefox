import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {prioritySources} from './dnr-priority-fixture.mjs';

export const responseBody='owned-response-stage-body';
export const responseFamilies=['early-block','late-block','late-miss','excluded-veto','late-redirect','late-modify',
  'allow-low','allow-equal','allow-high','early-block-late-allow'];
export const responseControls=['late-block','excluded-veto','late-redirect','late-modify','allow-high','early-block-late-allow'];
export const responseUrl=(entry,phase)=>`${entry.target}?phase=${phase}#request%2Ffragment`;
export function responseCases(origin,engine) {
  assert.ok(['chromium','firefox'].includes(engine));const rows=[];
  const add=(source,kind,field=null)=>{
    const index=rows.length,key=`${kind}-${source}${field?'-'+field:''}`,base=960000+index*10;
    const target=`${origin}/h02-response/probe/${key}`,control=`${origin}/h02-response/control/${key}#control%2Ffragment`;
    const condition={urlFilter:`|${target}?`,resourceTypes:['xmlhttprequest']};
    const late={...condition,responseHeaders:[{header:'X-BD-Match',values:['yes']}]};
    const rules=Object.fromEntries(prioritySources.map(name=>[name,[]]));
    const rule=(id,action,condition,priority=20)=>({id,priority,action,condition});
    let ownerRule,ownerSource,invalidRule;
    if(engine==='firefox') {
      const candidate=rule(base+1,{type:'block'},{...condition,[field]:[{header:'x-bd-match',values:['yes']}]});
      if(kind==='ignored-static')rules.static.push(candidate);
      else {ownerRule=rule(base,{type:'block'},condition);ownerSource=source;rules[source].push(ownerRule);invalidRule=candidate;}
    }else if(kind==='early-block')rules[source].push(rule(base,{type:'block'},condition));
    else if(kind==='late-redirect')rules[source].push(rule(base,{type:'redirect',redirect:{url:`${origin}/h02-response/landing/${key}#landing%2Ffragment`}},late));
    else if(kind==='late-modify')rules[source].push(rule(base,{type:'modifyHeaders',
      requestHeaders:[{header:'x-bd-request-sentinel',operation:'set',value:'too-late'}],
      responseHeaders:[{header:'x-bd-response-sentinel',operation:'set',value:'changed'}]},late));
    else if(kind==='early-block-late-allow') {
      ownerSource=prioritySources[(prioritySources.indexOf(source)+1)%3];ownerRule=rule(base,{type:'block'},condition,10);
      rules[ownerSource].push(ownerRule);rules[source].push(rule(base+1,{type:'allow'},late,1000));
    }else {
      const priority=kind==='allow-low'?10:kind==='allow-high'?30:20;
      rules[source].push(rule(base,{type:'block'},kind==='excluded-veto'?{...late,excludedResponseHeaders:[{header:'x-bd-veto',values:['on']}]}:late,priority));
      if(kind.startsWith('allow-'))rules[prioritySources[(prioritySources.indexOf(source)+1)%3]].push(rule(base+1,{type:'allow'},condition,20));
    }
    rows.push({key,kind,source,field,target,control,rules,method:['early-block','late-block','late-miss','excluded-veto','late-modify'].includes(kind)?'POST':'GET',
      baseVariant:kind==='late-miss'?'miss':kind==='excluded-veto'?'veto':'match',
      ...(ownerRule?{ownerRule,ownerSource}:{}),...(invalidRule?{invalidRule}:{})});
  };
  if(engine==='chromium')for(const source of prioritySources)for(const kind of responseFamilies)add(source,kind);
  else {
    for(const field of ['responseHeaders','excludedResponseHeaders'])add('static','ignored-static',field);
    for(const source of ['dynamic','session'])for(const field of ['responseHeaders','excludedResponseHeaders'])add(source,'rejected-api',field);
  }
  return rows;
}
export const responseRules=(rows,source)=>rows.flatMap(row=>row.rules[source]);
export function sentResponseHeaders(variant) {
  assert.ok(['match','miss','veto'].includes(variant));
  return {'x-bd-match':variant==='miss'?'no':'yes','x-bd-response-sentinel':'original',...(variant==='veto'?{'x-bd-veto':'on'}:{})};
}
export async function fetchResponseCase({url,method}) {
  try {
    const response=await fetch(url,{method,cache:'no-store',headers:{'content-type':'text/plain','x-bd-request-sentinel':'original'},
      ...(method==='POST'?{body:'owned-response-stage-body'}:{})});
    return {ok:true,status:response.status,url:response.url,header:response.headers.get('x-bd-response-sentinel'),body:await response.json()};
  }catch(error){return {ok:false,error:{name:error.name,message:error.message}};}
}
export async function startResponseFixture(engine) {
  const requests=[],variants=new Map();let origin,cases,phase='setup',closing;
  const server=createServer((request,response)=>{
    const url=new URL(request.url,origin),[,prefix,kind,key]=url.pathname.split('/');
    const entry=cases?.find(row=>row.key===key),row={phase,kind,key:key||null,url:url.href,method:request.method,headers:{...request.headers},at:Date.now()};
    requests.push(row);response.setHeader('cache-control','no-store');
    response.on('finish',()=>{row.finishedAt=Date.now();});
    if(url.pathname==='/favicon.ico'){row.status=204;response.writeHead(204);response.end();return;}
    if(prefix!=='h02-response'||!entry||!['control','probe','landing'].includes(kind)){row.status=404;response.writeHead(404);response.end();return;}
    row.token=randomUUID();row.status=200;
    if(kind==='control') {
      response.writeHead(200,{'content-type':'text/html; charset=utf-8'});
      response.end(`<!doctype html><title>H02 response</title><body data-token="${row.token}"><h1>${key}</h1></body>`);return;
    }
    let body='';request.on('data',chunk=>{body+=chunk;if(body.length>8192)request.destroy();});
    request.on('end',()=>{
      row.body=body;row.variant=variants.get(key)||entry.baseVariant;row.sentHeaders=sentResponseHeaders(row.variant);
      response.writeHead(200,{'content-type':'application/json',...row.sentHeaders});
      response.end(JSON.stringify({key,kind,token:row.token,requestHeaders:row.headers,requestBody:body,requestMethod:request.method}));
    });
  });
  const close=()=>closing||=new Promise((resolve,reject)=>{
    server.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve());server.closeAllConnections();
  });
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    origin=`http://127.0.0.1:${server.address().port}`;cases=responseCases(origin,engine);
    return {engine,origin,cases,requests,close,owns:url=>url.origin===origin,
      phase(value){assert.ok(['forward','reverse','unsupported','cleanup','production'].includes(value));phase=value;variants.clear();},
      variant(key,value){assert.ok(cases.some(row=>row.key===key));sentResponseHeaders(value);variants.set(key,value);}};
  }catch(error){try{await close();}catch(cleanup){error.cleanupError=String(cleanup);}throw error;}
}

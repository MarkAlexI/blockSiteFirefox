import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {prioritySources} from './dnr-priority-fixture.mjs';

export const headerLevels = ['low','equal','high'];
export function headerCases(origin) {
  const rows=[];
  const add=(key,kind,source,operation)=>{
    const index=rows.length,target=`${origin}/h02-headers/probe/${key}`;
    const control=`${origin}/h02-headers/control/${key}?document=owner#control%2Ffragment`;
    const rules=Object.fromEntries(prioritySources.map(source=>[source,[]]));
    const base=940000+index*10,condition={urlFilter:`|${target}?`,resourceTypes:['xmlhttprequest']};
    let ownerRule;
    if(kind==='allowance') {
      ownerRule={id:base,priority:20,action:{type:operation},condition:operation==='allow'?
        condition:{urlFilter:`|${control.split('#')[0]}`,resourceTypes:['main_frame']}};
      rules[source].push(ownerRule);
      const modifier=prioritySources[(prioritySources.indexOf(source)+1)%3];
      for(const [i,level] of headerLevels.entries())rules[modifier].push({id:base+i+1,priority:[10,20,30][i],condition,
        action:{type:'modifyHeaders',requestHeaders:[{header:`x-bd-request-${level}`,operation:'set',value:`modified-${level}`}],
          responseHeaders:[{header:`x-bd-response-${level}`,operation:'set',value:`modified-${level}`}]}});
    } else {
      const order=[source,...prioritySources.filter(value=>value!==source)];
      // All rule priorities differ. A header set permits a lower append from
      // the same extension; append forbids lower set/remove; remove is final.
      const operations=operation==='set'?['set','remove','append']:
        operation==='append'?['append','set','append']:['remove','set','append'];
      for(let i=0;i<3;i++) {
        const change=header=>({header,operation:operations[i],...(operations[i]==='remove'?{}:{
          value:header==='accept'?`application/x-bd-${['high','middle','low'][i]}`:['high','middle','low'][i]})});
        rules[order[i]].push({id:base+i+1,priority:[40,20,10][i],condition,action:{type:'modifyHeaders',
          requestHeaders:[change('accept')],responseHeaders:[change('x-bd-collision')]}});
      }
    }
    rows.push({key,kind,source,operation,target,control,rules,...(ownerRule?{ownerRule}:{})});
  };
  for(const source of prioritySources)for(const action of ['allow','allowAllRequests'])add(`${action}-${source}`,'allowance',source,action);
  for(const source of prioritySources)for(const operation of ['set','append','remove'])add(`${operation}-${source}`,'collision',source,operation);
  return rows;
}
export const headerRules=(cases,source)=>cases.flatMap(row=>row.rules[source]);
export function headerUrl(entry,order) {return `${entry.target}?order=${order}#request%2Ffragment`;}
export function headerRequestHeaders() {
  return {accept:'application/x-bd-base',...Object.fromEntries(headerLevels.map(level=>[`x-bd-request-${level}`,'original']))};
}
export function headerResponseHeaders() {
  return {'x-bd-collision':'base',...Object.fromEntries(headerLevels.map(level=>[`x-bd-response-${level}`,'original']))};
}
export async function seedHeaderStatistics() {
  const api=globalThis.browser||chrome,now=new Date(),previous=new Date(now);previous.setDate(previous.getDate()-1);
  const key=date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const statistics={totalBlocked:7,blockedToday:2,totalRedirects:6,redirectsToday:1,successfulFocusSessions:4,
    creationDate:previous.toDateString(),lastResetDate:now.toDateString(),dailyHistory:{
      [key(previous)]:{blocked:3,redirected:2,focusSessions:1},[key(now)]:{blocked:2,redirected:1,focusSessions:2}}};
  await api.storage.local.set({statistics});return statistics;
}
export async function fetchHeaderCase(url) {
  const response=await fetch(url,{cache:'no-store',headers:{accept:'application/x-bd-base',
    'x-bd-request-low':'original','x-bd-request-equal':'original','x-bd-request-high':'original'}});
  return {ok:response.ok,status:response.status,url:response.url,body:await response.json(),
    headers:Object.fromEntries(['x-bd-response-low','x-bd-response-equal','x-bd-response-high','x-bd-collision']
      .map(name=>[name,response.headers.get(name)]))};
}
export async function startHeaderFixture() {
  const requests=[];let origin,cases,phase='setup',closing;
  const server=createServer((request,response)=>{
    const url=new URL(request.url,origin),[,prefix,kind,key]=url.pathname.split('/');
    const row={phase,kind,key:key||null,url:url.href,method:request.method,headers:{...request.headers},at:Date.now()};
    requests.push(row);response.setHeader('cache-control','no-store');
    response.on('finish',()=>{row.status=response.statusCode;row.finishedAt=Date.now();});
    if(url.pathname==='/favicon.ico'){response.writeHead(204);response.end();return;}
    const entry=cases?.find(item=>item.key===key);
    if(prefix!=='h02-headers'||!entry||!['control','probe'].includes(kind)){response.writeHead(404);response.end();return;}
    row.token=randomUUID();
    if(kind==='control') {
      response.writeHead(200,{'content-type':'text/html; charset=utf-8'});
      response.end(`<!doctype html><title>H02 headers</title><body data-token="${row.token}"><h1>${key}</h1></body>`);return;
    }
    row.sentHeaders=headerResponseHeaders();
    response.writeHead(200,{'content-type':'application/json',...row.sentHeaders});
    response.end(JSON.stringify({key,token:row.token,requestHeaders:row.headers}));
  });
  const close=()=>closing||=new Promise((resolve,reject)=>{
    server.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve());server.closeAllConnections();
  });
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    origin=`http://127.0.0.1:${server.address().port}`;cases=headerCases(origin);
    return {origin,cases,requests,owns:url=>url.origin===origin,
      phase(value){assert.ok(['forward','reverse','production'].includes(value));phase=value;},close};
  }catch(error){try{await close();}catch(cleanup){error.cleanupError=String(cleanup);}throw error;}
}

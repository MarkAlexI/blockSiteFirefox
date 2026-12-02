import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {prioritySources} from './dnr-priority-fixture.mjs';

export const allowAllLevels = Object.freeze(['low','equal','high','free']);
export function allowAllCases(origins) {
  const rows=[];
  for(const [sourceIndex,source] of prioritySources.entries())for(const scope of ['main_frame','sub_frame']) {
    const index=rows.length,key=`${source}-${scope}`,ownerRole=scope==='main_frame'?'top':'child';
    const ownerOrigin=origins[scope==='main_frame'?0:1],blockSource=prioritySources[(sourceIndex+1)%3];
    const ownerBase=`${ownerOrigin}/h02-allow-all/document/${key}`;
    const rules=Object.fromEntries(prioritySources.map(name=>[name,[]]));
    const ownerRule={id:930000+index*100,priority:20,action:{type:'allowAllRequests'},
      condition:{urlFilter:`|${ownerBase}/granted/${ownerRole}?`,resourceTypes:[scope]}};
    const plainRule={id:ownerRule.id+1,priority:20,action:{type:'allow'},
      condition:{urlFilter:`|${ownerBase}/plain/${ownerRole}?`,resourceTypes:[scope]}};
    rules[source].push(ownerRule,plainRule);
    for(const [originIndex,origin] of origins.entries())for(const [i,level] of ['low','equal','high'].entries())rules[blockSource].push({
      id:ownerRule.id+2+originIndex*3+i,priority:[10,20,30][i],action:{type:'block'},
      condition:{urlFilter:`|${origin}/h02-allow-all/probe/${key}/${level}?`,resourceTypes:['xmlhttprequest']}
    });
    rows.push({key,source,scope,ownerRole,blockSource,ownerRule,plainRule,rules});
  }
  return rows;
}
export function allowAllRules(cases,source) {return cases.flatMap(row=>row.rules[source]);}
export function allowAllUrls(origins,entry,order,stage='granted',history=false) {
  const url=(origin,kind,role)=>`${origin}/h02-allow-all/document/${entry.key}/${kind}/${role}?order=${order}#${role}%2Ffragment`;
  const result={top:url(origins[0],entry.scope==='main_frame'?stage:'host','top'),
    child:url(origins[1],entry.scope==='sub_frame'?stage:'child','child'),
    leaf:url(origins[2],'leaf','leaf'),sibling:url(origins[1],'sibling','sibling'),other:url(origins[0],'other','other')};
  if(history)result[entry.ownerRole]=result[entry.ownerRole].split('#')[0]+'#history%2Ffragment';
  return result;
}

// Runs only in served test documents. Cross-origin children return their own
// native location, document identity and fetch outcome through owned windows.
function installDocument(config) {
  const snapshot=()=>({url:location.href,documentURI:document.documentURI,timeOrigin:performance.timeOrigin,
    token:document.body.dataset.token,key:config.key,role:config.role,stage:config.stage,
    top:window===window.top,userAgent:navigator.userAgent});
  const childRead=(frame,input)=>new Promise((resolve,reject)=>{
    const origin=new URL(frame.src).origin;
    const finish=(error,value)=>{clearTimeout(timer);window.removeEventListener('message',receive);error?reject(error):resolve(value);};
    const receive=event=>{
      if(event.source!==frame.contentWindow||event.origin!==origin||event.data?.reply!==input.nonce)return;
      if(event.data.error)finish(new Error(event.data.error));else finish(null,event.data.value);
    };
    const timer=setTimeout(()=>finish(new Error('Owned frame observation timed out')),3000);
    window.addEventListener('message',receive);
    frame.contentWindow.postMessage({command:'bd-allow-all-collect',input},origin);
  });
  window.__bdAllowAllCollect=async input=>{
    const before=snapshot(),probes=[];
    if(input.probe)for(const level of ['low','equal','high','free']) {
      const url=new URL(`${config.resourceOrigin}/h02-allow-all/probe/${config.key}/${level}`);
      url.searchParams.set('order',config.order);url.searchParams.set('nonce',input.nonce);
      url.searchParams.set('role',config.role);url.searchParams.set('document',before.token);url.hash='probe%2Ffragment';
      try {
        const response=await fetch(url,{cache:'no-store',credentials:'omit'});
        probes.push({level,requestedUrl:url.href,ok:true,status:response.status,url:response.url,body:await response.json()});
      }catch(error){probes.push({level,requestedUrl:url.href,ok:false,error:{name:error.name,message:error.message}});}
    }
    const children=await Promise.all([...document.querySelectorAll('iframe')].map(frame=>childRead(frame,input)));
    return {before,after:snapshot(),probes,children};
  };
  window.addEventListener('message',async event=>{
    if(window===window.top||event.source!==window.parent||!config.origins.includes(event.origin)||
        event.data?.command!=='bd-allow-all-collect'||typeof event.data.input?.nonce!=='string')return;
    const reply=event.data.input.nonce;
    try {event.source.postMessage({reply,value:await window.__bdAllowAllCollect(event.data.input)},event.origin);}
    catch(error){event.source.postMessage({reply,error:String(error)},event.origin);}
  });
}

export function collectAllowAllTree(input) {return window.__bdAllowAllCollect(input);}

export async function startAllowAllFixture() {
  const requests=[],servers=[],origins=[];let cases,phase='setup',closing;
  const serve=(request,response)=>{
    const url=new URL(request.url,`http://${request.headers.host}`),[,prefix,kind,key,stage,role]=url.pathname.split('/');
    const row={phase,kind,key:key||null,stage:stage||null,role:role||url.searchParams.get('role'),url:url.href,
      method:request.method,origin:request.headers.origin||null,at:Date.now()};requests.push(row);
    response.setHeader('cache-control','no-store');response.setHeader('access-control-allow-origin','*');
    response.on('finish',()=>{row.status=response.statusCode;row.finishedAt=Date.now();});
    if(url.pathname==='/favicon.ico'){response.writeHead(204);response.end();return;}
    const entry=cases?.find(item=>item.key===key);
    if(prefix!=='h02-allow-all'||!entry||!['document','probe'].includes(kind)){
      response.writeHead(404);response.end();return;
    }
    row.token=randomUUID();
    if(kind==='probe') {
      if(!allowAllLevels.includes(stage)){response.writeHead(404);response.end();return;}
      row.level=stage;row.nonce=url.searchParams.get('nonce');row.documentToken=url.searchParams.get('document');
      response.writeHead(200,{'content-type':'application/json'});
      response.end(JSON.stringify({key,level:stage,role:row.role,nonce:row.nonce,token:row.token}));return;
    }
    const order=url.searchParams.get('order');
    assert.ok(['forward','reverse'].includes(order));
    const urls=allowAllUrls(origins,entry,order,stage==='plain'?'plain':'granted');
    const initial=allowAllUrls(origins,entry,order),plain=allowAllUrls(origins,entry,order,'plain');
    const frames=role==='top'?`<iframe name="owned-child" src="${urls.child}"></iframe><iframe src="${urls.sibling}"></iframe>`:
      role==='child'?`<iframe src="${urls.leaf}"></iframe>`:'';
    const target=entry.scope==='main_frame'?'_self':'owned-child';
    const links=role==='top'?`<a id="owner-hash" target="${target}" href="${initial[entry.ownerRole].split('#')[0]}#history%2Ffragment">Hash</a>
      <a id="owner-plain" target="${target}" href="${plain[entry.ownerRole]}">Plain allow</a>
      <a id="owner-granted" target="${target}" href="${initial[entry.ownerRole]}">Granted owner</a>`:'';
    const config={origins,key,role,stage,order,resourceOrigin:url.origin};
    response.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    response.end(`<!doctype html><title>H02 allowAllRequests</title><body data-token="${row.token}"><h1>${key}</h1>${links}${frames}
      <script>(${installDocument.toString()})(${JSON.stringify(config)})</script></body>`);
  };
  const close=()=>closing||=Promise.all(servers.map(server=>new Promise((resolve,reject)=>{
    server.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve());server.closeAllConnections();
  })));
  try {
    for(let i=0;i<3;i++) {
      const server=createServer(serve);servers.push(server);
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
      origins.push(`http://127.0.0.1:${server.address().port}`);
    }
    cases=allowAllCases(origins);
    return {origins,cases,requests,phase(value){assert.ok(['forward','reverse','production'].includes(value));phase=value;},
      owns:url=>origins.includes(url.origin),close};
  }catch(error){try{await close();}catch(cleanup){error.cleanupError=String(cleanup);}throw error;}
}

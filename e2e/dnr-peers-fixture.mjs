import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';

export const peerNames=['a','b'];
export const peerRuleset='qa_peer';
export function peerCases(origin) {
  const rows=[];
  const add=(key,a,b,priorities=[1,100000])=>{
    const index=rows.length,target=`${origin}/h02-peers/probe/${key}`;
    const control=`${origin}/h02-peers/control/${key}#control%2Ffragment`;
    const rules=Object.fromEntries(peerNames.map((name,i)=>{
      const type=[a,b][i];let action;
      if(type==='redirect')action={type,redirect:{url:`${origin}/h02-peers/landing/${key}/${name}#landing%2Ffragment`}};
      else if(['set','append','remove'].includes(type)) {
        const change=header=>({header,operation:type,...(type==='remove'?{}:{value:header==='accept'?`application/x-bd-${name}`:name})});
        action={type:'modifyHeaders',requestHeaders:[change('accept')],responseHeaders:[change('x-bd-peer')]};
      } else action={type};
      return [name,{id:950000+index,priority:priorities[i],action,condition:type==='allowAllRequests'?
        {urlFilter:`|${control.split('#')[0]}|`,resourceTypes:['main_frame']}:
        {urlFilter:`|${target}?`,resourceTypes:['xmlhttprequest']}}];
    }));
    rows.push({key,target,control,actions:{a,b},rules});
  };
  add('block-a-allow-b','block','allow');add('allow-a-block-b','allow','block',[100000,1]);
  add('block-a-redirect-b','block','redirect');add('redirect-a-block-b','redirect','block',[100000,1]);
  add('redirect-a-allow-b','redirect','allow');add('allow-a-redirect-b','allow','redirect',[100000,1]);
  add('redirect-a-redirect-b-high','redirect','redirect');add('redirect-a-high-redirect-b','redirect','redirect',[100000,1]);
  add('allow-a-allow-b','allow','allow');
  add('headers-set-set','set','set');add('headers-append-append','append','append');
  add('headers-set-append','set','append');add('headers-remove-set','remove','set');
  add('inherited-a-block-b','allowAllRequests','block',[100000,1]);
  add('block-a-inherited-b','block','allowAllRequests');
  return rows;
}
export const peerUrl=(entry,phase)=>`${entry.target}?phase=${phase}#request%2Ffragment`;
export async function fetchPeerCase(url) {
  try {
    const response=await fetch(url,{cache:'no-store',headers:{accept:'application/x-bd-base'}});
    return {ok:true,status:response.status,url:response.url,header:response.headers.get('x-bd-peer'),body:await response.json()};
  }catch(error){return {ok:false,error:{name:error.name,message:error.message}};}
}
export async function readPeerState() {
  const api=globalThis.browser||chrome;
  return {id:api.runtime.id,version:api.runtime.getManifest().version,
    url:location.href,rules:await (await fetch(api.runtime.getURL('rules.json'))).json(),
    enabled:(await api.declarativeNetRequest.getEnabledRulesets()).sort(),
    dynamic:await api.declarativeNetRequest.getDynamicRules(),session:await api.declarativeNetRequest.getSessionRules()};
}
export async function enablePeerRules(enabled) {
  const api=globalThis.browser||chrome;
  await api.declarativeNetRequest.updateEnabledRulesets({enableRulesetIds:enabled?['qa_peer']:[],disableRulesetIds:enabled?[]:['qa_peer']});
}
async function registerPeer(config) {
  const api=globalThis.browser||chrome;
  const response=await fetch(`${config.origin}/h02-peers/register/${config.name}`,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({name:config.name,nonce:config.nonce,generation:crypto.randomUUID(),id:api.runtime.id,
      url:api.runtime.getURL('control.html'),enabled:await api.declarativeNetRequest.getEnabledRulesets()})});
  if(!response.ok)throw new Error(`Peer registration HTTP ${response.status}`);
}
export async function createPeerResources(source) {
  const root=await mkdtemp(path.join(tmpdir(),'bd-h02-peers-')),requests=[],registrations=[],peers={};
  const manifestBytes=await readFile(path.join(source,'manifest.json')),manifest=JSON.parse(manifestBytes);
  const engine=manifest.background.service_worker?'chromium':'firefox';
  let origin,cases,phase='setup',closing;
  const server=createServer((request,response)=>{
    const url=new URL(request.url,origin),[,prefix,kind,key,name]=url.pathname.split('/');
    const row={phase,kind,key:key||null,name:name||null,url:url.href,method:request.method,headers:{...request.headers},at:Date.now()};
    requests.push(row);response.setHeader('cache-control','no-store');response.setHeader('access-control-allow-origin','*');
    response.on('finish',()=>{row.status=response.statusCode;row.finishedAt=Date.now();});
    if(kind==='register'&&prefix==='h02-peers'&&peers[key]&&request.method==='POST') {
      let body='';request.on('data',chunk=>{body+=chunk;if(body.length>4096)request.destroy();});
      request.on('end',()=>{
        try {const value=JSON.parse(body);assert.equal(value.nonce,peers[key].nonce);assert.equal(value.name,key);
          assert.equal(typeof value.generation,'string');assert.equal(typeof value.id,'string');assert.equal(typeof value.url,'string');
          row.registration=value;registrations.push({...value,at:Date.now()});response.writeHead(200);response.end('ok');
        }catch(error){row.error=String(error);response.writeHead(400);response.end('invalid registration');}
      });return;
    }
    if(url.pathname==='/favicon.ico'){response.writeHead(204);response.end();return;}
    const entry=cases?.find(item=>item.key===key);
    if(prefix!=='h02-peers'||!entry||!['control','probe','landing'].includes(kind)||kind==='landing'&&!peerNames.includes(name)){
      response.writeHead(404);response.end();return;
    }
    row.token=randomUUID();
    if(kind==='control') {
      response.writeHead(200,{'content-type':'text/html; charset=utf-8'});
      response.end(`<!doctype html><title>H02 peers</title><body data-token="${row.token}"><h1>${key}</h1></body>`);return;
    }
    row.sentHeader='base';response.writeHead(200,{'content-type':'application/json','x-bd-peer':'base'});
    response.end(JSON.stringify({key,kind,peer:name||null,token:row.token,requestAccept:request.headers.accept??null}));
  });
  const close=()=>closing||=(async()=>{
    try{await new Promise((resolve,reject)=>{server.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve());server.closeAllConnections();});}
    finally{await rm(root,{recursive:true,force:true});}
  })();
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    origin=`http://127.0.0.1:${server.address().port}`;cases=peerCases(origin);
    for(const name of peerNames) {
      const directory=path.join(root,name);await mkdir(directory);const nonce=randomUUID();
      const helper={manifest_version:3,name:`BlockDistraction owned QA peer ${name}`,version:'1.0.0',
        permissions:['declarativeNetRequestWithHostAccess'],host_permissions:['http://127.0.0.1/*'],
        declarative_net_request:{rule_resources:[{id:peerRuleset,enabled:true,path:'rules.json'}]},
        background:engine==='chromium'?{service_worker:'register.js'}:{scripts:['register.js'],persistent:false,type:'module'},
        ...(engine==='firefox'?{browser_specific_settings:{gecko:{id:`bd-h02-peer-${name}@qa.invalid`,strict_min_version:'128.0'}}}:{})};
      const files={'manifest.json':JSON.stringify(helper,null,2)+'\n','rules.json':JSON.stringify(cases.map(entry=>entry.rules[name]),null,2)+'\n',
        'register.js':`(${registerPeer.toString()})(${JSON.stringify({origin,name,nonce})}).catch(error=>console.error(error));\n`,
        'control.html':`<!doctype html><title>Owned peer ${name}</title><body>Owned peer ${name}</body>\n`};
      for(const [file,bytes] of Object.entries(files))await writeFile(path.join(directory,file),bytes);
      peers[name]={name,directory,nonce,addonId:helper.browser_specific_settings?.gecko.id,
        hashes:Object.fromEntries(Object.entries(files).map(([file,bytes])=>[file,createHash('sha256').update(bytes).digest('hex')]))};
    }
    return {root,engine,origin,cases,requests,registrations,peers,close,owns:url=>url.origin===origin,
      provenance:{engine,mainManifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),mainManifestUnchanged:true,
        peers:Object.fromEntries(peerNames.map(name=>[name,{hashes:peers[name].hashes,permissions:['declarativeNetRequestWithHostAccess'],origins:['http://127.0.0.1/*']}]))},
      phase(value){assert.ok(['b-newer','a-newer','cleanup','production'].includes(value));phase=value;}};
  }catch(error){try{await close();}catch(cleanup){error.cleanupError=String(cleanup);}throw error;}
}

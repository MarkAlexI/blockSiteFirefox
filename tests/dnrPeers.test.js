import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {peerCases,createPeerResources} from '../e2e/dnr-peers-fixture.mjs';
import {requirePeerOutcome} from '../e2e/dnr-peers-evidence.mjs';
import {OwnedPeers} from '../e2e/dnr-peers-install.mjs';

const origin='http://127.0.0.1:12927',rows=peerCases(origin);
test('independent peer rules deliberately reuse IDs, separate installation ownership and oppose numeric priorities',()=>{
  assert.equal(rows.length,15);
  for(const name of ['a','b'])assert.equal(new Set(rows.map(row=>row.rules[name].id)).size,15);
  for(const row of rows) {
    assert.equal(row.rules.a.id,row.rules.b.id,'native namespaces are per extension');
    assert.notEqual(row.rules.a.priority,row.rules.b.priority);
    for(const name of ['a','b'])assert.deepEqual(row.rules[name].condition.resourceTypes,
      [row.actions[name]==='allowAllRequests'?'main_frame':'xmlhttprequest']);
  }
  assert.equal(rows[0].rules.a.priority,1);assert.equal(rows[0].rules.b.priority,100000);
  assert.equal(rows[6].rules.a.priority,1);assert.equal(rows[7].rules.b.priority,1);
});
for(const engine of ['chromium','firefox'])test(`owned ${engine} helper packages retain the original main manifest and need only loopback DNR access`,async()=>{
  const source=await mkdtemp(path.join(tmpdir(),'bd-peer-main-'));let resources;
  const manifest={manifest_version:3,version:'5.7.7',permissions:['storage'],background:engine==='chromium'?{service_worker:'worker.js'}:{scripts:['worker.js'],persistent:false,type:'module'}};
  const bytes=JSON.stringify(manifest);await writeFile(path.join(source,'manifest.json'),bytes);
  try {
    resources=await createPeerResources(source);assert.equal(resources.engine,engine);
    assert.equal(await readFile(path.join(source,'manifest.json'),'utf8'),bytes);
    assert.deepEqual(await readdir(source),['manifest.json']);
    for(const name of ['a','b']) {
      const p=resources.peers[name],m=JSON.parse(await readFile(path.join(p.directory,'manifest.json'),'utf8'));
      assert.deepEqual(m.permissions,['declarativeNetRequestWithHostAccess']);assert.deepEqual(m.host_permissions,['http://127.0.0.1/*']);
      assert.deepEqual(await readdir(p.directory),['control.html','manifest.json','register.js','rules.json']);
      assert.equal(JSON.parse(await readFile(path.join(p.directory,'rules.json'),'utf8')).length,15);
      assert.equal(path.dirname(p.directory),resources.root);assert.equal(m.background.type,engine==='firefox'?'module':undefined);
    }
  }finally{await resources?.close();await rm(source,{recursive:true,force:true});}
});

function sample(key,recent,stage='both',engine='chromium') {
  const entry=rows.find(row=>row.key===key),step={name:stage,disabled:null,requestedUrl:`${entry.target}?phase=unit#request%2Ffragment`};
  const blocks=['block-a-allow-b','allow-a-block-b','block-a-redirect-b','redirect-a-block-b','inherited-a-block-b','block-a-inherited-b'];
  let result='probe',peer=null,headers=['base'];
  if(stage==='without-winner') {
    step.disabled=key==='block-a-allow-b'?'a':recent;
    if(key==='redirect-a-redirect-b-high'){result='landing';peer=recent==='a'?'b':'a';}
    if(key==='headers-set-set')headers=[recent==='a'?'b':'a'];
  }else if(stage==='both') {
    if(blocks.includes(key))result='block';
    else if(key==='redirect-a-allow-b'){result='landing';peer='a';}
    else if(key==='allow-a-redirect-b'){result='landing';peer='b';}
    else if(key.startsWith('redirect-a-')){result='landing';peer=recent;}
    else if(key==='headers-set-set')headers=[recent];
    else if(key==='headers-append-append')headers=engine==='firefox'?['base',recent]:['base',recent,recent==='a'?'b':'a'];
    else if(key==='headers-set-append')headers=recent==='a'?['a']:['base','b'];
    else if(key==='headers-remove-set')headers=recent==='a'?null:['b'];
  }
  const url=(result==='landing'?entry.rules[peer].action.redirect.url:step.requestedUrl).split('#')[0];
  const accept=headers?.map(name=>`application/x-bd-${name}`).join(', ')??null;
  const hits=result==='block'?[]:[{kind:result,name:peer,status:200,method:'GET',token:'network-token',url,sentHeader:'base',headers:accept==null?{}:{accept}}];
  step.response=result==='block'?{ok:false,error:{name:'TypeError',message:'blocked'}}:
    {ok:true,status:200,url,header:headers?.join(', ')??null,body:{key,kind:result,peer,token:'network-token',requestAccept:accept}};
  return {entry,step,hits,engine};
}
test('outcome oracle retains action precedence, source ownership, causal controls and every cleanup outcome',()=>{
  for(const engine of ['chromium','firefox'])for(const recent of ['a','b'])for(const entry of rows)for(const stage of
    ['both','cleanup',...(['block-a-allow-b','redirect-a-redirect-b-high','headers-set-set'].includes(entry.key)?['without-winner']:[])]) {
    const s=sample(entry.key,recent,stage,engine);requirePeerOutcome(s.entry,recent,s.step,s.hits,engine);
  }
});
for(const engine of ['chromium','firefox'])test(`${engine} oracle rejects the other engine's append contract`,()=>{
  const wrong=sample('headers-append-append','b','both',engine==='chromium'?'firefox':'chromium');
  assert.throws(()=>requirePeerOutcome(wrong.entry,'b',wrong.step,wrong.hits,engine));
});
for(const [label,key,recent,change] of [
  ['higher allow overriding another extension block','block-a-allow-b','b',s=>{s.step.response.ok=true;}],
  ['blocked fetch reaching origin','block-a-redirect-b','a',s=>{s.hits.push({token:'unwanted-hit'});}],
  ['numeric priority overriding most recent redirect','redirect-a-redirect-b-high','a',s=>{s.step.response.body.peer='b';}],
  ['cross-extension append after a set','headers-set-append','a',s=>{s.step.response.header='a, b';}],
  ['remove being undone by an older set','headers-remove-set','a',s=>{s.step.response.header='b';}],
  ['server fabricating response modifications','headers-set-set','b',s=>{s.hits[0].sentHeader='b';}],
  ['response detached from network token','allow-a-allow-b','b',s=>{s.step.response.body.token='fabricated';}]
])test(`outcome oracle rejects ${label}`,()=>{const s=sample(key,recent);change(s);assert.throws(()=>requirePeerOutcome(s.entry,recent,s.step,s.hits));});

test('controller refuses unowned names, source directories and production ID before native uninstall',async()=>{
  const calls=[],resources={root:'/owned',peers:{a:{name:'a',directory:'/owned/a'}}};
  const peers=new OwnedPeers({id:'production',driver:{uninstallAddon:async id=>calls.push(id)}},resources);
  await assert.rejects(peers.uninstall('production'),/fixture-owned/);
  peers.installed.set('a',{id:'production',page:null});await assert.rejects(peers.uninstall('a'));
  resources.peers.a.directory='/outside/a';await assert.rejects(peers.uninstall('a'),/owned disposable root/);
  assert.deepEqual(calls,[]);
});
test('controller removes its own helper even after the owned page fails to close',async()=>{
  const calls=[],journal=[],resources={root:'/owned',peers:{a:{name:'a',directory:'/owned/a'}}};
  const peers=new OwnedPeers({id:'production',driver:{uninstallAddon:async id=>calls.push(id)}},resources,journal);
  peers.installed.set('a',{id:'owned-helper',page:{close:async()=>{throw new Error('page close failed');}}});
  await assert.rejects(peers.uninstall('a'),/page close failed/);assert.deepEqual(calls,['owned-helper']);
  assert.equal(peers.installed.size,0);assert.deepEqual(journal,[{operation:'uninstall',name:'a',id:'owned-helper'}]);
});
test('port-connected Chromium cannot silently fall back from required pipe transport',async()=>{
  const peers=new OwnedPeers({nativeOwner:{},context:{browser(){throw new Error('must not connect');}}},{root:'/owned',peers:{}});
  await assert.rejects(peers.chromiumChannel(),/pipe-backed/);
});

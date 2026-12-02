import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {readPeerState,enablePeerRules,peerNames} from './dnr-peers-fixture.mjs';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export class OwnedPeers {
  constructor(e,resources,journal=[]) {this.e=e;this.resources=resources;this.journal=journal;this.installed=new Map();}
  definition(name) {
    assert.ok(peerNames.includes(name),'only fixture-owned peer names are accepted');
    const value=this.resources.peers[name];assert.equal(value.name,name);
    assert.equal(path.dirname(value.directory),this.resources.root,'helper source stays in the owned disposable root');return value;
  }
  async chromiumChannel() {
    if(!this.cdp) {
      // Extensions.* mutation commands require the native pipe transport and
      // its explicit debugging flag; a port-connected client is not a fallback.
      assert.ok(!this.e.nativeOwner,'owned peer install requires the pipe-backed persistent context');
      const browser=this.e.context.browser();assert.ok(browser);
      this.cdp=await browser.newBrowserCDPSession();
    }
    return this.cdp;
  }
  async install(name) {
    const def=this.definition(name);assert.equal(this.installed.has(name),false,'do not install the same peer twice');
    const previous=new Set(this.resources.registrations.map(value=>value.generation));let id;
    if(this.e.driver) {
      const {zipSync}=await import('fflate'),files={};
      for(const file of ['manifest.json','rules.json','register.js','control.html'])files[file]=new Uint8Array(await readFile(path.join(def.directory,file)));
      const archive=path.join(this.resources.root,`${name}.xpi`);await writeFile(archive,zipSync(files));
      id=await this.e.driver.installAddon(archive,true);assert.equal(id,def.addonId);
    } else {
      const result=await (await this.chromiumChannel()).send('Extensions.loadUnpacked',{path:def.directory});id=result.id;
    }
    assert.ok(id&&id!==this.e.id,'the production extension cannot be an owned peer');
    const owned={id,name,page:null};this.installed.set(name,owned);
    const event={operation:'install',name,id,backend:this.e.driver?'WebDriver.installAddon temporary':'CDP Extensions.loadUnpacked over pipe'};
    this.journal.push(event);
    const deadline=Date.now()+10000;let registration;
    do {
      registration=this.resources.registrations.find(value=>value.name===name&&!previous.has(value.generation)&&value.id===id);
      if(registration)break;await wait(50);
    }while(Date.now()<deadline);
    assert.ok(registration,`owned peer ${name} native registration before deadline`);
    assert.deepEqual(registration.enabled,['qa_peer']);
    const url=new URL(registration.url);assert.equal(url.pathname,'/control.html');
    assert.equal(url.protocol,this.e.driver?'moz-extension:':'chrome-extension:');
    if(!this.e.driver)assert.equal(url.hostname,id);
    event.registration={...registration};owned.page=await this.e.newPage(registration.url);
    event.state=await this.state(name);return event;
  }
  async state(name) {
    this.definition(name);const owned=this.installed.get(name);assert.ok(owned?.page,'peer has a live owned control page');
    const state=await owned.page.evaluate(readPeerState);assert.equal(state.id,owned.id);assert.equal(state.version,'1.0.0');return state;
  }
  async enabled(name,enabled) {
    this.definition(name);const owned=this.installed.get(name);assert.ok(owned?.page);
    await owned.page.evaluate(enablePeerRules,enabled);const state=await this.state(name);
    assert.deepEqual(state.enabled,enabled?['qa_peer']:[]);return state;
  }
  async uninstall(name) {
    this.definition(name);const owned=this.installed.get(name);assert.ok(owned,'uninstall only a peer installed by this controller');
    assert.notEqual(owned.id,this.e.id);
    // Close only the page created from this installation's native URL. Even
    // a page cleanup failure must still try to remove its owned extension.
    let pageError;
    try{if(owned.page){if(owned.page.close)await owned.page.close();else await this.e.command('browsingContext.close',{context:owned.page.context});}}
    catch(error){pageError=error;}
    if(this.e.driver)await this.e.driver.uninstallAddon(owned.id);
    else {
      await (await this.chromiumChannel()).send('Extensions.uninstall',{id:owned.id});
    }
    this.installed.delete(name);this.journal.push({operation:'uninstall',name,id:owned.id});
    if(pageError)throw pageError;
  }
  async close() {
    const errors=[];
    for(const name of [...this.installed.keys()])try{await this.uninstall(name);}catch(error){errors.push(error);}
    if(this.cdp)try{await this.cdp.detach();}catch(error){errors.push(error);}
    if(errors.length)throw new AggregateError(errors,'owned peer cleanup');
  }
}

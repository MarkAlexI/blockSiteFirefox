// Remove the winning dynamic/session rule, or disable only the owned static
// fixture ruleset (one of its rules matches this case). Production rules and
// every other ruleset remain active during the causal navigation control.
export async function setMainFrameBlockWinner({ source, rule, enabled }) {
  const api=globalThis.browser||chrome;
  if(source==='static') await api.declarativeNetRequest.updateEnabledRulesets({
    enableRulesetIds:enabled?['qa_priority_static']:[],disableRulesetIds:enabled?[]:['qa_priority_static']});
  else {
    const change={removeRuleIds:[rule.id],addRules:enabled?[rule]:[]};
    if(source==='dynamic')await api.declarativeNetRequest.updateDynamicRules(change);
    else if(source==='session')await api.declarativeNetRequest.updateSessionRules(change);
    else throw new Error('Unknown owned fixture ruleset');
  }
}

export async function observeMainFrameErrors(e) {
  const events=[];
  if(!e.bidi)return {events,async close(){}};
  const name='network.fetchError',selector={events:[name]};
  const listener=row=>events.push({context:row.context,url:row.request?.url,requestId:row.request?.request,
    navigation:row.navigation,errorText:row.errorText});
  e.bidi.on(name,listener);let subscription;
  try {
    const reply=await e.command('session.subscribe',selector);
    subscription=typeof reply?.subscription==='string'?{subscriptions:[reply.subscription]}:selector;
  }catch(error){e.bidi.off(name,listener);throw error;}
  let closed=false;
  return {events,async close(){
    if(closed)return;
    try{await e.command('session.unsubscribe',subscription);closed=true;}
    finally{e.bidi.off(name,listener);}
  }};
}

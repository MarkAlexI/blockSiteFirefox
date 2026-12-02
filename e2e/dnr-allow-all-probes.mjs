export async function setAllowAllOwner({source,rule,enabled}) {
  const api=globalThis.browser||chrome;
  if(source==='static')await api.declarativeNetRequest.updateEnabledRulesets({
    enableRulesetIds:enabled?['qa_priority_static']:[],disableRulesetIds:enabled?[]:['qa_priority_static']
  });
  else await api.declarativeNetRequest[source==='dynamic'?'updateDynamicRules':'updateSessionRules']({
    removeRuleIds:[rule.id],addRules:enabled?[rule]:[]
  });
}

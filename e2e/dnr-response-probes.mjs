export async function readResponseState() {
  const api=globalThis.browser||chrome,dnr=api.declarativeNetRequest;
  return {...await api.storage.local.get(['dailyRuleUsage','statistics']),
    dynamic:await dnr.getDynamicRules(),session:await dnr.getSessionRules(),
    enabledStatic:(await dnr.getEnabledRulesets()).sort(),
    disabledStatic:(await dnr.getDisabledRuleIds({rulesetId:'qa_priority_static'})).sort((a,b)=>a-b),
    minuteAlarm:await api.alarms.get('update_scheduled_rules')||null};
}
export async function resetResponseRules({ids,staticIds}) {
  const api=globalThis.browser||chrome,dnr=api.declarativeNetRequest;
  await dnr.updateDynamicRules({removeRuleIds:ids,addRules:[]});
  await dnr.updateSessionRules({removeRuleIds:ids,addRules:[]});
  await dnr.updateStaticRules({rulesetId:'qa_priority_static',enableRuleIds:staticIds,disableRuleIds:[]});
  await dnr.updateEnabledRulesets({disableRulesetIds:['qa_priority_static'],enableRulesetIds:[]});
}
export async function setResponseRule({source,rule,enabled}) {
  const api=globalThis.browser||chrome,dnr=api.declarativeNetRequest;
  if(source==='static')return dnr.updateStaticRules({rulesetId:'qa_priority_static',enableRuleIds:enabled?[rule.id]:[],disableRuleIds:enabled?[]:[rule.id]});
  await dnr[source==='dynamic'?'updateDynamicRules':'updateSessionRules']({removeRuleIds:enabled?[]:[rule.id],addRules:enabled?[rule]:[]});
}
export async function rejectResponseBatch({source,ownerRule,invalidRule}) {
  const dnr=(globalThis.browser||chrome).declarativeNetRequest,method=source==='dynamic'?'updateDynamicRules':'updateSessionRules';
  try{await dnr[method]({removeRuleIds:[ownerRule.id],addRules:[invalidRule]});return {accepted:true};}
  catch(error){return {accepted:false,error:{name:error.name,message:error.message}};}
}

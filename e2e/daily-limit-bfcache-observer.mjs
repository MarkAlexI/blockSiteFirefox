// Parent-owned activity journal: observe native events and the durable
// accounting writes. This does not create an extension view or send messages.
export function installDailyHistoryObserver(id) {
  if (window.__bdDailyHistoryObserver) throw new Error('Daily history observer already installed');
  const {ExtensionActivityLog} = ChromeUtils.importESModule('resource://gre/modules/ExtensionActivityLog.sys.mjs');
  const record = {id,events:[],logger:ExtensionActivityLog};
  record.listener = activity => {
    if (activity.id !== id) return;
    const {name,type,viewType} = activity;
    const args = activity.data?.args || [];
    const base = {name,type,viewType,at:Number(activity.timeStamp)};
    if (name === 'storage.local.set' && args[0]?.dailyRuleUsage) {
      record.events.push({...base,usage:args[0].dailyRuleUsage});
    } else if (['tabs.onActivated','tabs.onUpdated','windows.onFocusChanged'].includes(name) && type === 'api_event') {
      record.events.push({...base,args});
    } else if (name === 'runtime.onMessage' && args[0]?.type === 'daily-limit:visibility') {
      record.events.push({...base,message:args[0],sender:{url:args[1]?.url,tabId:args[1]?.tab?.id}});
    }
  };
  ExtensionActivityLog.addListener(id,record.listener);
  window.__bdDailyHistoryObserver = record;
}
export function readDailyHistoryObserver() {
  const r = window.__bdDailyHistoryObserver;
  if (!r?.logger.listeners.get(r.id)?.has(r.listener)) throw new Error('Daily history activity observer disappeared');
  return JSON.parse(JSON.stringify(r.events));
}
export function removeDailyHistoryObserver() {
  const r = window.__bdDailyHistoryObserver;
  if (r) { r.logger.removeListener(r.id,r.listener); delete window.__bdDailyHistoryObserver; }
}

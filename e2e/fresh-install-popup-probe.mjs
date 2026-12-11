// First import in the disposable event page. Hold the delivery of one
// successful production read while native install and message listeners run.
export function installFreshInstallPopupProbe(channelName) {
  const api = browser;
  const channel = new BroadcastChannel(channelName);
  const state = { installs: [], read: null, releasedAt: null, adds: [], replies: [] };
  let holdStarted = false, resume;
  api.runtime.onInstalled.addListener(({ reason }) => {
    state.installs.push({ reason, at: Date.now() });
  });

  const area = api.storage.local;
  const get = area.get.bind(area);
  area.get = (...args) => {
    const result = get(...args);
    const [keys] = args;
    if (holdStarted || args.length !== 1 || !Array.isArray(keys) || keys.length !== 2 ||
        !keys.includes('rules') || !keys.includes('is_migrated_to_local')) return result;
    holdStarted = true;
    return result.then(async value => {
      state.read = { at: Date.now(), migrated: value.is_migrated_to_local === true,
        rules: value.rules?.length ?? 0 };
      if (state.releasedAt === null) await new Promise(resolve => { resume = resolve; });
      return value;
    });
  };

  const onMessage = api.runtime.onMessage;
  const add = onMessage.addListener.bind(onMessage);
  onMessage.addListener = listener => add((message, sender, respond) => {
    if (message?.type !== 'rules:add') return listener(message, sender, respond);
    const request = state.adds.push({ at: Date.now(), url: message.payload?.blockURL,
      senderUrl: sender.url });
    return listener(message, sender, response => {
      state.replies.push({ request, at: Date.now(), success: response?.success ?? null,
        code: response?.error?.code ?? null });
      return respond(response);
    });
  });

  channel.onmessage = ({ data }) => {
    if (data.release && state.releasedAt === null) {
      state.releasedAt = Date.now();
      resume?.();
    }
    channel.postMessage({ id: data.id, state });
  };
}

export function readFreshInstallPopupProbe({ channelName, release = false }) {
  return new Promise(resolve => {
    const id = crypto.randomUUID(), channel = new BroadcastChannel(channelName);
    const finish = state => {
      clearTimeout(deadline);
      channel.close();
      resolve(state);
    };
    const deadline = setTimeout(() => finish(null), 1000);
    channel.onmessage = ({ data }) => {
      if (data.id === id && data.state) finish(data.state);
    };
    channel.postMessage({ id, release });
  });
}

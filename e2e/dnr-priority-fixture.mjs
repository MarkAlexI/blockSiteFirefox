import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

export const prioritySources = ['static', 'dynamic', 'session'];
export function priorityCases(origin) {
  const cases = [], add = (key, actions, priorities, expected, winner = null) => {
    const index = cases.length, target = `${origin}/h02/probe/${key}`;
    const rules = Object.fromEntries(prioritySources.map((source, i) => [source, {
      id: 900000 + index, priority: priorities[i],
      condition: { urlFilter: `|${target}?`, resourceTypes: ['xmlhttprequest'] },
      action: actions[i] === 'redirect' ? { type: 'redirect', redirect: {
        url: `${origin}/h02/landing/${key}/${source}#landing%2Ffragment` } } : { type: actions[i] }
    }]));
    cases.push({ key, target, expected, winner, rules });
  };
  for (const action of ['allow', 'block', 'redirect']) for (const [winnerIndex, winner] of prioritySources.entries()) {
    const others = ['allow', 'block', 'redirect'].filter(value => value !== action), actions = [], priorities = [];
    for (let i = 0; i < 3; i++) { actions.push(i === winnerIndex ? action : others.shift()); priorities.push(i === winnerIndex ? 30 : 20 - i); }
    add(`${action}-${winner}`, actions, priorities, action, winner);
  }
  for (const [i, source] of prioritySources.entries()) add(`redirect-priority-${source}`, ['redirect', 'redirect', 'redirect'],
    prioritySources.map((_, j) => j === i ? 30 : 10 + j), 'redirect', source);
  for (const [i, source] of prioritySources.entries()) {
    const others = ['block', 'redirect'];
    add(`action-tie-${source}`, prioritySources.map((_, j) => j === i ? 'allow' : others.shift()), [20, 20, 20], 'allow', source);
  }
  add('ambiguous-redirect', ['redirect', 'redirect', 'redirect'], [20, 20, 20], 'redirect');
  return cases;
}

export async function startDnrPriorityFixture() {
  const requests = []; let phase = 'setup', closing;
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin), [, prefix, kind, key, source] = url.pathname.split('/');
    const record = { phase, kind, key: key || null, source: source || null, url: url.href, method: request.method, at: Date.now() };
    requests.push(record); response.setHeader('cache-control', 'no-store');
    response.on('finish', () => { record.status = response.statusCode; record.finishedAt = Date.now(); });
    if (prefix !== 'h02') { response.writeHead(404); response.end(); return; }
    if (kind === 'control') {
      record.token = randomUUID();
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><title>H02 control</title><body data-token="${record.token}"><h1>H02</h1></body>`); return;
    }
    const entry = cases.find(item => item.key === key);
    if (!entry || !['probe', 'landing'].includes(kind) || (kind === 'landing' && !prioritySources.includes(source))) {
      response.writeHead(404); response.end(); return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    record.token = randomUUID(); response.end(JSON.stringify({ key, kind, source: source || null, token: record.token }));
  });
  let origin, cases;
  const close = () => closing ||= new Promise((resolve, reject) => {
    server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve()); server.closeAllConnections();
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    origin = `http://127.0.0.1:${server.address().port}`; cases = priorityCases(origin);
    return { origin, cases, requests, controlUrl: `${origin}/h02/control#control%2Ffragment`,
      phase(value) { assert.ok(['forward', 'reverse', 'production'].includes(value)); phase = value; },
      owns: url => url.origin === origin, close };
  } catch (error) { try { await close(); } catch (cleanup) { error.cleanupError = String(cleanup); } throw error; }
}

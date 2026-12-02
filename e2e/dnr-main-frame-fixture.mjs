import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { prioritySources } from './dnr-priority-fixture.mjs';

export function mainFramePriorityCases(origin) {
  const rows = [], add = (key, actions, priorities, expected, winner = null) => {
    const target = `${origin}/h02-main-frame/probe/${key}`;
    const rules = Object.fromEntries(prioritySources.map((source, index) => [source, {
      id: 910000 + rows.length, priority: priorities[index],
      condition: { urlFilter: `|${target}?`, resourceTypes: ['main_frame'] },
      action: actions[index] === 'redirect' ? { type: 'redirect', redirect: {
        url: `${origin}/h02-main-frame/landing/${key}/${source}#destination%2Ffragment` } } : { type: 'block' }
    }]));
    rows.push({ key, target, rules, expected, winner });
  };
  for (const action of ['block', 'redirect']) for (const [index, source] of prioritySources.entries())
    add(`${action}-priority-${source}`, prioritySources.map((_, i) => i === index ? action : action === 'block' ? 'redirect' : 'block'),
      prioritySources.map((_, i) => i === index ? 30 : 20), action, source);
  for (const [index, source] of prioritySources.entries())
    add(`block-action-tie-${source}`, prioritySources.map((_, i) => i === index ? 'block' : 'redirect'), [20,20,20], 'block', source);
  add('redirect-ruleset-tie', ['redirect','redirect','redirect'], [20,20,20], 'redirect');
  return rows;
}

export async function startMainFramePriorityFixture() {
  const requests = []; let origin, cases, phase = 'setup', stage = 'primary', closing;
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin), [, prefix, kind, key, source] = url.pathname.split('/');
    const row = { phase, stage, kind, key: key || null, source: source || null, url: url.href,
      method: request.method, at: Date.now() }; requests.push(row);
    response.setHeader('cache-control', 'no-store');
    response.on('finish', () => { row.status = response.statusCode; row.finishedAt = Date.now(); });
    const known = cases.some(item => item.key === key);
    if (prefix !== 'h02-main-frame' || !known || !['control','probe','landing'].includes(kind) ||
        (kind === 'landing' && !prioritySources.includes(source))) { response.writeHead(404); response.end(); return; }
    row.token = randomUUID(); response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const entry=cases.find(item=>item.key===key),link=kind==='control'?
      `<a id="navigate" href="${entry.target}?order=${url.searchParams.get('order')}#source%2Ffragment">Navigate</a>`:'';
    response.end(`<!doctype html><title>H02 main frame</title><body data-token="${row.token}" data-key="${key}" data-kind="${kind}" data-source="${source || ''}"><h1>H02 main frame</h1>${link}</body>`);
  });
  const close = () => closing ||= new Promise((resolve, reject) => {
    server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve()); server.closeAllConnections();
  });
  try {
    await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
    origin = `http://127.0.0.1:${server.address().port}`; cases = mainFramePriorityCases(origin);
    return { origin, cases, requests, phase(value) { assert.ok(['forward','reverse','production'].includes(value)); phase = value; },
      stage(value) { assert.ok(['primary','without-block'].includes(value)); stage=value; },
      controlUrl: (key, order, stage='primary') => `${origin}/h02-main-frame/control/${key}?order=${order}${stage==='without-block'?'&control=without-block':''}#control%2Ffragment`,
      owns: url => url.origin === origin, close };
  } catch (error) { try { await close(); } catch (cleanup) { error.cleanupError = String(cleanup); } throw error; }
}

export function readMainFramePriorityDocument() {
  return { url: location.href, documentURI: document.documentURI, timeOrigin: performance.timeOrigin,
    token: document.body?.dataset.token || null, key: document.body?.dataset.key || null,
    kind: document.body?.dataset.kind || null, source: document.body?.dataset.source || null,
    link: document.querySelector('#navigate')?.href || null,
    top: window === window.top, userAgent: navigator.userAgent };
}
export async function fetchMainFramePriorityControl(url) {
  const response = await fetch(url, { cache: 'no-store' });
  return { ok: response.ok, status: response.status, url: response.url, body: await response.text() };
}
export function readMainFrameCalendar() {
  const now=new Date();
  return {date:now.toDateString(),key:`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`};
}

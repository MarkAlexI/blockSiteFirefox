import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const roles = ['main', 'middle', 'leaf'];

export async function startFrameRequestFixture({ hosts = {} } = {}) {
  const addresses = Object.fromEntries(roles.map(role => [role, hosts[role] || '127.0.0.1']));
  for (const host of Object.values(addresses)) assert.match(host, /^127\.0\.0\.[123]$/, 'owned loopback hosts only');
  const cases = new Map(), requests = [], origins = {}, servers = [];
  let closing;
  const close = () => closing ||= (async () => {
    const results = await Promise.allSettled(servers.map(server => new Promise((resolve, reject) => {
      server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve());
      server.closeAllConnections();
    })));
    const failures = results.filter(r => r.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(r => r.reason), 'Frame fixture cleanup');
  })();
  try {
    for (const role of roles) {
      const server = createServer((request, response) => {
        const url = new URL(request.url, origins[role]), [, prefix, caseId, requestedRole] = url.pathname.split('/');
        const entry = cases.get(caseId);
        response.setHeader('cache-control', 'no-store');
        if (prefix !== 'h06' || !entry || requestedRole !== role) {
          response.writeHead(404); response.end('Unknown fixture'); return;
        }
        const record = { caseId, role, url: url.href, method: request.method, at: Date.now() }; requests.push(record);
        response.on('finish', () => { record.status = response.statusCode; record.finishedAt = Date.now(); });
        const childRole = roles[roles.indexOf(role) + 1], child = childRole ? entry.urls[childRole] : null;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(`<!doctype html><title>H06 ${role}</title><body data-frame-role="${role}"><h1>H06 ${role}</h1>` +
          (child ? `<iframe id="child" src="${child.replaceAll('&', '&amp;')}"></iframe>` : '') + '</body>');
      });
      servers.push(server);
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, addresses[role], resolve); });
      origins[role] = `http://${addresses[role]}:${server.address().port}`;
    }
    return { origins, requests,
      owns: url => Object.values(origins).includes(url.origin),
      createCase(label, topRole, protectedMode = false) {
        assert.ok(roles.includes(topRole));
        const caseId = randomUUID(), urls = Object.fromEntries(roles.map(role =>
          [role, `${origins[role]}/h06/${caseId}/${role}#${role}%2Ffragment`]));
        const entry = { caseId, label, topRole, protectedMode, urls }; cases.set(caseId, entry); return entry;
      }, close };
  } catch (error) {
    try { await close(); } catch (cleanup) { error.cleanupError = String(cleanup); }
    throw error;
  }
}

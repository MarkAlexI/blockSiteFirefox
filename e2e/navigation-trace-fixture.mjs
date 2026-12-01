import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

export async function startNavigationTraceFixture() {
  const origins = {}, requests = [], cases = new Map(), held = new Map(), servers = [];
  let closing;
  const close = () => closing ||= (async () => {
    const results = await Promise.allSettled(servers.map(server => new Promise((resolve, reject) => {
      server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve());
      server.closeAllConnections();
    })));
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Trace fixture cleanup');
  })();
  try {
    for (const [site, host] of [['old', '127.0.0.1'], ['next', '127.0.0.2']]) {
      const server = createServer((request, response) => {
        const url = new URL(request.url, origins[site]);
        const [, prefix, caseId, kind] = url.pathname.split('/');
        const entry = cases.get(caseId);
        response.setHeader('cache-control', 'no-store');
        if (prefix !== 'h07' || !entry || !['old', 'next', 'beacon'].includes(kind)) {
          // A matching top-level target must be stopped before any origin hit.
          if (url.pathname.startsWith('/h07-blocked/')) requests.push({ kind: 'forbidden', url: url.href });
          response.writeHead(404); response.end('Unknown trace fixture'); return;
        }
        const record = { caseId, kind, url: url.href, method: request.method, at: Date.now() }; requests.push(record);
        response.on('finish', () => { record.status = response.statusCode; record.finishedAt = Date.now(); });
        response.on('close', () => { if (!response.writableFinished) record.abortedAt = Date.now(); });
        if (kind === 'beacon') {
          if (request.method !== 'POST') { response.writeHead(405); response.end(); return; }
          request.resume(); held.set(caseId, { response, record }); return;
        }
        const token = randomUUID(); record.token = token;
        const link = kind === 'old' ? ['next', entry.nextUrl] : ['blocked', entry.targetUrl];
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(`<!doctype html><title>H07 ${kind}</title><body data-h07-role="${kind}" data-token="${token}">` +
          `<h1>H07 ${kind}</h1><a id="${link[0]}" href="${link[1]}">Navigate</a></body>`);
      });
      servers.push(server);
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
      origins[site] = `http://${host}:${server.address().port}`;
    }
    return { origins, requests, owns: url => Object.values(origins).includes(url.origin), close,
      createCase(reason) {
        assert.ok(['always', 'daily_limit'].includes(reason));
        const caseId = randomUUID(), entry = { caseId, reason,
          oldUrl: `${origins.old}/h07/${caseId}/old#old%2Ffragment`,
          nextUrl: `${origins.next}/h07/${caseId}/next#next%2Ffragment`,
          spaUrl: `${origins.next}/h07/${caseId}/spa#history%2Ffragment`,
          hashUrl: `${origins.next}/h07/${caseId}/spa#hash%2Ffragment`,
          beaconUrl: `${origins.old}/h07/${caseId}/beacon`,
          targetUrl: `${origins.old}/h07-blocked/${reason}/${caseId}#blocked%2Ffragment` };
        cases.set(caseId, entry); return entry;
      },
      beaconPending(caseId) {
        const value = held.get(caseId);
        return !!value && !value.response.destroyed && !value.record.releasedAt;
      },
      releaseBeacon(caseId) {
        const value = held.get(caseId); assert.ok(value && !value.response.destroyed && !value.record.releasedAt);
        value.record.releasedAt = Date.now(); value.response.writeHead(204); value.response.end();
      }
    };
  } catch (error) { await close(); throw error; }
}

import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import { randomUUID } from 'node:crypto';
import { createLoopbackTls } from './loopback-tls.mjs';

// Real cacheable TLS responses, without interception or outbound forwarding.
// Firefox already bypasses its fixture proxy for owned 127.0.0.1 servers.
export async function startNativeRedirectCacheFixture() {
  const tls = await createLoopbackTls(), cases = new Map(), requests = [];
  let origin, closing;
  const server = createServer({ key: tls.key, cert: tls.cert }, (request, response) => {
    const url = new URL(request.url, origin), [, kind, caseId, ...extra] = url.pathname.split('/');
    const entry = cases.get(caseId);
    response.setHeader('cache-control', 'no-store');
    if (!entry || extra.length || !['neutral', 'redirect', 'landing'].includes(kind)) {
      response.writeHead(404); response.end('Unknown fixture'); return;
    }
    const record = { caseId, kind, at: Date.now(), url: url.href,
      encrypted: Boolean(request.socket.encrypted), tlsProtocol: request.socket.getProtocol() };
    requests.push(record);
    response.on('finish', () => Object.assign(record, { finishedAt: Date.now(), status: response.statusCode }));
    if (kind === 'neutral') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><title>R10 neutral</title><a id="navigate" href="${entry.sourceUrl}">Navigate</a>`);
      return;
    }
    record.token = randomUUID();
    response.setHeader('cache-control', 'private, max-age=300');
    response.setHeader('etag', `"${record.token}"`);
    if (kind === 'redirect') {
      record.location = entry.landingUrl;
      response.writeHead(entry.status, { location: entry.landingUrl }); response.end(); return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>R10 cached landing</title><h1 id="allowed-resource">Cached landing</h1><script>
window.__bdCacheVisit = { token: ${JSON.stringify(record.token)}, href: location.href,
  timeOrigin: performance.timeOrigin, pageshowPersisted: null,
  serviceWorkerControlled: Boolean(navigator.serviceWorker.controller) };
addEventListener('pageshow', event => { window.__bdCacheVisit.pageshowPersisted = event.persisted; });
console.info('bd-r10-executed:' + window.__bdCacheVisit.token);
</script>`);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `https://127.0.0.1:${server.address().port}`;
  return { origin, ca: tls.ca, requests,
    tls: { caSha256: tls.caSha256, certificateSha256: tls.certificateSha256 },
    createCase(status, mode, ruleId) {
      assert.ok([301, 302].includes(status) && ['always', 'daily_limit'].includes(mode));
      // Production absolute-target normalization omits query text. Keep all
      // four rules distinct by path, retaining their serialized non-default port.
      const caseId = randomUUID();
      const entry = { caseId, status, mode, ruleId, sourceUrl: `${origin}/redirect/${caseId}#entry%2Ffragment`,
        landingUrl: `${origin}/landing/${caseId}#landing%2Ffragment`, neutralUrl: `${origin}/neutral/${caseId}` };
      cases.set(caseId, entry); return entry;
    },
    close() {
      return closing ||= new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve()); server.closeAllConnections();
      });
    }
  };
}

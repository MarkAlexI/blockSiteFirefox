import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { serializationHtml } from './url-serialization-fixture.mjs';
import { AUTHORITY_HOST, AUTHORITY_NEGATIVE_HOST, AUTHORITY_PREFIX_HOST, AUTHORITY_POSITIVE_HOST } from './url-authority-evidence.mjs';

const hosts = new Set([AUTHORITY_HOST, AUTHORITY_NEGATIVE_HOST, AUTHORITY_PREFIX_HOST, AUTHORITY_POSITIVE_HOST]);
export const ownsAuthorityUrl = (url, token) => url.protocol === 'http:' && hosts.has(url.hostname) &&
  url.pathname.startsWith(`/qa142/${token}/`);
export async function createAuthorityFixture(e, token) {
  const requests = [], documents = [];
  if (!e.worker) {
    const previous = e.config.fixtureHtml;
    const owns = url => ownsAuthorityUrl(url, token) && url.port === String(e.proxy.port);
    e.config.fixtureHtml = url => {
      if (!owns(url)) return previous?.(url);
      const document = { id: randomUUID(), url: url.href, transport: 'http-proxy' }; documents.push(document);
      return serializationHtml(document.url, document.id);
    };
    return { port: e.proxy.port, documents, owns,
      get requests() { return e.events.filter(event => owns(new URL(event.url))); },
      close: async () => { e.config.fixtureHtml = previous; } };
  }
  const previous = e.navigationFixture;
  let port;
  const owns = url => ownsAuthorityUrl(url, token) && url.port === String(port);
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!owns(url)) { res.writeHead(404); res.end(); return; }
    const document = { id: randomUUID(), url: url.href, transport: 'http-loopback',
      rawTarget: req.url, host: req.headers.host };
    requests.push(document); documents.push(document);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(serializationHtml(document.url, document.id));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  port = server.address().port;
  const fixture = { port, requests, documents, owns,
    async close() { e.navigationFixture = previous; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
  e.navigationFixture = fixture;
  return fixture;
}

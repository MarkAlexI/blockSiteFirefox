import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { PROTECTED_SERIALIZATION_HOSTS, PROTECTED_SERIALIZATION_PATH, serializationRequestUrl } from './url-serialization-evidence.mjs';

const escape = value => value.replace(/[&<>\"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
export function serializationHtml(url, id) {
  return `<!doctype html><html><head><title>BD URL serialization fixture</title><link rel="icon" href="data:,"><meta name="bd-url-id" content="${escape(id)}"><meta name="bd-url-request" content="${escape(url)}"></head><body><h1>BD URL serialization fixture</h1></body></html>`;
}
// Exact protected authorities only; never forward to a real website. The
// special path is reserved for this test and is not used by the product.
export const ownsProtectedSerializationUrl = url => url.protocol === 'http:' &&
  PROTECTED_SERIALIZATION_HOSTS.includes(url.hostname) &&
  url.pathname === PROTECTED_SERIALIZATION_PATH && url.searchParams.has('qa136');
export const ownsSerializationUrl = url => url.protocol === 'http:' && url.searchParams.has('qa136') &&
  (/^(?:child\.)?(?:x)?serial\.bd-e2e\.test\.?$/.test(url.hostname) ||
    ownsProtectedSerializationUrl(url) ||
    (/^(?:child\.)?(?:x)?markdigital\.cc\.bd-e2e\.test\.?$/.test(url.hostname) &&
      url.pathname === PROTECTED_SERIALIZATION_PATH));

// Chromium uses real loopback HTTP behind owned DNS mappings. Firefox uses
// its existing real HTTP proxy; neither path fulfills a Playwright route.
export async function createSerializationFixture(e, token = null) {
  const requests = [], documents = [];
  if (!e.worker) {
    const previous = e.config.fixtureHtml, previousHttp = e.config.fixtureHttpUrl;
    const ownsProtected = url => ownsProtectedSerializationUrl(url) &&
      url.port === String(e.proxy.port) && token !== null &&
      url.searchParams.get('qa136')?.startsWith(token + '-');
    e.config.fixtureHttpUrl = url => ownsProtected(url) || previousHttp?.(url) === true;
    e.config.fixtureHtml = url => {
      if (!ownsSerializationUrl(url)) return previous?.(url);
      const document = { id: randomUUID(), url: url.href }; documents.push(document);
      return serializationHtml(document.url, document.id);
    };
    return { port: e.proxy.port, documents,
      get requests() { return e.events.filter(event => ownsSerializationUrl(new URL(event.url))); },
      hits(url) { return e.events.filter(event => event.url === serializationRequestUrl(url))
        .map(event => ({ ...event, id: documents.find(document => document.url === event.url)?.id })); },
      close: async () => { e.config.fixtureHtml = previous; e.config.fixtureHttpUrl = previousHttp; } };
  }
  const previous = e.navigationFixture;
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method !== 'GET' || !fixture.owns(url)) { res.writeHead(404); res.end(); return; }
    const document = { id: randomUUID(), url: url.href, rawTarget: req.url, host: req.headers.host };
    requests.push(document); documents.push(document);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(serializationHtml(document.url, document.id));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const fixture = { port, requests, documents,
    owns: url => ownsSerializationUrl(url) && url.port === String(port) &&
      (!ownsProtectedSerializationUrl(url) || (token !== null &&
        url.searchParams.get('qa136')?.startsWith(token + '-'))),
    hits: url => requests.filter(request => request.url === serializationRequestUrl(url)),
    async close() { e.navigationFixture = previous; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
  e.navigationFixture = fixture;
  return fixture;
}

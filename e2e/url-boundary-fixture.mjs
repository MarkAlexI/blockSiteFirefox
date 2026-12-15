import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { serializationHtml } from './url-serialization-fixture.mjs';
import { BOUNDARY_HOST, POSITIVE_HOST } from './url-boundary-evidence.mjs';

// Ownership is carried by the path so absent queries and fragments stay absent.
export const ownsBoundaryUrl = (url, token) => url.protocol === 'http:' &&
  [BOUNDARY_HOST, POSITIVE_HOST].includes(url.hostname) && url.pathname.startsWith(`/qa139/${token}/`);
export async function createBoundaryFixture(e, token) {
  const requests = [], documents = [];
  if (!e.worker) {
    const previous = e.config.fixtureHtml;
    e.config.fixtureHtml = url => {
      if (!ownsBoundaryUrl(url, token)) return previous?.(url);
      const document = { id: randomUUID(), url: url.href }; documents.push(document);
      return serializationHtml(document.url, document.id);
    };
    return { port: e.proxy.port, documents,
      get requests() { return e.events.filter(event => ownsBoundaryUrl(new URL(event.url), token)); },
      close: async () => { e.config.fixtureHtml = previous; } };
  }
  const previous = e.navigationFixture;
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!ownsBoundaryUrl(url, token)) { res.writeHead(404); res.end(); return; }
    const document = { id: randomUUID(), url: url.href, rawTarget: req.url, host: req.headers.host };
    requests.push(document); documents.push(document);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(serializationHtml(document.url, document.id));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const fixture = { port, requests, documents,
    owns: url => ownsBoundaryUrl(url, token) && url.port === String(port),
    async close() { e.navigationFixture = previous; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
  e.navigationFixture = fixture;
  return fixture;
}

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { serializationHtml } from './url-serialization-fixture.mjs';
import { IDN_HOST, DOT_HOST } from './url-canonicalization-evidence.mjs';

const hosts = new Set([IDN_HOST, 'child.' + IDN_HOST, 'x' + IDN_HOST, 'bucher.bd-e2e.test',
  DOT_HOST, 'child.' + DOT_HOST, 'x' + DOT_HOST]);
export const ownsCanonicalizationUrl = url => url.protocol === 'http:' && hosts.has(url.hostname) && url.searchParams.has('qa137');
export async function createCanonicalizationFixture(e) {
  const requests = [], documents = [];
  if (!e.worker) {
    const previous = e.config.fixtureHtml;
    e.config.fixtureHtml = url => {
      if (!ownsCanonicalizationUrl(url)) return previous?.(url);
      const document = { id: randomUUID(), url: url.href }; documents.push(document);
      return serializationHtml(document.url, document.id);
    };
    return { port: e.proxy.port, documents,
      get requests() { return e.events.filter(event => ownsCanonicalizationUrl(new URL(event.url))); },
      hits(url) { return e.events.filter(event => event.url === url)
        .map(event => ({ ...event, id: documents.find(document => document.url === event.url)?.id })); },
      close: async () => { e.config.fixtureHtml = previous; } };
  }
  const previous = e.navigationFixture;
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const document = { id: randomUUID(), url: url.href, rawTarget: req.url, host: req.headers.host };
    requests.push(document); documents.push(document);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(serializationHtml(document.url, document.id));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const fixture = { port, requests, documents,
    owns: url => ownsCanonicalizationUrl(url) && url.port === String(port),
    hits: url => requests.filter(request => request.url === url),
    async close() { e.navigationFixture = previous; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
  e.navigationFixture = fixture;
  return fixture;
}

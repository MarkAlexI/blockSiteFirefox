import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { serializationHtml } from './url-serialization-fixture.mjs';
import { IPV4_HOST, IPV4_POSITIVE_HOST, IPV4_NEGATIVE_HOST } from './url-ipv4-evidence.mjs';

const hosts = new Set([IPV4_HOST, IPV4_POSITIVE_HOST, IPV4_NEGATIVE_HOST]);
export const ownsIpv4Url = (url, token) => url.protocol === 'http:' && hosts.has(url.hostname) &&
  url.pathname.startsWith(`/qa140/${token}/`);

// Numeric loopback visits use a real HTTP listener in both browsers. Firefox's
// existing offline proxy still serves only the two owned .test controls.
export async function createIpv4Fixture(e, token) {
  const directRequests = [], documents = [];
  const previousNavigation = e.navigationFixture, previousHtml = e.config?.fixtureHtml;
  const html = (url, transport, extra = {}) => {
    const document = { id: randomUUID(), url: url.href, transport, ...extra };
    documents.push(document);
    if (transport === 'http-loopback') directRequests.push(document);
    return serializationHtml(document.url, document.id);
  };
  let port;
  const owns = url => ownsIpv4Url(url, token) && url.port === String(port);
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!owns(url)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html(url, 'http-loopback', { rawTarget: req.url, host: req.headers.host }));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  port = server.address().port;
  if (!e.worker) e.config.fixtureHtml = url => owns(url) ? html(url, 'http-proxy') : previousHtml?.(url);
  const fixture = { port, documents, owns,
    get requests() {
      return [...directRequests, ...(!e.worker ? e.events.filter(event => owns(new URL(event.url))) : [])];
    },
    async close() {
      e.navigationFixture = previousNavigation;
      if (!e.worker) e.config.fixtureHtml = previousHtml;
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    }
  };
  if (e.worker) e.navigationFixture = fixture;
  return fixture;
}

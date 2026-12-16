import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { serializationHtml } from './url-serialization-fixture.mjs';
import { IPV6_HOST, IPV6_POSITIVE_HOST, IPV6_NEGATIVE_HOST } from './url-ipv6-evidence.mjs';

const hosts = new Set([IPV6_HOST, IPV6_POSITIVE_HOST, IPV6_NEGATIVE_HOST]);
export const ownsIpv6Url = (url, token) => url.protocol === 'http:' && hosts.has(url.hostname) &&
  url.pathname.startsWith(`/qa141/${token}/`);

// Bind both loopback families to the same owned port. Numeric visits must
// reach ::1; Chromium's existing DNS mapping reaches the IPv4 control listener.
export async function createIpv6Fixture(e, token) {
  const directRequests = [], documents = [];
  const previousNavigation = e.navigationFixture, previousHtml = e.config?.fixtureHtml;
  const html = (url, transport, extra = {}) => {
    const document = { id: randomUUID(), url: url.href, transport, ...extra };
    documents.push(document);
    if (transport !== 'http-proxy') directRequests.push(document);
    return serializationHtml(document.url, document.id);
  };
  let port;
  const owns = url => ownsIpv6Url(url, token) && url.port === String(port);
  const respond = (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!owns(url)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html(url, req.socket.localFamily === 'IPv6' ? 'http-ipv6' : 'http-ipv4',
      { rawTarget: req.url, host: req.headers.host, localFamily: req.socket.localFamily }));
  };
  const ipv4 = createServer(respond), ipv6 = createServer(respond);
  await new Promise((resolve, reject) => { ipv4.once('error', reject); ipv4.listen(0, '127.0.0.1', resolve); });
  port = ipv4.address().port;
  try {
    await new Promise((resolve, reject) => {
      ipv6.once('error', reject); ipv6.listen({ port, host: '::1', ipv6Only: true }, resolve);
    });
  } catch (error) {
    await new Promise(resolve => ipv4.close(resolve));
    throw error;
  }
  if (!e.worker) e.config.fixtureHtml = url => owns(url) ? html(url, 'http-proxy') : previousHtml?.(url);
  const fixture = { port, documents, owns,
    get requests() {
      return [...directRequests, ...(!e.worker ? e.events.filter(event => owns(new URL(event.url))) : [])];
    },
    async close() {
      e.navigationFixture = previousNavigation;
      if (!e.worker) e.config.fixtureHtml = previousHtml;
      for (const server of [ipv6, ipv4]) server.closeAllConnections();
      await Promise.all([ipv6, ipv4].map(server => new Promise(resolve => server.close(resolve))));
    }
  };
  if (e.worker) e.navigationFixture = fixture;
  return fixture;
}

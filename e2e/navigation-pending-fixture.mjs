import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Hold headers, not only a document body: the old redirect page must remain
// committed while a real replacement navigation is already on the wire.
export async function startNavigationPendingFixture() {
  const requests = [], gates = [], sockets = new Set(); let origin;
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin);
    const entry = { path: url.pathname, query: url.search, at: Date.now() }; requests.push(entry);
    response.setHeader('cache-control', 'no-store');
    response.on('finish', () => Object.assign(entry, { finishedAt: Date.now(), status: response.statusCode }));
    response.on('close', () => { if (!response.writableFinished) entry.abortedAt = Date.now(); });
    if (url.pathname === '/pending/newer') { gates.push({ response, entry }); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>BD pending fixture</title><body data-pending-landing="target">Allowed target</body>');
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests, owns: url => url.origin === origin,
    get pending() { return gates.filter(gate => !gate.releasedAt && !gate.response.destroyed).length; },
    release() {
      assert.equal(gates.length, 1, 'exactly one native replacement document request');
      const gate = gates[0];
      assert.ok(!gate.releasedAt && !gate.response.destroyed, 'replacement navigation is still pending');
      gate.releasedAt = Date.now();
      gate.response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      gate.response.end('<!doctype html><title>Newer visit</title><body data-pending-landing="newer">Newer visit</body>');
      return gate.releasedAt;
    },
    async close() { for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  };
}

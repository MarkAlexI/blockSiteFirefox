import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Both tabs request exactly the same URL. Hold real HTTP responses, without
// intercepting extension APIs or synthesizing any browser navigation events.
export async function startNavigationRestartFixture() {
  const requests = [], gates = [], sockets = new Set();
  let origin;
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin);
    const entry = { path: url.pathname, at: Date.now() }; requests.push(entry);
    response.setHeader('cache-control', 'no-store');
    response.on('finish', () => Object.assign(entry, {
      finishedAt: Date.now(), status: response.statusCode,
      location: response.getHeader('location') ?? null
    }));
    if (url.pathname === '/restart/shared') {
      const index = gates.length;
      const gate = { response, entry, index }; gates.push(gate);
      // A lost checkpoint must fail promptly, not start an unbounded loop.
      if (index >= 2) { response.writeHead(508); response.end('Repeated authorized target'); }
      return;
    }
    if (/^\/restart\/bridge\/[01]$/.test(url.pathname)) {
      const index = Number(url.pathname.at(-1));
      response.writeHead(302, { location: `${origin}/restart/protected/${index}` });
      response.end(); return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>BD restart fixture</title><h1>BD restart fixture</h1>');
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests,
    owns: url => url.origin === origin,
    get pending() { return gates.filter(gate => !gate.releasedAt && !gate.response.destroyed).length; },
    release(index) {
      const gate = gates[index];
      assert.ok(index < 2 && gate && !gate.releasedAt && !gate.response.destroyed, 'one live unreleased HTTP gate');
      gate.releasedAt = Date.now();
      gate.response.writeHead(301, { location: `${origin}/restart/bridge/${index}` });
      gate.response.end();
      return gate.releasedAt;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}

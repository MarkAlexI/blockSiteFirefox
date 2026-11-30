import assert from 'node:assert/strict';
import { createServer } from 'node:http';

export async function startNavigationCompletionFixture() {
  const requests = [], gates = [], sockets = new Set();
  let origin;
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin), entry = { at: Date.now(), path: url.pathname, url: url.href };
    requests.push(entry); response.setHeader('cache-control', 'no-store');
    response.on('finish', () => Object.assign(entry, { status: response.statusCode,
      location: response.getHeader('location') ?? null, finishedAt: Date.now() }));
    if (url.pathname === '/r09/loop-target') {
      const index = gates.length;
      gates.push({ index, entry, response });
      // A broken guard must fail rather than rely on an unbounded HTTP loop.
      if (index >= 2) { response.writeHead(508); response.end('Fixture safety stop'); }
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>BD completion fixture</title><h1>BD completion fixture</h1>');
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const urls = { start: `${origin}/r09/start`, sourceWeb: `${origin}/r09/protected/web`,
    sourceLoop: `${origin}/r09/protected/loop`, web: `${origin}/r09/web?encoded=a%2Fb#web%2Ffragment`,
    spa: `${origin}/r09/web?encoded=a%2Fb#spa%2Ffragment`, old: `${origin}/r09/old#old%2Ffragment`,
    loop: `${origin}/r09/loop-target?encoded=a%2Fb#loop%2Ffragment` };
  return { origin, urls, requests, owns: url => url.protocol === 'http:' && url.origin === origin,
    get pending() { return gates.filter(g => !g.entry.releasedAt && !g.response.destroyed).map(g => g.index); },
    release(index) {
      const gate = gates[index];
      assert.ok(gate && index < 2 && !gate.entry.releasedAt && !gate.response.destroyed, 'one owned live HTTP gate');
      gate.entry.releasedAt = Date.now();
      gate.response.writeHead(302, { location: `${urls.sourceLoop}#return%2Ffragment` });
      gate.response.end('Native HTTP return'); return gate.entry.releasedAt;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}

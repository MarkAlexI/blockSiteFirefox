import { createServer } from 'node:http';

// One native server redirect follows each extension redirect document. Hold
// headers until the test observes that hop's durable checkpoint and counters.
export async function startNavigationLongFixture() {
  const length = 40, requests = [], pending = new Map(), sockets = new Set();
  let origin;
  const tag = step => String(step).padStart(2, '0');
  const blocked = (mode, step) => `${origin}/r07/${mode}/blocked/${tag(step)}`;
  const target = (mode, step) => `${origin}/r07/${mode}/target/${tag(step)}?encoded=a%2Fb&step=${step}#hop-${tag(step)}%2Ffragment`;
  const landing = '/r07/safe/landing?encoded=a%2Fb#final%2Ffragment';
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin);
    const entry = { url: url.href, path: url.pathname, at: Date.now() }; requests.push(entry);
    response.setHeader('cache-control', 'no-store');
    response.on('finish', () => { entry.status = response.statusCode;
      entry.location = response.getHeader('location') ?? null; entry.finishedAt = Date.now(); });
    const match = /^\/r07\/(safe|loop)\/target\/(\d{2})$/.exec(url.pathname);
    if (match) {
      const mode = match[1], step = Number(match[2]), key = `${mode}:${step}`;
      entry.mode = mode; entry.step = step;
      if (step >= length) { response.writeHead(404); response.end('invalid step'); return; }
      // A broken protection path must fail, not create an unbounded loop or
      // mistake the fixture's safety page for extension enforcement.
      if (requests.filter(item => item.path === entry.path).length > 1) {
        response.writeHead(508); response.end('fixture safety stop'); return;
      }
      const location = step + 1 < length
        ? `${blocked(mode, step + 1)}?encoded=a%2Fb#route-${tag(step + 1)}%2Ffragment`
        : mode === 'safe' ? `${origin}${landing}` : `${blocked(mode, 0)}#return%2Ffragment`;
      pending.set(key, { response, mode, step, location, status: step % 2 ? 302 : 301 });
      response.on('close', () => pending.delete(key));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><head><title>BD long redirect fixture</title></head><body><h1>BD long redirect landing</h1></body></html>');
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, length, requests, blocked, target, landing: `${origin}${landing}`,
    owns: url => url.protocol === 'http:' && url.origin === origin,
    get pending() { return [...pending.values()].map(({ mode, step }) => ({ mode, step })); },
    release(mode, step) {
      const key = `${mode}:${step}`, held = pending.get(key);
      if (!held) throw new Error(`No held HTTP response for ${key}`);
      pending.delete(key);
      held.response.writeHead(held.status, { location: held.location }); held.response.end('native server redirect');
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}

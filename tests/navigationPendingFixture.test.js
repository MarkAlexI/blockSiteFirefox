import test from 'node:test';
import assert from 'node:assert/strict';
import { startNavigationPendingFixture } from '../e2e/navigation-pending-fixture.mjs';

test('pending fixture withholds real headers until release and preserves the wire query', async () => {
  const server = await startNavigationPendingFixture();
  try {
    const target = await fetch(`${server.origin}/pending/target?q=one%20two#target-fragment`); await target.text();
    let received = false;
    const pending = fetch(`${server.origin}/pending/newer?q=one%20two#newer-fragment`).then(response => { received = true; return response; });
    const deadline = Date.now() + 5000;
    while (!server.pending && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(server.pending, 1); assert.equal(received, false);
    const request = server.requests.find(r => r.path === '/pending/newer');
    assert.equal(request.query, '?q=one%20two'); assert.equal(request.status, undefined);
    const at = server.release(); const response = await pending;
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /data-pending-landing="newer"/);
    assert.ok(request.finishedAt >= at); assert.equal(request.abortedAt, undefined);
    assert.throws(() => server.release(), /still pending/);
    assert.equal(server.owns(new URL(server.origin)), true);
    assert.equal(server.owns(new URL('https://other.example')), false);
  } finally { await server.close(); }
});

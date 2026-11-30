import test from 'node:test';
import assert from 'node:assert/strict';
import { get as httpsGet } from 'node:https';
import { get as httpGet } from 'node:http';
import { startNavigationCompletionFixture } from '../e2e/navigation-completion-fixture.mjs';
import { requireNavigationCompletionTransport } from '../e2e/navigation-completion-evidence.mjs';

function request(url, ca) {
  return new Promise((resolve, reject) => {
    const get = new URL(url).protocol === 'https:' ? httpsGet : httpGet;
    const req = get(url, { ca, agent: false, rejectUnauthorized: true }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, location: response.headers.location,
        authorized: response.socket?.authorized, body }));
    });
    req.once('error', reject);
  });
}
const evidence = fixture => ({ urls: fixture.urls, requests: fixture.requests,
  transport: { protocol: fixture.protocol, origin: fixture.origin, tls: fixture.tls } });

test('HTTPS completion fixture requires its own CA, uses native TLS and retains a held redirect with encoded fragments', async () => {
  const fixture = await startNavigationCompletionFixture({ protocol: 'https:' });
  try {
    await assert.rejects(request(fixture.urls.start), error =>
      ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(error.code));
    assert.equal(fixture.requests.length, 0, 'untrusted TLS never reaches the HTTP handler');
    const page = await request(fixture.urls.web, fixture.tls.ca);
    assert.equal(page.status, 200); assert.equal(page.authorized, true);
    const returning = request(fixture.urls.loop, fixture.tls.ca);
    const deadline = Date.now() + 2000;
    while (!fixture.pending.includes(0) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(fixture.pending, [0]);
    assert.equal(fixture.requests.at(-1).status, undefined, 'real TLS response headers are still held');
    fixture.release(0);
    const redirect = await returning;
    assert.equal(redirect.status, 302);
    assert.equal(redirect.location, `${fixture.urls.sourceLoop}#return%2Ffragment`);
    assert.ok(fixture.requests.every(r => r.encrypted && /^TLSv1\.[23]$/.test(r.tlsProtocol)));
    requireNavigationCompletionTransport(evidence(fixture));
    assert.throws(() => requireNavigationCompletionTransport({ ...evidence(fixture),
      urls: { ...fixture.urls, sourceLoop: fixture.urls.sourceLoop.replace('https:', 'http:') } }), /selected transport/);
    assert.throws(() => requireNavigationCompletionTransport({ ...evidence(fixture),
      requests: fixture.requests.map(r => ({ ...r, encrypted: false })) }), /native transport/);
    assert.equal(fixture.owns(new URL(fixture.urls.start)), true);
    assert.equal(fixture.owns(new URL(fixture.urls.start.replace('https:', 'http:'))), false);
  } finally { await fixture.close(); await fixture.close(); }
});

test('HTTP completion control stays plaintext and the oracle rejects a claimed TLS socket', async () => {
  const fixture = await startNavigationCompletionFixture();
  try {
    assert.equal((await request(fixture.urls.start)).status, 200);
    requireNavigationCompletionTransport(evidence(fixture));
    assert.equal(fixture.tls, null);
    assert.throws(() => requireNavigationCompletionTransport({ ...evidence(fixture),
      requests: fixture.requests.map(r => ({ ...r, encrypted: true, tlsProtocol: 'TLSv1.3' })) }), /native transport/);
  } finally { await fixture.close(); }
  await assert.rejects(startNavigationCompletionFixture({ protocol: 'ftp:' }), /owned HTTP/);
});

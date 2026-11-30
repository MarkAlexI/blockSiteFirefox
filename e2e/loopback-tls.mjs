import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createHash, X509Certificate } from 'node:crypto';

const execute = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Private keys exist only in this owned temporary directory and server memory.
// The CA is never installed in the operating system or a personal profile.
export async function createLoopbackTls() {
  const root = await mkdtemp(path.join(tmpdir(), 'bd-r09-tls-'));
  const file = name => path.join(root, name);
  const openssl = args => execute(process.env.BD_OPENSSL || 'openssl', args,
    { timeout: 15_000, windowsHide: true });
  try {
    await openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
      '-keyout', file('ca.key'), '-out', file('ca.pem'), '-days', '2',
      '-subj', '/CN=BlockDistraction R09 Test CA',
      '-addext', 'basicConstraints=critical,CA:TRUE',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
    await openssl(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256',
      '-keyout', file('server.key'), '-out', file('server.csr'), '-subj', '/CN=127.0.0.1']);
    await writeFile(file('server.ext'), [
      'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth', 'subjectAltName=IP:127.0.0.1'
    ].join('\n'));
    await openssl(['x509', '-req', '-sha256', '-in', file('server.csr'),
      '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial',
      '-out', file('server.pem'), '-days', '2', '-extfile', file('server.ext')]);
    const ca = await readFile(file('ca.pem'), 'utf8'), key = await readFile(file('server.key')),
      cert = await readFile(file('server.pem'));
    const spki = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
    return { ca, key, cert, spki, caSha256: hash(ca), certificateSha256: hash(cert) };
  } finally { await rm(root, { recursive: true, force: true }); }
}

import { execFile, execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connect, createSecureContext } from 'node:tls';

/** Anything that answers requests, such as a Hono app holding the real platform routes. */
export interface RequestHandler { request(input: Request): Response | Promise<Response> }

export const TLS_IDENTITY_HELPER = resolve('distro/customer-vps/host-bin/matrix-tls-identity');
export const MACHINE_ID = '6a0c4f8e-3b1d-4f2a-9c7e-1d2b3c4d5e6f';

const listen = async (server: Server) => {
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  return (server.address() as AddressInfo).port;
};

export interface Result { status: number | null; signal: string | null; stdout: string; stderr: string }
export function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<Result> {
  return new Promise((done) => {
    const child = execFile(file, args, { timeout: 60_000, env: env ?? process.env }, (_error, stdout, stderr) => {
      done({ status: child.exitCode, signal: child.signalCode, stdout, stderr });
    });
  });
}

const closers: (() => Promise<unknown>)[] = [];
export async function cleanupTlsFixtures() {
  for (const close of closers.splice(0).reverse()) await close();
}
const closeServer = (server: Server) => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); });

export async function temporaryRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'matrix-tls-identity-')));
  closers.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** A real HTTPS origin for platform routes, with the certificate file a client must trust. */
export async function servePlatform(handler: RequestHandler, observe?: (request: Request) => Promise<void> | void) {
  const directory = await temporaryRoot();
  const [key, cert] = [join(directory, 'key.pem'), join(directory, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const requests: { method: string; path: string; status: number; body: string }[] = [];
  const server = createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    const request = new Request(`https://platform.test${incoming.url}`, {
      method: incoming.method, headers: incoming.headers as Record<string, string>, ...(body ? { body } : {}),
    });
    await observe?.(request.clone());
    const response = await handler.request(request);
    requests.push({ method: incoming.method!, path: incoming.url!, status: response.status, body });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(await response.text());
  });
  const port = await listen(server);
  closers.push(() => closeServer(server));
  return { origin: `https://127.0.0.1:${port}`, port, ca: cert, requests, stop: () => closeServer(server) };
}

export const pinOf = (pem: string | Buffer) => {
  const certificate = new X509Certificate(pem);
  return createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
};

/**
 * A VPS filesystem with a TLS front end that loads the installed pair the way
 * nginx does: at start and on reload, refusing a pair that does not match.
 */
export async function createTlsHost(options: {
  origin?: string; ca?: string; token?: string; machineId?: string; env?: string; certificate?: { bits: number; expired?: boolean };
} = {}) {
  const root = await temporaryRoot();
  const tls = join(root, 'opt/matrix/tls');
  for (const path of ['opt/matrix/env', 'etc/ssl/certs', 'etc/nginx', 'etc/systemd/system', 'usr/sbin', 'usr/bin']) {
    await mkdir(join(root, path), { recursive: true });
  }
  await writeFile(join(root, 'opt/matrix/env/host.env'), [
    `MATRIX_MACHINE_ID=${options.machineId ?? MACHINE_ID}`, `PLATFORM_INTERNAL_URL=${options.origin ?? ''}`,
    'UPGRADE_TOKEN=' + 'f'.repeat(64), 'MATRIX_AUTH_TOKEN=' + 'f'.repeat(64),
    ...(options.token === undefined ? [] : [`MATRIX_SYNC_RUNTIME_TOKEN=${options.token}`]), options.env ?? '', '',
  ].join('\n'));
  if (options.ca) await writeFile(join(root, 'etc/ssl/certs/ca-certificates.crt'), await readFile(options.ca));
  if (options.certificate) {
    await mkdir(tls, { mode: 0o750 });
    await chmod(tls, 0o750);
    const dates = options.certificate.expired ? ['-not_before', '20200101000000Z', '-not_after', '20200131000000Z'] : ['-days', '60'];
    const [key, csr, cert] = [join(tls, 'key.pem'), join(root, 'request.pem'), join(tls, 'cert.pem')];
    execFileSync('openssl', ['req', '-newkey', `rsa:${options.certificate.bits}`, '-nodes', '-subj', '/CN=customer-vps.matrix-os.local',
      '-keyout', key, '-out', csr], { stdio: 'ignore' });
    if (options.certificate.expired) {
      // `openssl x509` in OpenSSL 3.0 cannot set absolute dates; `openssl ca` can.
      const config = join(root, 'ca.cnf');
      await writeFile(join(root, 'index.txt'), '');
      await writeFile(config, `[ca]\ndefault_ca=d\n[d]\ndatabase=${root}/index.txt\nnew_certs_dir=${root}\nrand_serial=yes\ndefault_md=sha256\npolicy=p\n[p]\ncommonName=supplied\n`);
      execFileSync('openssl', ['ca', '-batch', '-selfsign', '-config', config, '-keyfile', key, '-in', csr, '-out', cert, '-notext',
        '-startdate', dates[1]!, '-enddate', dates[3]!], { stdio: 'ignore' });
    } else {
      execFileSync('openssl', ['x509', '-req', '-in', csr, '-signkey', key, '-out', cert, ...dates], { stdio: 'ignore' });
    }
  }

  const pair = async () => ({ key: await readFile(join(tls, 'key.pem')), cert: await readFile(join(tls, 'cert.pem')) });
  // `cannotStart` names the binaries that pass their configuration test and then fail.
  const nginx = { state: 'inactive', enablement: 'enabled', configurationInvalid: false, cannotStart: '' as string | string[], commands: [] as string[] };
  const selected = () => (existsSync(join(root, 'etc/systemd/system/nginx.service.d/matrix-nginx.conf'))
    ? 'usr/local/libexec/matrix-nginx/nginx' : 'usr/sbin/nginx');
  let front: ReturnType<typeof createHttpsServer> | undefined;
  let port = 0;
  const load = async () => { front!.setSecureContext(await pair()); };
  /** Only nginx starts, and only when the pair on disk is usable. */
  const restart = async () => {
    if (front) await closeServer(front);
    front = undefined;
    try {
      if ([nginx.cannotStart].flat().includes(selected())) throw new Error('crashed');
      // Only apt's nginx is checked against `configurationInvalid`, as `nginx -t` below.
      if (nginx.configurationInvalid && selected() === 'usr/sbin/nginx') throw new Error('invalid configuration');
      await mkdir(join(root, 'proc/42'), { recursive: true });
      await rm(join(root, 'proc/42/exe'), { force: true });
      await symlink(join(root, selected()), join(root, 'proc/42/exe'));
      const next = createHttpsServer(await pair(), (_request, response) => response.end('ok'));
      await new Promise<void>((done) => { next.listen(port, '127.0.0.1', done); });
      port = (next.address() as AddressInfo).port;
      front = next;
      nginx.state = 'active';
    } catch (error: unknown) {
      if (!(error instanceof Error)) throw error;
      nginx.state = 'failed';
    }
  };
  /** An operator's `systemctl stop nginx`. */
  const stop = async () => {
    if (front) await closeServer(front);
    front = undefined;
    nginx.state = 'inactive';
  };
  const control = createHttpServer(async (request, response) => {
    const command = decodeURIComponent(request.url!.slice(1));
    nginx.commands.push(command);
    let failed = false;
    if (command.startsWith('nginx -t')) {
      try {
        if (nginx.configurationInvalid) throw new Error('invalid configuration');
        createSecureContext(await pair());
      } catch (error: unknown) { failed = error instanceof Error; }
    } else if (command === 'systemctl reload nginx') await load();
    else if (command === 'systemctl start nginx') await restart();
    else if (command === 'systemctl restart nginx') {
      await restart();
      failed = nginx.state !== 'active';
    }
    const answers: Record<string, string> = { 'systemctl is-active nginx': nginx.state, 'systemctl is-enabled nginx': nginx.enablement,
      'systemctl show --property=MainPID --value nginx': nginx.state === 'active' ? '42' : '0' };
    response.writeHead(failed ? 500 : 200).end(answers[command] ?? '');
  });
  const controlPort = await listen(control);
  closers.push(() => closeServer(control), async () => { if (front) await closeServer(front); });
  for (const [name, directory] of [['nginx', 'usr/sbin'], ['systemctl', 'usr/bin']] as const) {
    const file = join(root, directory, name);
    await writeFile(file, `#!/bin/bash\nargs="${name} $*"\nexec /usr/bin/curl --silent --fail "http://127.0.0.1:${controlPort}/\${args// /%20}"\n`);
    await chmod(file, 0o755);
  }

  return {
    root, tls, nginx, restart, stop,
    script: (file: string, action: string) => run('/usr/bin/python3', ['-I', file, action, '--root', root, '--https-port', String(port || 1)]),
    helper: (action: string) => run('/usr/bin/python3', ['-I', TLS_IDENTITY_HELPER, action, '--root', root, '--https-port', String(port || 1)]),
    python: (source: string, args: string[]) => run('/usr/bin/python3', ['-I', '-c', source, TLS_IDENTITY_HELPER, ...args, '--root', root, '--https-port', String(port || 1)]),
    read: (name: string) => readFile(join(tls, name)),
    files: async () => (await readdir(tls)).sort(),
    diskPin: async () => pinOf(await readFile(join(tls, 'cert.pem'))),
    servedCertificate: () => new Promise<X509Certificate>((done, reject) => {
      const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
        const certificate = socket.getPeerX509Certificate()!;
        socket.destroy();
        done(certificate);
      });
      socket.once('error', reject);
    }),
  };
}
export type TlsHost = Awaited<ReturnType<typeof createTlsHost>>;
export const servedPin = async (host: TlsHost) => pinOf((await host.servedCertificate()).toString());

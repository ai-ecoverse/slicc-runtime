import { parts } from './paths.mjs';

export const SEVEN_PROXY_PORT = 3128;
export const CA_FILE = '/etc/ssl/certs/slicc-kernel-ca.pem';
export const HEAD_MAX = 16384;
export const ADVISORY_HEADERS = Object.freeze([
  'referer',
  'cache-control',
  'pragma',
  'if-modified-since',
  'if-none-match',
]);
export const ADVISORY_PREFIXES = Object.freeze(['npm-', 'pacote-', 'sec-fetch-']);

const encoder = new TextEncoder();
const latin1 = new TextDecoder('latin1');
const CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const LOOPBACK = /^(localhost|.+\.localhost|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:.]+\])$/i;

function headEnd(bytes) {
  for (let i = 3; i < bytes.length; i++) {
    if (bytes[i] === 10 && bytes[i - 1] === 13 && bytes[i - 2] === 10 && bytes[i - 3] === 13)
      return i + 1;
  }
  return -1;
}

function join(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

export async function readTunnel(reader) {
  let got = new Uint8Array(0);
  for (;;) {
    const end = headEnd(got);
    if (end >= 0) {
      const line = latin1.decode(got.subarray(0, end)).split('\r\n')[0];
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(line)?.[1] ?? 0);
      if (status !== 200) throw Object.assign(new Error(`proxy: ${line}`), { status });
      return got.subarray(end);
    }
    if (got.length > HEAD_MAX) throw new Error('proxy: answer head too large');
    const { done, value } = await reader.read();
    if (done) throw new Error('proxy: closed before answering CONNECT');
    got = join(got, value);
  }
}

export function connectRequest(host, port) {
  const target = `${String(host).includes(':') ? `[${host}]` : host}:${port}`;
  return encoder.encode(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
}

export function prepend(conn, rest) {
  const source = conn.readable.getReader();
  let first = rest?.length ? rest : null;
  return {
    readable: new ReadableStream({
      async pull(controller) {
        if (first) {
          controller.enqueue(first);
          first = null;
          return;
        }
        const { done, value } = await source.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => source.cancel(reason),
    }),
    writable: conn.writable,
    close: () => conn.close(),
  };
}

export async function tunnel(conn, host, port) {
  try {
    const writer = conn.writable.getWriter();
    await writer.write(connectRequest(host, port));
    writer.releaseLock();
    const source = conn.readable.getReader();
    const rest = await readTunnel(source);
    source.releaseLock();
    return prepend(conn, rest);
  } catch (error) {
    await Promise.resolve(conn.close()).catch(() => {});
    throw error;
  }
}

export function proxyNetwork(dialProxy, { port = SEVEN_PROXY_PORT } = {}) {
  return {
    async dial(host, to) {
      return tunnel(await dialProxy({ port }), host, to);
    },
  };
}

export async function bridge(conn, dial) {
  let far;
  try {
    far = await dial();
  } catch {
    if (conn.reset) conn.reset();
    else conn.close();
    return;
  }
  await Promise.allSettled([
    conn.readable.pipeTo(far.writable),
    far.readable.pipeTo(conn.writable),
  ]);
  far.close();
  conn.close();
}

export function certificates(pem) {
  return String(pem ?? '').match(CERTIFICATE) ?? [];
}

export async function readCa(root, path = CA_FILE) {
  let dir = root;
  const names = parts(path);
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
  return (await (await dir.getFileHandle(names.at(-1))).getFile()).text();
}

export function proxyEnv(port = SEVEN_PROXY_PORT) {
  const url = `http://127.0.0.1:${port}`;
  return {
    NODE_USE_ENV_PROXY: '1',
    http_proxy: url,
    https_proxy: url,
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    no_proxy: 'localhost,127.0.0.1,::1',
    NO_PROXY: 'localhost,127.0.0.1,::1',
  };
}

export function advisory(name) {
  const lower = String(name).toLowerCase();
  return ADVISORY_HEADERS.includes(lower) || ADVISORY_PREFIXES.some((p) => lower.startsWith(p));
}

export function upgraded(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || parsed.port || LOOPBACK.test(parsed.hostname)) return url;
  parsed.protocol = 'https:';
  return parsed.href;
}

export function guestTransport(transport, { upgrade = true } = {}) {
  return {
    ...transport,
    fetch: (request) =>
      transport.fetch({
        ...request,
        url: upgrade ? upgraded(request.url) : request.url,
        headers: [...(request.headers ?? [])].filter(([name]) => !advisory(name)),
      }),
  };
}

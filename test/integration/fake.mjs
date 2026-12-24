import { normalize } from '../../src/paths.mjs';
import { FRAME } from '../../src/protocol.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function facadePipe(hook, stamp = { pid: 7, uid: 1000, gid: 1000 }) {
  const conn = hook(stamp, { name: 'demo' });
  let controller;
  const readable = new ReadableStream({
    start(c) {
      controller = c;
    },
  });
  let closed = false;
  conn.onmessage = (bytes) => {
    if (!closed) controller.enqueue(bytes.slice());
  };
  conn.onclose = () => {
    if (closed) return;
    closed = true;
    controller.close();
  };
  const writable = new WritableStream({
    write(chunk) {
      conn.send(chunk.slice());
    },
  });
  return {
    readable,
    writable,
    close() {
      if (!closed) {
        closed = true;
        conn.close('launcher closed');
        controller.close();
      }
    },
  };
}

export function fakeCtx({
  argv,
  env = {},
  cwd = '/w',
  files = {},
  stdin = [],
  tty = false,
  hook,
  connect,
  failWrites = false,
} = {}) {
  const out = { 1: [], 2: [] };
  const handlers = new Map();
  const kills = [];
  const raw = [];
  const input = stdin.map((chunk) => (typeof chunk === 'string' ? encoder.encode(chunk) : chunk));
  const resolvePath = (path) => normalize(path.startsWith('/') ? path : `${cwd}/${path}`);
  const fileBytes = (path) => {
    const data = files[path];
    if (data === undefined)
      throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    return typeof data === 'string' ? encoder.encode(data) : data;
  };
  const ctx = {
    argv,
    env,
    cwd,
    pid: 42,
    resolve: resolvePath,
    async open(path) {
      const data = fileBytes(path);
      return {
        size: async () => data.length,
        read: async (offset, length) => data.slice(offset, offset + length),
        close: async () => {},
      };
    },
    async write(fd, bytes) {
      if (failWrites) throw Object.assign(new Error('EPIPE'), { code: 'EPIPE' });
      out[fd].push(typeof bytes === 'string' ? encoder.encode(bytes) : bytes.slice());
      return bytes.length;
    },
    async read() {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return input.shift() ?? new Uint8Array(0);
    },
    isatty: async () => tty,
    tty: {
      size: async () => ({ columns: 100, rows: 30 }),
      setRaw: async (_fd, on) => raw.push(on),
    },
    signals: {
      on(name, handler) {
        handlers.set(name, handler);
      },
      reset(name) {
        handlers.delete(name);
      },
    },
    sync: {
      kill(pid, name) {
        kills.push({ pid, name });
      },
    },
    net: {
      connect: async () => (connect ? connect() : facadePipe(hook)),
    },
    fs: {
      readFile: async (path) => fileBytes(path),
      async writeFile(path, data) {
        files[path] = data;
      },
      async stat(path) {
        const data = fileBytes(path);
        return { isFile: true, size: data.length, mtimeMs: 1000 };
      },
      async readdir(dir) {
        const prefix = dir === '/' ? '/' : `${dir}/`;
        return Object.keys(files)
          .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
          .map((path) => path.slice(prefix.length));
      },
    },
  };
  return {
    ctx,
    files,
    kills,
    raw,
    handlers,
    signal: (name) => handlers.get(name)?.(),
    text: (fd) => decoder.decode(Buffer.concat(out[fd])),
  };
}

export async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return decoder.decode(Buffer.concat(chunks));
}

export { FRAME };

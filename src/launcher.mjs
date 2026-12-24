import {
  credit,
  EXIT_MISSING,
  FILE_MAX,
  FILE_PART,
  FORWARDED,
  FRAME,
  fileFrame,
  fileOf,
  frame,
  json,
  READ_MAX,
  reader,
  signalName,
  signalNumber,
  text,
  VERSION,
  WINDOW,
} from './protocol.mjs';
import { sniffFile } from './sniff.mjs';

export const STAGE_MAX = 1024 * 1024;
export const STAGE_COUNT = 64;
const SELF_IGNORED = new Set(['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH']);

export function parseArgv(argv) {
  if (argv[1] === '--binfmt') {
    const [, , file, argv0, ...args] = argv;
    return file ? { file, argv0: argv0 ?? file, args, binfmt: true } : null;
  }
  const [, file, ...args] = argv;
  if (!file || file === '--help' || file === '-h') return null;
  return { file, argv0: file, args, binfmt: false };
}

export function facadeVariable(name) {
  return `SLICC_${name.toUpperCase().replaceAll('-', '_')}_URL`;
}

export function facadeAddress(env, name, port) {
  const match = /^tcp:\/\/([^:/]+):(\d+)$/.exec(env?.[facadeVariable(name)] ?? '');
  if (match) return { host: match[1], port: Number(match[2]) };
  return port ? { host: '127.0.0.1', port } : null;
}

export async function inspectFile(ctx, path) {
  const file = await ctx.open(path, { read: true });
  try {
    return await sniffFile((offset, length) => file.read(offset, length));
  } finally {
    await file.close();
  }
}

const stampOf = (path, stat) => ({ path, size: stat.size, mtime: Math.round(stat.mtimeMs ?? 0) });

export async function stamps(ctx, file, cwd, { max = STAGE_MAX, count = STAGE_COUNT } = {}) {
  const out = [stampOf(file, await ctx.fs.stat(file))];
  const names = await ctx.fs.readdir(cwd).catch(() => []);
  for (const name of names.slice(0, count)) {
    const path = `${cwd === '/' ? '' : cwd}/${name}`;
    if (path === file) continue;
    const stat = await ctx.fs.stat(path).catch(() => null);
    if (stat?.isFile && stat.size <= max) out.push(stampOf(path, stat));
  }
  return out;
}

async function size(ctx) {
  return ctx.tty
    .size(1)
    .catch(() => ctx.tty.size(0))
    .catch(() => ({ columns: 80, rows: 24 }));
}

function sender(conn) {
  const writer = conn.writable.getWriter();
  let sending = Promise.resolve();
  const raw = (bytes) => {
    sending = sending.then(() => writer.write(bytes)).catch(() => {});
    return sending;
  };
  return { raw, send: (type, payload) => raw(frame(type, payload)) };
}

function lineOf(message) {
  return message.endsWith('\n') ? message : `${message}\n`;
}

async function refuse(ctx, prefix, refused) {
  if (typeof refused === 'string') {
    await ctx.write(2, lineOf(`${prefix}: ${refused}`));
    return EXIT_MISSING;
  }
  await ctx.write(2, lineOf(refused.message));
  return refused.code ?? EXIT_MISSING;
}

async function pumpStdin(ctx, out, window, stop) {
  for (;;) {
    const bytes = await ctx.read(0, READ_MAX).catch(() => new Uint8Array(0));
    if (stop.aborted) return;
    if (!bytes.length) {
      await out.send(FRAME.EOF);
      return;
    }
    await out.send(FRAME.STDIN, bytes);
    await window.spend(bytes.length);
    if (stop.aborted) return;
  }
}

async function sendWhole(ctx, out, path) {
  const data = await ctx.fs.readFile(path);
  if (data.length <= FILE_MAX) await out.raw(fileFrame(FRAME.FILE, path, data));
}

async function sendParts(ctx, out, path) {
  const { isFile, size } = await ctx.fs.stat(path);
  if (!isFile) return;
  const file = await ctx.open(path, { read: true });
  try {
    let at = 0;
    let more = true;
    while (more) {
      const data = await file.read(at, FILE_PART);
      if (data.length || !at) await out.raw(fileFrame(FRAME.FILE, path, data, size));
      at += data.length;
      more = data.length > 0 && at <= size;
    }
  } finally {
    await file.close();
  }
}

async function serveNeed(ctx, out, payload) {
  const { paths = [], parts = false } = json(payload) ?? {};
  const send = parts ? sendParts : sendWhole;
  for (const path of paths) await send(ctx, out, path).catch(() => {});
  await out.send(FRAME.READY);
}

async function servePut(ctx, prefix, payload) {
  const put = fileOf(payload);
  await ctx.fs.writeFile(put.path, put.data).catch(async (error) => {
    await ctx.write(2, `${prefix}: ${put.path}: ${error.message}\n`).catch(() => {});
  });
}

async function output(ctx, out, fd, payload) {
  try {
    await ctx.write(fd, payload);
  } catch {
    return { signal: 13 };
  }
  await out.send(FRAME.ACK, JSON.stringify({ n: payload.length }));
  return null;
}

async function handle(session, { type, payload }) {
  const { ctx, out, options, state } = session;
  if (type === FRAME.STDOUT || type === FRAME.STDERR)
    return output(ctx, out, type === FRAME.STDOUT ? 1 : 2, payload);
  if (type === FRAME.STARTED) {
    if (!state.pumping && options.stdin !== false) {
      state.pumping = true;
      void pumpStdin(ctx, out, session.window, session.stop.signal);
    }
    await options.onStarted?.(json(payload) ?? {});
    return null;
  }
  if (type === FRAME.CREDIT) return session.window.ack(json(payload)?.n ?? 0) ?? null;
  if (type === FRAME.NEED) return (await serveNeed(ctx, out, payload)) ?? null;
  if (type === FRAME.PUT) return (await servePut(ctx, session.prefix, payload)) ?? null;
  if (type === FRAME.EXIT) return json(payload) ?? { error: 'EPROTO: bad exit' };
  if (type === FRAME.ERROR) return { error: text(payload) };
  if (type === FRAME.REFUSED) return { refused: json(payload) ?? { message: text(payload) } };
  return (await options.onFrame?.({ type, payload }, session)) ?? null;
}

async function converse(session, conn) {
  const parse = reader();
  const input = conn.readable.getReader();
  for (;;) {
    const { done, value } = await input.read();
    if (done) return null;
    for (const message of parse(value)) {
      const end = await handle(session, message);
      if (end) return end;
    }
  }
}

async function finish(ctx, prefix, end) {
  if (end.error) {
    await ctx.write(2, lineOf(`${prefix}: ${end.error}`));
    return EXIT_MISSING;
  }
  if (end.refused) return refuse(ctx, prefix, end.refused);
  const number = end.signal === undefined || end.signal === null ? null : signalNumber(end.signal);
  if (end.signal !== undefined && end.signal !== null) {
    if (!number) return 128;
    const name = signalName(number);
    if (!SELF_IGNORED.has(name) && ctx.sync?.kill) {
      ctx.signals.reset(name);
      ctx.sync.kill(ctx.pid, name);
    }
    return 128 + number;
  }
  return Number.isInteger(end.code) ? end.code & 255 : 1;
}

async function prepare(ctx, options, asked) {
  const bare = !asked.file.includes('/') && options.bare !== false;
  const path = bare ? null : ctx.resolve(asked.file);
  if (!path || options.sniff === false) return { path, info: null };
  try {
    return { path, info: await inspectFile(ctx, path) };
  } catch (error) {
    return { path, failed: `${asked.file}: ${error.message}` };
  }
}

async function openFacade(ctx, options, prefix) {
  const address = facadeAddress(ctx.env, options.facade, options.port);
  if (!address) {
    const label = options.label ?? `${options.facade} runtime`;
    await ctx.write(
      2,
      `${prefix}: this kernel has no ${label} (${facadeVariable(options.facade)} is not set)\n`
    );
    return null;
  }
  try {
    return await ctx.net.connect(address);
  } catch (error) {
    const label = options.label ?? `${options.facade} runtime`;
    await ctx.write(2, `${prefix}: the ${label} isn't running (${error.message})\n`);
    return null;
  }
}

async function helloOf(ctx, options, asked, found, tty) {
  const { columns: cols, rows } = tty ? await size(ctx) : { columns: 0, rows: 0 };
  const extra = (await options.hello?.({ ctx, asked, path: found.path, info: found.info })) ?? {};
  return {
    v: VERSION,
    file: found.path ?? asked.file,
    argv0: asked.argv0,
    args: asked.args,
    binfmt: asked.binfmt,
    cwd: ctx.cwd,
    env: ctx.env,
    tty,
    cols,
    rows,
    info: found.info,
    ...extra,
  };
}

function watchSignals(ctx, options, out, tty) {
  for (const name of options.signals ?? FORWARDED)
    ctx.signals.on(name, () => void out.send(FRAME.SIGNAL, name));
  if (!tty) return;
  ctx.signals.on('SIGWINCH', async () => {
    const now = await size(ctx);
    await out.send(FRAME.RESIZE, JSON.stringify({ cols: now.columns, rows: now.rows }));
  });
}

export async function runLauncher(ctx, options) {
  const prefix = options.name ?? options.facade;
  const asked = parseArgv(ctx.argv);
  if (!asked) {
    await ctx.write(2, lineOf(options.usage ?? `usage: ${prefix} <program> [args...]`));
    return 2;
  }
  const found = await prepare(ctx, options, asked);
  if (found.failed) return refuse(ctx, prefix, found.failed);
  const refused = await options.check?.({ ctx, asked, path: found.path, info: found.info });
  if (refused) return refuse(ctx, prefix, refused);
  const conn = await openFacade(ctx, options, prefix);
  if (!conn) return EXIT_MISSING;
  const tty = options.tty !== false && (await ctx.isatty(0)) && (await ctx.isatty(1));
  const out = sender(conn);
  await out.send(FRAME.HELLO, JSON.stringify(await helloOf(ctx, options, asked, found, tty)));
  watchSignals(ctx, options, out, tty);
  if (tty) await ctx.tty.setRaw(0, true);
  const window = credit(options.window ?? WINDOW);
  const session = { ctx, out, options, prefix, window, stop: new AbortController(), state: {} };
  let end = null;
  try {
    end = await converse(session, conn);
  } finally {
    session.stop.abort();
    window.release();
    if (tty) await ctx.tty.setRaw(0, false).catch(() => {});
    await Promise.resolve(conn.close()).catch(() => {});
  }
  const label = options.label ?? `${options.facade} runtime`;
  return finish(ctx, prefix, end ?? { error: `the ${label} closed the connection` });
}

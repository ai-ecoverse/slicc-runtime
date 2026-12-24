export const VERSION = 1;
export const HEADER = 5;
export const WINDOW = 1024 * 1024;
export const MAX_FRAME = 16 * 1024 * 1024;
export const READ_MAX = 64 * 1024;
export const CHUNK = 64 * 1024;
export const FILE_MAX = MAX_FRAME - 64 * 1024;
export const FILE_PART = 1024 * 1024;
export const EXIT_MISSING = 126;

export const FRAME = Object.freeze({
  HELLO: 1,
  STDIN: 2,
  EOF: 3,
  RESIZE: 4,
  SIGNAL: 5,
  ACK: 6,
  FILE: 7,
  READY: 8,
  STARTED: 16,
  STDOUT: 17,
  STDERR: 18,
  EXIT: 19,
  ERROR: 20,
  NEED: 21,
  PUT: 22,
  REFUSED: 23,
  CREDIT: 24,
});

export const SIGNALS = Object.freeze([
  null,
  'SIGHUP',
  'SIGINT',
  'SIGQUIT',
  'SIGILL',
  'SIGTRAP',
  'SIGABRT',
  'SIGBUS',
  'SIGFPE',
  'SIGKILL',
  'SIGUSR1',
  'SIGSEGV',
  'SIGUSR2',
  'SIGPIPE',
  'SIGALRM',
  'SIGTERM',
  'SIGSTKFLT',
  'SIGCHLD',
  'SIGCONT',
  'SIGSTOP',
  'SIGTSTP',
  'SIGTTIN',
  'SIGTTOU',
  'SIGURG',
  'SIGXCPU',
  'SIGXFSZ',
  'SIGVTALRM',
  'SIGPROF',
  'SIGWINCH',
  'SIGIO',
  'SIGPWR',
  'SIGSYS',
]);

export const FORWARDED = Object.freeze([
  'SIGINT',
  'SIGTERM',
  'SIGHUP',
  'SIGQUIT',
  'SIGUSR1',
  'SIGUSR2',
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function signalName(signal) {
  if (typeof signal === 'string') return SIGNALS.includes(signal) ? signal : null;
  return Number.isInteger(signal) ? (SIGNALS[signal] ?? null) : null;
}

export function signalNumber(signal) {
  if (Number.isInteger(signal)) return signal > 0 && signal < SIGNALS.length ? signal : null;
  const at = SIGNALS.indexOf(signal);
  return at > 0 ? at : null;
}

export function bytesOf(payload) {
  if (payload === undefined || payload === null) return new Uint8Array(0);
  if (typeof payload === 'string') return encoder.encode(payload);
  if (payload instanceof Uint8Array) return payload;
  if (ArrayBuffer.isView(payload))
    return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  return encoder.encode(JSON.stringify(payload));
}

export function frame(type, payload) {
  const bytes = bytesOf(payload);
  const out = new Uint8Array(HEADER + bytes.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, bytes.length);
  out.set(bytes, HEADER);
  return out;
}

export function reader(max = MAX_FRAME) {
  let buffer = new Uint8Array(0);
  return (bytes) => {
    const merged = new Uint8Array(buffer.length + bytes.length);
    merged.set(buffer);
    merged.set(bytes, buffer.length);
    buffer = merged;
    const out = [];
    while (buffer.length >= HEADER) {
      const size = new DataView(buffer.buffer, buffer.byteOffset).getUint32(1);
      if (size > max) throw new Error('EPROTO: frame too large');
      if (buffer.length < HEADER + size) break;
      out.push({ type: buffer[0], payload: buffer.slice(HEADER, HEADER + size) });
      buffer = buffer.slice(HEADER + size);
    }
    return out;
  };
}

export function text(payload) {
  return decoder.decode(payload);
}

export function json(payload) {
  try {
    return JSON.parse(decoder.decode(payload));
  } catch {
    return null;
  }
}

export function fileFrame(type, path, data, size) {
  const head = encoder.encode(JSON.stringify({ path, size }));
  const body = bytesOf(data);
  const payload = new Uint8Array(4 + head.length + body.length);
  new DataView(payload.buffer).setUint32(0, head.length);
  payload.set(head, 4);
  payload.set(body, 4 + head.length);
  return frame(type, payload);
}

export function fileOf(payload) {
  const size = new DataView(payload.buffer, payload.byteOffset).getUint32(0);
  const head = JSON.parse(decoder.decode(payload.subarray(4, 4 + size)));
  const data = payload.slice(4 + size);
  return { path: head.path, size: head.size ?? data.length, data };
}

export function filesOf(parts) {
  const files = new Map();
  for (const { path, size, data } of parts) {
    if (!files.has(path)) files.set(path, { size, got: 0, chunks: [] });
    const file = files.get(path);
    file.chunks.push(data);
    file.got += data.length;
  }
  const out = [];
  for (const [path, { size, got, chunks }] of files) {
    if (got !== size) continue;
    const data = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      data.set(chunk, at);
      at += chunk.length;
    }
    out.push({ path, data });
  }
  return out;
}

export function credit(window = WINDOW) {
  let unacked = 0;
  let waiting = [];
  const wake = () => {
    const woken = waiting;
    waiting = [];
    for (const resolve of woken) resolve();
  };
  return {
    get unacked() {
      return unacked;
    },
    async spend(n) {
      unacked += n;
      while (unacked > window) await new Promise((resolve) => waiting.push(resolve));
    },
    ack(n) {
      unacked = Math.max(0, unacked - (Number.isFinite(n) ? n : 0));
      wake();
    },
    release() {
      unacked = 0;
      wake();
    },
  };
}

export function exitOf(end) {
  if (typeof end === 'number') return { code: end & 255 };
  if (end && end.signal !== undefined && end.signal !== null) {
    const signal = signalNumber(end.signal);
    return signal ? { signal } : { code: 128 };
  }
  return { code: Number.isInteger(end?.code) ? end.code & 255 : 0 };
}

import {
  bytesOf,
  CHUNK,
  credit,
  EXIT_MISSING,
  exitOf,
  FILE_MAX,
  FRAME,
  fileFrame,
  fileOf,
  filesOf,
  frame,
  json,
  reader,
  signalName,
  text,
  VERSION,
  WINDOW,
} from './protocol.mjs';

export class Refusal extends Error {
  constructor(message, code = EXIT_MISSING) {
    super(message);
    this.name = 'Refusal';
    this.code = code;
  }
}

export function refuse(message, code = EXIT_MISSING) {
  return new Refusal(message, code);
}

function events() {
  const listeners = new Map();
  const pending = new Map();
  return {
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      const set = listeners.get(name);
      set.add(listener);
      const held = pending.get(name) ?? [];
      pending.delete(name);
      for (const value of held) listener(value);
      return () => set.delete(listener);
    },
    emit(name, value) {
      const set = listeners.get(name);
      if (set?.size) for (const listener of set) listener(value);
      else pending.set(name, [...(pending.get(name) ?? []), value]);
    },
  };
}

function inputStream(onRead) {
  const chunks = [];
  let ended = false;
  let wake = null;
  const stream = new ReadableStream(
    {
      async pull(controller) {
        onRead();
        while (!chunks.length && !ended)
          await new Promise((resolve) => {
            wake = resolve;
          });
        if (chunks.length) {
          const chunk = chunks.shift();
          controller.enqueue(chunk.bytes);
          chunk.taken();
        } else controller.close();
      },
    },
    { highWaterMark: 0 }
  );
  return {
    stream,
    push(bytes, taken) {
      if (ended) return;
      chunks.push({ bytes, taken });
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
  };
}

function helloOk(hello) {
  return hello?.v === VERSION && typeof hello.file === 'string' && hello.file.length > 0;
}

function requestOf(hello, stamp, parts) {
  const args = Array.isArray(hello.args) ? hello.args.map(String) : [];
  const tty = hello.tty ? { cols: hello.cols || 80, rows: hello.rows || 24 } : null;
  return {
    file: hello.file,
    argv0: typeof hello.argv0 === 'string' ? hello.argv0 : hello.file,
    args,
    argv: [typeof hello.argv0 === 'string' ? hello.argv0 : hello.file, ...args],
    cwd: typeof hello.cwd === 'string' ? hello.cwd : '/',
    env: hello.env && typeof hello.env === 'object' ? hello.env : {},
    binfmt: hello.binfmt === true,
    info: hello.info ?? null,
    tty,
    hello,
    stamp,
    ...parts,
  };
}

function session(run, stamp, options) {
  const conn = { onmessage: null, onclose: null };
  const parse = reader();
  const window = credit(options.window ?? WINDOW);
  const bus = events();
  const abort = new AbortController();
  const state = { hello: false, started: false, finished: false };
  const fetches = [];
  const settle = () => {
    for (const fetch of fetches.splice(0)) fetch.resolve([]);
  };
  const out = (bytes) => {
    if (!state.finished) conn.onmessage?.(bytes);
  };
  const finish = (reason) => {
    if (state.finished) return;
    state.finished = true;
    window.release();
    input.end();
    settle();
    if (!abort.signal.aborted) abort.abort(reason ?? 'finished');
    conn.onclose?.(reason);
  };
  const started = (info = {}) => {
    if (state.started || state.finished) return;
    state.started = true;
    out(frame(FRAME.STARTED, JSON.stringify(info)));
  };
  const input = inputStream(() => started());
  const emit = (type) => async (bytes) => {
    if (state.finished || !bytes?.length) return;
    started();
    for (let at = 0; at < bytes.length && !state.finished; at += CHUNK) {
      const chunk = bytes.subarray(at, at + CHUNK);
      out(frame(type, chunk));
      await window.spend(chunk.length);
    }
  };
  const files = (hello) => ({
    stamps: Array.isArray(hello.stamps) ? hello.stamps : [],
    read: (paths) =>
      new Promise((resolve) => {
        if (state.finished) return resolve([]);
        fetches.push({ got: [], resolve });
        out(frame(FRAME.NEED, JSON.stringify({ paths: [...new Set(paths)], parts: true })));
      }),
    write: async (path, data) => {
      const bytes = bytesOf(data);
      if (bytes.length > FILE_MAX)
        throw new RangeError(
          `${path}: ${bytes.length} bytes is more than one PUT carries (${FILE_MAX})`
        );
      out(fileFrame(FRAME.PUT, path, bytes));
    },
  });

  async function launch(hello) {
    if (!helloOk(hello)) {
      out(frame(FRAME.ERROR, 'EPROTO'));
      return finish('EPROTO');
    }
    const request = requestOf(hello, stamp, {
      stdin: input.stream,
      stdout: emit(FRAME.STDOUT),
      stderr: emit(FRAME.STDERR),
      started,
      on: bus.on,
      signal: abort.signal,
      files: files(hello),
    });
    const end = await run(request);
    out(frame(FRAME.EXIT, JSON.stringify(exitOf(end))));
    finish();
  }

  function failed(error) {
    if (error instanceof Refusal || error?.name === 'Refusal')
      out(frame(FRAME.REFUSED, JSON.stringify({ message: error.message, code: error.code })));
    else out(frame(FRAME.ERROR, error?.message ?? String(error)));
    finish();
  }

  function control({ type, payload }) {
    if (type === FRAME.ACK) return window.ack(json(payload)?.n ?? 0);
    if (type === FRAME.STDIN)
      return input.push(payload, () =>
        out(frame(FRAME.CREDIT, JSON.stringify({ n: payload.length })))
      );
    if (type === FRAME.EOF) return input.end();
    if (type === FRAME.RESIZE) return bus.emit('resize', json(payload));
    if (type === FRAME.SIGNAL) {
      const name = signalName(text(payload));
      if (name) bus.emit('signal', name);
      return;
    }
    if (type === FRAME.FILE && fetches.length) return fetches[0].got.push(fileOf(payload));
    if (type === FRAME.READY && fetches.length) {
      const { got, resolve } = fetches.shift();
      return resolve(filesOf(got));
    }
    return options.onFrame?.({ type, payload });
  }

  conn.send = (bytes) => {
    if (state.finished) return;
    let messages;
    try {
      messages = parse(bytes);
    } catch (error) {
      out(frame(FRAME.ERROR, error.message));
      return finish(error.message);
    }
    for (const message of messages) {
      if (state.hello) {
        control(message);
        continue;
      }
      state.hello = true;
      if (message.type !== FRAME.HELLO) {
        out(frame(FRAME.ERROR, 'EPROTO'));
        return finish('EPROTO');
      }
      void launch(json(message.payload)).catch(failed);
    }
  };
  conn.close = (reason) => {
    if (state.finished) return;
    bus.emit('close', reason ?? 'closed');
    settle();
    state.finished = true;
    window.release();
    input.end();
    abort.abort(reason ?? 'closed');
  };
  return conn;
}

export function facadeHook(run, options = {}) {
  return (stamp) => session(run, stamp, options);
}

export async function activateRuntime(host, { facade, run, stop, window, onFrame }) {
  const served = await host.serveFacade(facade, facadeHook(run, { window, onFrame }));
  let stopped = false;
  return {
    run,
    async stop() {
      if (stopped) return;
      stopped = true;
      await served?.close?.();
      await stop?.();
    },
  };
}

export async function installed(host) {
  const list = (await host.runtimes?.()) ?? [];
  return list.map((item) => item.name);
}

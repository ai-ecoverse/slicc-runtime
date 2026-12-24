import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runLauncher } from '../../src/launcher.mjs';
import { prepend } from '../../src/network.mjs';
import { activateRuntime, facadeHook, installed, refuse } from '../../src/page.mjs';
import {
  bytesOf,
  credit,
  FILE_MAX,
  FRAME,
  frame,
  json,
  MAX_FRAME,
  reader,
} from '../../src/protocol.mjs';
import { libcOf, sniff, sniffFile } from '../../src/sniff.mjs';
import { elf, macho, pe } from './binaries.mjs';
import { fakeCtx } from './fake.mjs';

const env = { SLICC_DEMO_URL: 'tcp://127.0.0.1:7499' };
const options = { facade: 'demo', label: 'demo box' };
const hello = (extra = {}) =>
  frame(FRAME.HELLO, JSON.stringify({ v: 1, file: '/f', args: ['a'], tty: false, ...extra }));

function raw(run, opts) {
  const conn = facadeHook(run, opts)({ pid: 1, uid: 0 });
  const got = [];
  const parse = reader();
  let closed = null;
  conn.onmessage = (bytes) => got.push(...parse(bytes));
  conn.onclose = (reason) => {
    closed = reason ?? 'closed';
  };
  return { conn, got, closed: () => closed };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

test('a first frame that is not HELLO, or a bad HELLO, is EPROTO', async () => {
  const first = raw(async () => ({ code: 0 }));
  first.conn.send(frame(FRAME.STDIN, 'x'));
  assert.equal(first.got[0].type, FRAME.ERROR);
  assert.equal(first.closed(), 'EPROTO');
  first.conn.send(hello());
  assert.equal(first.got.length, 1);
  const bad = raw(async () => ({ code: 0 }));
  bad.conn.send(frame(FRAME.HELLO, JSON.stringify({ v: 2, file: '/f' })));
  await tick();
  assert.equal(new TextDecoder().decode(bad.got[0].payload), 'EPROTO');
  const broken = raw(async () => ({ code: 0 }));
  const huge = new Uint8Array(5);
  huge[0] = FRAME.HELLO;
  new DataView(huge.buffer).setUint32(1, 0xffffffff);
  broken.conn.send(huge);
  assert.match(new TextDecoder().decode(broken.got[0].payload), /frame too large/);
});

test('the launcher going away fires close, aborts the run and settles pending reads', async () => {
  let request;
  let read;
  const session = raw(async (r) => {
    request = r;
    r.on('signal', () => {});
    read = r.files.read(['/x']);
    return new Promise(() => {});
  });
  session.conn.send(hello());
  session.conn.send(frame(FRAME.SIGNAL, 'SIGBOGUS'));
  session.conn.send(frame(FRAME.SIGNAL, 'SIGINT'));
  await tick();
  const closes = [];
  const off = request.on('close', (reason) => closes.push(reason));
  session.conn.close('hangup');
  session.conn.close('again');
  assert.deepEqual(closes, ['hangup']);
  assert.equal(request.signal.aborted, true);
  assert.deepEqual(await read, []);
  off();
  await request.stdout(new Uint8Array([1]));
  assert.equal(session.got.filter((m) => m.type === FRAME.STDOUT).length, 0);
  session.conn.send(frame(FRAME.STDIN, 'late'));
});

test('events before a listener are kept, and unknown frames go to onFrame', async () => {
  const frames = [];
  let request;
  const session = raw(
    async (r) => {
      request = r;
      await tick();
      return 5;
    },
    { onFrame: (message) => frames.push(message.type) }
  );
  session.conn.send(hello());
  session.conn.send(frame(FRAME.RESIZE, JSON.stringify({ cols: 1, rows: 2 })));
  session.conn.send(frame(FRAME.RESIZE, JSON.stringify({ cols: 3, rows: 4 })));
  session.conn.send(frame(99, 'x'));
  session.conn.send(frame(FRAME.READY));
  const sizes = [];
  await new Promise((resolve) => setTimeout(resolve, 0));
  request.on('resize', (size) => sizes.push(size));
  assert.deepEqual(sizes, [
    { cols: 1, rows: 2 },
    { cols: 3, rows: 4 },
  ]);
  assert.deepEqual(frames, [99, FRAME.READY]);
  await tick();
  await tick();
  assert.deepEqual(json(session.got.at(-1).payload), { code: 5 });
  request.started();
  assert.equal(session.got.filter((m) => m.type === FRAME.STARTED).length, 0);
});

test('activateRuntime serves the facade once and stops once', async () => {
  const calls = [];
  const host = {
    async serveFacade(name, hook) {
      calls.push(['serve', name, typeof hook]);
      return { close: () => calls.push(['close']) };
    },
    runtimes: async () => [{ name: '@ai-ecoverse/slicc-linux' }],
  };
  const run = async () => 0;
  const active = await activateRuntime(host, {
    facade: 'linux',
    run,
    stop: () => calls.push(['stop']),
  });
  assert.equal(active.run, run);
  await active.stop();
  await active.stop();
  assert.deepEqual(calls, [['serve', 'linux', 'function'], ['close'], ['stop']]);
  const bare = await activateRuntime({ serveFacade: async () => undefined }, { facade: 'x', run });
  await bare.stop();
  assert.deepEqual(await installed(host), ['@ai-ecoverse/slicc-linux']);
  assert.deepEqual(await installed({}), []);
  const refusal = refuse('no', 3);
  assert.equal(refusal.name, 'Refusal');
  assert.equal(refusal.code, 3);
  assert.equal(refuse('no').code, 126);
});

test('launcher edge cases: unreadable file, refused connect, failed PUT, closed stdout', async () => {
  const missing = fakeCtx({ argv: ['demo', './nope'], env });
  assert.equal(await runLauncher(missing.ctx, options), 126);
  assert.equal(missing.text(2), 'demo: ./nope: ENOENT: no such file\n');
  const refused = fakeCtx({
    argv: ['demo', 'ls'],
    env,
    connect: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(await runLauncher(refused.ctx, options), 126);
  assert.equal(refused.text(2), "demo: the demo box isn't running (ECONNREFUSED)\n");
  const putting = fakeCtx({
    argv: ['demo', 'ls'],
    env,
    hook: facadeHook(async (request) => {
      await request.files.write('/ro/x', 'data');
      await tick();
      return 0;
    }),
  });
  putting.ctx.fs.writeFile = async () => {
    throw new Error('EROFS');
  };
  assert.equal(await runLauncher(putting.ctx, options), 0);
  assert.equal(putting.text(2), 'demo: /ro/x: EROFS\n');
  const piped = fakeCtx({
    argv: ['demo', 'yes'],
    env,
    failWrites: true,
    hook: facadeHook(async (request) => {
      await request.stdout(new Uint8Array([1]));
      return new Promise(() => {});
    }),
  });
  assert.equal(await runLauncher(piped.ctx, options), 141);
  assert.deepEqual(piped.kills, [{ pid: 42, name: 'SIGPIPE' }]);
});

test('protocol helpers take any payload and credit counts', async () => {
  assert.deepEqual([...bytesOf(new Uint16Array([1]))], [1, 0]);
  assert.deepEqual([...bytesOf(new Uint8Array([2]).buffer)], [2]);
  assert.equal(new TextDecoder().decode(bytesOf({ a: 1 })), '{"a":1}');
  assert.equal(json(new TextEncoder().encode('{')), null);
  const window = credit(4);
  const spent = window.spend(6);
  assert.equal(window.unacked, 6);
  window.ack(3);
  await spent;
  assert.equal(window.unacked, 3);
});

test('sniff: big-endian and 32-bit Mach-O, other interpreters', () => {
  const be = new Uint8Array(32);
  const view = new DataView(be.buffer);
  view.setUint32(0, 0xfeedfacf);
  view.setUint32(4, 0x01000007);
  view.setUint32(12, 2);
  assert.equal(sniff(be).machine, 'x86_64');
  view.setUint32(0, 0xfeedface);
  assert.equal(sniff(be).bits, 32);
  assert.equal(sniff(macho({ bits: 32, cpu: 7 })).machine, 'i386');
  assert.equal(sniff(new Uint8Array(32).fill(1)), null);
  assert.equal(libcOf('/opt/loader'), 'other');
  assert.equal(sniff(elf({ interp: '/opt/x' })).libc, 'other');
});

test('a tty whose size cannot be read is 80x24', async () => {
  const seen = [];
  const fake = fakeCtx({
    argv: ['demo', 'top'],
    env,
    tty: true,
    hook: facadeHook(async (request) => {
      seen.push(request.tty);
      return 0;
    }),
  });
  fake.ctx.tty.size = async (fd) => {
    if (fd === 1) throw new Error('ENOTTY');
    return { columns: 70, rows: 20 };
  };
  assert.equal(await runLauncher(fake.ctx, options), 0);
  fake.ctx.tty.size = async () => {
    throw new Error('ENOTTY');
  };
  assert.equal(await runLauncher(fake.ctx, options), 0);
  assert.deepEqual(seen, [
    { cols: 70, rows: 20 },
    { cols: 80, rows: 24 },
  ]);
});

test('sniff: big-endian ELF, odd types and magics, short PE headers', async () => {
  const big = elf();
  big[5] = 2;
  const info = sniff(big);
  assert.equal(info.endian, 'big');
  const odd = elf({ type: 9 });
  assert.equal(sniff(odd).type, 'type 9');
  const unknownPe = pe();
  new DataView(unknownPe.buffer).setUint16(0x80 + 24, 0x999, true);
  assert.equal(sniff(unknownPe).kind, 'pe');
  assert.equal(sniff(unknownPe).bits, null);
  assert.equal(sniff(pe().subarray(0, 0x80 + 30)).subsystem, null);
  assert.equal(sniff(macho({ filetype: 77 })).type, 'type 77');
  assert.equal(sniff(pe({ subsystem: 7 })).subsystem, 'other');
  const far = new Uint8Array(6000);
  const base = elf();
  far.set(base.subarray(0, 64));
  new DataView(far.buffer).setBigUint64(32, 5000n, true);
  far.set(base.subarray(64, 120), 5000);
  const read = async (offset, length) => far.slice(offset, offset + length);
  assert.equal((await sniffFile(read)).linking, 'static');
});

test('a tunnel stream can be cancelled', async () => {
  let cancelled = null;
  const conn = {
    readable: new ReadableStream({
      cancel: (reason) => {
        cancelled = reason;
      },
    }),
    writable: new WritableStream(),
    close() {},
  };
  const stream = prepend(conn, new Uint8Array(0));
  await stream.readable.cancel('bye');
  assert.equal(cancelled, 'bye');
});

test('concurrent files.read calls resolve in order, a large file whole, and a late one empty', async () => {
  let request;
  const large = Uint8Array.from({ length: FILE_MAX + 1 }, (_, i) => (i * 31) >> 8);
  const files = {
    '/w/a': 'A',
    '/w/b': 'B',
    '/w/big': large,
    '/w/empty': '',
    '/w/grew': 'abcdef',
    '/w/dir': '',
  };
  const fake = fakeCtx({
    argv: ['demo', 'ls'],
    env,
    files,
    hook: facadeHook(async (r) => {
      request = r;
      const [a, b, big] = await Promise.all([
        r.files.read(['/w/a']),
        r.files.read(['/w/b']),
        r.files.read(['/w/empty', '/w/grew', '/w/big', '/w/none', '/w/big', '/w/dir']),
      ]);
      assert.deepEqual(
        [...a, ...b].map(({ path }) => path),
        ['/w/a', '/w/b']
      );
      assert.deepEqual(
        big.map(({ path, data }) => [path, data.length]),
        [
          ['/w/empty', 0],
          ['/w/big', FILE_MAX + 1],
        ]
      );
      assert.ok(Buffer.from(big[1].data).equals(large));
      await assert.rejects(r.files.write('/w/huge', new Uint8Array(FILE_MAX + 1)), RangeError);
      return 0;
    }),
  });
  const { stat } = fake.ctx.fs;
  const other = { '/w/grew': { size: 3 }, '/w/dir': { isFile: false } };
  fake.ctx.fs.stat = async (path) => ({ ...(await stat(path)), ...other[path] });
  assert.equal(await runLauncher(fake.ctx, options), 0);
  assert.deepEqual(await request.files.read(['/w/a']), []);
});

test('stdout larger than a frame arrives whole, in credit-bounded chunks', async () => {
  const big = new Uint8Array(MAX_FRAME + 100_000).fill(7);
  const fake = fakeCtx({
    argv: ['demo', 'cat'],
    env,
    hook: facadeHook(
      async (request) => {
        await request.stdout(big);
        return 0;
      },
      { window: 256 * 1024 }
    ),
  });
  const sizes = [];
  const write = fake.ctx.write;
  fake.ctx.write = (fd, bytes) => {
    sizes.push(bytes.length);
    return write(fd, bytes);
  };
  assert.equal(await runLauncher(fake.ctx, options), 0);
  assert.equal(
    sizes.reduce((a, b) => a + b, 0),
    big.length
  );
  assert.ok(Math.max(...sizes) <= 64 * 1024);
});

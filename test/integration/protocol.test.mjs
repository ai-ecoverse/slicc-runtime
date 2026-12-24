import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runLauncher } from '../../src/launcher.mjs';
import { facadeHook, Refusal } from '../../src/page.mjs';
import { FILE_PART, FRAME, fileFrame, frame, json, reader } from '../../src/protocol.mjs';
import { elf, pe } from './binaries.mjs';
import { collect, fakeCtx } from './fake.mjs';

const env = { SLICC_DEMO_URL: 'tcp://127.0.0.1:7499', HOME: '/home/u' };
const options = { facade: 'demo', label: 'demo box' };

test('a pipe-mode run carries argv, stdin, stdout, stderr and the exit code', async () => {
  const seen = [];
  const hook = facadeHook(async (request) => {
    seen.push(request);
    request.started({ pid: 9 });
    const input = await collect(request.stdin);
    await request.stdout(new TextEncoder().encode(`in:${input}`));
    await request.stderr(new TextEncoder().encode('warn'));
    return { code: 3 };
  });
  const fake = fakeCtx({
    argv: ['demo', './prog', 'a', 'b'],
    env,
    files: { '/w/prog': elf() },
    stdin: ['he', 'llo'],
    hook,
  });
  const code = await runLauncher(fake.ctx, options);
  assert.equal(code, 3);
  assert.equal(fake.text(1), 'in:hello');
  assert.equal(fake.text(2), 'warn');
  const [request] = seen;
  assert.equal(request.file, '/w/prog');
  assert.deepEqual(request.argv, ['./prog', 'a', 'b']);
  assert.equal(request.cwd, '/w');
  assert.equal(request.env.HOME, '/home/u');
  assert.equal(request.tty, null);
  assert.equal(request.info.format, 'elf');
  assert.equal(request.stamp.uid, 1000);
});

test('binfmt argv keeps argv0 and a signal exit kills the launcher with the same signal', async () => {
  const hook = facadeHook(async (request) => {
    assert.equal(request.binfmt, true);
    assert.equal(request.argv0, 'tool');
    return { signal: 'SIGTERM' };
  });
  const fake = fakeCtx({
    argv: ['demo-binfmt', '--binfmt', '/w/tool', 'tool', 'x'],
    env,
    files: { '/w/tool': elf() },
    hook,
  });
  assert.equal(await runLauncher(fake.ctx, options), 143);
  assert.deepEqual(fake.kills, [{ pid: 42, name: 'SIGTERM' }]);
});

test('a tty run goes raw, reports its size, and forwards resize and signals', async () => {
  let resolveRun;
  const events = [];
  const hook = facadeHook(
    (request) =>
      new Promise((resolve) => {
        assert.deepEqual(request.tty, { cols: 100, rows: 30 });
        request.on('resize', (size) => events.push(['resize', size]));
        request.on('signal', (name) => {
          events.push(['signal', name]);
          resolve({ signal: 2 });
        });
        request.started();
        resolveRun = resolve;
      })
  );
  const fake = fakeCtx({ argv: ['demo', 'uname'], env, tty: true, hook });
  const running = runLauncher(fake.ctx, options);
  while (!resolveRun) await new Promise((resolve) => setTimeout(resolve, 2));
  await fake.signal('SIGWINCH');
  await new Promise((resolve) => setTimeout(resolve, 5));
  fake.signal('SIGINT');
  assert.equal(await running, 130);
  assert.deepEqual(fake.raw, [true, false]);
  assert.deepEqual(events, [
    ['resize', { cols: 100, rows: 30 }],
    ['signal', 'SIGINT'],
  ]);
});

test('a refusal from the page prints verbatim and exits 126', async () => {
  const hook = facadeHook(async () => {
    throw new Refusal('./x: a Linux program (ELF). Install it.');
  });
  const fake = fakeCtx({ argv: ['demo', './x'], env, files: { '/w/x': elf() }, hook });
  assert.equal(await runLauncher(fake.ctx, options), 126);
  assert.equal(fake.text(2), './x: a Linux program (ELF). Install it.\n');
});

test('an error from the page is prefixed and exits 126', async () => {
  const hook = facadeHook(async () => {
    throw new Error('boot failed');
  });
  const fake = fakeCtx({ argv: ['demo', 'ls'], env, hook });
  assert.equal(await runLauncher(fake.ctx, options), 126);
  assert.equal(fake.text(2), 'demo: boot failed\n');
});

test('the launcher checks the file before it connects', async () => {
  const fake = fakeCtx({
    argv: ['demo', './app.exe'],
    env,
    files: { '/w/app.exe': pe({ machine: 0xaa64 }) },
    hook: () => assert.fail('connected'),
  });
  const code = await runLauncher(fake.ctx, {
    ...options,
    check: ({ info }) => (info.machine === 'arm64' ? 'arm64 programs are not supported' : null),
  });
  assert.equal(code, 126);
  assert.equal(fake.text(2), 'demo: arm64 programs are not supported\n');
});

test('file staging: NEED, FILE, READY and PUT', async () => {
  const hook = facadeHook(async (request) => {
    assert.deepEqual(
      request.files.stamps.map((stamp) => stamp.path),
      ['/w/app.exe', '/w/data.txt']
    );
    const got = await request.files.read(['/w/data.txt', '/w/missing']);
    assert.deepEqual(
      got.map(({ path, data }) => [path, new TextDecoder().decode(data)]),
      [['/w/data.txt', 'hello']]
    );
    await request.files.write('/w/out.txt', new TextEncoder().encode('written'));
    return { code: 0 };
  });
  const files = { '/w/app.exe': pe({ plus: false, machine: 0x14c }), '/w/data.txt': 'hello' };
  const fake = fakeCtx({ argv: ['demo', 'app.exe'], env, files, hook });
  const code = await runLauncher(fake.ctx, {
    ...options,
    bare: false,
    hello: async ({ ctx, path }) => ({
      machine: 'i386',
      stamps: await (await import('../../src/launcher.mjs')).stamps(ctx, path, ctx.cwd),
    }),
  });
  assert.equal(code, 0);
  assert.equal(new TextDecoder().decode(fake.files['/w/out.txt']), 'written');
});

test('a page and a launcher from before and after an update still hand files over whole', async () => {
  const data = Uint8Array.from({ length: 3 * FILE_PART + 5 }, (_, i) => i >> 12);
  const sizes = [];
  const older = (hook) => (stamp) => {
    const conn = hook(stamp);
    const page = { onmessage: null, onclose: null };
    const [fromLauncher, fromPage] = [reader(), reader()];
    conn.onmessage = (bytes) => {
      for (const { type, payload } of fromPage(bytes)) {
        const { parts, ...asked } = type === FRAME.NEED ? json(payload) : {};
        page.onmessage(frame(type, parts ? JSON.stringify(asked) : payload));
      }
    };
    conn.onclose = () => page.onclose();
    page.close = (reason) => conn.close(reason);
    page.send = (bytes) => {
      for (const { type, payload } of fromLauncher(bytes)) {
        if (type === FRAME.FILE)
          sizes.push(fileFrame(type, '/w/data', data).length - payload.length);
        conn.send(frame(type, payload));
      }
    };
    return page;
  };
  const read = async (request) => {
    const [found] = await request.files.read(['/w/data', '/w/data']);
    return Buffer.from(found.data).equals(data) ? 0 : 1;
  };
  for (const wrap of [older, (hook) => hook]) {
    const hook = wrap(facadeHook(read));
    const fake = fakeCtx({ argv: ['demo', 'ls'], env, files: { '/w/data': data }, hook });
    assert.equal(await runLauncher(fake.ctx, options), 0, fake.text(2));
  }
  assert.deepEqual(sizes, [5]);
});

test('stdout is credit-limited: the page waits for acks', async () => {
  const chunk = new Uint8Array(256 * 1024);
  let wrote = 0;
  const hook = facadeHook(
    async (request) => {
      for (let i = 0; i < 16; i++) {
        await request.stdout(chunk);
        wrote++;
      }
      return { code: 0 };
    },
    { window: 512 * 1024 }
  );
  const fake = fakeCtx({ argv: ['demo', 'yes'], env, hook });
  const slow = fake.ctx.write;
  let max = 0;
  fake.ctx.write = async (fd, bytes) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    max = Math.max(max, wrote);
    return slow(fd, bytes);
  };
  assert.equal(await runLauncher(fake.ctx, options), 0);
  assert.equal(fake.text(1).length, 16 * chunk.length);
  assert.equal(wrote, 16);
});

test('no facade in the environment exits 126 with a message', async () => {
  const fake = fakeCtx({ argv: ['demo', 'ls'], env: {} });
  assert.equal(await runLauncher(fake.ctx, options), 126);
  assert.match(fake.text(2), /SLICC_DEMO_URL is not set/);
});

test('usage without a program exits 2', async () => {
  const fake = fakeCtx({ argv: ['demo'], env });
  assert.equal(await runLauncher(fake.ctx, { ...options, usage: 'usage: demo <program>' }), 2);
  assert.equal(fake.text(2), 'usage: demo <program>\n');
});

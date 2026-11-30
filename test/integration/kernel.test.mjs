import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { bundle } from '../../src/bundle.mjs';
import { explain } from '../../src/explain.mjs';
import { facadeHook, Refusal } from '../../src/page.mjs';
import { elf } from './binaries.mjs';

const PORT = 7499;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const scratch = mkdtempSync(join(tmpdir(), 'slicc-runtime-kernel-'));
const runs = [];
let behave = async () => ({ code: 0 });
let kernel;

const LAUNCHER = `import { runLauncher } from '@ai-ecoverse/slicc-runtime/launcher';

export default function main(ctx) {
  return runLauncher(ctx, { facade: 'demo', label: 'demo box' });
}
`;

const MANIFEST = {
  name: 'slicc-demo',
  version: '0.0.0',
  slicc: {
    commands: {
      demo: { abi: 'js', module: 'launcher/demo.mjs' },
      'demo-binfmt': { abi: 'js', module: 'launcher/demo.mjs', args: ['--binfmt'] },
    },
  },
};

before(async () => {
  const entry = join(scratch, 'demo.src.mjs');
  writeFileSync(entry, LAUNCHER);
  const hook = facadeHook((request) => {
    runs.push(request);
    return behave(request);
  });
  kernel = await createNodeKernel({ facades: { demo: { port: PORT, hook } } });
  await kernel.writeFile('/node_modules/slicc-demo/package.json', JSON.stringify(MANIFEST));
  await kernel.writeFile('/node_modules/slicc-demo/launcher/demo.mjs', bundle(entry));
  await kernel.writeFile('/tmp/prog', elf({ interp: '/lib/ld-musl-aarch64.so.1' }));
});

after(() => {
  kernel?.terminate();
  rmSync(scratch, { recursive: true, force: true });
});

test('the bundled launcher round-trips argv, stdin, stdout and the exit code', async () => {
  behave = async (request) => {
    request.started();
    const chunks = [];
    for await (const chunk of request.stdin) chunks.push(...chunk);
    await request.stdout(
      encoder.encode(`${request.argv.join(' ')}|${decoder.decode(new Uint8Array(chunks))}`)
    );
    await request.stderr(encoder.encode(`cwd=${request.cwd}`));
    return { code: 7 };
  };
  const result = await kernel.run(['demo', './prog', 'one', 'two'], {
    cwd: '/tmp',
    stdin: 'piped',
  });
  assert.equal(result.stdout, './prog one two|piped');
  assert.equal(result.stderr, 'cwd=/tmp');
  assert.equal(result.status, 7);
  const request = runs.at(-1);
  assert.equal(request.file, '/tmp/prog');
  assert.equal(request.info.libc, 'musl');
  assert.equal(request.tty, null);
  assert.equal(request.env.SLICC_DEMO_URL, `tcp://127.0.0.1:${PORT}`);
});

test('a signal exit ends the launcher by the same signal', async () => {
  behave = async () => ({ signal: 'SIGTERM' });
  const result = await kernel.run(['demo-binfmt', '/tmp/prog', 'prog'], { cwd: '/tmp' });
  assert.equal(result.status, 143);
  assert.equal(result.signal, 'SIGTERM');
  assert.equal(runs.at(-1).argv0, 'prog');
  assert.equal(runs.at(-1).binfmt, true);
});

test('a refusal with explain() prints the contract message and exits 126', async () => {
  behave = async (request) => {
    throw new Refusal(
      explain({ argv0: request.argv0, info: request.info, installed: ['slicc-linux'] })
    );
  };
  const result = await kernel.run(['demo', './prog'], { cwd: '/tmp' });
  assert.equal(result.status, 126);
  assert.equal(
    result.stderr,
    './prog: a Linux program (ELF 64-bit aarch64, dynamic, musl). Seven can run it with Alpine Linux root image:\n' +
      '  Install / Update → Optional packages → Alpine Linux root image, or: pnpm add -g @ai-ecoverse/slicc-alpine\n'
  );
});

test('a tty run is raw, sized and forwards SIGINT', async () => {
  behave = (request) =>
    new Promise((resolve) => {
      request.started();
      void request.stdout(encoder.encode(`size=${request.tty.cols}x${request.tty.rows}\n`));
      request.on('signal', (name) => resolve({ signal: name }));
    });
  const terminal = await kernel.openTerminal(['demo', 'top'], { cwd: '/tmp', cols: 90, rows: 33 });
  let seen = '';
  terminal.onData = (bytes) => {
    seen += typeof bytes === 'string' ? bytes : decoder.decode(bytes);
  };
  while (!seen.includes('size=')) await new Promise((resolve) => setTimeout(resolve, 10));
  terminal.signal('SIGINT');
  const ended = await terminal.ended;
  assert.match(seen, /size=90x33/);
  assert.equal(ended.status, 130);
  assert.equal(ended.signal, 'SIGINT');
});

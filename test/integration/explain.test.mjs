import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  explain,
  explainMismatch,
  installedSet,
  matches,
  missing,
  PACKAGES,
  requirements,
  WIN64,
} from '../../src/explain.mjs';
import { sniff } from '../../src/sniff.mjs';
import { dos, elf, fat, macho, pe } from './binaries.mjs';

const install = (label, pkg) =>
  `  Install / Update → Optional packages → ${label}, or: pnpm add -g ${pkg}`;

test('requirements follow the contract table', () => {
  const needs = (bytes) => requirements(sniff(bytes));
  assert.deepEqual(needs(elf()), { needs: ['slicc-linux'] });
  assert.deepEqual(needs(elf({ interp: '/lib/ld-musl-aarch64.so.1' })), {
    needs: ['slicc-linux', 'slicc-alpine'],
  });
  assert.deepEqual(needs(elf({ interp: '/lib/ld-linux-aarch64.so.1' })), {
    needs: ['slicc-linux', 'slicc-debian'],
  });
  assert.deepEqual(needs(elf({ machine: 62 })), {
    needs: ['slicc-linux', 'slicc-debian', 'slicc-box64'],
  });
  assert.deepEqual(needs(pe({ plus: false, machine: 0x14c })), { needs: ['slicc-windows'] });
  assert.deepEqual(needs(pe()), { needs: [...WIN64] });
  assert.deepEqual(needs(macho()), { needs: ['slicc-darwin'] });
  assert.deepEqual(needs(fat([[0x0100000c, 0]])), { needs: ['slicc-darwin'] });
  for (const bytes of [
    elf({ machine: 40, bits: 32 }),
    elf({ interp: '/system/bin/linker64' }),
    dos(),
    pe({ machine: 0xaa64 }),
    macho({ subtype: 2 }),
    macho({ cpu: 0x01000007 }),
    fat([[0x01000007, 3]]),
  ])
    assert.ok(needs(bytes).cannot);
  assert.ok(requirements(null).cannot);
});

test('explain names what is missing, one install line each', () => {
  const info = sniff(elf({ machine: 62, interp: '/lib64/ld-linux-x86-64.so.2' }));
  assert.equal(
    explain({ argv0: 'hello', info, installed: [{ name: '@ai-ecoverse/slicc-linux' }] }),
    [
      'hello: a Linux program (ELF 64-bit x86-64, dynamic, glibc). Seven can run it with Debian Linux root image and x86-64 Linux (box64):',
      install('Debian Linux root image', '@ai-ecoverse/slicc-debian'),
      install('x86-64 Linux (box64)', '@ai-ecoverse/slicc-box64'),
      '',
    ].join('\n')
  );
  assert.equal(
    explain({ argv0: 'hello', info, installed: ['slicc-linux', 'slicc-debian'] }),
    [
      'hello: a Linux program (ELF 64-bit x86-64, dynamic, glibc). Seven can run it with x86-64 Linux (box64):',
      install('x86-64 Linux (box64)', '@ai-ecoverse/slicc-box64'),
      '',
    ].join('\n')
  );
  assert.equal(
    explain({
      argv0: 'hello',
      info,
      installed: ['slicc-linux', 'slicc-debian', '@ai-ecoverse/slicc-box64'],
    }),
    null
  );
  assert.equal(
    explain({ argv0: './a.exe', info: sniff(pe()), installed: [] }).split('\n')[0],
    './a.exe: a Windows program (PE32+ x86-64, console). Seven can run it with Windows, Linux, Debian Linux root image, x86-64 Linux (box64) and 64-bit Windows (Wine):'
  );
});

test('explain for what seven cannot run, an override and a custom package', () => {
  assert.equal(
    explain({ argv0: 'ls', info: sniff(macho({ subtype: 2 })), installed: [] }),
    "ls: a macOS program (Mach-O 64-bit arm64e). Seven can't run it: arm64e is Apple's own ABI, which only Apple's system binaries use.\n"
  );
  assert.equal(
    explain({ argv0: 'x', info: sniff(elf()), reason: 'nope' }),
    "x: a Linux program (ELF 64-bit aarch64, static). Seven can't run it: nope.\n"
  );
  assert.equal(
    explain({
      argv0: 'x',
      info: sniff(elf()),
      needs: [{ package: '@acme/engine', label: 'Acme engine' }, 'unknown-pkg'],
      installed: () => false,
    }),
    [
      'x: a Linux program (ELF 64-bit aarch64, static). Seven can run it with Acme engine and unknown-pkg:',
      install('Acme engine', '@acme/engine'),
      install('unknown-pkg', 'unknown-pkg'),
      '',
    ].join('\n')
  );
  assert.match(
    explain({ argv0: 'y', info: null, installed: [] }),
    /an unknown program \(unknown format\)/
  );
});

test('installed sets and missing lists', () => {
  const has = installedSet(['slicc-linux', { name: '@ai-ecoverse/slicc-alpine' }, null]);
  assert.equal(has(PACKAGES['slicc-linux']), true);
  assert.equal(has(PACKAGES['slicc-alpine']), true);
  assert.equal(has(PACKAGES['slicc-debian']), false);
  assert.equal(installedSet(null)(PACKAGES['slicc-linux']), false);
  assert.deepEqual(
    missing(['slicc-linux', 'slicc-debian'], ['slicc-linux']).map((entry) => entry.package),
    ['@ai-ecoverse/slicc-debian']
  );
});

test('a root image and an engine that disagree name both', () => {
  const image = { name: '@ai-ecoverse/slicc-alpine', version: '3.21.0-1', abi: 4, base: 'base-a' };
  const engine = { name: '@ai-ecoverse/wasm-unkernel', version: '0.9.0', abi: 5, base: 'base-b' };
  assert.equal(matches(image, engine), false);
  assert.equal(matches(image, { ...image }), true);
  assert.equal(
    explainMismatch({ argv0: 'linux', image, engine }),
    [
      'linux: the root image @ai-ecoverse/slicc-alpine 3.21.0-1 is built for unkernel ABI 4 (base-a), but @ai-ecoverse/wasm-unkernel 0.9.0 has ABI 5 (base-b).',
      '  Install / Update → Optional packages: update both, or: pnpm add -g @ai-ecoverse/slicc-alpine@latest @ai-ecoverse/wasm-unkernel@latest',
      '',
    ].join('\n')
  );
  assert.match(
    explainMismatch({ image: { ...image, version: undefined }, engine }),
    /^the root image @ai-ecoverse\/slicc-alpine is built/
  );
});

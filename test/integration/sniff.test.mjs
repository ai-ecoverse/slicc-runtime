import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, sniff, sniffFile } from '../../src/sniff.mjs';
import { dos, elf, fat, macho, pe } from './binaries.mjs';

const reading =
  (bytes, log = []) =>
  async (offset, length) => {
    log.push([offset, length]);
    return bytes.slice(offset, offset + length);
  };

test('ELF: machine, class, PT_INTERP and libc', () => {
  const musl = sniff(elf({ interp: '/lib/ld-musl-aarch64.so.1' }));
  assert.equal(musl.machine, 'aarch64');
  assert.equal(musl.bits, 64);
  assert.equal(musl.linking, 'dynamic');
  assert.equal(musl.libc, 'musl');
  assert.equal(describe(musl), 'ELF 64-bit aarch64, dynamic, musl');
  const glibc = sniff(elf({ machine: 62, interp: '/lib64/ld-linux-x86-64.so.2' }));
  assert.equal(glibc.machine, 'x86_64');
  assert.equal(glibc.libc, 'glibc');
  assert.equal(describe(glibc), 'ELF 64-bit x86-64, dynamic, glibc');
  const fixed = sniff(elf());
  assert.equal(fixed.linking, 'static');
  assert.equal(fixed.interp, null);
  assert.equal(describe(fixed), 'ELF 64-bit aarch64, static');
  const small = sniff(elf({ bits: 32, machine: 40, interp: '/lib/ld-linux-armhf.so.3' }));
  assert.equal(small.bits, 32);
  assert.equal(small.machine, 'arm');
  assert.equal(small.libc, 'glibc');
  assert.equal(sniff(elf({ machine: 999 })).machine, 'machine 999');
});

test('ELF with headers past the head: sniff says unknown, sniffFile reads on', async () => {
  const bytes = elf({ interp: '/lib/ld-musl-aarch64.so.1' });
  const head = sniff(bytes.subarray(0, 80));
  assert.equal(head.linking, 'unknown');
  assert.equal(head.interp, undefined);
  assert.equal(describe(head), 'ELF 64-bit aarch64');
  const log = [];
  const big = new Uint8Array(9000);
  big.set(bytes.subarray(0, 64));
  const view = new DataView(big.buffer);
  view.setBigUint64(32, 5000n, true);
  big.set(bytes.subarray(64, 64 + 112), 5000);
  const at = 5000 + 56;
  view.setBigUint64(at + 8, 8000n, true);
  big.set(new TextEncoder().encode('/lib/ld-musl-aarch64.so.1\0'), 8000);
  const info = await sniffFile(reading(big, log));
  assert.equal(info.libc, 'musl');
  assert.equal(info.linking, 'dynamic');
  assert.ok(log.length >= 2);
});

test('PE: PE32 against PE32+, machines, subsystem, DLL and .NET', () => {
  const win64 = sniff(pe());
  assert.equal(win64.kind, 'pe32+');
  assert.equal(win64.bits, 64);
  assert.equal(win64.machine, 'x86_64');
  assert.equal(describe(win64), 'PE32+ x86-64, console');
  const win32 = sniff(pe({ plus: false, machine: 0x14c, subsystem: 2, dll: true, clr: true }));
  assert.equal(win32.kind, 'pe32');
  assert.equal(win32.machine, 'i386');
  assert.equal(describe(win32), 'PE32 i386, gui, DLL, .NET');
  assert.equal(sniff(pe({ machine: 0xaa64 })).machine, 'arm64');
  assert.equal(sniff(dos()).kind, 'dos');
  assert.equal(sniff(dos()).os, 'DOS');
  assert.equal(describe(sniff(dos())), 'MS-DOS executable');
  assert.equal(sniff(new Uint8Array([0x4d, 0x5a, 0, 0])).kind, 'mz');
});

test('Mach-O: cputype and subtype, arm64e, fat', () => {
  assert.equal(sniff(macho()).machine, 'arm64');
  assert.equal(sniff(macho({ subtype: 0x80000002 })).machine, 'arm64e');
  assert.equal(sniff(macho({ cpu: 0x01000007 })).machine, 'x86_64');
  assert.equal(describe(sniff(macho())), 'Mach-O 64-bit arm64');
  const universal = sniff(
    fat([
      [0x01000007, 3],
      [0x0100000c, 0],
    ])
  );
  assert.equal(universal.format, 'macho-fat');
  assert.deepEqual(universal.arches, ['x86_64', 'arm64']);
  assert.equal(universal.machine, 'arm64');
  assert.equal(describe(universal), 'Mach-O universal: x86-64, arm64');
  const java = new Uint8Array(16);
  new DataView(java.buffer).setUint32(0, 0xcafebabe);
  new DataView(java.buffer).setUint32(4, 52);
  assert.equal(sniff(java), null);
});

test('anything else is null, and nothing throws on short input', () => {
  assert.equal(sniff(new TextEncoder().encode('#!/bin/sh\n')), null);
  assert.equal(sniff(new Uint8Array(0)), null);
  for (const bytes of [elf(), pe(), macho(), fat([[0x0100000c, 0]])])
    for (let n = 0; n < bytes.length; n += 7) sniff(bytes.subarray(0, n));
});

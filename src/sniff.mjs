export const HEAD_SIZE = 4096;
export const INTERP_MAX = 4096;

export const ELF_MACHINES = Object.freeze({
  3: 'i386',
  8: 'mips',
  20: 'ppc',
  21: 'ppc64',
  22: 's390x',
  40: 'arm',
  62: 'x86_64',
  183: 'aarch64',
  243: 'riscv',
  258: 'loongarch',
});

export const PE_MACHINES = Object.freeze({
  332: 'i386',
  452: 'arm',
  34404: 'x86_64',
  43620: 'arm64',
  42561: 'arm64ec',
});

export const MACHO_CPUS = Object.freeze({
  7: 'i386',
  12: 'arm',
  18: 'ppc',
  16777223: 'x86_64',
  16777228: 'arm64',
  33554444: 'arm64_32',
});

const CPU_ARM64 = 0x0100000c;
const SUBTYPE_ARM64E = 2;
const PT_INTERP = 3;
const FAT_MAX = 30;
const PHDR_MAX = 64 * 1024;
const latin1 = new TextDecoder('latin1');

function viewOf(head) {
  return new DataView(head.buffer, head.byteOffset, head.byteLength);
}

function big(view, at, wide, little) {
  return wide ? Number(view.getBigUint64(at, little)) : view.getUint32(at, little);
}

export function isElf(head) {
  return (
    head.length >= 20 &&
    head[0] === 0x7f &&
    head[1] === 0x45 &&
    head[2] === 0x4c &&
    head[3] === 0x46
  );
}

export function libcOf(interp) {
  if (typeof interp !== 'string') return null;
  if (/ld-musl-/.test(interp)) return 'musl';
  if (/ld-linux|ld64\.so|ld\.so/.test(interp)) return 'glibc';
  if (/\/system\/bin\/linker/.test(interp)) return 'bionic';
  return 'other';
}

function elfHeaders(view, wide, little) {
  return wide
    ? {
        phoff: big(view, 32, true, little),
        phentsize: view.getUint16(54, little),
        phnum: view.getUint16(56, little),
      }
    : {
        phoff: view.getUint32(28, little),
        phentsize: view.getUint16(42, little),
        phnum: view.getUint16(44, little),
      };
}

export function elfInterp(head, read) {
  const view = viewOf(head);
  const wide = head[4] === 2;
  const little = head[5] !== 2;
  if (head.length < (wide ? 64 : 52)) return { known: false };
  const { phoff, phentsize, phnum } = elfHeaders(view, wide, little);
  const end = phoff + phnum * phentsize;
  if (phentsize < (wide ? 56 : 32) || end > PHDR_MAX) return { known: false };
  if (end > head.length) return { known: false, need: end };
  for (let i = 0; i < phnum; i++) {
    const at = phoff + i * phentsize;
    if (view.getUint32(at, little) !== PT_INTERP) continue;
    const offset = big(view, at + (wide ? 8 : 4), wide, little);
    const size = Math.min(big(view, at + (wide ? 32 : 16), wide, little), INTERP_MAX);
    const bytes = read ? read(offset, size) : head.subarray(offset, offset + size);
    if (!bytes || bytes.length < size) return { known: false, offset, size };
    const nul = bytes.indexOf(0);
    return { known: true, interp: latin1.decode(nul >= 0 ? bytes.subarray(0, nul) : bytes) };
  }
  return { known: true, interp: null };
}

function sniffElf(head) {
  const wide = head[4] === 2;
  const little = head[5] !== 2;
  const view = viewOf(head);
  const type = view.getUint16(16, little);
  const number = view.getUint16(18, little);
  const machine = ELF_MACHINES[number] ?? `machine ${number}`;
  const found = elfInterp(head);
  const interp = found.known ? found.interp : undefined;
  return {
    format: 'elf',
    os: 'Linux',
    bits: wide ? 64 : 32,
    endian: little ? 'little' : 'big',
    type: { 1: 'rel', 2: 'exec', 3: 'dyn', 4: 'core' }[type] ?? `type ${type}`,
    machine,
    interp,
    linking: interp === undefined ? 'unknown' : interp ? 'dynamic' : 'static',
    libc: interp ? libcOf(interp) : null,
  };
}

function sniffPe(head) {
  const view = viewOf(head);
  const base = { format: 'pe', os: 'Windows' };
  if (head.length < 64) return { ...base, kind: 'mz', machine: null, bits: null };
  const at = view.getUint32(0x3c, true);
  if (at + 24 > head.length || view.getUint32(at, true) !== 0x4550)
    return { ...base, os: 'DOS', kind: 'dos', machine: null, bits: null };
  const number = view.getUint16(at + 4, true);
  const characteristics = view.getUint16(at + 22, true);
  const machine = PE_MACHINES[number] ?? `machine 0x${number.toString(16)}`;
  const optional = at + 24;
  const magic = optional + 2 <= head.length ? view.getUint16(optional, true) : 0;
  const plus = magic === 0x20b;
  const kind = plus ? 'pe32+' : magic === 0x10b ? 'pe32' : 'pe';
  const subsystemAt = optional + 68;
  const subsystem =
    subsystemAt + 2 <= head.length
      ? ({ 1: 'native', 2: 'gui', 3: 'console', 9: 'wince', 10: 'efi' }[
          view.getUint16(subsystemAt, true)
        ] ?? 'other')
      : null;
  const clrAt = optional + (plus ? 224 : 208);
  const dotnet = clrAt + 4 <= head.length ? view.getUint32(clrAt, true) !== 0 : false;
  return {
    ...base,
    kind,
    bits: plus ? 64 : magic === 0x10b ? 32 : null,
    machine,
    subsystem,
    dll: (characteristics & 0x2000) !== 0,
    dotnet,
  };
}

function cpuOf(cpu, subtype) {
  if (cpu === CPU_ARM64) return (subtype & 0xff) === SUBTYPE_ARM64E ? 'arm64e' : 'arm64';
  return MACHO_CPUS[cpu] ?? `cpu 0x${cpu.toString(16)}`;
}

function sniffThin(head, little, bits) {
  const view = viewOf(head);
  const filetype = view.getUint32(12, little);
  return {
    format: 'macho',
    os: 'macOS',
    bits,
    machine: cpuOf(view.getUint32(4, little), view.getUint32(8, little)),
    type: { 1: 'object', 2: 'exec', 6: 'dylib', 8: 'bundle' }[filetype] ?? `type ${filetype}`,
  };
}

function sniffFat(head, wide) {
  const view = viewOf(head);
  const count = view.getUint32(4);
  if (count === 0 || count > FAT_MAX) return null;
  const size = wide ? 32 : 20;
  const arches = [];
  for (let i = 0; i < count && 8 + (i + 1) * size <= head.length; i++) {
    const at = 8 + i * size;
    arches.push(cpuOf(view.getUint32(at), view.getUint32(at + 4)));
  }
  return {
    format: 'macho-fat',
    os: 'macOS',
    arches,
    machine: arches.includes('arm64') ? 'arm64' : (arches[0] ?? null),
  };
}

function sniffMacho(head) {
  if (head.length < 16) return null;
  const view = viewOf(head);
  const magic = view.getUint32(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) return sniffFat(head, magic === 0xcafebabf);
  const le = view.getUint32(0, true);
  if (le === 0xfeedfacf) return sniffThin(head, true, 64);
  if (le === 0xfeedface) return sniffThin(head, true, 32);
  if (magic === 0xfeedfacf) return sniffThin(head, false, 64);
  if (magic === 0xfeedface) return sniffThin(head, false, 32);
  return null;
}

export function sniff(head) {
  if (!(head instanceof Uint8Array) || head.length < 2) return null;
  if (isElf(head)) return sniffElf(head);
  if (head[0] === 0x4d && head[1] === 0x5a) return sniffPe(head);
  return sniffMacho(head);
}

export async function sniffFile(read) {
  const head = await read(0, HEAD_SIZE);
  const info = sniff(head);
  if (info?.format !== 'elf' || info.interp !== undefined) return info;
  let table = head;
  let found = elfInterp(table);
  if (found.need) {
    table = await read(0, found.need);
    found = elfInterp(table);
  }
  if (!found.known && found.offset !== undefined) {
    const bytes = await read(found.offset, found.size);
    found = elfInterp(table, () => bytes);
  }
  if (!found.known) return info;
  const interp = found.interp;
  return {
    ...info,
    interp,
    linking: interp ? 'dynamic' : 'static',
    libc: interp ? libcOf(interp) : null,
  };
}

const MACHINE_LABEL = { x86_64: 'x86-64', i386: 'i386' };

const label = (machine) => MACHINE_LABEL[machine] ?? machine;
const PE_NAMES = { 'pe32+': 'PE32+', pe32: 'PE32', pe: 'PE' };

function describeElf(info) {
  const parts = [`ELF ${info.bits}-bit ${label(info.machine)}`];
  if (info.linking === 'static') parts.push('static');
  if (info.linking === 'dynamic')
    parts.push(info.libc && info.libc !== 'other' ? `dynamic, ${info.libc}` : 'dynamic');
  return parts.join(', ');
}

function describePe(info) {
  if (info.kind === 'dos') return 'MS-DOS executable';
  if (info.kind === 'mz') return 'MZ executable';
  const parts = [`${PE_NAMES[info.kind]} ${label(info.machine)}`];
  if (info.subsystem === 'console' || info.subsystem === 'gui') parts.push(info.subsystem);
  if (info.dll) parts.push('DLL');
  if (info.dotnet) parts.push('.NET');
  return parts.join(', ');
}

export function describe(info) {
  if (!info) return 'unknown format';
  if (info.format === 'elf') return describeElf(info);
  if (info.format === 'pe') return describePe(info);
  if (info.format === 'macho') return `Mach-O ${info.bits}-bit ${label(info.machine)}`;
  return `Mach-O universal: ${info.arches.map(label).join(', ')}`;
}

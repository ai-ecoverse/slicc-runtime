const encoder = new TextEncoder();

export function elf({ machine = 183, bits = 64, interp = null, type = 2, phnum } = {}) {
  const wide = bits === 64;
  const ehsize = wide ? 64 : 52;
  const phentsize = wide ? 56 : 32;
  const headers = phnum ?? (interp ? 2 : 1);
  const phoff = ehsize;
  const interpAt = phoff + headers * phentsize;
  const interpBytes = interp ? encoder.encode(`${interp}\0`) : new Uint8Array(0);
  const out = new Uint8Array(Math.max(interpAt + interpBytes.length, 256));
  const view = new DataView(out.buffer);
  out.set([0x7f, 0x45, 0x4c, 0x46, wide ? 2 : 1, 1, 1]);
  view.setUint16(16, type, true);
  view.setUint16(18, machine, true);
  if (wide) {
    view.setBigUint64(32, BigInt(phoff), true);
    view.setUint16(54, phentsize, true);
    view.setUint16(56, headers, true);
  } else {
    view.setUint32(28, phoff, true);
    view.setUint16(42, phentsize, true);
    view.setUint16(44, headers, true);
  }
  view.setUint32(phoff, 1, true);
  if (interp) {
    const at = phoff + phentsize;
    view.setUint32(at, 3, true);
    if (wide) {
      view.setBigUint64(at + 8, BigInt(interpAt), true);
      view.setBigUint64(at + 32, BigInt(interpBytes.length), true);
    } else {
      view.setUint32(at + 4, interpAt, true);
      view.setUint32(at + 16, interpBytes.length, true);
    }
    out.set(interpBytes, interpAt);
  }
  return out;
}

export function pe({
  machine = 0x8664,
  plus = true,
  subsystem = 3,
  dll = false,
  clr = false,
} = {}) {
  const out = new Uint8Array(512);
  const view = new DataView(out.buffer);
  out.set([0x4d, 0x5a]);
  const at = 0x80;
  view.setUint32(0x3c, at, true);
  view.setUint32(at, 0x4550, true);
  view.setUint16(at + 4, machine, true);
  view.setUint16(at + 22, dll ? 0x2002 : 0x0002, true);
  const optional = at + 24;
  view.setUint16(optional, plus ? 0x20b : 0x10b, true);
  view.setUint16(optional + 68, subsystem, true);
  if (clr) view.setUint32(optional + (plus ? 224 : 208), 0x2000, true);
  return out;
}

export function dos() {
  const out = new Uint8Array(128);
  out.set([0x4d, 0x5a]);
  new DataView(out.buffer).setUint32(0x3c, 0x40, true);
  return out;
}

export function macho({ cpu = 0x0100000c, subtype = 0, filetype = 2, bits = 64 } = {}) {
  const out = new Uint8Array(64);
  const view = new DataView(out.buffer);
  view.setUint32(0, bits === 64 ? 0xfeedfacf : 0xfeedface, true);
  view.setUint32(4, cpu, true);
  view.setUint32(8, subtype, true);
  view.setUint32(12, filetype, true);
  return out;
}

export function fat(arches, { wide = false } = {}) {
  const size = wide ? 32 : 20;
  const out = new Uint8Array(8 + arches.length * size + 16);
  const view = new DataView(out.buffer);
  view.setUint32(0, wide ? 0xcafebabf : 0xcafebabe);
  view.setUint32(4, arches.length);
  arches.forEach(([cpu, subtype], i) => {
    view.setUint32(8 + i * size, cpu);
    view.setUint32(12 + i * size, subtype);
  });
  return out;
}

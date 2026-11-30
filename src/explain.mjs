import { describe } from './sniff.mjs';

export const PACKAGES = Object.freeze({
  'slicc-linux': { package: '@ai-ecoverse/slicc-linux', label: 'Linux' },
  'slicc-alpine': { package: '@ai-ecoverse/slicc-alpine', label: 'Alpine Linux root image' },
  'slicc-debian': { package: '@ai-ecoverse/slicc-debian', label: 'Debian Linux root image' },
  'slicc-box64': { package: '@ai-ecoverse/slicc-box64', label: 'x86-64 Linux (box64)' },
  'slicc-windows': { package: '@ai-ecoverse/slicc-windows', label: 'Windows' },
  'wine64-fs': { package: '@ai-ecoverse/wine64-fs', label: '64-bit Windows (Wine)' },
  'slicc-darwin': { package: '@ai-ecoverse/slicc-darwin', label: 'macOS' },
});

export const WIN64 = Object.freeze([
  'slicc-windows',
  'slicc-linux',
  'slicc-debian',
  'slicc-box64',
  'wine64-fs',
]);

const ROOT_OF = { musl: 'slicc-alpine', glibc: 'slicc-debian' };

function linux(info) {
  if (info.machine === 'x86_64' && info.bits === 64)
    return { needs: ['slicc-linux', 'slicc-debian', 'slicc-box64'] };
  if (info.machine !== 'aarch64' || info.bits !== 64)
    return { cannot: `seven runs 64-bit aarch64 and x86-64 Linux programs only` };
  if (info.linking !== 'dynamic') return { needs: ['slicc-linux'] };
  const root = ROOT_OF[info.libc];
  if (root) return { needs: ['slicc-linux', root] };
  return { cannot: `its dynamic linker ${info.interp} is in neither root image` };
}

function windows(info) {
  if (info.kind === 'dos' || info.kind === 'mz')
    return { cannot: 'seven runs Win32 and Win64 programs only' };
  if (info.kind === 'pe32' && info.machine === 'i386') return { needs: ['slicc-windows'] };
  if (info.kind === 'pe32+' && info.machine === 'x86_64') return { needs: [...WIN64] };
  return { cannot: 'seven runs i386 and x86-64 Windows programs only' };
}

function mac(info) {
  if (info.machine === 'arm64') return { needs: ['slicc-darwin'] };
  if (info.machine === 'arm64e')
    return { cannot: "arm64e is Apple's own ABI, which only Apple's system binaries use" };
  return { cannot: 'seven runs arm64 macOS programs only' };
}

export function requirements(info) {
  if (!info) return { cannot: 'seven does not know this format' };
  if (info.format === 'elf') return linux(info);
  if (info.format === 'pe') return windows(info);
  return mac(info);
}

function entryOf(need) {
  if (typeof need === 'object' && need) return need;
  return PACKAGES[need] ?? { package: need, label: need };
}

function nameOf(entry) {
  return entry.package.replace(/^@ai-ecoverse\//, '');
}

export function installedSet(installed) {
  if (!installed) return () => false;
  if (typeof installed === 'function') return installed;
  const names = new Set(
    [...installed].flatMap((item) => {
      const name = typeof item === 'string' ? item : item?.name;
      return name ? [name, name.replace(/^@ai-ecoverse\//, '')] : [];
    })
  );
  return (entry) => names.has(entry.package) || names.has(nameOf(entry));
}

export function missing(needs, installed) {
  const has = installedSet(installed);
  return needs.map(entryOf).filter((entry) => !has(entry));
}

function article(os) {
  return /^[aeiou]/i.test(os) ? 'an' : 'a';
}

export function whatItIs(argv0, info) {
  const os = info?.os ?? 'unknown';
  return `${argv0}: ${article(os)} ${os} program (${describe(info)})`;
}

export function installLine(need) {
  const entry = entryOf(need);
  return `  Install / Update → Optional packages → ${entry.label}, or: pnpm add -g ${entry.package}`;
}

export function explain({ argv0, info, needs, installed, reason }) {
  const asked = needs ? { needs } : requirements(info);
  if (asked.cannot || reason)
    return `${whatItIs(argv0, info)}. Seven can't run it: ${reason ?? asked.cannot}.\n`;
  const absent = missing(asked.needs, installed);
  if (!absent.length) return null;
  const labels = absent.map((entry) => entry.label);
  const joined =
    labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0];
  return [
    `${whatItIs(argv0, info)}. Seven can run it with ${joined}:`,
    ...absent.map(installLine),
    '',
  ].join('\n');
}

function versionOf(side) {
  return side.version ? ` ${side.version}` : '';
}

export function explainMismatch({ argv0, image, engine }) {
  const prefix = argv0 ? `${argv0}: ` : '';
  return [
    `${prefix}the root image ${image.name}${versionOf(image)} is built for unkernel ABI ${image.abi} (${image.base}), but ${engine.name}${versionOf(engine)} has ABI ${engine.abi} (${engine.base}).`,
    `  Install / Update → Optional packages: update both, or: pnpm add -g ${image.name}@latest ${engine.name}@latest`,
    '',
  ].join('\n');
}

export function matches(image, engine) {
  return image?.abi === engine?.abi && image?.base === engine?.base;
}

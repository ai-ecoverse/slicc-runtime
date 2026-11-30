export declare const HEAD_SIZE: 4096;
export declare const INTERP_MAX: number;
export declare const ELF_MACHINES: Readonly<Record<number, string>>;
export declare const PE_MACHINES: Readonly<Record<number, string>>;
export declare const MACHO_CPUS: Readonly<Record<number, string>>;

export interface ElfInfo {
  format: 'elf';
  os: 'Linux';
  bits: 32 | 64;
  endian: 'little' | 'big';
  type: string;
  machine: string;
  interp: string | null | undefined;
  linking: 'static' | 'dynamic' | 'unknown';
  libc: 'musl' | 'glibc' | 'bionic' | 'other' | null;
}

export interface PeInfo {
  format: 'pe';
  os: 'Windows' | 'DOS';
  kind: 'pe32' | 'pe32+' | 'pe' | 'dos' | 'mz';
  bits: 32 | 64 | null;
  machine: string | null;
  subsystem?: 'native' | 'gui' | 'console' | 'wince' | 'efi' | 'other' | null;
  dll?: boolean;
  dotnet?: boolean;
}

export interface MachoInfo {
  format: 'macho';
  os: 'macOS';
  bits: 32 | 64;
  machine: string;
  type: string;
}

export interface MachoFatInfo {
  format: 'macho-fat';
  os: 'macOS';
  arches: string[];
  machine: string | null;
}

export type BinaryInfo = ElfInfo | PeInfo | MachoInfo | MachoFatInfo;

export declare function isElf(head: Uint8Array): boolean;
export declare function libcOf(interp: string | null | undefined): ElfInfo['libc'];
export declare function elfInterp(
  head: Uint8Array,
  read?: (offset: number, size: number) => Uint8Array | null
): { known: boolean; interp?: string | null; need?: number; offset?: number; size?: number };
export declare function sniff(head: Uint8Array): BinaryInfo | null;
export declare function sniffFile(
  read: (offset: number, length: number) => Promise<Uint8Array>
): Promise<BinaryInfo | null>;
export declare function describe(info: BinaryInfo | null | undefined): string;

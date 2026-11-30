import type { BinaryInfo } from './sniff.js';

export interface PackageEntry {
  package: string;
  label: string;
}

export type Need = string | PackageEntry;

export type Installed =
  | Iterable<string | { name: string }>
  | ((entry: PackageEntry) => boolean)
  | null
  | undefined;

export declare const PACKAGES: Readonly<Record<string, PackageEntry>>;
export declare const WIN64: readonly string[];

export declare function requirements(
  info: BinaryInfo | null | undefined
): { needs: string[]; cannot?: undefined } | { cannot: string; needs?: undefined };
export declare function installedSet(installed: Installed): (entry: PackageEntry) => boolean;
export declare function missing(needs: readonly Need[], installed: Installed): PackageEntry[];
export declare function whatItIs(argv0: string, info: BinaryInfo | null | undefined): string;
export declare function installLine(need: Need): string;
export declare function explain(options: {
  argv0: string;
  info: BinaryInfo | null | undefined;
  needs?: readonly Need[];
  installed?: Installed;
  reason?: string;
}): string | null;

export interface RootfsSide {
  name: string;
  version?: string;
  abi: number | string;
  base: string;
}

export declare function explainMismatch(options: {
  argv0?: string;
  image: RootfsSide;
  engine: RootfsSide;
}): string;
export declare function matches(
  image: { abi?: unknown; base?: unknown } | null | undefined,
  engine: { abi?: unknown; base?: unknown } | null | undefined
): boolean;

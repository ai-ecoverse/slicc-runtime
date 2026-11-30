export declare const MOUNT: '/mnt/slicc';
export declare const HIDDEN: readonly string[];
export declare const RESERVED: ReadonlySet<string>;
export declare const DROPPED: readonly string[];
export declare const MAPPED: readonly string[];

export declare function parts(path: string): string[];
export declare function normalize(path: string): string;
export declare function parent(path: string): string;
export declare function sharedDirs(
  names: Iterable<string>,
  reserved?: ReadonlySet<string>
): string[];
export declare function guestPath(
  path: string,
  shared?: ReadonlySet<string>,
  mount?: string
): string;
export declare function hostPath(
  path: string,
  shared?: ReadonlySet<string>,
  mount?: string
): string | null;
export declare function guestEnv(
  env: Record<string, unknown> | null | undefined,
  map?: ((path: string) => string) | null,
  options?: { drop?: readonly string[]; mapped?: readonly string[]; add?: Record<string, string> }
): Record<string, string>;
export declare function topNames(root: FileSystemDirectoryHandle): Promise<string[]>;
export declare function opfsHandle(
  root: FileSystemDirectoryHandle,
  path: string,
  options?: { create?: boolean }
): Promise<FileSystemFileHandle | FileSystemDirectoryHandle>;
export declare function opfsFile(root: FileSystemDirectoryHandle, path: string): Promise<File>;
export declare function opfsBytes(
  root: FileSystemDirectoryHandle,
  path: string
): Promise<Uint8Array>;
export declare function noticePaths(paths: Iterable<string>): string[];

export interface FsNotice {
  paths?: string[];
  trees?: string[];
}

export interface Notifier {
  wrote(...paths: string[]): void;
  replaced(...trees: string[]): void;
}

export declare function notifier(
  post: (notice: FsNotice) => void,
  options?: { delay?: (flush: () => void) => void }
): Notifier;
export declare function writeOpfs(
  root: FileSystemDirectoryHandle,
  path: string,
  data: FileSystemWriteChunkType,
  notice?: Notifier
): Promise<void>;

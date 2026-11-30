import type { FileStamp, Message, SignalName } from './protocol.js';
import type { BinaryInfo } from './sniff.js';

export declare const STAGE_MAX: number;
export declare const STAGE_COUNT: number;

export interface Asked {
  file: string;
  argv0: string;
  args: string[];
  binfmt: boolean;
}

export interface LauncherFile {
  read(position: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface LauncherConnection {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): void | Promise<void>;
}

export interface LauncherContext {
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  pid: number;
  resolve(path: string): string;
  open(path: string, options: { read: boolean }): Promise<LauncherFile>;
  read(fd: number, max?: number): Promise<Uint8Array>;
  write(fd: number, bytes: Uint8Array | string): Promise<number>;
  isatty(fd: number): Promise<boolean>;
  tty: {
    size(fd: number): Promise<{ columns: number; rows: number }>;
    setRaw(fd: number, on: boolean): Promise<void>;
  };
  signals: {
    on(signal: SignalName, handler: () => void): void;
    reset(signal: SignalName): void;
  };
  sync?: { kill(pid: number, signal: SignalName): void };
  net: { connect(address: { host: string; port: number }): Promise<LauncherConnection> };
  fs: {
    readFile(path: string): Promise<Uint8Array>;
    writeFile(path: string, data: Uint8Array): Promise<void>;
    stat(path: string): Promise<{ isFile: boolean; size: number; mtimeMs?: number }>;
    readdir(path: string): Promise<string[]>;
  };
}

export interface CheckInput {
  ctx: LauncherContext;
  asked: Asked;
  path: string | null;
  info: BinaryInfo | null;
}

export type Refused = string | { message: string; code?: number } | null | undefined;

export interface LauncherSession {
  ctx: LauncherContext;
  options: LauncherOptions;
  prefix: string;
  out: {
    raw(bytes: Uint8Array): Promise<void>;
    send(type: number, payload?: unknown): Promise<void>;
  };
}

export interface LauncherOptions {
  facade: string;
  name?: string;
  label?: string;
  port?: number;
  usage?: string;
  bare?: boolean;
  sniff?: boolean;
  tty?: boolean;
  stdin?: boolean;
  window?: number;
  signals?: readonly SignalName[];
  check?(input: CheckInput): Refused | Promise<Refused>;
  hello?(input: CheckInput): Record<string, unknown> | Promise<Record<string, unknown>>;
  onStarted?(info: Record<string, unknown>): void | Promise<void>;
  onFrame?(message: Message, session: LauncherSession): unknown;
}

export declare function parseArgv(argv: string[]): Asked | null;
export declare function facadeVariable(name: string): string;
export declare function facadeAddress(
  env: Record<string, string> | null | undefined,
  name: string,
  port?: number
): { host: string; port: number } | null;
export declare function inspectFile(ctx: LauncherContext, path: string): Promise<BinaryInfo | null>;
export declare function stamps(
  ctx: LauncherContext,
  file: string,
  cwd: string,
  options?: { max?: number; count?: number }
): Promise<FileStamp[]>;
export declare function runLauncher(
  ctx: LauncherContext,
  options: LauncherOptions
): Promise<number>;

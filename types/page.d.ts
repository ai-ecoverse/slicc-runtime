import type { ActiveRuntime, ConnectorStamp, FacadeHook, RuntimeHost } from './host.js';
import type { FileStamp, Hello, Message, SignalName } from './protocol.js';
import type { BinaryInfo } from './sniff.js';

export declare class Refusal extends Error {
  constructor(message: string, code?: number);
  name: 'Refusal';
  code: number;
}

export declare function refuse(message: string, code?: number): Refusal;

export interface RunFiles {
  stamps: FileStamp[];
  read(paths: string[]): Promise<{ path: string; data: Uint8Array }[]>;
  write(path: string, data: Uint8Array | string): Promise<void>;
}

export interface RunEvents {
  (event: 'signal', listener: (name: SignalName) => void): () => void;
  (event: 'resize', listener: (size: { cols: number; rows: number }) => void): () => void;
  (event: 'close', listener: (reason: string) => void): () => void;
}

export interface RunRequest {
  file: string;
  argv0: string;
  args: string[];
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  binfmt: boolean;
  info: BinaryInfo | null;
  tty: { cols: number; rows: number } | null;
  hello: Hello;
  stamp: ConnectorStamp;
  stdin: ReadableStream<Uint8Array>;
  stdout(bytes: Uint8Array): Promise<void>;
  stderr(bytes: Uint8Array): Promise<void>;
  started(info?: Record<string, unknown>): void;
  on: RunEvents;
  signal: AbortSignal;
  files: RunFiles;
}

export type RunResult =
  | number
  | { code: number; signal?: undefined }
  | { signal: number | SignalName; code?: undefined };

export type Run = (request: RunRequest) => Promise<RunResult>;

export interface HookOptions {
  window?: number;
  onFrame?(message: Message): void;
}

export declare function facadeHook(run: Run, options?: HookOptions): FacadeHook;

export declare function activateRuntime(
  host: Pick<RuntimeHost, 'serveFacade'>,
  options: HookOptions & {
    facade: string;
    run: Run;
    stop?(): void | Promise<void>;
  }
): Promise<ActiveRuntime>;

export declare function installed(host: Pick<RuntimeHost, 'runtimes'>): Promise<string[]>;

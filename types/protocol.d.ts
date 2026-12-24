export declare const VERSION: 1;
export declare const HEADER: 5;
export declare const WINDOW: number;
export declare const MAX_FRAME: number;
export declare const READ_MAX: number;
export declare const CHUNK: number;
export interface FilePart {
  path: string;
  size: number;
  data: Uint8Array;
}

export declare const FILE_MAX: number;
export declare const FILE_PART: number;
export declare const EXIT_MISSING: 126;

export declare const FRAME: Readonly<{
  HELLO: 1;
  STDIN: 2;
  EOF: 3;
  RESIZE: 4;
  SIGNAL: 5;
  ACK: 6;
  FILE: 7;
  READY: 8;
  STARTED: 16;
  STDOUT: 17;
  STDERR: 18;
  EXIT: 19;
  ERROR: 20;
  NEED: 21;
  PUT: 22;
  REFUSED: 23;
  CREDIT: 24;
}>;

export type FrameType = (typeof FRAME)[keyof typeof FRAME];

export type SignalName =
  | 'SIGHUP'
  | 'SIGINT'
  | 'SIGQUIT'
  | 'SIGILL'
  | 'SIGTRAP'
  | 'SIGABRT'
  | 'SIGBUS'
  | 'SIGFPE'
  | 'SIGKILL'
  | 'SIGUSR1'
  | 'SIGSEGV'
  | 'SIGUSR2'
  | 'SIGPIPE'
  | 'SIGALRM'
  | 'SIGTERM'
  | 'SIGSTKFLT'
  | 'SIGCHLD'
  | 'SIGCONT'
  | 'SIGSTOP'
  | 'SIGTSTP'
  | 'SIGTTIN'
  | 'SIGTTOU'
  | 'SIGURG'
  | 'SIGXCPU'
  | 'SIGXFSZ'
  | 'SIGVTALRM'
  | 'SIGPROF'
  | 'SIGWINCH'
  | 'SIGIO'
  | 'SIGPWR'
  | 'SIGSYS';

export declare const SIGNALS: readonly (SignalName | null)[];
export declare const FORWARDED: readonly SignalName[];

export interface Message {
  type: number;
  payload: Uint8Array;
}

export type Payload =
  Uint8Array | ArrayBuffer | ArrayBufferView | string | object | null | undefined;

export interface Hello {
  v: 1;
  file: string;
  argv0: string;
  args: string[];
  binfmt: boolean;
  cwd: string;
  env: Record<string, string>;
  tty: boolean;
  cols: number;
  rows: number;
  info: import('./sniff.js').BinaryInfo | null;
  stamps?: FileStamp[];
  [extra: string]: unknown;
}

export interface FileStamp {
  path: string;
  size: number;
  mtime: number;
}

export type ExitStatus = { code: number } | { signal: number };

export interface Credit {
  readonly unacked: number;
  spend(n: number): Promise<void>;
  ack(n: number): void;
  release(): void;
}

export declare function signalName(signal: unknown): SignalName | null;
export declare function signalNumber(signal: unknown): number | null;
export declare function bytesOf(payload: Payload): Uint8Array;
export declare function frame(type: number, payload?: Payload): Uint8Array;
export declare function reader(max?: number): (bytes: Uint8Array) => Message[];
export declare function text(payload: Uint8Array): string;
export declare function json<T = unknown>(payload: Uint8Array): T | null;
export declare function fileFrame(
  type: number,
  path: string,
  data: Payload,
  size?: number
): Uint8Array;
export declare function fileOf(payload: Uint8Array): FilePart;
export declare function filesOf(parts: FilePart[]): { path: string; data: Uint8Array }[];
export declare function credit(window?: number): Credit;
export declare function exitOf(
  end: number | { code?: number; signal?: number | string | null } | null | undefined
): ExitStatus;

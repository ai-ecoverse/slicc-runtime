import type { DuplexStream, Network } from './network.js';
import type { RunRequest, RunResult } from './page.js';

export interface ConnectorStamp {
  pid: number;
  ppid: number;
  uid: number;
  gid: number;
  user?: string;
  groups: number[];
  users: 'off' | 'report' | 'enforce';
  tag?: string;
  tags?: string[];
}

export interface FacadeConnection {
  send(bytes: Uint8Array): void;
  onmessage: ((bytes: Uint8Array) => void) | null;
  onclose: ((reason?: string) => void) | null;
  close(reason?: string): void;
}

export type FacadeHook = (
  stamp: ConnectorStamp,
  meta: { name: string }
) => FacadeConnection | Promise<FacadeConnection>;

export interface KernelClient {
  fs: Record<string, (...args: never[]) => unknown>;
  run(argv: string[], options?: Record<string, unknown>): Promise<unknown>;
  chmod?(path: string, mode: number): Promise<void>;
  dial?(address: { port: number; host?: string }): Promise<DuplexStream>;
  serveFacade?(name: string, hook: FacadeHook): Promise<{ close(): void | Promise<void> }>;
  postFsNotice?(notice: { paths?: string[]; trees?: string[] }): void;
  [more: string]: unknown;
}

export interface RuntimeManifest {
  id: string;
  label: string;
  page: string;
  facade: { name: string; port: number };
  engines?: Record<string, string>;
}

export interface RootfsManifest {
  distro: string;
  image: string;
  abi: number;
  base: string;
}

export interface LayerManifest {
  id: string;
  image: string;
  format: string;
  rootfs?: string | string[];
  requires?: string[];
  binds?: Record<string, string> | string[];
  size?: number;
  sha256?: string;
  [more: string]: unknown;
}

export interface UnkernelManifest {
  abi: number;
  base: string;
  release: string;
  [more: string]: unknown;
}

export interface RuntimeInfo {
  name: string;
  version: string;
  dir: string;
  runtime?: RuntimeManifest;
  rootfs?: RootfsManifest;
  layer?: LayerManifest;
  unkernel?: UnkernelManifest;
  [more: string]: unknown;
}

export interface RuntimeHost {
  kernel(): Promise<KernelClient>;
  root: FileSystemDirectoryHandle;
  files(pkg: string, path: string): URL;
  network: Network;
  serveFacade(name: string, hook: FacadeHook): Promise<{ close(): void | Promise<void> }>;
  storage: Storage;
  log(line: string): void;
  runtimes(): Promise<RuntimeInfo[]>;
  approve?(request: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
}

export interface ActiveRuntime {
  run(request: RunRequest): Promise<RunResult>;
  stop(): Promise<void> | void;
}

export interface RuntimePageModule {
  activate(host: RuntimeHost): Promise<ActiveRuntime>;
}

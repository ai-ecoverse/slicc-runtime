export declare const SEVEN_PROXY_PORT: 3128;
export declare const CA_FILE: string;
export declare const HEAD_MAX: number;
export declare const ADVISORY_HEADERS: readonly string[];
export declare const ADVISORY_PREFIXES: readonly string[];

export interface DuplexStream {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): void | Promise<void>;
}

export interface Network {
  dial(host: string, port: number): Promise<DuplexStream>;
}

export declare function readTunnel(
  reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<Uint8Array>;
export declare function connectRequest(host: string, port: number): Uint8Array;
export declare function prepend(
  conn: DuplexStream,
  rest: Uint8Array | null | undefined
): DuplexStream;
export declare function tunnel(
  conn: DuplexStream,
  host: string,
  port: number
): Promise<DuplexStream>;
export declare function proxyNetwork(
  dialProxy: (address: { port: number }) => Promise<DuplexStream>,
  options?: { port?: number }
): Network;
export declare function bridge(
  conn: DuplexStream & { reset?(): void },
  dial: () => Promise<DuplexStream>
): Promise<void>;
export declare function certificates(pem: string | null | undefined): string[];
export declare function readCa(root: FileSystemDirectoryHandle, path?: string): Promise<string>;
export declare function proxyEnv(port?: number): Record<string, string>;
export declare function advisory(name: string): boolean;
export declare function upgraded(url: string): string;
export declare function guestTransport<
  T extends { fetch(request: { url: string; headers?: Iterable<[string, string]> }): unknown },
>(transport: T, options?: { upgrade?: boolean }): T;

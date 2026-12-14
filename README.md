# slicc-runtime

`@ai-ecoverse/slicc-runtime` is the shared library of SLICC's optional runtimes: [slicc-linux](https://github.com/ai-ecoverse/slicc-linux), [slicc-windows](https://github.com/ai-ecoverse/slicc-windows) and [slicc-darwin](https://github.com/ai-ecoverse/slicc-darwin). A runtime runs another OS's programs from seven's shell: a Linux ELF, a Windows `.exe` or a macOS binary runs like a native program, with its stdin, stdout, terminal, signals and exit status.

Each runtime has three parts:

- its **launcher**, a [slicc-kernel JS command](https://github.com/ai-ecoverse/slicc-kernel#js-programs) that the kernel's [binfmt rules](https://github.com/ai-ecoverse/slicc-kernel#commands) (or the user) run;
- its **page module**, which [bios activates on the page](https://github.com/ai-ecoverse/slicc-bios#how-seven-hosts-a-runtime) and which hosts the engine (unkernel, Boxedwine, kido);
- a **facade** between them, a [kernel TCP port](https://github.com/ai-ecoverse/slicc-kernel#page-facades) that only the page can serve.

This library is both ends of the protocol over that facade, so the three runtimes behave alike, plus what they all need: file sniffing, missing-runtime messages, path mapping and the guest network. It implements [Contract v0](https://github.com/ai-ecoverse/slicc-bios/issues/1970) (slicc-bios#1970).

## Install

```sh
npm install --save-dev @ai-ecoverse/slicc-runtime
```

Node 24 or newer. Everything is plain ESM with no dependencies, and a runtime bundles what it uses. A runtime declares the contract version it needs in `slicc.runtime.engines["slicc-runtime"]` (for example `^1.0.0`), and [bios starts it](https://github.com/ai-ecoverse/slicc-bios#how-seven-hosts-a-runtime) only when that range includes the version bios hosts.

| Entry | What |
|---|---|
| `@ai-ecoverse/slicc-runtime/launcher` | `runLauncher(ctx, options)`, the whole launcher side |
| `@ai-ecoverse/slicc-runtime/page` | `activateRuntime(host, options)` and `facadeHook(run)`, the facade server, and `Refusal` |
| `@ai-ecoverse/slicc-runtime/protocol` | the frames, credit and signal tables both sides use |
| `@ai-ecoverse/slicc-runtime/sniff` | ELF, PE and Mach-O headers: `sniff`, `sniffFile`, `describe` |
| `@ai-ecoverse/slicc-runtime/explain` | the missing-runtime and mismatch messages: `explain`, `requirements`, `explainMismatch` |
| `@ai-ecoverse/slicc-runtime/paths` | seven ↔ guest path mapping, environment mapping, OPFS helpers, `postFsNotice` batching |
| `@ai-ecoverse/slicc-runtime/network` | `network.dial`'s CONNECT tunnel into the kernel's proxy, the vsock bridge, CA and proxy environment helpers |
| `@ai-ecoverse/slicc-runtime/bundle` | `bundle(entry)`, also the `slicc-runtime-bundle` bin |
| `@ai-ecoverse/slicc-runtime` | all of the above but `bundle` |

Each entry has its declarations in `types/`. The contract's `RuntimeHost` (with bios's optional `approve(request, { signal })`, seven's sudo approvals for a guest's own sudo), `RuntimeInfo`, `RuntimePageModule`, `ActiveRuntime`, `RunRequest` and `RunResult` are in `types/host.d.ts` and `types/page.d.ts`.

## Build a runtime

**The launcher** is a few lines; `runLauncher` does the rest:

```js
import { runLauncher } from '@ai-ecoverse/slicc-runtime/launcher';

export default function main(ctx) {
  return runLauncher(ctx, {
    facade: 'linux',
    label: 'Linux box',
    usage: 'usage: linux <program> [args...]',
  });
}
```

**The page module** serves the facade and runs each request in the engine, refusing with `explain()`'s message when a root image or engine is missing:

```js
import { activateRuntime, Refusal } from '@ai-ecoverse/slicc-runtime/page';
import { explain } from '@ai-ecoverse/slicc-runtime/explain';

export async function activate(host) {
  const box = createBox(host);
  return activateRuntime(host, {
    facade: 'linux',
    async run(request) {
      const missing = explain({ argv0: request.argv0, info: request.info, installed: await host.runtimes() });
      if (missing) throw new Refusal(missing);
      return box.run(request);
    },
    stop: () => box.stop(),
  });
}
```

**The package** bundles both into self-contained modules at `prepack` and before its tests, and names the launcher twice, once for the user and once for binfmt:

```json
{
  "scripts": {
    "bundle": "slicc-runtime-bundle launcher/linux.src.mjs launcher/linux.mjs page/index.src.mjs page/index.mjs",
    "prepack": "npm run bundle",
    "pretest": "npm run bundle"
  },
  "slicc": {
    "commands": {
      "linux": { "abi": "js", "module": "launcher/linux.mjs" },
      "linux-binfmt": { "abi": "js", "module": "launcher/linux.mjs", "args": ["--binfmt"] }
    }
  }
}
```

The `binfmt` rules that send a file to `linux-binfmt` are in [slicc-kernel's Commands](https://github.com/ai-ecoverse/slicc-kernel#commands), and the `slicc.runtime` block that tells bios where the page module and facade are is in [slicc-bios](https://github.com/ai-ecoverse/slicc-bios#how-seven-hosts-a-runtime). The three runtimes are complete examples.

## What you can rely on

- **Refusals exit 126**, the shell's *cannot execute*, unless a refusal names its own code.
- **Signals behave natively:** a program killed by a signal kills the launcher with it, so the shell sees `128 + n`.
- **Everything is bounded:** a frame is at most 16 MiB, checked before it is buffered, and stdout and stdin each run at most 1 MiB ahead of the other side.
- **Identity comes from the kernel's stamp** of the connecting process, never from HELLO.
- **Files move as the caller,** through the launcher's `ctx.fs`.
- **Sniffing never throws** and never reads past the bytes it was given.

## Where to go next

- [slicc-bios: Runtimes for Linux, Windows and macOS programs](https://github.com/ai-ecoverse/slicc-bios#runtimes-for-linux-windows-and-macos-programs): where runtimes are installed, how seven hosts them, [a guest's network](https://github.com/ai-ecoverse/slicc-bios#a-guests-network), and the [stub that answers when none is installed](https://github.com/ai-ecoverse/slicc-bios#when-the-runtime-isnt-installed).
- [slicc-kernel](https://github.com/ai-ecoverse/slicc-kernel): [JS programs](https://github.com/ai-ecoverse/slicc-kernel#js-programs) (the launcher's `ctx`), [page facades](https://github.com/ai-ecoverse/slicc-kernel#page-facades) and [binfmt rules](https://github.com/ai-ecoverse/slicc-kernel#commands).
- The runtimes themselves: [slicc-linux](https://github.com/ai-ecoverse/slicc-linux), [slicc-windows](https://github.com/ai-ecoverse/slicc-windows), [slicc-darwin](https://github.com/ai-ecoverse/slicc-darwin).

## Development

```sh
npm install
npm run lint
npm test
npm run test:unit
```

`npm test` runs `test/integration/`: the protocol round trip in memory and with a bundled launcher inside a real slicc-kernel (pipe and pty mode, signals, refusals), plus sniffing, messages, paths, the bundler and the tunnel. `npm run typecheck` checks `types/` and `test/integration/types/`. Releases come from `main` through semantic-release, with npm provenance (fledgling trusted publishing, `npm run trust`).

---

## Reference

The contract: what each side sends, accepts and refuses.

### Self-contained modules

slicc-kernel runs a JS command from one module with no relative or bare imports, and the browser can't resolve a page module's bare specifiers. `slicc-runtime-bundle <entry> <out> [<entry> <out>…]` writes each entry and everything it imports into one ES module. It follows relative imports, and `@ai-ecoverse/slicc-runtime` and its subpaths, which resolve to the copy of this package the bin belongs to. Each imported module runs in a function scope of its own, in dependency order, and the entry keeps its own exports, its default export included.

It takes `import { a, b as c } from …`, `import * as ns from …` and `import './x.mjs'`, and top-level `export function`, `export async function`, `export const`, `export class`, `export { a, b as c }`, `export { a } from …` and `export * from …`.

It refuses, naming the file:

- any other bare specifier, and `node:` imports;
- an import cycle;
- a default export in an imported module;
- `export *` in the entry;
- an export of an imported module that isn't provably a top-level `const`, `class` or function that is never reassigned, since an import of it would be a copy rather than a live binding. Anything the check can't prove is refused:
  - `export let`, `export var`, and `export { x }` of a `let` or `var`; a `let` inside a function, or a name the initializers only read, doesn't count;
  - a `const` or `class` that isn't a single top-level declaration of that name;
  - a function (`export function` included) that is also a module-scoped `var`, is reassigned anywhere (template interpolations included), or whose name is also a parameter or local inside another function;
  - every function export of a module that spells an identifier with a `\u` escape outside strings, regexes, templates and comments.

  The check compiles the module body with the engine, and a regex literal is told from code by renaming inside it. A refused function is named, with the advice to rename the inner binding or stop reassigning it.

esbuild (`--bundle --format=esm`) does the same job, if a runtime prefers it.

### Launcher

`runLauncher(ctx, options)` resolves with the exit status:

1. **Arguments:** `linux <file> [args…]` runs `file` with `argv[0]` = `file`; `--help`, `-h` or no file print the usage and exit 2. With `--binfmt <file> <argv0> [args…]` (`preserveArgv0`), `argv[0]` is `argv0`.
2. **The file:**
   - A name with a `/` is resolved against the cwd. A bare name (`linux uname -a`) goes to the guest as it is, for its own `PATH`, unless `bare: false`.
   - A resolved file is opened as the caller and sniffed (4 KiB, plus an ELF's program headers and `PT_INTERP` wherever they are), unless `sniff: false`. That `info` goes to `check`, `hello` and `HELLO.info`. A file that can't be opened prints `<name>: <file>: <error>` and exits 126.
3. **`check({ ctx, asked, path, info })`** may refuse before anything connects. A string prints as `<name>: <string>` and exits 126; `{ message, code }` prints `message` as it is and exits `code` (126 by default).
4. **The facade** address comes from `SLICC_<FACADE>_URL` (upper-cased, `-` as `_`), which the kernel sets for every declared facade, else `127.0.0.1:<port>` when `port` is given. No address prints `<name>: this kernel has no <label> (SLICC_LINUX_URL is not set)`, and a refused connection `<name>: the <label> isn't running (<error>)`; both exit 126.
5. **HELLO** carries `{ v: 1, file, argv0, args, binfmt, cwd, env, tty, cols, rows, info }`, with whatever `hello({ ctx, asked, path, info })` returns merged in (slicc-windows adds `machine` and `stamps`).
6. **Terminal:** when stdin and stdout are both terminals (and `tty` isn't `false`), it is pty mode: HELLO has the size, stdin goes raw (restored on every way out), and `SIGWINCH` sends `RESIZE`. Otherwise it is pipe mode, with stdout and stderr apart.
7. **Signals:** `SIGINT`, `SIGTERM`, `SIGHUP`, `SIGQUIT`, `SIGUSR1` and `SIGUSR2` (or `signals`) are caught and sent as `SIGNAL`.
8. **Stdin** is read only after `STARTED`, at most 64 KiB per read and at most `WINDOW` bytes (1 MiB) ahead of what the page took (`CREDIT`). End of file sends `EOF`.
9. **Output:** each `STDOUT` or `STDERR` frame is written to fd 1 or 2 and then acknowledged (`ACK`). A write that fails (a closed pipe) ends the run as `SIGPIPE`.
10. **Files,** as the caller: `NEED` reads each path with `ctx.fs.readFile` and answers a `FILE` frame for each that it could read and that fits in `FILE_MAX`, then `READY`, one `NEED` at a time. `PUT` writes with `ctx.fs.writeFile`; a failure prints `<name>: <path>: <error>` and the run goes on.
11. **The end:**
   - `EXIT { code }` exits with `code`.
   - `EXIT { signal }` resets the launcher's handler for that signal and kills the launcher with it, so the shell sees a death by that signal (`128 + n`, `signal` set). `SIGCHLD`, `SIGCONT`, `SIGURG` and `SIGWINCH`, ignored by default, just give `128 + n`.
   - `REFUSED { message, code }` prints `message` as it is and exits `code`.
   - `ERROR <text>` prints `<name>: <text>` and exits 126.
   - A connection that closes without any of these prints `<name>: the <label> closed the connection` and exits 126.

`onFrame(message, session)` gets frames the launcher doesn't know, and `onStarted(info)` the `STARTED` payload. `stamps(ctx, file, cwd, { max, count })` lists the file and up to `count` (64) regular files of at most `max` bytes (1 MiB) in `cwd` as `{ path, size, mtime }`, for runtimes that stage files.

### Page module

The contract's page module exports `activate(host)`, which resolves with `{ run(request), stop() }`. Serving the facade with `activateRuntime` keeps the launcher and the server on the same copy of this library. `activateRuntime(host, { facade, run, stop, window, onFrame })` calls `host.serveFacade(facade, facadeHook(run))` and resolves with `{ run, stop }`; its `stop()` closes the facade and then calls the runtime's own `stop`, once. `facadeHook(run, { window, onFrame })` is the kernel `FacadeHook` on its own, for an embedder that wires facades itself (a test, say).

Each launcher connection is one session. The first frame must be a valid `HELLO` (`v` 1 and a non-empty `file`); anything else is answered with `ERROR EPROTO`, and the session closes. `run(request)` then gets:

| Field | |
|---|---|
| `file`, `argv0`, `args`, `argv` | the program as seven sees it: `file` is the resolved seven path or the bare name, and `argv` is `[argv0, ...args]` |
| `cwd`, `env` | the caller's, unmapped; map them with [paths](#paths) |
| `binfmt`, `info` | whether binfmt ran it, and the launcher's sniff of the file (`null` for a bare name) |
| `tty` | `{ cols, rows }` in pty mode, `null` in pipe mode |
| `hello`, `stamp` | the whole HELLO, and the kernel's stamp of the connecting process (`pid`, `uid`, `gid`, `user`, `groups`, …), the only identity to trust |
| `stdin` | a `ReadableStream` of the caller's input; a chunk is credited to the launcher when read, so a program that doesn't read stdin holds the launcher at one window. Reading it sends `STARTED` |
| `stdout(bytes)`, `stderr(bytes)` | send output of any size in frames of at most 64 KiB (`CHUNK`), each only while at most `window` (1 MiB) is unacknowledged, and resolve once the last is sent: await them for backpressure. The first sends `STARTED`. In pty mode everything goes to `stdout` |
| `started(info)` | sends `STARTED` with `info` (`{ pid, … }`) once, so the launcher starts reading stdin |
| `on(event, listener)` | `'signal'` (its name), `'resize'` (`{ cols, rows }`) and `'close'` (the launcher went away); events before the first listener are kept for it. Returns a remover |
| `signal` | an `AbortSignal` for the connection closing, the run ending or a protocol error |
| `files` | `{ stamps, read(paths), write(path, data) }`: `stamps` is HELLO's list; `read` sends `NEED` and resolves with the `{ path, data }` it could read (over `FILE_MAX`, 16 MiB less 64 KiB, counts as unreadable); `write` sends `PUT`, rejecting with a `RangeError` over `FILE_MAX`. Reads may overlap: each `READY` settles the oldest. A read after the session ended resolves with nothing |

`run` resolves with a number, `{ code }` or `{ signal }` (a number or a name such as `'SIGTERM'`), sent as `EXIT`. A thrown `Refusal` (`new Refusal(message, code = 126)`, or `refuse(message, code)`) is sent as `REFUSED`, which the launcher prints as it is; any other throw is sent as `ERROR` with its message.

When the launcher closes the connection before the run ends, `'close'` fires and `signal` aborts, a pending `files.read` resolves with nothing, and no more frames go out. The runtime is expected to end the guest program (with `SIGHUP`, say).

`installed(host)` lists the package names of `host.runtimes()`.

### Protocol

Every frame is a 1-byte type and a 4-byte big-endian payload length, then the payload. A frame over 16 MiB (`MAX_FRAME`) is a protocol error on either side. JSON payloads are UTF-8.

| Type | Name | Direction | Payload |
|---|---|---|---|
| 1 | `HELLO` | launcher → page | JSON, [above](#launcher) |
| 2 | `STDIN` | launcher → page | bytes |
| 3 | `EOF` | launcher → page | empty |
| 4 | `RESIZE` | launcher → page | `{ cols, rows }` |
| 5 | `SIGNAL` | launcher → page | the signal's name, such as `SIGINT` |
| 6 | `ACK` | launcher → page | `{ n }`: output bytes written |
| 7 | `FILE` | launcher → page | a file, below |
| 8 | `READY` | launcher → page | empty: the files for the last `NEED` are sent |
| 16 | `STARTED` | page → launcher | `{ pid, … }` |
| 17 | `STDOUT` | page → launcher | bytes |
| 18 | `STDERR` | page → launcher | bytes |
| 19 | `EXIT` | page → launcher | `{ code }` or `{ signal }` (a Linux signal number) |
| 20 | `ERROR` | page → launcher | text |
| 21 | `NEED` | page → launcher | `{ paths }` |
| 22 | `PUT` | page → launcher | a file, below |
| 23 | `REFUSED` | page → launcher | `{ message, code }` |
| 24 | `CREDIT` | page → launcher | `{ n }`: stdin bytes taken |

A file payload is a 4-byte big-endian length, that many bytes of JSON `{ path }`, then the file's contents. Signals are numbered as on Linux (`SIGNALS`, `signalName`, `signalNumber`).

### Sniffing

`sniff(head)` reads the start of a file and answers `null` for anything it doesn't know. It never reads past the bytes it was given:

| `format` | Fields |
|---|---|
| `elf` | `os: 'Linux'`, `bits` (32, 64), `endian`, `type` (`exec`, `dyn`, …), `machine` (`aarch64`, `x86_64`, `arm`, `i386`, `riscv`, … or `machine <n>`), `interp` (the `PT_INTERP` path, `null` for none, `undefined` when the program headers aren't in `head`), `linking` (`static`, `dynamic`, `unknown`), `libc` (`musl` for `ld-musl-*`, `glibc` for `ld-linux*` and `ld64.so`/`ld.so`, `bionic`, `other`, or `null`) |
| `pe` | `os: 'Windows'` (`'DOS'` for an MZ file whose `e_lfanew` doesn't lead to `PE\0\0`), `kind` (`pe32`, `pe32+`, `pe` for an unknown optional-header magic, `dos`, or `mz` for a file too short to tell), `bits`, `machine` (`i386`, `x86_64`, `arm64`, `arm`, `arm64ec`, … or `machine 0x<n>`), `subsystem` (`console`, `gui`, …), `dll`, `dotnet` (a CLR header) |
| `macho` | `os: 'macOS'`, `bits`, `machine` (`arm64`, `arm64e` for CPU subtype 2, `x86_64`, …), `type` (`exec`, `dylib`, `bundle`, …), either byte order |
| `macho-fat` | `os: 'macOS'`, `arches` (each slice's machine), `machine` (`arm64` when a slice is, else the first). `0xcafebabf` (fat64) too. A count over 30 is a Java class file, so `null` |

`sniffFile(read)` takes `read(offset, length) → Promise<Uint8Array>`, reads 4 KiB, then up to 64 KiB of program headers and 4 KiB of `PT_INTERP` when an ELF's lie further in. `describe(info)` gives the details the messages use: `ELF 64-bit aarch64, dynamic, musl`, `PE32+ x86-64, console`, `Mach-O 64-bit arm64e`, `Mach-O universal: x86-64, arm64`.

### Messages

`requirements(info)` answers what a sniffed file needs, as package ids:

- a static aarch64 ELF (or one whose headers weren't read): `slicc-linux`; a dynamic one adds `slicc-alpine` for musl or `slicc-debian` for glibc;
- an x86-64 ELF: `slicc-linux`, `slicc-debian`, `slicc-box64`;
- PE32 i386: `slicc-windows`; PE32+ x86-64 (`WIN64`): `slicc-windows`, `slicc-linux`, `slicc-debian`, `slicc-box64`, `wine64-fs`;
- an arm64 Mach-O, or a universal one with an arm64 slice: `slicc-darwin`.

Anything else is `{ cannot }`, why seven can't run it: other ELF machines and 32-bit ELF; a dynamic ELF whose interpreter is neither musl's nor glibc's; DOS and short MZ files; other PE machines; arm64e (Apple's own binaries); other Mach-O CPUs.

`PACKAGES` maps each id to its npm package, `@ai-ecoverse/<id>`, and its label in [Install / Update → Optional packages](https://github.com/ai-ecoverse/slicc-bios#optional-packages): `slicc-linux` Linux, `slicc-alpine` Alpine Linux root image, `slicc-debian` Debian Linux root image, `slicc-box64` x86-64 Linux (box64), `slicc-windows` Windows, `wine64-fs` 64-bit Windows (Wine), `slicc-darwin` macOS.

`explain({ argv0, info, installed, needs, reason })` answers `null` when nothing is missing, else the message, every line ending in a newline:

`installed` is `host.runtimes()` (entries with `name`), a list of package names or ids, or a function of a `PACKAGES` entry; `needs` replaces `requirements(info)`, each an id or a `{ package, label }`; `reason` makes it a can't-run message.

A missing package gives one line saying what the file is, then one install line per missing package:

```
./prog: a Linux program (ELF 64-bit aarch64, dynamic, musl). Seven can run it with Alpine Linux root image:
  Install / Update → Optional packages → Alpine Linux root image, or: pnpm add -g @ai-ecoverse/slicc-alpine
```

Several are listed as `A, B and C` in the first line, in `needs`' order. A file seven can't run gets one line:

```
./prog: a macOS program (Mach-O 64-bit arm64e). Seven can't run it: arm64e is Apple's own ABI, which only Apple's system binaries use.
```

The article follows the OS (`an` before a vowel). bios's [`/os/runtimes` stub](https://github.com/ai-ecoverse/slicc-bios#when-the-runtime-isnt-installed) prints the same text, `installed` being empty, from its own copy. The exit status for all of them is `EXIT_MISSING`, 126.

`explainMismatch({ argv0, image, engine })` reports a root image and an engine whose unkernel ABI or base differ (`matches(image, engine)` tells), naming both. `image` and `engine` are each `{ name, version, abi, base }`:

```
linux: the root image @ai-ecoverse/slicc-alpine 3.21.0-1 is built for unkernel ABI 4 (base-3d0b295ec4a7926a), but @ai-ecoverse/wasm-unkernel 0.9.0 has ABI 5 (base-9c1e…).
  Install / Update → Optional packages: update both, or: pnpm add -g @ai-ecoverse/slicc-alpine@latest @ai-ecoverse/wasm-unkernel@latest
```

### Paths

A box sees seven's root at `/mnt/slicc` (`MOUNT`), and seven's top-level directories that don't clash with the guest's at their own paths:

- `sharedDirs(names)` keeps names of `[A-Za-z0-9._-]+` that aren't in `RESERVED` (`bin`, `etc`, `usr`, `os`, `.slicc`, …), sorted.
- `guestPath(path, shared)` maps a seven path to the guest: a path under a shared directory stays, anything else goes under `/mnt/slicc`. `hostPath(path, shared)` goes back, or answers `null` for a guest-only path.
- `guestEnv(env, map, { drop, mapped, add })` drops `DROPPED` (`PATH`, `SHELL`, `PNPM_HOME`, `LD_LIBRARY_PATH`, `LD_PRELOAD`, `OLDPWD`) and non-strings, maps the absolute paths in `MAPPED` (`HOME`, `PWD`, `TMPDIR`) with `map`, then adds `add`.
- `parts`, `normalize` and `parent` work on `/` paths, resolving `.` and `..`. `HIDDEN` lists the seven paths a box shouldn't show.

A box's direct OPFS writes bypass the kernel, so they need a `postFsNotice` (from `@ai-ecoverse/slicc-kernel/meta`) after they commit, or running kernels keep stale lookups:

- `notifier(postFsNotice)` batches them: `wrote(...paths)` adds each path and its parent, `replaced(...trees)` adds whole trees, and one notice goes out per microtask.
- `writeOpfs(root, path, data, notice)` writes a file, creating its directories, then tells the notifier.
- `opfsHandle`, `opfsFile`, `opfsBytes` and `topNames` read the OPFS root.

### Network

`host.network.dial(host, port)` is a CONNECT tunnel through the kernel's proxy at `127.0.0.1:3128` (`SEVEN_PROXY_PORT`); how seven routes and tells guest traffic apart is in [slicc-bios: A guest's network](https://github.com/ai-ecoverse/slicc-bios#a-guests-network).

- `tunnel(conn, host, port)` sends `CONNECT host:port` (`[v6]` in brackets) on a proxy connection and reads the answer with `readTunnel`. A head over 16 KiB, a close before the answer or a status other than 200 rejects (`proxy: <status line>`, with `status`) and closes the connection. It resolves with `{ readable, writable, close() }`, `readable` starting with any bytes after the head.
- `proxyNetwork(dialProxy)` is `{ dial(host, port) }` over a `dialProxy({ port })` such as a kernel client's `dial`.
- `bridge(conn, dial)` pipes a guest connection (an unkernel vsock one, say) both ways to `dial()`, and resets the connection when the dial fails.
- `readCa(root)` reads the kernel's CA (`/etc/ssl/certs/slicc-kernel-ca.pem`), and `certificates(pem)` splits a bundle. `proxyEnv()` is the `http_proxy` family pointing at the proxy.
- `guestTransport(transport)` wraps a kernel network transport for guest traffic only: it upgrades `http:` URLs without a port or a loopback host to `https:` (`upgraded`), and drops advisory request headers (`advisory`: `referer`, `cache-control`, `pragma`, `if-modified-since`, `if-none-match`, `npm-*`, `pacote-*`, `sec-fetch-*`).

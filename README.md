# slicc-runtime

![Sliccy, a felt ice-cream cone, welcomes a duck, a rabbit and a fox with suitcases at a hotel desk](https://raw.githubusercontent.com/ai-ecoverse/slicc-runtime/main/docs/hero.webp)

`@ai-ecoverse/slicc-runtime` is the shared library of SLICC's optional runtimes: [slicc-linux](https://github.com/ai-ecoverse/slicc-linux), [slicc-windows](https://github.com/ai-ecoverse/slicc-windows) and [slicc-darwin](https://github.com/ai-ecoverse/slicc-darwin). A runtime runs another OS's programs from seven's shell: a Linux ELF, a Windows `.exe` or a macOS binary runs like a native program, with its stdin, stdout, terminal, signals and exit status.

Each runtime has three parts:

- its **launcher**, a slicc-kernel JS command that the kernel's binfmt rules (or the user) run;
- its **page module**, which bios activates on the page and which hosts the engine (unkernel, Boxedwine, kido);
- a **facade** between them, a kernel TCP port that only the page can serve.

This library is both ends of the protocol over that facade, so the three runtimes behave alike, plus what they all need: file sniffing, missing-runtime messages, path mapping and the guest network. A runtime author writes a few lines of launcher and the engine glue; everything between the shell and the engine is here.

## Install

```sh
npm install --save-dev @ai-ecoverse/slicc-runtime
```

Node 24 or newer. Everything is plain ESM with no dependencies, and a runtime bundles what it uses, so this is a build-time dependency only. A runtime declares the version it needs in `slicc.runtime.engines["slicc-runtime"]` (for example `^1.0.0`), and bios starts it only when that range includes the version bios hosts.

| Entry | What |
|---|---|
| `@ai-ecoverse/slicc-runtime/launcher` | `runLauncher(ctx, options)`, the whole launcher side |
| `@ai-ecoverse/slicc-runtime/page` | `activateRuntime(host, options)` and `facadeHook(run)`, the facade server, and `Refusal` |
| `@ai-ecoverse/slicc-runtime/protocol` | the frames, credit and signal tables both sides use |
| `@ai-ecoverse/slicc-runtime/sniff` | ELF, PE and Mach-O headers: `sniff`, `sniffFile`, `describe` |
| `@ai-ecoverse/slicc-runtime/explain` | the missing-runtime and mismatch messages: `explain`, `requirements`, `explainMismatch` |
| `@ai-ecoverse/slicc-runtime/paths` | seven ↔ guest path mapping, environment mapping, OPFS helpers, `postFsNotice` batching |
| `@ai-ecoverse/slicc-runtime/network` | the CONNECT tunnel into the kernel's proxy, the vsock bridge, CA and proxy environment helpers |
| `@ai-ecoverse/slicc-runtime/bundle` | `bundle(entry)`, also the `slicc-runtime-bundle` bin |
| `@ai-ecoverse/slicc-runtime` | all of the above but `bundle` |

Each entry has its declarations in `types/`. The host side of the contract (`RuntimeHost`, `RuntimeInfo`, `RuntimePageModule`, `ActiveRuntime`, `RunRequest` and `RunResult`) is in `types/host.d.ts` and `types/page.d.ts`.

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

The binfmt rules that send a file to `linux-binfmt` are in [slicc-kernel's Commands](https://github.com/ai-ecoverse/slicc-kernel#commands), and the `slicc.runtime` block that tells bios where the page module and facade are is in [slicc-bios's Runtimes](https://github.com/ai-ecoverse/slicc-bios#runtimes-for-linux-windows-and-macos-programs). The three runtimes are complete examples.

## The launcher

`linux <file> [args…]` runs `file` with `argv[0]` = `file`; `--help`, `-h` or no file prints the usage and exits 2. With `--binfmt <file> <argv0> [args…]`, the kernel's binfmt form, `argv[0]` is `argv0`. A name with a `/` is resolved against the cwd and sniffed; a bare name (`linux uname -a`) goes to the guest as it is, for its own `PATH`.

The launcher finds the facade in `SLICC_<FACADE>_URL` (`SLICC_LINUX_URL`), which the kernel sets for every declared facade. It uses pty mode when stdin and stdout are both terminals, with raw input and window-size changes passed on, and pipe mode otherwise, with stdout and stderr apart. It forwards `SIGINT`, `SIGTERM`, `SIGHUP`, `SIGQUIT`, `SIGUSR1` and `SIGUSR2` to the program.

| Option | What |
|---|---|
| `facade` | the facade's name; required |
| `name` | the prefix of the launcher's own messages (default: `facade`) |
| `label` | what the messages call the runtime, as in *the Linux box isn't running* |
| `usage` | the text `--help` prints |
| `port` | a fallback `127.0.0.1` port when `SLICC_<FACADE>_URL` isn't set |
| `bare: false` | resolve bare names against the cwd instead of passing them on |
| `sniff: false` | don't read the file's header |
| `tty: false` | always use pipe mode |
| `signals` | the signals to forward, instead of the six above |
| `check(input)` | refuse before anything connects: a string, or `{ message, code }` |
| `hello(input)` | extra fields for the page (slicc-windows adds `machine` and `stamps`) |
| `onStarted(info)`, `onFrame(message, session)` | hooks for the program's start and for frames the launcher doesn't know |

`stamps(ctx, file, cwd)` lists the file and the small regular files in `cwd`, for runtimes that copy files into the guest.

## The page module

`activateRuntime(host, { facade, run, stop })` serves the facade and resolves with the `{ run, stop }` that bios expects from `activate(host)`. Each launcher connection is one call of `run(request)`:

| Field | |
|---|---|
| `file`, `argv0`, `args`, `argv` | the program as seven sees it |
| `cwd`, `env` | the caller's, unmapped; map them with the [path helpers](#paths-and-network) |
| `binfmt`, `info` | whether binfmt ran it, and the launcher's sniff of the file (`null` for a bare name) |
| `tty` | `{ cols, rows }` in pty mode, `null` in pipe mode |
| `stamp` | the kernel's stamp of the connecting process (`pid`, `uid`, `user`, `groups`, …), the only identity to trust |
| `stdin` | a `ReadableStream` of the caller's input |
| `stdout(bytes)`, `stderr(bytes)` | send output; await them for backpressure |
| `on(event, listener)` | `'signal'`, `'resize'` and `'close'` (the launcher went away) |
| `signal` | an `AbortSignal` for the connection closing or the run ending |
| `files` | `read(paths)` and `write(path, data)`, as the calling process. `read` takes files of any size and leaves out what it can't read; `write` takes up to 16 MB. With a launcher from before an update, `read` leaves out files over 16 MB |

`run` resolves with an exit code, `{ code }` or `{ signal }` (a number or a name such as `'SIGTERM'`). Throw `new Refusal(message, code)` to refuse: the launcher prints `message` as it is and exits with `code`, 126 by default. Any other throw is printed as `<name>: <message>`, also with 126. When the launcher goes away mid-run, `'close'` fires and `signal` aborts; the runtime should then end the guest program.

`facadeHook(run)` is the same server without `activateRuntime`, for an embedder or a test that wires facades itself.

## The bundler

slicc-kernel runs a JS command from one module with no relative or bare imports, and the browser can't resolve a page module's bare specifiers. `slicc-runtime-bundle <entry> <out> [<entry> <out>…]` writes each entry and everything it imports into one ES module. It follows relative imports and `@ai-ecoverse/slicc-runtime` itself, and keeps the entry's exports.

It refuses, naming the file, anything it can't bundle faithfully: other bare specifiers and `node:` imports, import cycles, a default export or `export let` in an imported module, and any export that might be reassigned, since the bundle would copy it rather than keep a live binding. Renaming the binding, or not reassigning it, fixes the last. esbuild (`--bundle --format=esm`) does the same job, if a runtime prefers it.

## Sniffing and missing-runtime messages

`sniff(head)` reads the start of a file and says what it is: format (`elf`, `pe`, `macho`, `macho-fat`), OS, bits, machine, and for an ELF its linking and libc, or `null` for anything it doesn't know. `sniffFile(read)` reads just enough of a file to answer, and `describe(info)` gives the short form the messages use, such as `ELF 64-bit aarch64, dynamic, musl`.

`requirements(info)` says which packages a file needs: `slicc-linux` for an aarch64 ELF, plus `slicc-alpine` or `slicc-debian` for its libc; `slicc-box64` and Debian for x86-64; `slicc-windows` for a PE, plus Wine on box64 for 64-bit; `slicc-darwin` for an arm64 Mach-O. `explain({ argv0, info, installed })` turns that into the message for what is missing, or `null` when nothing is:

```
./prog: a Linux program (ELF 64-bit aarch64, dynamic, musl). Seven can run it with Alpine Linux root image:
  Install / Update → Optional packages → Alpine Linux root image, or: pnpm add -g @ai-ecoverse/slicc-alpine
```

A file seven can't run at all, such as Apple's own arm64e binaries or a 32-bit ELF, gets one line saying why:

```
./prog: a macOS program (Mach-O 64-bit arm64e). Seven can't run it: arm64e is Apple's own ABI, which only Apple's system binaries use.
```

Both exit 126 (`EXIT_MISSING`). bios prints the same text from its own copy when no runtime is installed. `explainMismatch({ argv0, image, engine })` reports a root image and an engine built for different unkernel ABIs, and how to update both.

## Paths and network

A box sees seven's root at `/mnt/slicc`, and seven's top-level directories at their own paths, except names the guest uses itself (`bin`, `etc`, `usr`, …). `guestPath` and `hostPath` map between the two, and `guestEnv` maps the caller's environment: it drops `PATH`, `SHELL`, `LD_PRELOAD` and the like, and maps `HOME`, `PWD` and `TMPDIR`.

A box that writes OPFS directly bypasses the kernel, so running kernels must be told: `notifier(postFsNotice)` batches those notices, one per microtask, and `writeOpfs` writes a file and notifies in one step.

A guest's network goes through the kernel's proxy: `tunnel` opens a CONNECT tunnel on a proxy connection, `proxyNetwork` makes that a `dial(host, port)`, and `bridge` pipes a guest connection (an unkernel vsock one, say) to it. `readCa` and `proxyEnv` give the guest the kernel's CA and the `http_proxy` variables. How seven routes and tells guest traffic apart is in [slicc-bios's Runtimes](https://github.com/ai-ecoverse/slicc-bios#runtimes-for-linux-windows-and-macos-programs).

## What you can rely on

- **Refusals exit 126**, the shell's *cannot execute*, unless a refusal names its own code.
- **Signals behave natively:** a program killed by a signal kills the launcher with it, so the shell sees `128 + n`.
- **Everything is bounded:** a frame is at most 16 MiB, checked before it is buffered, and stdout and stdin each run at most 1 MiB ahead of the other side, so a program that never reads its input can't flood the page.
- **Identity comes from the kernel's stamp** of the connecting process, never from what the launcher says about itself.
- **Files move as the caller,** through the launcher's `ctx.fs`, so a guest reads and writes seven's files with the caller's permissions and no more.
- **Sniffing never throws** and never reads past the bytes it was given, however truncated or hostile the header.
- **The terminal is restored** on every way out of a pty-mode run.

## Where to go next

- [slicc-bios: Runtimes for Linux, Windows and macOS programs](https://github.com/ai-ecoverse/slicc-bios#runtimes-for-linux-windows-and-macos-programs): where runtimes are installed, how seven hosts them, a guest's network, and the stub that answers when none is installed.
- [slicc-kernel's API](https://github.com/ai-ecoverse/slicc-kernel#api) for JS programs (the launcher's `ctx`) and page facades, and its [Commands](https://github.com/ai-ecoverse/slicc-kernel#commands) for binfmt rules.
- The runtimes themselves: [slicc-linux](https://github.com/ai-ecoverse/slicc-linux), [slicc-windows](https://github.com/ai-ecoverse/slicc-windows), [slicc-darwin](https://github.com/ai-ecoverse/slicc-darwin).

## Development

```sh
npm install
npm run lint
npm test
npm run typecheck
```

The integration tests in `test/integration/` specify the behaviour: the protocol round trip in memory and with a bundled launcher inside a real slicc-kernel (pipe and pty mode, signals, refusals), plus sniffing, messages, paths, the bundler and the tunnel. CI runs them on every pull request. `npm run typecheck` checks the declarations in `types/` and their type tests in `test/integration/types/`. Releases come from `main` through semantic-release, with npm provenance.

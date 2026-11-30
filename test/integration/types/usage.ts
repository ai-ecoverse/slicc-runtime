import type {
  ActiveRuntime,
  BinaryInfo,
  LauncherContext,
  RunRequest,
  RunResult,
  RuntimeHost,
  RuntimePageModule,
} from '@ai-ecoverse/slicc-runtime';
import {
  activateRuntime,
  explain,
  facadeHook,
  Refusal,
  runLauncher,
  sniff,
} from '@ai-ecoverse/slicc-runtime';

async function run(request: RunRequest): Promise<RunResult> {
  request.started({ pid: 1 });
  request.on('signal', (name) => request.stderr(new TextEncoder().encode(name)));
  request.on('resize', ({ cols, rows }) => cols + rows);
  const info: BinaryInfo | null = request.info;
  if (info?.format === 'elf' && info.libc === 'musl') {
    const message = explain({ argv0: request.argv0, info, installed: [] });
    if (message) throw new Refusal(message);
  }
  for await (const chunk of request.stdin) await request.stdout(chunk);
  return { code: 0 };
}

export const page: RuntimePageModule = {
  async activate(host: RuntimeHost): Promise<ActiveRuntime> {
    host.log('starting');
    const tunnel = await host.network.dial('example.com', 443);
    await tunnel.close();
    return activateRuntime(host, { facade: 'demo', run });
  },
};

export const hook = facadeHook(run);

export function launcher(ctx: LauncherContext): Promise<number> {
  return runLauncher(ctx, {
    facade: 'demo',
    check: ({ info }) => (info?.format === 'pe' ? 'no' : null),
    hello: ({ info }) => ({ machine: info?.machine }),
  });
}

export const info = sniff(new Uint8Array(64));

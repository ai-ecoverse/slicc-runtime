export const MOUNT = '/mnt/slicc';
export const HIDDEN = Object.freeze(['/os', '/.slicc', '/.slicc-unlinked']);
export const RESERVED = Object.freeze(
  new Set([
    'bin',
    'boot',
    'dev',
    'etc',
    'lib',
    'lib64',
    'media',
    'mnt',
    'proc',
    'run',
    'sbin',
    'srv',
    'sys',
    'usr',
    'var',
    'os',
    '.slicc',
    '.slicc-unlinked',
    'lost+found',
  ])
);
export const DROPPED = Object.freeze([
  'PATH',
  'SHELL',
  'PNPM_HOME',
  'LD_LIBRARY_PATH',
  'LD_PRELOAD',
  'OLDPWD',
]);
export const MAPPED = Object.freeze(['HOME', 'PWD', 'TMPDIR']);

export function parts(path) {
  const out = [];
  for (const name of String(path).split('/')) {
    if (!name || name === '.') continue;
    if (name === '..') out.pop();
    else out.push(name);
  }
  return out;
}

export function normalize(path) {
  return `/${parts(path).join('/')}`;
}

export function parent(path) {
  return normalize(parts(path).slice(0, -1).join('/'));
}

export function sharedDirs(names, reserved = RESERVED) {
  return [...names].filter((name) => !reserved.has(name) && /^[A-Za-z0-9._-]+$/.test(name)).sort();
}

export function guestPath(path, shared = new Set(), mount = MOUNT) {
  const clean = normalize(path);
  const top = clean.split('/')[1];
  if (top && shared.has(top)) return clean;
  return clean === '/' ? mount : `${mount}${clean}`;
}

export function hostPath(path, shared = new Set(), mount = MOUNT) {
  const clean = normalize(path);
  const base = normalize(mount);
  if (clean === base) return '/';
  if (clean.startsWith(`${base}/`)) return clean.slice(base.length);
  const top = clean.split('/')[1];
  return top && shared.has(top) ? clean : null;
}

export function guestEnv(env, map, { drop = DROPPED, mapped = MAPPED, add = {} } = {}) {
  const out = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (drop.includes(name) || typeof value !== 'string') continue;
    out[name] = map && mapped.includes(name) && value.startsWith('/') ? map(value) : value;
  }
  return Object.assign(out, add);
}

export async function topNames(root) {
  const names = [];
  for await (const [name, handle] of root.entries())
    if (handle.kind === 'directory') names.push(name);
  return names;
}

export async function opfsHandle(root, path, { create = false } = {}) {
  const names = parts(path);
  let dir = root;
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name, { create });
  if (!names.length) return dir;
  return dir.getFileHandle(names.at(-1), { create });
}

export async function opfsFile(root, path) {
  return (await opfsHandle(root, path)).getFile();
}

export async function opfsBytes(root, path) {
  return new Uint8Array(await (await opfsFile(root, path)).arrayBuffer());
}

export function noticePaths(paths) {
  const all = [];
  for (const path of paths) all.push(normalize(path), parent(path));
  return [...new Set(all)];
}

export function notifier(post, { delay = (fn) => queueMicrotask(fn) } = {}) {
  let paths = null;
  let trees = null;
  const flush = () => {
    const notice = {};
    if (paths.size) notice.paths = [...paths];
    if (trees.size) notice.trees = [...trees];
    paths = null;
    trees = null;
    post(notice);
  };
  const start = () => {
    if (paths) return;
    paths = new Set();
    trees = new Set();
    delay(flush);
  };
  return {
    wrote(...written) {
      start();
      for (const path of noticePaths(written)) paths.add(path);
    },
    replaced(...replaced) {
      start();
      for (const path of replaced) trees.add(normalize(path));
    },
  };
}

export async function writeOpfs(root, path, data, notice) {
  const handle = await opfsHandle(root, path, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
  notice?.wrote(path);
}

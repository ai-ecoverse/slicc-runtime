import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  guestEnv,
  guestPath,
  hostPath,
  MOUNT,
  normalize,
  noticePaths,
  notifier,
  opfsBytes,
  parent,
  sharedDirs,
  topNames,
  writeOpfs,
} from '../../src/paths.mjs';

function fakeDir(entries = {}) {
  const dir = {
    kind: 'directory',
    async getDirectoryHandle(name, { create } = {}) {
      if (!entries[name] && create) entries[name] = fakeDir();
      if (entries[name]?.kind !== 'directory') throw new DOMException(name, 'NotFoundError');
      return entries[name];
    },
    async getFileHandle(name, { create } = {}) {
      if (!entries[name] && create) entries[name] = fakeFile(new Uint8Array(0));
      if (entries[name]?.kind !== 'file') throw new DOMException(name, 'NotFoundError');
      return entries[name];
    },
    async *entries() {
      yield* Object.entries(entries);
    },
  };
  return dir;
}

function fakeFile(data) {
  const file = {
    kind: 'file',
    data,
    async getFile() {
      return new Blob([file.data]);
    },
    async createWritable() {
      const parts = [];
      return {
        write: async (chunk) => parts.push(chunk),
        close: async () => {
          file.data = new Uint8Array(await new Blob(parts).arrayBuffer());
        },
      };
    },
  };
  return file;
}

test('seven paths map into the guest and back', () => {
  const shared = new Set(sharedDirs(['home', 'workspace', 'etc', 'bad name', '.slicc', 'tmp']));
  assert.deepEqual([...shared], ['home', 'tmp', 'workspace']);
  assert.equal(guestPath('/home/u/x', shared), '/home/u/x');
  assert.equal(guestPath('/etc/passwd', shared), `${MOUNT}/etc/passwd`);
  assert.equal(guestPath('/', shared), MOUNT);
  assert.equal(guestPath('/a/../b/./c', shared), `${MOUNT}/b/c`);
  assert.equal(hostPath(`${MOUNT}/etc/passwd`, shared), '/etc/passwd');
  assert.equal(hostPath(MOUNT, shared), '/');
  assert.equal(hostPath('/home/u', shared), '/home/u');
  assert.equal(hostPath('/usr/bin/env', shared), null);
  assert.equal(normalize('a//b/'), '/a/b');
  assert.equal(parent('/a/b'), '/a');
  assert.equal(parent('/'), '/');
});

test('the environment loses seven-only names and maps paths', () => {
  const env = guestEnv(
    { PATH: '/usr/bin', HOME: '/home/u', PWD: 'rel', TERM: 'xterm', N: 3 },
    (path) => `/mnt/slicc${path}`,
    { add: { SLICC_LINUX: '1' } }
  );
  assert.deepEqual(env, {
    HOME: '/mnt/slicc/home/u',
    PWD: 'rel',
    TERM: 'xterm',
    SLICC_LINUX: '1',
  });
  assert.deepEqual(guestEnv(null), {});
  assert.deepEqual(guestEnv({ HOME: '/h' }), { HOME: '/h' });
});

test('OPFS writes are batched into one notice with their parents', async () => {
  const root = fakeDir({ home: fakeDir(), 'a.txt': fakeFile(new Uint8Array([1])) });
  assert.deepEqual(await topNames(root), ['home']);
  const notices = [];
  const notice = notifier((n) => notices.push(n));
  await writeOpfs(root, '/home/u/new.txt', new Uint8Array([7, 8]), notice);
  await Promise.resolve();
  notice.wrote('/home/u/other', '/home/u/more');
  notice.replaced('/opt/tree/');
  await Promise.resolve();
  assert.deepEqual(notices, [
    { paths: ['/home/u/new.txt', '/home/u'] },
    { paths: ['/home/u/other', '/home/u', '/home/u/more'], trees: ['/opt/tree'] },
  ]);
  assert.deepEqual([...(await opfsBytes(root, '/home/u/new.txt'))], [7, 8]);
  notice.replaced('/x');
  await Promise.resolve();
  assert.deepEqual(notices[2], { trees: ['/x'] });
  assert.deepEqual(noticePaths(['/a/b', '/a/c']), ['/a/b', '/a', '/a/c']);
});

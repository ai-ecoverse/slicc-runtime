import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  advisory,
  bridge,
  certificates,
  connectRequest,
  guestTransport,
  proxyEnv,
  proxyNetwork,
  readCa,
  tunnel,
  upgraded,
} from '../../src/network.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fakeProxy(answer) {
  const sent = [];
  let closed = false;
  let controller;
  const conn = {
    readable: new ReadableStream({
      start(c) {
        controller = c;
      },
    }),
    writable: new WritableStream({
      write(chunk) {
        sent.push(decoder.decode(chunk));
        if (sent.length === 1) for (const part of answer) controller.enqueue(encoder.encode(part));
      },
    }),
    close() {
      closed = true;
    },
  };
  return { conn, sent, closed: () => closed, end: () => controller.close() };
}

async function readAll(stream) {
  let out = '';
  for await (const chunk of stream) out += decoder.decode(chunk);
  return out;
}

test('a tunnel sends CONNECT and hands back the bytes after the head', async () => {
  const proxy = fakeProxy(['HTTP/1.1 200 Connection', ' established\r\n\r\nhel', 'lo']);
  const network = proxyNetwork(async ({ port }) => {
    assert.equal(port, 3128);
    return proxy.conn;
  });
  const stream = await network.dial('example.com', 443);
  assert.deepEqual(proxy.sent, [
    'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n',
  ]);
  proxy.end();
  assert.equal(await readAll(stream.readable), 'hello');
  await stream.close();
  assert.equal(proxy.closed(), true);
  assert.equal(
    decoder.decode(connectRequest('::1', 80)),
    'CONNECT [::1]:80 HTTP/1.1\r\nHost: [::1]:80\r\n\r\n'
  );
});

test('a refused or broken tunnel rejects and closes', async () => {
  const refused = fakeProxy(['HTTP/1.1 403 Forbidden\r\n\r\n']);
  await assert.rejects(tunnel(refused.conn, 'x', 1), {
    message: 'proxy: HTTP/1.1 403 Forbidden',
    status: 403,
  });
  assert.equal(refused.closed(), true);
  const gone = fakeProxy([]);
  const pending = tunnel(gone.conn, 'x', 1);
  await new Promise((resolve) => setTimeout(resolve, 1));
  gone.end();
  await assert.rejects(pending, /closed before answering/);
  const huge = fakeProxy(['x'.repeat(20000)]);
  await assert.rejects(tunnel(huge.conn, 'x', 1), /too large/);
});

test('bridge pipes both ways and resets when the dial fails', async () => {
  const pair = () => {
    const got = [];
    let push;
    return {
      got,
      readable: new ReadableStream({
        start(c) {
          push = c;
        },
      }),
      writable: new WritableStream({ write: (chunk) => got.push(decoder.decode(chunk)) }),
      send: (text) => push.enqueue(encoder.encode(text)),
      end: () => push.close(),
      closed: false,
      close() {
        this.closed = true;
      },
    };
  };
  const guest = pair();
  const far = pair();
  const done = bridge(guest, async () => far);
  guest.send('ping');
  far.send('pong');
  await new Promise((resolve) => setTimeout(resolve, 5));
  guest.end();
  far.end();
  await done;
  assert.deepEqual(far.got, ['ping']);
  assert.deepEqual(guest.got, ['pong']);
  assert.equal(guest.closed && far.closed, true);
  let reset = false;
  await bridge({ reset: () => (reset = true) }, async () => {
    throw new Error('no');
  });
  assert.equal(reset, true);
  const plain = pair();
  await bridge(plain, async () => {
    throw new Error('no');
  });
  assert.equal(plain.closed, true);
});

test('CA, proxy environment and guest transport helpers', async () => {
  const pem =
    '-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nB\n-----END CERTIFICATE-----\n';
  assert.equal(certificates(pem).length, 2);
  assert.deepEqual(certificates(null), []);
  const root = {
    async getDirectoryHandle(name) {
      assert.ok(['etc', 'ssl', 'certs'].includes(name));
      return root;
    },
    async getFileHandle() {
      return { getFile: async () => new Blob([pem]) };
    },
  };
  assert.equal(await readCa(root), pem);
  assert.equal(proxyEnv().https_proxy, 'http://127.0.0.1:3128');
  assert.equal(proxyEnv(8080).HTTP_PROXY, 'http://127.0.0.1:8080');
  assert.equal(upgraded('http://example.com/a'), 'https://example.com/a');
  assert.equal(upgraded('http://localhost/a'), 'http://localhost/a');
  assert.equal(upgraded('http://example.com:8080/a'), 'http://example.com:8080/a');
  assert.equal(upgraded('https://example.com/'), 'https://example.com/');
  assert.equal(advisory('Sec-Fetch-Mode'), true);
  assert.equal(advisory('accept'), false);
  const seen = [];
  const transport = guestTransport({ fetch: async (request) => seen.push(request), other: 1 });
  await transport.fetch({
    url: 'http://example.com/',
    headers: [
      ['referer', 'x'],
      ['accept', '*/*'],
    ],
  });
  await guestTransport({ fetch: async (request) => seen.push(request) }, { upgrade: false }).fetch({
    url: 'http://example.com/',
  });
  assert.equal(transport.other, 1);
  assert.deepEqual(seen[0], { url: 'https://example.com/', headers: [['accept', '*/*']] });
  assert.deepEqual(seen[1], { url: 'http://example.com/', headers: [] });
});

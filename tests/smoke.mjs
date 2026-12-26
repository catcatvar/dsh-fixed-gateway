import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { apply, Config } from '../index.js';

const GATEWAY_PORT = 13133;
const REBIND_PORT = 13134;
const STABLE = 'test-stable-token-0123456789';
const REAL = 'test-real-token-abcdefghijklmnop';
let BASE = `http://127.0.0.1:${GATEWAY_PORT}`;
let currentPort = GATEWAY_PORT;
const portRef = { get: () => currentPort };
let currentHost = '127.0.0.1';
const hostRef = { get: () => currentHost };

function handleUpstreamRequest(req, res) {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    if (req.url.startsWith('/login')) {
      res.writeHead(303, {
        location: './',
        'set-cookie': 'dsh-auth-smoke=ok; Path=/; HttpOnly',
      });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      method: req.method,
      url: req.url,
      host: req.headers.host,
      origin: req.headers.origin ?? null,
      authorization: req.headers.authorization ?? null,
      cookie: req.headers.cookie ?? null,
      body: Buffer.concat(chunks).toString(),
    }));
  });
}

const upstream = http.createServer(handleUpstreamRequest);

let lastUpgrade = null;
upstream.on('upgrade', (req, socket) => {
  lastUpgrade = { url: req.url, host: req.headers.host, origin: req.headers.origin ?? null };
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  socket.on('data', (chunk) => socket.write(chunk));
  socket.on('end', () => socket.end());
});

await new Promise((resolve, reject) => {
  upstream.once('error', reject);
  upstream.listen(0, '127.0.0.1', resolve);
});
const upstreamPort = upstream.address().port;
let upstreamBase = `http://127.0.0.1:${upstreamPort}`;
let currentRealToken = REAL;
let upstream2;

const credentials = new Map();
let dispose;
let entryRequests = 0;
const eventListeners = new Map();
const ctx = {
  logger: { info() {}, warn() {}, error() {} },
  webServer: { getOrigin: () => upstreamBase },
  on(event, listener) {
    if (!eventListeners.has(event)) eventListeners.set(event, new Set());
    eventListeners.get(event).add(listener);
    return () => eventListeners.get(event)?.delete(listener);
  },
  credentials: {
    async resolve(ref) {
      const value = credentials.get(ref);
      return value ? { value, source: 'smoke' } : undefined;
    },
    async set(ref, value) {
      credentials.set(ref, value);
    },
  },
  emit(_thisArg, event, ...args) {
    if (event === 'webserver/entry-url') {
      entryRequests++;
      const [base, entries] = args;
      entries.push({ label: 'dsh web', url: new URL(`/?token=${currentRealToken}`, base).href });
    }
  },
  effect(factory) {
    dispose = factory();
  },
};
function emitVolatileUpdate() {
  for (const listener of eventListeners.get('loader/volatile-update') || []) listener([]);
}

const validated = Config({ host: '127.0.0.1', port: GATEWAY_PORT, tokenRef: 'DSH_GATEWAY_TOKEN', verbose: false });
assert.equal(typeof validated.port.get, 'function', 'Config port is a volatile reference');
assert.equal(validated.port.get(), GATEWAY_PORT);
await apply(ctx, {
  host: hostRef,
  port: portRef,
  tokenRef: 'DSH_GATEWAY_TOKEN',
  setupToken: STABLE,
});

async function waitForPing() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/_proxy/ping`);
      if (r.ok) return;
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('gateway did not start');
}

try {
  await waitForPing();
  assert.equal(credentials.get('DSH_GATEWAY_TOKEN'), STABLE, 'bootstrap token is stored in credentials');
  assert.equal(entryRequests, 1, 'entry URL is collected once at activation');

  const ping = await fetch(`${BASE}/_proxy/ping`);
  const pingBody = await ping.json();
  assert.equal(ping.status, 200);
  assert.equal(pingBody.ok, true);
  assert.equal('upstreamPort' in pingBody, false, 'anonymous ping does not expose the upstream port');
  assert.equal(JSON.stringify(pingBody).includes(STABLE), false);
  assert.equal(JSON.stringify(pingBody).includes(REAL), false);

  const denied = await fetch(`${BASE}/echo`);
  assert.equal(denied.status, 401);
  assert.equal((await denied.text()).includes(STABLE), false, '401 page contains no token value');

  const viaHeader = await fetch(`${BASE}/echo?x=1`, { headers: { 'x-auth-token': STABLE, origin: 'http://127.0.0.1:9999', referer: 'http://127.0.0.1:9999/page' } });
  assert.equal(viaHeader.status, 200);
  const headerBody = await viaHeader.json();
  assert.equal(headerBody.url, '/echo?x=1');
  assert.equal(headerBody.host, `127.0.0.1:${GATEWAY_PORT}`);
  assert.equal(headerBody.origin, `http://127.0.0.1:${GATEWAY_PORT}`);
  assert.equal(headerBody.authorization, null);

  const viaQuery = await fetch(`${BASE}/echo?token=${STABLE}&x=1`);
  assert.equal(viaQuery.status, 200);
  const queryBody = await viaQuery.json();
  assert.equal(queryBody.url, `/echo?token=${REAL}&x=1`, 'query token is substituted');

  const viaBearer = await fetch(`${BASE}/echo`, { headers: { authorization: `Bearer ${STABLE}` } });
  assert.equal(viaBearer.status, 200);
  assert.equal((await viaBearer.json()).authorization, `Bearer ${REAL}`, 'bearer token is substituted');

  const viaCookie = await fetch(`${BASE}/echo`, { headers: { cookie: 'dsh-auth-smoke=ok' } });
  assert.equal(viaCookie.status, 200);
  assert.equal((await viaCookie.json()).cookie, 'dsh-auth-smoke=ok', 'DSH cookie is passed through');

  const login = await fetch(`${BASE}/login?token=${STABLE}`, { redirect: 'manual' });
  assert.equal(login.status, 303, '303 is passed through');
  assert.equal(login.headers.get('location'), './');
  assert.match(login.headers.get('set-cookie') || '', /^dsh-auth-smoke=ok/);

  const posted = await fetch(`${BASE}/echo`, { method: 'POST', headers: { 'x-auth-token': STABLE }, body: 'hello-body' });
  assert.equal((await posted.json()).body, 'hello-body', 'request body is passed through');

  const status = await fetch(`${BASE}/_proxy/status`, { headers: { 'x-auth-token': STABLE } });
  assert.equal(status.status, 200);
  const statusText = await status.text();
  const statusBody = JSON.parse(statusText);
  assert.equal(statusBody.upstreamPort, upstreamPort);
  assert.equal(statusBody.upstreamTokenLoaded, true);
  assert.equal(statusBody.stableTokenConfigured, true);
  assert.equal(statusText.includes(STABLE), false);
  assert.equal(statusText.includes(REAL), false);
  const statusDenied = await fetch(`${BASE}/_proxy/status`);
  assert.equal(statusDenied.status, 401);

  const wsReply = await new Promise((resolve, reject) => {
    const socket = net.connect(GATEWAY_PORT, '127.0.0.1', () => {
      socket.write([
        'GET /ws?token=' + STABLE + ' HTTP/1.1',
        'Host: 127.0.0.1:' + GATEWAY_PORT,
        'Connection: Upgrade',
        'Upgrade: websocket',
        '',
        '',
      ].join('\r\n'));
    });
    let buffer = Buffer.alloc(0);
    let upgraded = false;
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('websocket timeout')); }, 3000);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded && buffer.includes('\r\n\r\n')) {
        const head = buffer.toString('utf8').split('\r\n\r\n')[0];
        if (!head.startsWith('HTTP/1.1 101')) { clearTimeout(timer); socket.destroy(); reject(new Error(head)); return; }
        upgraded = true;
        buffer = buffer.subarray(buffer.indexOf('\r\n\r\n') + 4);
        socket.write('ws-hello');
      } else if (upgraded && buffer.toString('utf8').includes('ws-hello')) {
        clearTimeout(timer);
        socket.destroy();
        resolve('ok');
      }
    });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
  assert.equal(wsReply, 'ok', 'websocket upgrade is forwarded');
  assert.equal(lastUpgrade.url, `/ws?token=${REAL}`, 'websocket query token is substituted');
  assert.equal(lastUpgrade.host, `127.0.0.1:${GATEWAY_PORT}`);

  // Simulate a DSH restart: the upstream moves to a new port and a new
  // process launch token, while the stable gateway address stays the same.
  const REAL2 = 'test-real-token-second-abcdefgh';
  upstream2 = http.createServer(handleUpstreamRequest);
  await new Promise((resolve, reject) => {
    upstream2.once('error', reject);
    upstream2.listen(0, '127.0.0.1', resolve);
  });
  const upstream2Port = upstream2.address().port;
  upstreamBase = `http://127.0.0.1:${upstream2Port}`;
  currentRealToken = REAL2;
  const afterMove = await fetch(`${BASE}/echo?token=${STABLE}`, { headers: { cookie: 'dsh-auth-smoke=ok' } });
  assert.equal(afterMove.status, 200);
  const afterMoveBody = await afterMove.json();
  assert.equal(afterMoveBody.url, `/echo?token=${REAL2}`, 'the new upstream token is used after the port changes');
  assert.equal(afterMoveBody.host, `127.0.0.1:${GATEWAY_PORT}`, 'the fixed authority is kept after the port changes');
  assert.equal(afterMoveBody.cookie, 'dsh-auth-smoke=ok', 'the old cookie is still forwarded after the port changes');
  const statusAfterMove = await (await fetch(`${BASE}/_proxy/status`, { headers: { 'x-auth-token': STABLE } })).json();
  assert.equal(statusAfterMove.upstreamPort, upstream2Port);
  assert.ok(entryRequests >= 2, 'entry URL is collected again after the origin changes');
  console.log('upstream port change: ok');

  // A volatile port update must rebind the listener without a remount.
  currentPort = REBIND_PORT;
  BASE = `http://127.0.0.1:${REBIND_PORT}`;
  emitVolatileUpdate();
  await waitForPing();
  const reboundStatus = await (await fetch(`${BASE}/_proxy/status`, { headers: { 'x-auth-token': STABLE } })).json();
  assert.equal(reboundStatus.listening, true);
  let oldPortClosed = false;
  try { await fetch(`http://127.0.0.1:${GATEWAY_PORT}/_proxy/ping`); } catch { oldPortClosed = true; }
  assert.equal(oldPortClosed, true, 'the old gateway port is closed after a volatile rebind');
  console.log('volatile port rebind: ok');

  // A volatile host update must rebind to the new interface without a remount.
  currentHost = '127.0.0.2';
  BASE = `http://127.0.0.2:${REBIND_PORT}`;
  emitVolatileUpdate();
  await waitForPing();
  const hostReboundStatus = await (await fetch(`${BASE}/_proxy/status`, { headers: { 'x-auth-token': STABLE } })).json();
  assert.equal(hostReboundStatus.listenAddress, `127.0.0.2:${REBIND_PORT}`);
  assert.equal(hostReboundStatus.advertisedAuthority, `127.0.0.2:${REBIND_PORT}`);
  let oldHostClosed = false;
  try { await fetch(`http://127.0.0.1:${REBIND_PORT}/_proxy/ping`); } catch { oldHostClosed = true; }
  assert.equal(oldHostClosed, true, 'the old listen address is closed after a volatile host rebind');
  console.log('volatile host rebind: ok');

  await dispose();
  let closed = false;
  for (let i = 0; i < 30; i++) {
    try { await fetch(`${BASE}/_proxy/ping`); } catch { closed = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(closed, true, 'listener is closed on dispose');

  // A bootstrap value must not overwrite a credential that already exists.
  const rotatedCredential = 'rotated-credential-0123456789';
  credentials.set('DSH_GATEWAY_TOKEN', rotatedCredential);
  currentHost = '127.0.0.1';
  currentPort = GATEWAY_PORT;
  BASE = `http://127.0.0.1:${GATEWAY_PORT}`;
  await apply(ctx, {
    host: hostRef,
    port: portRef,
    tokenRef: 'DSH_GATEWAY_TOKEN',
    setupToken: STABLE,
  });
  await waitForPing();
  assert.equal(credentials.get('DSH_GATEWAY_TOKEN'), rotatedCredential, 'existing credential is not overwritten by setupToken');
  const rotatedStatus = await fetch(`${BASE}/_proxy/status`, { headers: { 'x-auth-token': rotatedCredential } });
  assert.equal(rotatedStatus.status, 200, 'the rotated credential is the active one');
  const staleStatus = await fetch(`${BASE}/_proxy/status`, { headers: { 'x-auth-token': STABLE } });
  assert.equal(staleStatus.status, 401, 'the old bootstrap token no longer authenticates');
  await dispose();
  console.log('smoke ok');
} finally {
  if (upstream2) await new Promise((resolve) => upstream2.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
}

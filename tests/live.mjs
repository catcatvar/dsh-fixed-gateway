import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';

const base = process.env.DSH_GATEWAY_TEST_BASE || 'http://127.0.0.1:13131';
const token = process.env.DSH_GATEWAY_TEST_TOKEN;
if (!token) throw new Error('DSH_GATEWAY_TEST_TOKEN is required');
const origin = new URL(base);
const host = origin.host;
const port = Number(origin.port);

const ping = await fetch(`${base}/_proxy/ping`);
assert.equal(ping.status, 200);
const pingBody = await ping.json();
assert.equal(pingBody.ok, true);
assert.equal(JSON.stringify(pingBody).includes(token), false);
console.log('ping: ok');

const denied = await fetch(`${base}/`);
assert.equal(denied.status, 401);
assert.equal((await denied.text()).includes(token), false);
console.log('unauthenticated request: 401');

const exchange = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
assert.equal(exchange.status, 303, 'token exchange should return 303');
assert.equal(exchange.headers.get('location'), './');
const setCookies = exchange.headers.getSetCookie();
const cookiePair = setCookies.map((value) => value.split(';')[0]).find((value) => value.startsWith('dsh-auth-'));
assert.ok(cookiePair, 'token exchange should mint a DSH cookie');
console.log('token exchange: 303 + Set-Cookie');

const index = await fetch(`${base}/`, { headers: { cookie: cookiePair } });
assert.equal(index.status, 200);
const html = await index.text();
assert.ok(html.length > 100, 'index should have content');
assert.match(index.headers.get('content-type') || '', /text\/html/i);
assert.ok(html.includes('root') || html.includes('script'), 'index should look like the DSH web shell');
console.log(`index via cookie: 200 (${html.length} bytes)`);

const assetMatch = html.match(/(?:src|href)="([^"]+\.(?:js|css)[^"]*)"/);
if (assetMatch) {
  const assetUrl = new URL(assetMatch[1].replaceAll('&amp;', '&'), `${base}/`).href;
  const asset = await fetch(assetUrl, { headers: { cookie: cookiePair } });
  assert.equal(asset.status, 200, 'static asset should be served through the gateway');
  const assetBytes = (await asset.arrayBuffer()).byteLength;
  assert.ok(assetBytes > 1000, 'static asset should have content');
  console.log(`static asset: 200 (${assetBytes} bytes)`);
}

const status = await fetch(`${base}/_proxy/status`, { headers: { cookie: cookiePair } });
assert.equal(status.status, 200);
const statusText = await status.text();
const statusBody = JSON.parse(statusText);
assert.equal(statusBody.listening, true);
assert.equal(statusBody.upstreamTokenLoaded, true);
assert.equal(statusBody.stableTokenConfigured, true);
assert.ok(statusBody.requests > 0);
assert.equal(statusText.includes(token), false);
console.log(`status: 200, upstreamPort=${statusBody.upstreamPort}, requests=${statusBody.requests}`);

const wsStatus = await new Promise((resolve, reject) => {
  const socket = net.connect(port, origin.hostname, () => {
    const key = crypto.randomBytes(16).toString('base64');
    socket.write([
      'GET /api/remote.mux HTTP/1.1',
      `Host: ${host}`,
      `Origin: ${origin.origin}`,
      `Cookie: ${cookiePair}`,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Key: ${key}`,
      '',
      '',
    ].join('\r\n'));
  });
  let data = '';
  const timer = setTimeout(() => { socket.destroy(); reject(new Error('websocket probe timeout')); }, 4000);
  socket.on('data', (chunk) => {
    data += chunk.toString('utf8');
    if (data.includes('\r\n\r\n')) {
      clearTimeout(timer);
      socket.destroy();
      resolve(data.split('\r\n')[0]);
    }
  });
  socket.on('error', (error) => { clearTimeout(timer); reject(error); });
});
console.log(`websocket upgrade probe: ${wsStatus}`);
assert.match(wsStatus, /^HTTP\/1\.1 101/);

console.log('live ok');

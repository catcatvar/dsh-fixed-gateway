/**
 * DSH Fixed Gateway — a Host-only DSH plugin.
 *
 * Listens on a stable loopback address and forwards to the current DSH Web
 * server. The client-facing token is stored in the DSH credential service;
 * the process launch token is discovered from the live entry-url event and is
 * only kept in memory.
 */
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import z from '@deepseek-ai/schemastery';

export const name = 'fixed-gateway';
export const inject = ['webServer', 'credentials'];
export const Config = z.object({
  host: z.string().default('127.0.0.1').volatile(),
  port: z.natural().min(1).max(65535).default(13131).volatile(),
  accessToken: z.string().role('secret').volatile(),
  tokenRef: z.string().default('DSH_GATEWAY_TOKEN'),
  authority: z.string(),
  verbose: z.boolean().default(false),
  setupToken: z.string(),
});

const VERSION = '0.1.0';
const TOKEN_PARAM = 'token';
const TOKEN_HEADER = 'x-auth-token';
const PING_PATH = '/_proxy/ping';
const STATUS_PATH = '/_proxy/status';
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function authorityFor(host, port) {
  if (host === '0.0.0.0' || host === '::' || host === '') return `127.0.0.1:${port}`;
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${h}:${port}`;
}

function readConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const hostRef = c.host && typeof c.host === 'object' && typeof c.host.get === 'function' ? c.host : undefined;
  const portRef = c.port && typeof c.port === 'object' && typeof c.port.get === 'function' ? c.port : undefined;
  const accessTokenRef = c.accessToken && typeof c.accessToken === 'object' && typeof c.accessToken.get === 'function' ? c.accessToken : undefined;
  const readHost = () => {
    const value = hostRef ? hostRef.get() : c.host;
    return typeof value === 'string' && value.trim() ? value.trim() : '127.0.0.1';
  };
  const readPort = () => {
    const value = portRef ? portRef.get() : c.port === undefined ? 13131 : c.port;
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new Error('dsh-fixed-gateway: config.port must be an integer between 1 and 65535');
    }
    return value;
  };
  readHost();
  readPort();
  const tokenRef = typeof c.tokenRef === 'string' && c.tokenRef.trim() ? c.tokenRef.trim() : 'DSH_GATEWAY_TOKEN';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenRef)) {
    throw new Error('dsh-fixed-gateway: config.tokenRef must be a POSIX-style credential reference name');
  }
  const explicitAuthority = typeof c.authority === 'string' && c.authority.trim() ? c.authority.trim() : '';
  const readAuthority = () => explicitAuthority || authorityFor(readHost(), readPort());
  return {
    hostRef,
    portRef,
    accessTokenRef,
    accessToken: accessTokenRef ? accessTokenRef.get() : c.accessToken,
    tokenRef,
    get host() { return readHost(); },
    get port() { return readPort(); },
    get authority() { return readAuthority(); },
    get origin() { return `http://${readAuthority()}`; },
    verbose: c.verbose === true,
    setupToken: typeof c.setupToken === 'string' && c.setupToken.length > 0 ? c.setupToken : undefined,
  };
}

function hasDshCookie(headers) {
  return typeof headers.cookie === 'string' && /(?:^|;\s*)dsh-auth-/.test(headers.cookie);
}

function clientToken(url, headers) {
  const q = url.searchParams.get(TOKEN_PARAM);
  if (q) return q;
  const auth = headers.authorization;
  if (typeof auth === 'string' && /^bearer\s+/i.test(auth)) {
    return auth.replace(/^bearer\s+/i, '').trim();
  }
  const h = headers[TOKEN_HEADER];
  return typeof h === 'string' && h ? h : null;
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function unauthorizedPage(authority) {
  return `<!doctype html><meta charset="utf-8"><title>需要访问 token</title>
<body style="font:14px/1.7 system-ui;padding:40px;max-width:560px;color:#222">
<h3 style="margin:0 0 12px">需要访问 token</h3>
<p style="margin:0 0 8px">请在地址后加上 token 参数：</p>
<pre style="background:#f4f4f5;padding:10px 12px;border-radius:6px;overflow:auto">http://${authority}/?token=&lt;token&gt;</pre>
<p style="color:#666;margin:0">也可以用 <code>X-Auth-Token</code> 或 <code>Authorization: Bearer &lt;token&gt;</code>。</p>
<p style="color:#666;margin:10px 0 0">仍无法访问时，请确认 token 正确，并检查插件配置的 <code>tokenRef</code> 凭据是否已配置；Host 日志中的 <code>[dsh-fixed-gateway]</code> 记录可帮助定位。</p>
</body>`;
}

export async function apply(ctx, rawConfig) {
  const config = readConfig(rawConfig);
  const readPort = () => config.port;
  const readHost = () => config.host;
  const prefix = '[dsh-fixed-gateway]';
  const logInfo = (message) => {
    try { ctx.logger.info(`${prefix} ${message}`); } catch { console.log(`${prefix} ${message}`); }
  };
  const logWarn = (message) => {
    try { ctx.logger.warn(`${prefix} ${message}`); } catch { console.warn(`${prefix} ${message}`); }
  };

  const state = {
    origin: '',
    port: 0,
    connectHost: '127.0.0.1',
    protocol: 'http:',
    realToken: '',
    listening: false,
    requests: 0,
    upgrades: 0,
    startedAt: new Date().toISOString(),
    lastError: null,
    lastUpstreamStatus: null,
  };

  function recordError(message) {
    const text = String(message).slice(0, 300);
    state.lastError = text;
    logWarn(text);
  }

  /**
   * Ask every entry-url contributor for the current entry URLs. The official
   * token provider contributes its authenticated URL here; we only read the
   * launch token from that URL and never log or persist it.
   */
  function discoverUpstream(force = false) {
    let origin;
    try {
      origin = ctx.webServer.getOrigin();
    } catch (error) {
      recordError(`webServer.getOrigin() failed: ${error?.message || error}`);
      return state;
    }
    if (!force && state.origin === origin && state.realToken) return state;

    let originUrl;
    try {
      originUrl = new URL(origin);
    } catch {
      recordError('webServer.getOrigin() returned an invalid URL');
      return state;
    }
    const port = Number(originUrl.port || (originUrl.protocol === 'https:' ? 443 : 80));
    const hostname = originUrl.hostname.replace(/^\[|\]$/g, '');
    const connectHost = hostname === '0.0.0.0' || hostname === '::' ? '127.0.0.1' : hostname;
    const entries = [];
    try {
      ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries);
    } catch (error) {
      recordError(`collecting entry URLs failed: ${error?.message || error}`);
    }

    let realToken = '';
    for (const entry of entries) {
      if (!entry || typeof entry.url !== 'string') continue;
      try {
        const u = new URL(entry.url);
        const token = u.searchParams.get(TOKEN_PARAM);
        if (token) {
          realToken = token;
          break;
        }
      } catch {
        // Ignore malformed URLs contributed by unrelated plugins.
      }
    }

    const changed = state.origin !== origin || state.realToken !== realToken;
    state.origin = origin;
    state.port = port;
    state.connectHost = connectHost;
    state.protocol = originUrl.protocol;
    state.realToken = realToken;
    if (changed) {
      if (realToken) logInfo(`upstream ready port=${port} tokenLoaded=true`);
      else logWarn('upstream token is not available yet; will retry on the next request');
    }
    return state;
  }

  async function stableToken() {
    const literal = config.accessTokenRef ? config.accessTokenRef.get() : config.accessToken;
    if (typeof literal === 'string' && literal) return literal;
    try {
      const hit = await ctx.credentials.resolve(config.tokenRef);
      return hit && typeof hit.value === 'string' && hit.value ? hit.value : '';
    } catch (error) {
      recordError(`credential ${config.tokenRef} could not be resolved: ${error?.message || error}`);
      return '';
    }
  }

  if (config.setupToken) {
    try {
      const existing = await stableToken();
      if (existing) {
        logInfo(`credential reference ${config.tokenRef} already exists; bootstrap value ignored`);
      } else {
        await ctx.credentials.set(config.tokenRef, config.setupToken);
        logInfo(`stored the bootstrap value in credential reference ${config.tokenRef}`);
      }
    } catch (error) {
      recordError(`could not store the bootstrap credential: ${error?.message || error}`);
    }
  }
  const initialStable = await stableToken();
  if (!initialStable) {
    logWarn(`credential ${config.tokenRef} is not configured; requests with the stable token will be rejected until it is set`);
  } else if (initialStable.length < 16) {
    logWarn('the configured stable token is shorter than 16 characters; consider rotating to a stronger value');
  }

  discoverUpstream(true);

  function rewriteHeaders(headers) {
    const out = { ...headers };
    out.host = config.authority;
    if (typeof out.origin === 'string') out.origin = config.origin;
    if (typeof out.referer === 'string') out.referer = out.referer.replace(/^https?:\/\/[^/]+/u, config.origin);
    return out;
  }

  function substituteToken(value, stable, upstream) {
    if (typeof value !== 'string' || value === '') return value;
    return stable && safeEqual(value, stable) ? upstream.realToken : value;
  }

  function rewriteTarget(url, headers, stable, upstream) {
    if (url.searchParams.has(TOKEN_PARAM)) {
      url.searchParams.set(TOKEN_PARAM, substituteToken(url.searchParams.get(TOKEN_PARAM), stable, upstream));
    }
    if (typeof headers[TOKEN_HEADER] === 'string') {
      headers[TOKEN_HEADER] = substituteToken(headers[TOKEN_HEADER], stable, upstream);
    }
    if (typeof headers.authorization === 'string') {
      const m = /^bearer\s+(.+)$/i.exec(headers.authorization);
      if (m) headers.authorization = `Bearer ${substituteToken(m[1].trim(), stable, upstream)}`;
    }
  }

  function isAuthorized(url, headers, stable, upstream) {
    if (hasDshCookie(headers)) return true;
    const token = clientToken(url, headers);
    if (!token) return false;
    return (Boolean(stable) && safeEqual(token, stable))
      || (Boolean(upstream.realToken) && safeEqual(token, upstream.realToken));
  }

  const connections = new Set();
  const upgradeBackends = new Set();
  const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  let server;

  async function handleRequest(req, res) {
    const startedAt = Date.now();
    let url;
    try {
      url = new URL(req.url || '/', 'http://dsh-gateway.invalid');
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('bad request target');
      return;
    }

    if (url.pathname === PING_PATH) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' }).end();
        return;
      }
      sendJson(res, 200, { ok: true, gateway: 'dsh-fixed-gateway', version: VERSION, time: new Date().toISOString() });
      return;
    }

    if (config.verbose) {
      logInfo(`REQ ${req.method} ${url.pathname} ua=${String(req.headers['user-agent'] || '-').slice(0, 60)} ck=${req.headers.cookie ? 'y' : 'n'}`);
      res.on('finish', () => logInfo(`RES ${req.method} ${url.pathname} -> ${res.statusCode} ${Date.now() - startedAt}ms`));
    }

    const stable = await stableToken();
    const upstream = discoverUpstream(false);
    if (!isAuthorized(url, req.headers, stable, upstream)) {
      logWarn(`DENY ${req.method} ${url.pathname} token=${clientToken(url, req.headers) ? 'wrong' : 'none'}`);
      const body = unauthorizedPage(config.authority);
      res.writeHead(401, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    if (url.pathname === STATUS_PATH) {
      sendJson(res, 200, {
        ok: true,
        gateway: 'dsh-fixed-gateway',
        version: VERSION,
        listening: state.listening,
        listenAddress: `${config.host}:${config.port}`,
        advertisedAuthority: config.authority,
        upstreamPort: state.port,
        upstreamTokenLoaded: Boolean(state.realToken),
        stableTokenConfigured: Boolean(stable),
        requests: state.requests,
        upgrades: state.upgrades,
        startedAt: state.startedAt,
        lastError: state.lastError,
        lastUpstreamStatus: state.lastUpstreamStatus,
      });
      return;
    }

    if (!state.realToken) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }).end('DSH upstream token is not available yet');
      return;
    }
    if (state.protocol !== 'http:') {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }).end('DSH upstream uses a non-HTTP protocol, which this gateway does not forward');
      return;
    }

    state.requests++;
    const headers = rewriteHeaders(req.headers);
    rewriteTarget(url, headers, stable, upstream);
    const targetPath = url.pathname + (url.search || '');
    const upstreamReq = http.request({
      host: state.connectHost,
      port: state.port,
      method: req.method,
      path: targetPath,
      headers,
      agent: upstreamAgent,
    }, (upRes) => {
      state.lastUpstreamStatus = upRes.statusCode || null;
      if (upRes.statusCode === 401) {
        // The process token may have rotated; collect it again for the next request.
        discoverUpstream(true);
      }
      const outHeaders = { ...upRes.headers };
      for (const key of Object.keys(outHeaders)) {
        if (HOP_BY_HOP.has(key.toLowerCase())) delete outHeaders[key];
      }
      res.writeHead(upRes.statusCode || 502, outHeaders);
      upRes.pipe(res);
    });
    upstreamReq.on('error', (error) => {
      recordError(`upstream error port=${state.port}: ${error?.message || error}`);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('DSH upstream unreachable');
      } else {
        res.destroy();
      }
    });
    req.on('aborted', () => upstreamReq.destroy());
    res.on('close', () => {
      if (!res.writableEnded) upstreamReq.destroy();
    });
    req.pipe(upstreamReq);
  }

  async function handleUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://dsh-gateway.invalid');
    } catch {
      socket.destroy();
      return;
    }
    const stable = await stableToken();
    const upstream = discoverUpstream(false);
    if (!isAuthorized(url, req.headers, stable, upstream)) {
      logWarn(`DENY-WS ${url.pathname} token=${clientToken(url, req.headers) ? 'wrong' : 'none'}`);
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!state.realToken || state.protocol !== 'http:') {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }

    state.upgrades++;
    const headers = rewriteHeaders(req.headers);
    rewriteTarget(url, headers, stable, upstream);
    headers.connection = 'Upgrade';
    headers.upgrade = req.headers.upgrade || 'websocket';

    const backend = net.connect(state.port, state.connectHost, () => {
      try {
        let raw = `${req.method} ${url.pathname}${url.search || ''} HTTP/1.1\r\n`;
        for (const [headerName, value] of Object.entries(headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) raw += `${headerName}: ${item}\r\n`;
          } else {
            raw += `${headerName}: ${value}\r\n`;
          }
        }
        raw += '\r\n';
        backend.write(raw);
        if (head && head.length > 0) backend.write(head);
        backend.pipe(socket);
        socket.pipe(backend);
      } catch (error) {
        recordError(`upgrade write failed: ${error?.message || error}`);
        socket.destroy();
        backend.destroy();
      }
    });
    upgradeBackends.add(backend);
    backend.on('close', () => upgradeBackends.delete(backend));
    const fail = (error) => {
      recordError(`upgrade failed port=${state.port}: ${error?.message || error}`);
      socket.destroy();
      backend.destroy();
    };
    backend.on('error', fail);
    socket.on('error', fail);
    socket.on('close', () => backend.destroy());
    backend.on('close', () => socket.destroy());
  }

  let listening = false;
  let activeHost = readHost();
  let activePort = readPort();

  async function stopListener() {
    state.listening = false;
    listening = false;
    for (const socket of connections) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    connections.clear();
    for (const backend of upgradeBackends) {
      try { backend.destroy(); } catch { /* ignore */ }
    }
    upgradeBackends.clear();
    if (!server) return;
    const old = server;
    server = undefined;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      timer.unref?.();
      try {
        old.close(() => { clearTimeout(timer); resolve(); });
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  function startListener(port, host) {
    if (listening) return;
    listening = true;
    state.listening = false;
    activeHost = host;
    activePort = port;
    server = http.createServer((req, res) => {
      handleRequest(req, res).catch((error) => {
        recordError(`request handler failed: ${error?.message || error}`);
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        if (!res.writableEnded) res.end('dsh-fixed-gateway internal error');
      });
    });
    server.on('connection', (socket) => {
      connections.add(socket);
      socket.on('close', () => connections.delete(socket));
    });
    server.on('upgrade', (req, socket, head) => {
      handleUpgrade(req, socket, head).catch((error) => {
        recordError(`upgrade handler failed: ${error?.message || error}`);
        socket.destroy();
      });
    });
    server.on('clientError', (error, socket) => {
      try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch { /* ignore */ }
    });
    server.on('error', (error) => {
      state.listening = false;
      listening = false;
      recordError(`listener ${host}:${activePort} failed: ${error?.message || error}`);
    });
    server.listen(port, host, () => {
      state.listening = true;
      logInfo(`listening on ${config.origin}/ (bind ${host}:${activePort})`);
    });
  }

  let applyingListenerChange = Promise.resolve();
  const applyListenerChange = () => {
    const nextPort = readPort();
    const nextHost = readHost();
    if (nextPort === activePort && nextHost === activeHost) return applyingListenerChange;
    applyingListenerChange = applyingListenerChange.then(async () => {
      if (nextPort === activePort && nextHost === activeHost) return;
      logInfo(`listen address changed from ${activeHost}:${activePort} to ${nextHost}:${nextPort}; rebinding listener`);
      // Let the settings RPC response reach the page before the old listener
      // (and the page's WebSocket) is closed by the move.
      await new Promise((resolve) => setTimeout(resolve, 600));
      await stopListener();
      startListener(nextPort, nextHost);
    }).catch((error) => recordError(`listener change failed: ${error?.message || error}`));
    return applyingListenerChange;
  };
  ctx.on('loader/volatile-update', () => { applyListenerChange(); });

  startListener(activePort, activeHost);
  ctx.effect(() => async () => {
    await applyingListenerChange;
    await stopListener();
    upstreamAgent.destroy();
    logInfo('listener closed');
  }, 'fixed-gateway: http listener');
}

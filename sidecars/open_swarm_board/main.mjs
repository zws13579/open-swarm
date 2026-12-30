import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  watch as fsWatch,
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  ALL,
  MAIN,
  channelOf,
  channelRegistry,
  controlOf,
  effectiveChannels,
  mentionsOf,
  seesIn,
} from '../../server/channels.mjs';
import {
  acquireSessionLock,
  assertSafeSwarmDeletePaths,
  getControlPath,
  getControlsDir,
  getDataDir,
  getSwarmDir,
  getWorktreeBaseDir,
  inspectSessionLock,
  isPidAlive,
  readJsonSafe,
  readJsonlSafe,
  releaseSessionLock,
  removeSwarmDirsOnDisk,
  sanitizeConvId,
  statMtimeMs,
  timingSafeStrEqual,
} from '../../server/paths.mjs';
import { ProfileStore } from '../../server/profiles.mjs';
import { redactObject, redactSecrets, sanitizeUrl } from '../../server/redact.mjs';
import { cleanupWorkspace } from '../../server/worktree.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BOOT_ID = Date.now().toString(36);
export const MAX_HTTP_BODY_BYTES = 256 * 1024;
const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

function sendJsonError(res, status, message, req = null, closeConn = true) {
  if (!res.headersSent) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(closeConn ? { Connection: 'close' } : {}),
    });
    res.end(JSON.stringify({ ok: false, error: message }));
  }
  req?.resume?.();
}

function sendPayloadTooLarge(req, res) {
  // Drain bounded excess on keep-alive without instant TCP RST so clients reliably read 413 on Windows
  sendJsonError(res, 413, 'Payload too large', req, false);
  let drainedExcess = 0;
  req.on('data', (chunk) => {
    drainedExcess += chunk.length;
    if (drainedExcess > 1024 * 1024) {
      try { req.destroy(); } catch { /* ignore */ }
    }
  });
}

function isAllowedOrigin(origin, port, hasValidToken) {
  if (!origin) return true;
  if (
    origin === `http://127.0.0.1:${port}` ||
    origin === `http://localhost:${port}` ||
    origin === `http://[::1]:${port}`
  ) {
    return true;
  }
  // Host webviews (SafeContentFrame / VS Code / plugin frames) send null or plugin/vscode-webview origin + valid token header
  if (
    hasValidToken &&
    (origin === 'null' || origin.startsWith('plugin://') || origin.startsWith('vscode-webview://'))
  ) {
    return true;
  }
  return false;
}

function isAllowedReferer(referer, port, hasValidToken) {
  if (!referer) return true;
  if (
    referer.startsWith(`http://127.0.0.1:${port}/`) ||
    referer.startsWith(`http://localhost:${port}/`) ||
    referer.startsWith(`http://[::1]:${port}/`) ||
    referer === `http://127.0.0.1:${port}` ||
    referer === `http://localhost:${port}` ||
    referer === `http://[::1]:${port}`
  ) {
    return true;
  }
  if (hasValidToken && (referer.startsWith('plugin://') || referer.startsWith('vscode-webview://'))) {
    return true;
  }
  return false;
}

function installSidecarSecurityGate(server, { token, getPort, onSseEvents = null, onWorkerSse = null }) {
  const origListeners = server.listeners('request').slice();
  server.removeAllListeners('request');

  server.on('request', (req, res) => {
    // 1. Strict loopback Host header check (DNS rebinding protection)
    const host = req.headers.host;
    if (!host || !LOOPBACK_HOST_RE.test(host)) {
      sendJsonError(res, 403, 'Forbidden host', req);
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', `http://${host}`);
    } catch {
      sendJsonError(res, 400, 'Invalid URL', req);
      return;
    }

    const pathname = url.pathname;
    const isApi = pathname.startsWith('/api/') || pathname.startsWith('/_sidecar/');
    const headerToken = req.headers['x-sidecar-token'];
    const validHeaderToken = timingSafeStrEqual(headerToken, token);

    if (pathname === '/' && req.method === 'GET') {
      const port = getPort();
      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (fetchSite === 'cross-site') {
        sendJsonError(res, 403, 'Forbidden cross-site document request', req);
        return;
      }
      if (req.headers.origin && !isAllowedOrigin(req.headers.origin, port, validHeaderToken)) {
        sendJsonError(res, 403, 'Forbidden origin', req);
        return;
      }
      if (req.headers.referer && !isAllowedReferer(req.headers.referer, port, validHeaderToken)) {
        sendJsonError(res, 403, 'Forbidden referer', req);
        return;
      }
    }

    if (isApi) {
      // 2. CSRF Origin / Referer protection
      const port = getPort();
      if (req.headers.origin && !isAllowedOrigin(req.headers.origin, port, validHeaderToken)) {
        sendJsonError(res, 403, 'Forbidden origin', req);
        return;
      }
      if (req.headers.referer && !isAllowedReferer(req.headers.referer, port, validHeaderToken)) {
        sendJsonError(res, 403, 'Forbidden referer', req);
        return;
      }

      // 3. Token authentication on ALL /api/* and /_sidecar/* endpoints via header ONLY (R3 #3)
      if (!validHeaderToken) {
        sendJsonError(res, 401, 'Unauthorized', req);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        // Reject simple-request content types (form/text/plain CSRF)
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (!ct.includes('application/json')) {
          sendJsonError(res, 415, 'Content-Type must be application/json', req);
          return;
        }
      }
      if (pathname === '/api/events' && req.method === 'GET' && typeof onSseEvents === 'function') {
        onSseEvents(req, res, url);
        return;
      }
      if (pathname === '/api/worker/stream' && req.method === 'GET' && typeof onWorkerSse === 'function') {
        onWorkerSse(req, res, url);
        return;
      }
    }

    // 4. Enforce max request body size on non-GET requests (DoS protection) BEFORE forwarding chunked bodies to SDK
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const contentLen = Number(req.headers['content-length']);
      if (Number.isFinite(contentLen) && contentLen > MAX_HTTP_BODY_BYTES) {
        sendPayloadTooLarge(req, res);
        return;
      }

      const chunks = [];
      let receivedBytes = 0;
      let abortedForSize = false;
      req.on('data', (chunk) => {
        if (abortedForSize) return;
        receivedBytes += chunk.length;
        if (receivedBytes > MAX_HTTP_BODY_BYTES) {
          abortedForSize = true;
          chunks.length = 0;
          sendPayloadTooLarge(req, res);
          return;
        }
        chunks.push(chunk);
      });
      req.on('error', () => {});
      req.on('end', () => {
        if (abortedForSize || res.headersSent) return;
        const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : null;
        const proxyReq = Readable.from(bodyBuf ? [bodyBuf] : [], { objectMode: false });
        proxyReq.headers = req.headers;
        proxyReq.method = req.method;
        proxyReq.url = req.url;
        proxyReq.httpVersion = req.httpVersion;
        proxyReq.socket = req.socket;
        proxyReq.connection = req.connection;
        for (const listener of origListeners) {
          listener.call(server, proxyReq, res);
        }
      });
      return;
    }

    for (const listener of origListeners) {
      listener.call(server, req, res);
    }
  });
}
const STATIC = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/graph.js': ['graph.js', 'application/javascript; charset=utf-8'],
};

class LocalResponse {
  constructor(body, { contentType = 'text/plain', status = 200, headers } = {}) {
    this.body = body;
    this.contentType = contentType;
    this.status = status;
    this.headers = headers;
  }
}

class StandaloneApp {
  constructor(uiToken) {
    this._pages = new Map();
    this._apis = new Map();
    this._port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) || 0;
    this._token = uiToken;
    this.config = {
      conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || 'default',
    };
  }
  page(p, h) { this._pages.set(p, h); }
  api(p, h, m = 'POST') {
    if (!this._apis.has(p)) this._apis.set(p, new Map());
    this._apis.get(p).set(m.toUpperCase(), h);
  }
  run(beforeListen = null) {
    // Serve preload stub reading token from URL hash (#token=) or legacy query (?token=) — never embed secret token in /preload.js
    this._pages.set('/preload.js', () => `(function(){
  var hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  var params = new URLSearchParams(window.location.search || '');
  var tok = hashParams.get('token') || params.get('token') || '';
  var cid = params.get('conversationId') || 'default';
  window.sidecar = {
    conversationId: cid,
    fetch: function(url, options) {
      options = options || {};
      var headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
      if (tok) headers['X-Sidecar-Token'] = tok;
      return fetch(url, Object.assign({}, options, { headers: headers }));
    }
  };
})();\n`);
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (req.method === 'GET' && this._pages.has(url.pathname)) {
          const result = await this._pages.get(url.pathname)();
          if (result && typeof result === 'object' && result.contentType && result.body !== undefined) {
            res.writeHead(result.status || 200, {
              'Content-Type': result.contentType,
              'Cache-Control': 'no-store',
              ...result.headers,
            });
            res.end(result.body);
            return;
          }
          const isJs = url.pathname.endsWith('.js');
          res.writeHead(200, {
            'Content-Type': isJs ? 'application/javascript; charset=utf-8' : 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(result);
          return;
        }
        if (this._apis.has(url.pathname)) {
          const mmap = this._apis.get(url.pathname);
          if (!mmap.has(req.method)) {
            res.writeHead(405, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Method Not Allowed' }));
            return;
          }
          const chunks = [];
          let total = 0;
          let tooLarge = false;
          req.on('data', (c) => {
            total += c.length;
            if (total > MAX_HTTP_BODY_BYTES) {
              tooLarge = true;
              return;
            }
            chunks.push(c);
          });
          req.on('end', async () => {
            if (tooLarge) {
              sendJsonError(res, 413, 'Payload too large');
              return;
            }
            try {
              const data = {};
              for (const [k, v] of url.searchParams.entries()) {
                if (k.toLowerCase() !== 'token') data[k] = v;
              }
              const body = Buffer.concat(chunks).toString('utf-8');
              if (body) Object.assign(data, JSON.parse(body));
              const result = await mmap.get(req.method)(data);
              if (result && typeof result === 'object' && result.contentType && result.body !== undefined) {
                res.writeHead(result.status || 200, {
                  'Content-Type': result.contentType,
                  'Cache-Control': 'no-store',
                  ...result.headers,
                });
                res.end(result.body);
                return;
              }
              res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
              res.end(JSON.stringify(result));
            } catch (err) {
              const status = err instanceof SyntaxError ? 400 : 500;
              res.writeHead(status, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: err?.message || String(err) }));
            }
          });
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err?.message || String(err) }));
        }
      }
    });
    return new Promise((resolvePromise) => {
      if (typeof beforeListen === 'function') {
        beforeListen(server);
      }
      this._server = server.listen(this._port, '127.0.0.1', () => {
        const port = server.address().port;
        console.log(`[open_swarm_board] standalone listening on 127.0.0.1:${port}`);
        console.log(`[open_swarm_board] open URL: http://127.0.0.1:${port}/#token=${this._token}`);
        resolvePromise(server);
      });
    });
  }
  close() {
    return new Promise((r) => (this._server ? this._server.close(() => r()) : r()));
  }
}

const profileStore = new ProfileStore();

function countBoardPostsFast(dir, boardFile) {
  const cached = _snapshotFileCache.get(dir);
  if (cached && cached.head > 0) return cached.head;
  if (!existsSync(boardFile)) return 0;
  try {
    const raw = readFileSync(boardFile, 'utf-8');
    let count = 0;
    for (let i = 0; i < raw.length; i++) {
      if (raw.charCodeAt(i) === 10) count++;
    }
    if (raw.length > 0 && raw.charCodeAt(raw.length - 1) !== 10) count++;
    return count;
  } catch {
    return 0;
  }
}

function listRecentSwarms(limit = 30) {
  const base = join(getDataDir(), 'swarms');
  if (!existsSync(base)) return [];
  const found = [];

  const scan = (dir, relParts) => {
    const membersFile = join(dir, 'members.json');
    if (existsSync(membersFile)) {
      const roster = readJsonSafe(membersFile, null);
      if (roster && roster.members) {
        let mtime = 0;
        try { mtime = statSync(membersFile).mtimeMs; } catch { /* ignore */ }
        const boardFile = join(dir, 'board.jsonl');
        let bMtime = 0;
        try { bMtime = statSync(boardFile).mtimeMs; } catch { /* ignore */ }
        const latestMtime = Math.max(mtime, bMtime);
        const workers = Object.values(roster.members).filter((m) => m && m.role !== 'coordinator');
        const liveWorkers = workers.filter((m) => !m.killed);
        const killedCount = workers.length - liveWorkers.length;
        const activeCount = liveWorkers.filter((m) => m.status === 'working').length;
        const postCount = countBoardPostsFast(dir, boardFile);
        const status = activeCount > 0 ? 'active' : (liveWorkers.length > 0 ? 'idle' : 'ended');
        const id = roster.conversationId || relParts.join('/');
        let hasWorktree = false;
        let safeRel = id;
        try {
          safeRel = sanitizeConvId(id);
          hasWorktree = existsSync(getWorktreeBaseDir(id));
        } catch { /* ignore */ }
        found.push({
          id,
          title: roster.title || 'Open Swarm',
          workerCount: liveWorkers.length,
          killedCount,
          activeCount,
          postCount,
          status,
          hasWorktree,
          swarmPath: `runtime/swarms/${safeRel}/`,
          worktreePath: hasWorktree ? `runtime/worktrees/${safeRel}/` : null,
          updated_at: roster.updated_at || new Date(latestMtime).toISOString(),
          mtime: latestMtime,
        });
      }
      return;
    }
    try {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        if (ent.isDirectory()) scan(join(dir, ent.name), [...relParts, ent.name]);
      }
    } catch {
      // ignore
    }
  };

  scan(base, []);
  found.sort((a, b) => b.mtime - a.mtime);
  return found.slice(0, limit).map(({ mtime, ...rest }) => rest);
}

function buildActiveAvailableModels() {
  const providers = profileStore.listProviders({ expandEnv: true });
  const activeKey = profileStore.getActiveProviderKey();
  const defaultModel = profileStore.getDefaultModel();
  const activeProv = providers[activeKey] || Object.values(providers)[0];
  if (!activeProv) return [];
  const secrets = profileStore.getKnownSecrets();
  const cache = profileStore._discoveredByGateway.get(`${activeProv.baseUrl}\0${activeProv.apiKey}`);
  const list = [];
  const seen = new Set();
  for (const m of cache?.models || []) {
    if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue;
    seen.add(m.id);
    const safeId = redactSecrets(m.id, secrets);
    list.push({
      id: safeId,
      key: safeId,
      model: safeId,
      displayName: redactSecrets(m.display_name || m.id, secrets),
      baseUrl: sanitizeUrl(activeProv.baseUrl, secrets),
      providerKey: redactSecrets(activeProv.key, secrets),
      providerName: redactSecrets(activeProv.name || '', secrets),
      reasoningLevels: Array.isArray(m.reasoning_levels)
        ? m.reasoning_levels.map((lvl) => redactSecrets(String(lvl ?? ''), secrets))
        : [],
      isDefault: m.id === defaultModel,
      source: 'api',
    });
  }
  return list;
}

function getMaskedProviders() {
  const secrets = profileStore.getKnownSecrets();
  return Object.values(profileStore.listProviders({ expandEnv: false })).map((p) => ({
    key: redactSecrets(p.key, secrets),
    name: redactSecrets(p.name || '', secrets),
    baseUrl: sanitizeUrl(p.baseUrl, secrets),
    authType: p.authType,
    envVar: p.envVar,
    hasApiKey: p.hasApiKey,
  }));
}

let _bgDiscovery = null;
function triggerBackgroundDiscovery() {
  if (_bgDiscovery) return _bgDiscovery;
  _bgDiscovery = profileStore.discoverModels({ force: false }).finally(() => {
    _bgDiscovery = null;
  });
  return _bgDiscovery;
}

async function ensureInitialDiscovery() {
  if (profileStore._discoveredByGateway.size > 0) {
    triggerBackgroundDiscovery();
    return;
  }
  await Promise.race([
    triggerBackgroundDiscovery(),
    new Promise((r) => setTimeout(r, 2000)),
  ]);
}

const _snapshotFileCache = new Map();

function indexSnapshotMessage(state, msg, memberNames) {
  if (!msg || typeof msg !== 'object') return;
  const seq = Number(msg.seq) || 0;
  if (seq > state.head) state.head = seq;
  if (seq < state.lastIndexedSeq) state.isSeqSorted = false;
  else state.lastIndexedSeq = seq;

  const c = controlOf(msg);
  if (c) {
    if (c.op === 'create' && typeof c.channel === 'string' && c.channel) {
      if (!state.channelCreatedSeq.has(c.channel) || seq < state.channelCreatedSeq.get(c.channel)) {
        state.channelCreatedSeq.set(c.channel, seq);
      }
    } else if (c.op === 'archive' && typeof c.channel === 'string' && c.channel) {
      state.channelArchivedSeq.set(c.channel, seq);
    }
    if ((c.op === 'subscribe' || c.op === 'unsubscribe') && Array.isArray(c.members)) {
      for (const mName of c.members) {
        let list = state.memberChannelTimeline.get(mName);
        if (!list) {
          list = [];
          state.memberChannelTimeline.set(mName, list);
        }
        const prevVal = c.prev && typeof c.prev === 'object' ? c.prev[mName] : null;
        const nextVal = c.next && typeof c.next === 'object' ? c.next[mName] : null;
        list.push({
          seq,
          prev: Array.isArray(prevVal) ? prevVal : null,
          next: Array.isArray(nextVal) ? nextVal : null,
        });
      }
    }
    return;
  }

  if (msg.agent) {
    const prev = state.postsByMember.get(msg.agent);
    if (prev) {
      prev.count++;
      if (seq >= prev.lastSeq) {
        prev.lastSeq = seq;
        prev.lastTime = msg.time || prev.lastTime;
      }
    } else {
      state.postsByMember.set(msg.agent, { count: 1, lastSeq: seq, lastTime: msg.time || '' });
    }
  }

  const mInfo = Array.isArray(msg.mentions) ? { mentions: msg.mentions, all: Boolean(msg.all) } : mentionsOf(msg.text, memberNames);
  const bumpEdge = (from, to, isAll) => {
    if (!from || !to || from === to) return;
    const key = `${from}\0${to}`;
    const prev = state.edgesMap.get(key) || { from, to, count: 0, direct: 0, viaAll: 0 };
    prev.count++;
    if (isAll) prev.viaAll++;
    else prev.direct++;
    state.edgesMap.set(key, prev);
  };
  for (const target of mInfo.mentions) {
    bumpEdge(msg.agent, target, false);
  }
  if (mInfo.all) {
    for (const target of memberNames) {
      if (target !== msg.agent && !state.roster.members[target]?.killed) {
        bumpEdge(msg.agent, target, true);
      }
    }
  }
}

function firstIndexAfterSeq(state, sinceSeq) {
  const target = Number(sinceSeq) || 0;
  const msgs = state.messages;
  if (!msgs.length || !state.isSeqSorted) return 0;
  let lo = 0;
  let hi = msgs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((Number(msgs[mid]?.seq) || 0) <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function memberChannelsAtSeq(state, name, currentChannels, seq) {
  const timeline = state.memberChannelTimeline.get(name);
  if (!timeline || !timeline.length) return Array.isArray(currentChannels) ? currentChannels : null;
  const target = Number(seq) || 0;
  if (target < timeline[0].seq) return timeline[0].prev;
  let lo = 0;
  let hi = timeline.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (timeline[mid].seq <= target) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return timeline[best].next;
}

function countMemberUnreadIncremental(state, name, m, channelMap, allMemberNames) {
  const lastRead = Number(m?.last_read_seq) || 0;
  const startIdx = firstIndexAfterSeq(state, lastRead);
  let unread = 0;
  for (let i = startIdx; i < state.messages.length; i++) {
    const msg = state.messages[i];
    const seq = Number(msg.seq) || 0;
    if (seq <= lastRead || controlOf(msg)) continue;
    const chSet = memberChannelsAtSeq(state, name, m.channels, seq);
    const eff = effectiveChannels(m.role, chSet, name);
    const active = (chName) => {
      const ch = channelMap.get(chName);
      if (!ch) return false;
      const createdAt = state.channelCreatedSeq.get(chName);
      if (createdAt !== undefined && seq < createdAt) return false;
      if (ch.archived) {
        const archivedAt = state.channelArchivedSeq.get(chName);
        return archivedAt !== undefined && seq < archivedAt;
      }
      return true;
    };
    if (seesIn(name, eff, msg, active, allMemberNames)) unread++;
  }
  return unread;
}

function readBoardPrefixTailSig(boardFile, byteOffset) {
  if (!byteOffset || byteOffset <= 0) return { headSig: '', tailSig: '' };
  const sampleLen = Math.min(64, byteOffset);
  const headBuf = Buffer.allocUnsafe(sampleLen);
  const tailBuf = Buffer.allocUnsafe(sampleLen);
  const fd = openSync(boardFile, 'r');
  try {
    const hRead = readSync(fd, headBuf, 0, sampleLen, 0);
    const tailPos = Math.max(0, byteOffset - sampleLen);
    const tRead = readSync(fd, tailBuf, 0, sampleLen, tailPos);
    return {
      headSig: headBuf.subarray(0, hRead).toString('hex'),
      tailSig: tailBuf.subarray(0, tRead).toString('hex'),
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * P0-4: Incremental file cache reading only appended board.jsonl deltas in O(delta).
 */
function readCachedSwarmFiles(dir, { needRaw = false, secrets = null } = {}) {
  const membersFile = join(dir, 'members.json');
  if (!existsSync(membersFile)) return null;
  const boardFile = join(dir, 'board.jsonl');
  const planFile = join(dir, 'plan.json');

  const statKey = (p) => {
    try { const s = statSync(p); return { ok: true, key: `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}`, size: s.size, ino: s.ino }; }
    catch { return { ok: false, key: '', size: 0, ino: 0 }; }
  };
  const mInfo = statKey(membersFile);
  const bInfo = statKey(boardFile);
  const pInfo = statKey(planFile);

  let state = _snapshotFileCache.get(dir);
  let needsFullBoard = !state || !bInfo.ok || bInfo.ino !== state.boardIno || bInfo.size < state.boardByteOffset;
  // v1.5.4 P3-1: Detect same-inode in-place rewrites (same or larger byte size) in O(1) via 64B head+tail fingerprint
  if (!needsFullBoard && state.boardByteOffset > 0 && bInfo.size >= state.boardByteOffset) {
    try {
      const sig = readBoardPrefixTailSig(boardFile, state.boardByteOffset);
      if (sig.headSig !== state.boardHeadSig || sig.tailSig !== state.boardTailSig) {
        needsFullBoard = true;
      }
    } catch {
      needsFullBoard = true;
    }
  }

  if (!state) {
    state = {
      membersKey: '',
      planKey: '',
      roster: null,
      plan: null,
      boardIno: 0,
      boardByteOffset: 0,
      boardHeadSig: '',
      boardTailSig: '',
      head: 0,
      lastIndexedSeq: 0,
      isSeqSorted: true,
      messages: [],
      redactedMessages: [],
      redactedMessagesCount: 0,
      redactedMessagesSecretsSig: '',
      edgesMap: new Map(),
      postsByMember: new Map(),
      channelCreatedSeq: new Map(),
      channelArchivedSeq: new Map(),
      memberChannelTimeline: new Map(),
      rawCache: {
        secretsSig: '',
        membersKey: '',
        membersRaw: '',
        boardKey: '',
        boardByteOffset: 0,
        boardRaw: '',
        planKey: '',
        planRaw: '',
      },
      snapCache: new Map(),
      boardKey: '',
    };
    if (_snapshotFileCache.size > 32) _snapshotFileCache.clear();
    _snapshotFileCache.set(dir, state);
  }

  if (mInfo.key !== state.membersKey || !state.roster) {
    const roster = readJsonSafe(membersFile, null);
    if (!roster || !roster.members) return null;
    state.roster = roster;
    state.membersKey = mInfo.key;
  }

  if (pInfo.key !== state.planKey) {
    state.plan = pInfo.ok ? readJsonSafe(planFile, null) : null;
    state.planKey = pInfo.key;
  }

  const allMemberNames = Object.keys(state.roster.members);
  if (needsFullBoard) {
    if (bInfo.ok) {
      const rawBuf = readFileSync(boardFile);
      const lastNl = rawBuf.lastIndexOf(10);
      if (lastNl >= 0) {
        state.boardByteOffset = lastNl + 1;
        const sampleLen = Math.min(64, state.boardByteOffset);
        state.boardHeadSig = rawBuf.subarray(0, sampleLen).toString('hex');
        state.boardTailSig = rawBuf.subarray(state.boardByteOffset - sampleLen, state.boardByteOffset).toString('hex');
        const parsed = [];
        for (const rawLine of rawBuf.subarray(0, lastNl + 1).toString('utf-8').split(/\r?\n/)) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          try {
            parsed.push(JSON.parse(trimmed));
          } catch {
            // skip corrupted line
          }
        }
        state.messages = parsed;
      } else {
        state.boardByteOffset = 0;
        state.boardHeadSig = '';
        state.boardTailSig = '';
        state.messages = [];
      }
    } else {
      state.messages = [];
      state.boardByteOffset = 0;
      state.boardHeadSig = '';
      state.boardTailSig = '';
    }
    state.boardIno = bInfo.ino;
    state.head = state.messages.length;
    state.redactedMessages = [];
    state.redactedMessagesCount = 0;
    state.redactedMessagesSecretsSig = '';
    state.lastIndexedSeq = 0;
    state.isSeqSorted = true;
    state.edgesMap = new Map();
    state.postsByMember = new Map();
    state.channelCreatedSeq = new Map();
    state.channelArchivedSeq = new Map();
    state.memberChannelTimeline = new Map();
    for (const msg of state.messages) {
      indexSnapshotMessage(state, msg, allMemberNames);
    }
    // R6 #9: Re-sort per-member channel timelines when out-of-order seqs exist
    if (!state.isSeqSorted) {
      for (const list of state.memberChannelTimeline.values()) {
        list.sort((a, b) => a.seq - b.seq);
      }
    }
  }
  let appendedRawDelta = '';
  const prevBoardByteOffset = state.boardByteOffset;
  if (!needsFullBoard && bInfo.size > state.boardByteOffset) {
    const delta = bInfo.size - state.boardByteOffset;
    const buf = Buffer.allocUnsafe(delta);
    const fd = openSync(boardFile, 'r');
    try {
      readSync(fd, buf, 0, delta, state.boardByteOffset);
    } finally {
      closeSync(fd);
    }
    const lastNl = buf.lastIndexOf(10);
    if (lastNl >= 0) {
      const completeBuf = buf.subarray(0, lastNl + 1);
      state.boardByteOffset += completeBuf.length;
      try {
        const sig = readBoardPrefixTailSig(boardFile, state.boardByteOffset);
        state.boardHeadSig = sig.headSig;
        state.boardTailSig = sig.tailSig;
      } catch { /* keep prior sig */ }
      appendedRawDelta = completeBuf.toString('utf-8');
      let appended = false;
      for (const rawLine of appendedRawDelta.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        try {
          const rec = JSON.parse(trimmed);
          state.messages.push(rec);
          indexSnapshotMessage(state, rec, allMemberNames);
          appended = true;
        } catch {
          // skip corrupted tail line
        }
      }
      if (appended && !state.isSeqSorted) {
        for (const list of state.memberChannelTimeline.values()) {
          list.sort((a, b) => a.seq - b.seq);
        }
      }
    }
  }
  state.boardKey = `${bInfo.key}:${state.boardHeadSig}:${state.boardTailSig}`;

  // v1.5.3 P1-3: Incremental append-only message redaction cache invalidated by secrets fingerprint
  const secretList = Array.isArray(secrets) ? secrets : [];
  const secretsSig = secretList.length
    ? createHash('sha256').update(secretList.join('\0')).digest('hex').slice(0, 16)
    : '';
  if (
    state.redactedMessagesSecretsSig !== secretsSig ||
    state.redactedMessagesCount > state.messages.length
  ) {
    state.redactedMessages = state.messages.map((m) => redactObject(m, secretList));
    state.redactedMessagesCount = state.messages.length;
    state.redactedMessagesSecretsSig = secretsSig;
  } else if (state.redactedMessagesCount < state.messages.length) {
    for (let i = state.redactedMessagesCount; i < state.messages.length; i++) {
      state.redactedMessages.push(redactObject(state.messages[i], secretList));
    }
    state.redactedMessagesCount = state.messages.length;
  }

  if (!needRaw) return state;

  const rc = state.rawCache;
  if (rc.secretsSig !== secretsSig) {
    rc.secretsSig = secretsSig;
    rc.membersKey = '';
    rc.boardKey = '';
    rc.boardByteOffset = 0;
    rc.planKey = '';
  }
  if (rc.membersKey !== mInfo.key) {
    const raw = mInfo.ok ? readFileSync(membersFile, 'utf-8') : '';
    rc.membersRaw = secrets ? redactSecrets(raw, secretList) : raw;
    rc.membersKey = mInfo.key;
  }
  if (rc.boardKey !== state.boardKey) {
    const canAppendDelta =
      !needsFullBoard &&
      Boolean(rc.boardKey) &&
      Boolean(appendedRawDelta) &&
      rc.boardByteOffset === prevBoardByteOffset &&
      state.boardByteOffset === bInfo.size;
    if (canAppendDelta) {
      rc.boardRaw += secrets ? redactSecrets(appendedRawDelta, secretList) : appendedRawDelta;
      rc.boardByteOffset = state.boardByteOffset;
    } else {
      const raw = bInfo.ok ? readFileSync(boardFile, 'utf-8') : '';
      rc.boardRaw = secrets ? redactSecrets(raw, secretList) : raw;
      rc.boardByteOffset = bInfo.ok ? bInfo.size : 0;
    }
    rc.boardKey = state.boardKey;
  }
  if (rc.planKey !== pInfo.key) {
    const raw = pInfo.ok ? readFileSync(planFile, 'utf-8') : '';
    rc.planRaw = secrets ? redactSecrets(raw, secretList) : raw;
    rc.planKey = pInfo.key;
  }

  return {
    ...state,
    membersRaw: rc.membersRaw,
    boardRaw: rc.boardRaw,
    planRaw: rc.planRaw,
    rawAlreadyRedacted: Boolean(secrets),
  };
}

function buildProvidersSignature(providers) {
  return (Array.isArray(providers) ? providers : [])
    .map((p) => `${p.key}:${p.name || ''}:${p.baseUrl || ''}:${p.authType || ''}:${p.envVar || ''}:${p.hasApiKey ? 1 : 0}`)
    .join(',');
}

function buildModelsSignature(models) {
  return (Array.isArray(models) ? models : [])
    .map((x) => `${x.id}:${x.displayName || ''}:${x.providerKey || ''}:${Array.isArray(x.reasoningLevels) ? x.reasoningLevels.join('/') : ''}`)
    .join(',');
}

export function normalizeMemberActivity(m) {
  const baseAct = String(m?.activity || '');
  if (m && m.status !== 'working' && m.limit_reached && /^Thinking \(/.test(baseAct)) {
    if (m.limit_reached === 'token_budget') return 'Paused (token budget)';
    if (m.limit_reached === 'worker_token_budget') return 'Paused (worker token budget)';
    if (m.limit_reached === 'cost_budget') return 'Paused (cost budget)';
  }
  return baseAct;
}

export function buildSwarmSnapshot(convId, omitRaw = false) {
  let dir;
  try {
    dir = getSwarmDir(convId);
  } catch {
    return null;
  }
  const secrets = profileStore.getKnownSecrets();
  const cached = readCachedSwarmFiles(dir, { needRaw: !omitRaw, secrets });
  if (!cached) return null;
  const { roster, messages, plan } = cached;

  // v1.3.6 / P3-1: Memoize full snapshot using shared provider/model display signatures
  const rawCfgEarly = profileStore.getRawConfig();
  const activeProviderEarly = profileStore.getActiveProviderKey();
  const defaultModelEarly = profileStore.getDefaultModel();
  const providersEarly = getMaskedProviders();
  const availableModelsEarly = buildActiveAvailableModels();
  const providersSigEarly = buildProvidersSignature(providersEarly);
  const modelsSigEarly = buildModelsSignature(availableModelsEarly);
  const hasWorkingMember = Object.values(roster.members).some((m) => m && !m.killed && !m.paused && m.role !== 'coordinator' && m.role !== 'narrator' && m.role !== 'monitor' && m.status === 'working');
  const stallBucket = hasWorkingMember ? Math.floor(Date.now() / 5000) : 0;
  const snapCacheKey = `${omitRaw ? '1' : '0'}|${cached.redactedMessagesSecretsSig || ''}|${cached.membersKey}|${cached.boardKey}|${cached.planKey}|${activeProviderEarly}|${defaultModelEarly}|${rawCfgEarly.reasoningEffort || ''}|${providersSigEarly}|${modelsSigEarly}|${stallBucket}`;
  const memoizedSnap = cached.snapCache?.get(snapCacheKey);
  if (memoizedSnap) return memoizedSnap;

  const channels = Array.isArray(roster.channels) && roster.channels.length ? roster.channels : channelRegistry(messages);
  const channelMap = new Map(channels.map((c) => [c.name, c]));
  const head = Math.max(cached.head, messages.length ? messages.length : 0);

  const membersList = [];
  const systemAttention = [];

  const allMemberNames = Object.keys(roster.members);
  for (const [name, m] of Object.entries(roster.members)) {
    const pStats = cached.postsByMember.get(name) || { count: 0, lastSeq: 0, lastTime: null };
    const unread = countMemberUnreadIncremental(cached, name, m, channelMap, allMemberNames);
    const redactByModel = (bm) => {
      if (!bm || typeof bm !== 'object' || Array.isArray(bm)) return {};
      const out = {};
      for (const [k, v] of Object.entries(bm)) {
        const rk = redactSecrets(k, secrets);
        out[rk] = v && typeof v === 'object' ? redactObject(v, secrets) : v;
      }
      return out;
    };
    const tokensObj = m.tokens && typeof m.tokens === 'object'
      ? {
          prompt: Number(m.tokens.prompt) || 0,
          completion: Number(m.tokens.completion) || 0,
          total: Number(m.tokens.total) || 0,
          estimated: Boolean(m.tokens.estimated),
          cost_usd: Number(m.tokens.cost_usd) || 0,
          by_model: redactByModel(m.tokens.by_model),
        }
      : { prompt: 0, completion: 0, total: 0, estimated: false, cost_usd: 0, by_model: {} };
    membersList.push({
      name,
      role: m.role || 'worker',
      model: redactSecrets(m.model || '', secrets),
      profileKey: redactSecrets(m.profileKey || '', secrets),
      reasoningEffort: redactSecrets(m.reasoningEffort || '', secrets),
      status: m.killed ? 'killed' : (m.status || 'waiting'),
      paused: Boolean(m.paused),
      wake_mode: m.wake_mode || 'mentions',
      wait_since: m.wait_since || 0,
      last_read_seq: m.last_read_seq || 0,
      created_by: m.created_by || null,
      channels: m.channels || (m.role === 'coordinator' ? [ALL] : [MAIN]),
      workspace: m.workspace || { mode: 'inherit' },
      readonly: Boolean(m.readonly),
      killed: Boolean(m.killed),
      steps: m.steps || 0,
      tokens: tokensObj,
      max_tokens: m.max_tokens ?? null,
      max_turns: m.max_turns ?? null,
      max_cost_usd: m.max_cost_usd ?? null,
      limit_reached: m.limit_reached || null,
      verify_commands: Array.isArray(m.verify_commands) ? m.verify_commands : [],
      activity: redactSecrets(normalizeMemberActivity(m), secrets),
      stream_state: m.stream_state || null,
      failure: m.failure ? redactObject(m.failure, secrets) : null,
      last_activity_at: Number(m.last_activity_at) || 0,
      updated_at: m.updated_at || null,
      posts: pStats.count,
      unread,
      lastPostSeq: pStats.lastSeq,
      lastPostTime: pStats.lastTime || null,
    });

    if (!m.killed && m.failure) {
      const safeFail = redactObject(m.failure, secrets);
      systemAttention.push({
        id: `err-${name}`,
        kind: safeFail.code === 'QUOTA_EXHAUSTED' ? 'quota' : 'error',
        member: name,
        text: `${name} stopped: ${safeFail.message}`,
        since: safeFail.at,
      });
    }
  }

  // P0-3: Aggregate costSummary across members
  let totalTokens = 0;
  let totalCostUsd = 0;
  let anyEstimated = false;
  const byModel = {};
  for (const m of membersList) {
    totalTokens += Number(m.tokens.total) || 0;
    totalCostUsd += Number(m.tokens.cost_usd) || 0;
    if (m.tokens.estimated) anyEstimated = true;
    for (const [mk, b] of Object.entries(m.tokens.by_model || {})) {
      const prev = byModel[mk] || {
        providerKey: b.providerKey || '',
        model: b.model || mk,
        prompt: 0,
        completion: 0,
        total: 0,
        calls: 0,
        estimated: false,
        cost_usd: 0,
        priced: Boolean(b.priced),
      };
      byModel[mk] = {
        providerKey: prev.providerKey || b.providerKey || '',
        model: prev.model || b.model || mk,
        prompt: prev.prompt + (Number(b.prompt) || 0),
        completion: prev.completion + (Number(b.completion) || 0),
        total: prev.total + (Number(b.total) || 0),
        calls: prev.calls + (Number(b.calls) || 0),
        estimated: Boolean(prev.estimated || b.estimated),
        cost_usd: Number((prev.cost_usd + (Number(b.cost_usd) || 0)).toFixed(8)),
        priced: Boolean(prev.priced || b.priced),
      };
    }
  }
  const costSummary = {
    totalTokens,
    totalCostUsd: Number(totalCostUsd.toFixed(8)),
    estimated: anyEstimated,
    byModel,
  };

  // P0-2: Decorate structured tasks
  const rawTaskItems = Array.isArray(plan?.taskItems) ? plan.taskItems : [];
  const taskById = new Map(rawTaskItems.map((t) => [t.id, t]));
  const tasks = rawTaskItems.map((t) => {
    const unmet = (Array.isArray(t.depends_on) ? t.depends_on : []).filter((d) => {
      const dep = taskById.get(d);
      return !dep || dep.status !== 'done';
    });
    return { ...t, unmet_dependencies: unmet, ready: t.status === 'pending' && unmet.length === 0 };
  });
  const tasksSummary = { total: tasks.length, pending: 0, running: 0, done: 0, blocked: 0 };
  for (const t of tasks) {
    if (tasksSummary[t.status] !== undefined) tasksSummary[t.status]++;
  }

  // P1-9: Derive live stallState for board badge (aligned with board.mjs:detectStall)
  let stallState = { stalled: false, reason: '', since: null };
  const blockedTasks = tasks.filter((t) => t.status === 'blocked');
  const stallTimeoutMs = Math.max(200, Number(profileStore.getDefaults().stallTimeoutMs) || 120000);
  const memberLastProgress = (m) => {
    const baseAct = Number(m.last_activity_at) || Date.parse(m.updated_at || '') || 0;
    return Math.max(baseAct, Number(m.stream_state?.last_chunk_at) || 0);
  };
  const stuckWorker = membersList.find((m) => {
    if (m.killed || m.paused || m.role === 'coordinator' || m.role === 'narrator' || m.role === 'monitor' || m.status !== 'working') return false;
    const lastProgress = memberLastProgress(m);
    return lastProgress > 0 && Date.now() - lastProgress >= stallTimeoutMs;
  });
  let lastStallMsg = null;
  let lastNonMonitorMsg = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (controlOf(msg)) continue;
    if (!lastNonMonitorMsg && msg.agent !== 'monitor') {
      lastNonMonitorMsg = msg;
    }
    if (!lastStallMsg && msg.agent === 'monitor' && /\[stall\]/i.test(msg.text || '')) {
      lastStallMsg = msg;
    }
    if (lastNonMonitorMsg && lastStallMsg) break;
  }
  if (stuckWorker) {
    const lastProgress = memberLastProgress(stuckWorker);
    stallState = {
      stalled: true,
      reason: redactSecrets(`Worker "${stuckWorker.name}" stuck in working state (${stuckWorker.activity || 'running'}).`, secrets),
      since: lastProgress > 0 ? new Date(lastProgress).toISOString() : null,
    };
  } else if (blockedTasks.length > 0) {
    stallState = {
      stalled: true,
      reason: redactSecrets(`Blocked task(s): ${blockedTasks.map((t) => t.id).join(', ')}`, secrets),
      since: blockedTasks[0].updated_at || null,
    };
  } else if (lastStallMsg && (!lastNonMonitorMsg || (Number(lastStallMsg.seq) || 0) > (Number(lastNonMonitorMsg.seq) || 0))) {
    stallState = {
      stalled: true,
      reason: redactSecrets(String(lastStallMsg.text || '').replace(/@coordinator\s*/i, '').trim(), secrets),
      since: lastStallMsg.time || null,
    };
  }
  if (stallState.stalled) {
    systemAttention.unshift({
      id: 'swarm-stall',
      kind: 'stall',
      member: 'monitor',
      text: stallState.reason,
      since: stallState.since,
    });
  }

  const edges = [...cached.edgesMap.values()];
  const availableModels = availableModelsEarly;
  const defaultProfile = profileStore.getDefaultProfileName();
  const defaultModel = defaultModelEarly;
  const activeProvider = activeProviderEarly;
  const providers = providersEarly;
  const rawCfg = rawCfgEarly;
  const memberSig = membersList
    .map((m) => `${m.name}:${m.status}:${m.paused ? 1 : 0}:${m.workspace?.merged ? 1 : 0}:${m.model}:${m.reasoningEffort || ''}:${m.steps}:${m.activity}:${m.tokens?.total || 0}:${m.tokens?.cost_usd || 0}:${m.unread}:${m.failure?.at || ''}`)
    .join(';');
  const taskSig = tasks.map((t) => `${t.id}:${t.status}:${t.owner || ''}`).join(',');
  const etagSeed = `${roster.title || ''}|${roster.updated_at || ''}|${cached.boardKey || ''}|${head}|${channels.length}|${activeProvider}|${defaultModel}|${rawCfg.reasoningEffort || ''}|${providersSigEarly}|${modelsSigEarly}|${plan?.updated_at || ''}|${costSummary.totalCostUsd}|${stallState.stalled ? 1 : 0}:${stallState.reason}|${taskSig}|${memberSig}`;
  const etag = createHash('sha256').update(etagSeed).digest('hex').slice(0, 24);

  const maskedSettingsText = omitRaw ? '' : redactSecrets(JSON.stringify(profileStore.getMaskedSettings(), null, 2), secrets);

  const snapshotObj = {
    schemaVersion: 2,
    conversationId: convId,
    swarm: convId,
    title: redactSecrets(roster.title || 'Open Swarm', secrets),
    workspaceRoot: redactSecrets(roster.workspaceRoot || '', secrets),
    activeProvider: redactSecrets(activeProvider, secrets),
    defaultProfile: redactSecrets(defaultProfile, secrets),
    defaultModel: redactSecrets(defaultModel, secrets),
    reasoningEffort: rawCfg.reasoningEffort || 'auto',
    providers,
    availableModels,
    head,
    channels: redactObject(channels, secrets),
    members: membersList,
    messages: cached.redactedMessages.slice(),
    edges,
    plan: plan ? redactObject(plan, secrets) : plan,
    tasks: redactObject(tasks, secrets),
    tasksSummary,
    costSummary,
    stallState,
    systemAttention,
    etag,
    ...(omitRaw
      ? {}
      : {
          raw: {
            members: cached.rawAlreadyRedacted ? cached.membersRaw : redactSecrets(cached.membersRaw, secrets || []),
            board: cached.rawAlreadyRedacted ? cached.boardRaw : redactSecrets(cached.boardRaw, secrets || []),
            plan: cached.rawAlreadyRedacted ? cached.planRaw : redactSecrets(cached.planRaw, secrets || []),
            settings: maskedSettingsText,
          },
        }),
  };
  if (cached.snapCache) {
    if (cached.snapCache.size >= 4) cached.snapCache.clear();
    cached.snapCache.set(snapCacheKey, snapshotObj);
  }
  return snapshotObj;
}

function isLoopbackControlTarget(ctrl) {
  const host = String(ctrl?.host || '127.0.0.1').trim().toLowerCase();
  const port = Number(ctrl?.port);
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return false;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return true;
}

function resolveLiveControlTarget(conversationId) {
  const candidates = [];
  const seenFiles = new Set();

  const addCandidateFile = (p) => {
    const abs = resolve(p);
    if (seenFiles.has(abs)) return;
    seenFiles.add(abs);
    const ctrl = readJsonSafe(abs, null);
    if (!ctrl || ctrl.schemaVersion !== 2 || !isLoopbackControlTarget(ctrl) || !ctrl.token) return;
    if (Number.isInteger(ctrl.pid) && ctrl.pid > 0 && !isPidAlive(ctrl.pid)) {
      try { rmSync(abs, { force: true }); } catch { /* ignore */ }
      return;
    }
    candidates.push(ctrl);
  };

  const controlsDir = getControlsDir();
  if (existsSync(controlsDir)) {
    try {
      for (const ent of readdirSync(controlsDir)) {
        if (/^pid-\d+\.json$/.test(ent)) addCandidateFile(join(controlsDir, ent));
      }
    } catch { /* ignore */ }
  }
  if (existsSync(getControlPath())) {
    addCandidateFile(getControlPath());
  }

  if (candidates.length === 0) return { ctrl: null, ambiguous: false };
  let normConv = conversationId;
  try { normConv = sanitizeConvId(conversationId); } catch { /* ignore */ }
  const exact = candidates.find(
    (c) => Array.isArray(c.sessions) && (c.sessions.includes(conversationId) || c.sessions.includes(normConv)),
  );
  if (exact) return { ctrl: exact, ambiguous: false };
  if (candidates.length === 1) return { ctrl: candidates[0], ambiguous: false };
  return { ctrl: candidates[0], ambiguous: true };
}

const SESSION_SCOPED_ACTIONS = new Set([
  'killWorker',
  'switchWorkerModel',
  'postMessage',
  'pauseWorker',
  'resumeWorker',
  'diffWorker',
  'mergeWorker',
  'addWorker',
  'channelOp',
  'taskOp',
  'createSwarm',
]);

async function handleDeleteSwarm(payload) {
  const rawId = typeof payload.targetConversationId === 'string' && payload.targetConversationId.trim()
    ? payload.targetConversationId.trim()
    : (typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '');
  if (!rawId || rawId === 'default' || /[\x00-\x1f\x7f]/.test(rawId) || rawId.includes('..') || rawId.includes('\\')) {
    return { ok: false, error: 'Invalid swarm conversation ID' };
  }
  const dataDir = getDataDir();
  const swarmsRoot = resolve(join(dataDir, 'swarms'));
  const wtRoot = resolve(join(dataDir, 'worktrees'));
  let dir;
  let wtDir;
  let safeRel;
  try {
    const checked = assertSafeSwarmDeletePaths(rawId);
    safeRel = checked.safeRel;
    dir = checked.swarmDir;
    wtDir = checked.worktreeDir;
  } catch (err) {
    return { ok: false, error: err?.message || 'Invalid swarm directory' };
  }
  const isInside = (child, root) => {
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    return process.platform === 'win32'
      ? child.toLowerCase().startsWith(prefix.toLowerCase())
      : child.startsWith(prefix);
  };
  const hasSwarmDir = isInside(dir, swarmsRoot) && existsSync(dir);
  const hasWtDir = isInside(wtDir, wtRoot) && existsSync(wtDir);
  if (!hasSwarmDir && !hasWtDir) {
    return { ok: false, error: 'Swarm not found' };
  }
  const membersFile = join(dir, 'members.json');
  const roster = hasSwarmDir && existsSync(membersFile) ? readJsonSafe(membersFile, null) : null;
  if (roster && roster.members && !payload.force) {
    const working = Object.values(roster.members).filter((m) => m && !m.killed && m.role !== 'coordinator' && m.status === 'working');
    if (working.length > 0) {
      return {
        ok: false,
        error: `Swarm has active working workers (${working.map((w) => w.name).join(', ')}); stop them or pass force: true`,
      };
    }
  }
  // If a live MCP server owns this session, ask it to close and evict its in-memory handle first
  const { ctrl } = resolveLiveControlTarget(rawId);
  if (ctrl && Array.isArray(ctrl.sessions) && (ctrl.sessions.includes(rawId) || ctrl.sessions.includes(safeRel))) {
    let mcpResp = null;
    try {
      mcpResp = await fetch(`http://${ctrl.host || '127.0.0.1'}:${ctrl.port}/control`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-open-swarm-token': ctrl.token,
        },
        body: JSON.stringify({ action: 'deleteSwarm', targetConversationId: rawId, force: Boolean(payload.force) }),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // Proceed to disk cleanup only when MCP is unreachable/timed out
      mcpResp = null;
    }
    if (mcpResp) {
      const data = await mcpResp.json().catch(() => null);
      if (!mcpResp.ok || data?.ok === false) {
        return {
          ok: false,
          error: data?.error || `MCP refused deleteSwarm (HTTP ${mcpResp.status})`,
        };
      }
      _snapshotFileCache.delete(dir);
      return { ok: true, via: 'mcp', result: data?.result || data };
    }
  }
  // P1-4: Acquire exclusive lock BEFORE cleaning any worktrees to eliminate TOCTOU race
  let deleteLock = null;
  if (hasSwarmDir) {
    try {
      deleteLock = acquireSessionLock(dir, rawId);
    } catch (err) {
      return {
        ok: false,
        error: err?.message || `Swarm conversation "${rawId}" is owned by another live process; cannot delete while active.`,
      };
    }
  }
  try {
    const activeRoster = hasSwarmDir && existsSync(membersFile) ? readJsonSafe(membersFile, roster) : roster;
    if (activeRoster && activeRoster.members) {
      for (const m of Object.values(activeRoster.members)) {
        if (m?.workspace?.managed) {
          try {
            await cleanupWorkspace(m.workspace, { force: true, deleteBranchForce: true });
          } catch {
            // best-effort worktree & branch cleanup before removing dirs
          }
        }
      }
    }
    _snapshotFileCache.delete(dir);
    const { swarmRemoved, worktreeRemoved } = removeSwarmDirsOnDisk(rawId, { heldLock: deleteLock });
    const removedPaths = [];
    if (swarmRemoved) removedPaths.push(`runtime/swarms/${safeRel}/`);
    if (worktreeRemoved) removedPaths.push(`runtime/worktrees/${safeRel}/`);
    return { ok: true, via: 'disk', result: { deleted: rawId, removedPaths, worktreeRemoved } };
  } finally {
    if (deleteLock) releaseSessionLock(deleteLock);
  }
}

async function forwardControl(payload) {
  if (payload?.action === 'deleteSwarm') {
    return await handleDeleteSwarm(payload);
  }
  const convId = payload.conversationId || 'default';
  const isSessionScoped = SESSION_SCOPED_ACTIONS.has(payload.action);
  const { ctrl, ambiguous } = resolveLiveControlTarget(convId);

  if (ctrl) {
    if (ambiguous && isSessionScoped) {
      return {
        ok: false,
        error: `No live Open Swarm MCP server owns conversation "${convId}". Start/wake a swarm in this conversation first.`,
      };
    }
    try {
      const resp = await fetch(`http://${ctrl.host || '127.0.0.1'}:${ctrl.port}/control`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-open-swarm-token': ctrl.token,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(isSessionScoped ? 15000 : 2500),
      });
      const json = await resp.json().catch(() => null);
      if (json && json.ok) return { ok: true, via: 'mcp', result: json.result };
      return { ok: false, error: json?.error || `Control request failed (HTTP ${resp.status})` };
    } catch (err) {
      // For session-scoped actions, fail loudly to prevent duplicate side effects.
      // For global config actions (setDefaultModel, setReasoningEffort, provider CRUD, testModel),
      // fall through immediately to atomic local disk profileStore (MCP auto-reloads on mtime).
      if (isSessionScoped) {
        return {
          ok: false,
          error: err?.name === 'TimeoutError'
            ? 'MCP control request timed out; refusing local fallback to avoid duplicate side effects.'
            : `MCP control request failed: ${err?.message || String(err)}`,
        };
      }
    }
  }

  try {
    switch (payload.action) {
      case 'setDefaultModel':
        return {
          ok: true,
          via: 'disk',
          result: profileStore.setDefault(payload.model, {
            providerKey: payload.providerKey,
            reasoningEffort: payload.reasoningEffort,
          }),
        };
      case 'setReasoningEffort':
        return { ok: true, via: 'disk', result: profileStore.setReasoningEffort(payload.reasoningEffort) };
      case 'upsertProvider':
        return { ok: true, via: 'disk', result: profileStore.upsertProvider(payload.key, payload.provider || payload) };
      case 'setActiveProvider':
        return { ok: true, via: 'disk', result: profileStore.setActiveProvider(payload.key) };
      case 'deleteProvider':
        return { ok: true, via: 'disk', result: profileStore.deleteProvider(payload.key) };
      case 'testProvider':
        return { ok: true, via: 'disk', result: await profileStore.testProvider(payload.key ?? payload.provider) };
      case 'discoverModels':
        return {
          ok: true,
          via: 'disk',
          result: redactObject(await profileStore.discoverModels({ force: Boolean(payload.force) }), profileStore.getKnownSecrets()),
        };
      case 'upsertProfile':
        return { ok: true, via: 'disk', result: profileStore.upsertProfile(payload.key, payload.profile) };
      case 'deleteProfile':
        return { ok: true, via: 'disk', result: profileStore.deleteProfile(payload.key) };
      case 'testProfile':
      case 'testModel':
        return { ok: true, via: 'disk', result: await profileStore.testProfile(payload.model, payload.providerKey) };
      default:
        return {
          ok: false,
          error: 'Open Swarm MCP server is not active in this session yet. Start or wake a swarm with /open-swarm first.',
        };
    }
  } catch (err) {
    return {
      ok: false,
      via: 'disk',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function renderIndexHtml() {
  let html = readFileSync(join(__dirname, 'index.html'), 'utf-8');
  html = html.replace('/styles.css', `/styles.css?v=${BOOT_ID}`);
  html = html.replace('/graph.js', `/graph.js?v=${BOOT_ID}`);
  html = html.replace('/app.js', `/app.js?v=${BOOT_ID}`);
  return html;
}

export async function createSidecarServer({ standalone = false } = {}) {
  const rawEnvToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  const hasEnvToken = Boolean(rawEnvToken && rawEnvToken.trim());
  const uiToken = hasEnvToken ? rawEnvToken : randomBytes(24).toString('hex');
  let app;
  let ResponseCtor = LocalResponse;
  if (!standalone) {
    try {
      const sdk = await import('sidecar_sdk');
      app = new sdk.SidecarApp();
      ResponseCtor = sdk.Response;
    } catch {
      app = new StandaloneApp(uiToken);
    }
  } else {
    app = new StandaloneApp(uiToken);
  }

  // R3 #3: Never leak UI token into unauthenticated GET / HTML <meta>
  app.page('/', () => new ResponseCtor(renderIndexHtml(), {
    contentType: 'text/html; charset=utf-8',
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
    },
  }));

  for (const [route, [file, contentType]] of Object.entries(STATIC)) {
    app.api(route, () => new ResponseCtor(readFileSync(join(__dirname, file), 'utf-8'), {
      contentType,
      headers: { 'Cache-Control': 'no-store' },
    }), 'GET');
  }

  async function buildApiSwarmPayload(conv, omitRaw, clientEtag = '') {
    await ensureInitialDiscovery();
    const snap = buildSwarmSnapshot(conv, omitRaw);
    if (!snap) {
      const rawCfg = profileStore.getRawConfig();
      const activeKey = profileStore.getActiveProviderKey();
      const providers = getMaskedProviders();
      const availableModels = buildActiveAvailableModels();
      const defaultModel = profileStore.getDefaultModel();
      const recentSwarms = listRecentSwarms(12);
      const etagSeed = `empty|${conv}|${activeKey}|${defaultModel}|${rawCfg.reasoningEffort || ''}|${buildProvidersSignature(providers)}|${buildModelsSignature(availableModels)}|${recentSwarms.map((r) => `${r.id}:${r.workerCount}:${r.activeCount}`).join(',')}`;
      const etag = createHash('sha256').update(etagSeed).digest('hex').slice(0, 24);
      if (clientEtag && clientEtag === etag) {
        return { conversationId: conv, swarm: null, unchanged: true, etag };
      }
      const secrets = profileStore.getKnownSecrets();
      return {
        schemaVersion: 2,
        conversationId: conv,
        swarm: null,
        activeProvider: redactSecrets(activeKey, secrets),
        defaultProfile: redactSecrets(profileStore.getDefaultProfileName(), secrets),
        defaultModel: redactSecrets(defaultModel, secrets),
        reasoningEffort: rawCfg.reasoningEffort || 'auto',
        providers,
        availableModels,
        recentSwarms: redactObject(recentSwarms, secrets),
        etag,
      };
    }
    if (clientEtag && clientEtag === snap.etag) {
      return { conversationId: conv, swarm: conv, unchanged: true, etag: snap.etag };
    }
    return snap;
  }

  app.api('/api/swarm', async (data) => {
    const conv = data.conversationId || app.config?.conversationId || 'default';
    const omitRaw = data.omitRaw === '1' || data.omitRaw === 'true';
    return await buildApiSwarmPayload(conv, omitRaw, data.etag || '');
  }, 'GET');

  app.api('/api/swarms', () => {
    const hostConversationId = app.config?.conversationId || 'default';
    const secrets = profileStore.getKnownSecrets();
    return {
      ok: true,
      hostConversationId,
      swarms: redactObject(listRecentSwarms(50), secrets),
    };
  }, 'GET');

  app.api('/api/worker', (data) => {
    const conv = data.conversationId || app.config?.conversationId || 'default';
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name || !/^[a-z0-9][a-z0-9_-]{0,23}$/.test(name)) {
      return { ok: false, error: 'Invalid worker name' };
    }
    let safeConv;
    try {
      safeConv = sanitizeConvId(conv);
    } catch {
      return new ResponseCtor(JSON.stringify({ ok: false, error: 'Invalid conversationId' }), {
        contentType: 'application/json',
        status: 400,
      });
    }
    const dir = getSwarmDir(safeConv);
    const logPath = join(dir, 'workers', `${name}.jsonl`);
    const backupPath = `${logPath}.1`;
    const offset = Number(data.offset) || 0;
    const limit = Math.max(1, Math.min(300, Number(data.limit) || 120));
    // R3 #19: Include rotated .jsonl.1 backup in Inspector view
    const entries = [
      ...(existsSync(backupPath) ? readJsonlSafe(backupPath) : []),
      ...readJsonlSafe(logPath),
    ];
    const total = entries.length;
    const start = offset < 0 ? Math.max(0, total + offset) : Math.max(0, offset);
    const slice = entries.slice(start, start + limit);
    const roster = readJsonSafe(join(dir, 'members.json'), null);
    const secrets = profileStore.getKnownSecrets();
    const memberObj = roster?.members && Object.hasOwn(roster.members, name) ? roster.members[name] : null;
    // R6 #11: Never expose stale .stream.json for non-working workers
    const isWorking = Boolean(memberObj && !memberObj.killed && !memberObj.paused && memberObj.status === 'working');
    const streamPath = join(dir, 'workers', `${name}.stream.json`);
    const stream = isWorking && existsSync(streamPath) ? redactObject(readJsonSafe(streamPath, null), secrets) : null;
    return {
      ok: true,
      name,
      member: redactObject(memberObj, secrets),
      stream,
      total,
      offset: start,
      entries: redactObject(slice, secrets),
    };
  }, 'GET');

  app.api('/api/models', async (data) => {
    const force = data.force === '1' || data.force === 'true';
    const fallbackPayload = () => {
      const rawCfg = profileStore.getRawConfig();
      const activeKey = profileStore.getActiveProviderKey();
      const providers = getMaskedProviders();
      const activeModels = buildActiveAvailableModels();
      return {
        ok: true,
        schemaVersion: 2,
        activeProvider: activeKey,
        defaultProfile: profileStore.getDefaultProfileName(),
        defaultModel: profileStore.getDefaultModel(),
        reasoningEffort: rawCfg.reasoningEffort || 'auto',
        providers,
        activeModels,
        catalog: activeModels,
        gatewayErrors: { [activeKey]: 'Model discovery timed out (8s)' },
      };
    };
    let timer = null;
    const discovered = await Promise.race([
      profileStore.discoverModels({ force }).then((res) => ({ ok: true, ...res })),
      new Promise((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(fallbackPayload()), 8000);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    return redactObject(discovered, profileStore.getKnownSecrets());
  }, 'GET');

  app.api('/api/providers/status', async () => {
    const statuses = await profileStore.checkAllProvidersStatus();
    return { ok: true, statuses };
  }, 'GET');

  app.api('/api/control', async (data) => {
    const conv = data.conversationId || app.config?.conversationId || 'default';
    return await forwardControl({ ...data, conversationId: conv });
  }, 'POST');

  // R6 #4: Track active SSE connections so shutdown & write failures clean up immediately
  const activeSseConnections = new Set();
  const activeWorkerSseConnections = new Set();

  function handleWorkerSse(req, res, url) {
    const conv = url.searchParams.get('conversationId') || app.config?.conversationId || 'default';
    const name = typeof url.searchParams.get('name') === 'string' ? url.searchParams.get('name').trim() : '';
    if (!name || !/^[a-z0-9][a-z0-9_-]{0,23}$/.test(name)) {
      sendJsonError(res, 400, 'Invalid worker name', req);
      return;
    }
    let safeConv;
    try {
      safeConv = sanitizeConvId(conv);
    } catch {
      sendJsonError(res, 400, 'Invalid conversationId', req);
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const evictConn = (c) => {
      c.cleanup?.();
      try { if (!c.res.writableEnded) c.res.end(); } catch { /* ignore */ }
      try { c.res.socket?.destroy?.(); } catch { /* ignore */ }
    };
    const sameConv = [...activeWorkerSseConnections].filter((c) => c.conv === safeConv);
    while (sameConv.length >= 2) evictConn(sameConv.shift());
    while (activeWorkerSseConnections.size >= 4) {
      const oldest = activeWorkerSseConnections.values().next().value;
      if (!oldest) break;
      evictConn(oldest);
    }

    let closed = false;
    let pushDebounce = null;
    let workersWatcher = null;
    let pollTimer = null;
    let keepaliveTimer = null;
    let lastStreamSig = '';
    let lastLogSig = null;

    const conn = { conv: safeConv, name, res, cleanup: null };
    const cleanup = () => {
      if (closed) return;
      closed = true;
      activeWorkerSseConnections.delete(conn);
      clearTimeout(pushDebounce);
      clearInterval(pollTimer);
      clearInterval(keepaliveTimer);
      if (workersWatcher) {
        try { workersWatcher.close(); } catch { /* ignore */ }
        workersWatcher = null;
      }
    };
    conn.cleanup = cleanup;
    activeWorkerSseConnections.add(conn);

    const dir = getSwarmDir(safeConv);
    const workersDir = join(dir, 'workers');
    const membersFile = join(dir, 'members.json');
    const streamPath = join(workersDir, `${name}.stream.json`);
    const logPath = join(workersDir, `${name}.jsonl`);
    const backupPath = `${logPath}.1`;

    const statSig = (p) => {
      try {
        const s = statSync(p);
        return `${s.ino}:${s.mtimeMs}:${s.size}`;
      } catch {
        return '';
      }
    };

    const ensureWorkersWatcher = () => {
      if (closed || workersWatcher || !existsSync(workersDir)) return;
      try {
        workersWatcher = fsWatch(workersDir, (_ev, filename) => {
          if (filename && !String(filename).startsWith(`${name}.`)) return;
          scheduleCheck();
        });
        workersWatcher.on('error', () => {
          try { workersWatcher?.close(); } catch { /* ignore */ }
          workersWatcher = null;
        });
      } catch {
        workersWatcher = null;
      }
    };

    const checkAndPush = (force = false) => {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      ensureWorkersWatcher();

      const logSig = `${statSig(backupPath)}|${statSig(logPath)}`;
      if (lastLogSig !== null && logSig !== lastLogSig) {
        lastLogSig = logSig;
        try {
          res.write(`event: log_changed\ndata: ${JSON.stringify({ name })}\n\n`);
        } catch {
          cleanup();
          return;
        }
      } else if (lastLogSig === null) {
        lastLogSig = logSig;
      }

      const roster = readJsonSafe(membersFile, null);
      const memberObj = roster?.members && Object.hasOwn(roster.members, name) ? roster.members[name] : null;
      const isWorking = Boolean(memberObj && !memberObj.killed && !memberObj.paused && memberObj.status === 'working');
      const sStat = isWorking ? statSig(streamPath) : '';
      const secrets = profileStore.getKnownSecrets();
      const rawModel = memberObj?.model || '';
      const safeEffort = redactSecrets(memberObj?.reasoningEffort || '', secrets);
      const safeActivity = redactSecrets(normalizeMemberActivity(memberObj), secrets);
      const safeMemberModel = redactSecrets(rawModel, secrets);
      const streamSig = `${isWorking ? 1 : 0}|${memberObj?.killed ? 1 : 0}|${memberObj?.paused ? 1 : 0}|${memberObj?.status || ''}|${safeMemberModel}|${safeEffort}|${safeActivity}|${sStat}`;
      if (!force && streamSig === lastStreamSig) return;

      let stream = null;
      if (isWorking && sStat) {
        const rawStream = readJsonSafe(streamPath, null);
        if (rawStream && typeof rawStream === 'object') {
          stream = redactObject(rawStream, secrets);
        } else if (!force) {
          // Transient mid-write read race; retry on next tick without overwriting UI with null
          return;
        }
      }
      lastStreamSig = streamSig;
      const safeModel = redactSecrets(memberObj?.model || stream?.model || '', secrets);
      const payload = {
        name,
        active: Boolean(isWorking && stream && (stream.content || stream.reasoning)),
        status: memberObj?.killed ? 'killed' : (memberObj?.status || ''),
        paused: Boolean(memberObj?.paused),
        model: safeModel,
        reasoningEffort: safeEffort,
        activity: safeActivity,
        stream,
      };
      try {
        res.write(`event: stream\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const scheduleCheck = () => {
      if (closed) return;
      clearTimeout(pushDebounce);
      pushDebounce = setTimeout(() => checkAndPush(false), 40);
      pushDebounce.unref?.();
    };

    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    ensureWorkersWatcher();
    pollTimer = setInterval(() => checkAndPush(false), 200);
    pollTimer.unref?.();
    keepaliveTimer = setInterval(() => {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      try { res.write(': keepalive\n\n'); } catch { cleanup(); }
    }, 15000);
    keepaliveTimer.unref?.();

    checkAndPush(true);
  }

  function handleSseEvents(req, res, url) {
    const conv = url.searchParams.get('conversationId') || app.config?.conversationId || 'default';
    let safeConv;
    try {
      safeConv = sanitizeConvId(conv);
    } catch {
      sendJsonError(res, 400, 'Invalid conversationId', req);
      return;
    }
    const omitRaw = url.searchParams.get('omitRaw') === '1' || url.searchParams.get('omitRaw') === 'true';

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    let closed = false;
    let lastSentEtag = '';
    let pushDebounce = null;
    let watcher = null;
    let pollTimer = null;
    let keepaliveTimer = null;

    // v1.3.5 / P2-11: Evict excess SSE streams per conversation (cap 2) and globally (cap 4)
    const evictConn = (c) => {
      c.cleanup?.();
      try { if (!c.res.writableEnded) c.res.end(); } catch { /* ignore */ }
      try { c.res.socket?.destroy?.(); } catch { /* ignore */ }
    };
    const sameConvConns = [...activeSseConnections].filter((c) => c.conv === safeConv);
    while (sameConvConns.length >= 2) {
      evictConn(sameConvConns.shift());
    }
    while (activeSseConnections.size >= 4) {
      const oldestGlobal = activeSseConnections.values().next().value;
      if (!oldestGlobal) break;
      evictConn(oldestGlobal);
    }

    const conn = { conv: safeConv, res, cleanup: null };
    const cleanup = () => {
      if (closed) return;
      closed = true;
      activeSseConnections.delete(conn);
      clearTimeout(pushDebounce);
      clearInterval(pollTimer);
      clearInterval(keepaliveTimer);
      if (watcher) {
        try { watcher.close(); } catch { /* ignore */ }
        watcher = null;
      }
    };
    conn.cleanup = cleanup;
    activeSseConnections.add(conn);

    const sendSnapshot = async (force = false) => {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      let payload;
      try {
        payload = await buildApiSwarmPayload(conv, omitRaw);
      } catch {
        // ignore transient read race
        return;
      }
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      if (!force && payload.etag && payload.etag === lastSentEtag) return;
      lastSentEtag = payload.etag || '';
      try {
        res.write(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const schedulePush = () => {
      if (closed) return;
      clearTimeout(pushDebounce);
      pushDebounce = setTimeout(() => { sendSnapshot(false); }, 80);
      pushDebounce.unref?.();
    };

    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    try {
      const dir = getSwarmDir(conv);
      if (existsSync(dir)) {
        watcher = fsWatch(dir, () => schedulePush());
        watcher.on('error', () => {
          try { watcher?.close(); } catch { /* ignore */ }
          watcher = null;
        });
      }
    } catch {
      // fs.watch unsupported/failed; rely on lightweight stat check interval
    }

    pollTimer = setInterval(() => sendSnapshot(false), 1000);
    pollTimer.unref?.();
    keepaliveTimer = setInterval(() => {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
      try { res.write(': keepalive\n\n'); } catch { cleanup(); }
    }, 15000);
    keepaliveTimer.unref?.();

    sendSnapshot(true);
  }

  let gateInstalled = false;
  const server = await app.run((srv) => {
    installSidecarSecurityGate(srv, {
      token: uiToken,
      getPort: () => srv.address()?.port || 0,
      onSseEvents: handleSseEvents,
      onWorkerSse: handleWorkerSse,
    });
    gateInstalled = true;
  });
  if (!gateInstalled) {
    installSidecarSecurityGate(server, {
      token: uiToken,
      getPort: () => server.address()?.port || 0,
      onSseEvents: handleSseEvents,
      onWorkerSse: handleWorkerSse,
    });
  }

  // R6 #4: Ensure app.close() immediately terminates all active SSE streams instead of hanging
  const closeAllSse = () => {
    for (const conn of [...activeSseConnections, ...activeWorkerSseConnections]) {
      conn.cleanup?.();
      try { if (!conn.res.writableEnded) conn.res.end(); } catch { /* ignore */ }
      try { conn.res.socket?.destroy?.(); } catch { /* ignore */ }
    }
    activeSseConnections.clear();
    activeWorkerSseConnections.clear();
  };
  const origClose = app.close.bind(app);
  app.close = async () => {
    closeAllSse();
    try { server.closeAllConnections?.(); } catch { /* ignore */ }
    return await origClose();
  };

  // In hosted Antigravity mode (restart_policy: always), gracefully exit when plugin files update on disk
  // so Antigravity immediately respawns the sidecar with the latest code.
  if (!standalone && process.env.ANTIGRAVITY_LS_ADDRESS) {
    const watched = [
      join(__dirname, 'main.mjs'),
      join(__dirname, 'app.js'),
      join(__dirname, 'graph.js'),
      join(__dirname, 'index.html'),
      join(__dirname, 'styles.css'),
      join(__dirname, '..', '..', 'server', 'profiles.mjs'),
      join(__dirname, '..', '..', 'server', 'board.mjs'),
      join(__dirname, '..', '..', 'server', 'channels.mjs'),
      join(__dirname, '..', '..', 'server', 'paths.mjs'),
      join(__dirname, '..', '..', 'server', 'redact.mjs'),
    ];
    const initialMtimes = watched.map((f) => statMtimeMs(f));
    const watchTimer = setInterval(() => {
      for (let i = 0; i < watched.length; i++) {
        const cur = statMtimeMs(watched[i]);
        if (cur > 0 && initialMtimes[i] > 0 && cur !== initialMtimes[i]) {
          clearInterval(watchTimer);
          console.log('[open_swarm_board] plugin files updated on disk; restarting sidecar...');
          app.close().finally(() => process.exit(0));
          return;
        }
      }
    }, 3000);
    watchTimer.unref?.();
  }

  return { app, server, token: uiToken };
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  const selfPath = resolve(fileURLToPath(import.meta.url));
  const argPath = resolve(process.argv[1]);
  return process.platform === 'win32'
    ? selfPath.toLowerCase() === argPath.toLowerCase()
    : selfPath === argPath;
}

if (isEntrypoint()) {
  const standalone = process.argv.includes('--standalone') || !process.env.ANTIGRAVITY_LS_ADDRESS;
  createSidecarServer({ standalone }).catch((err) => {
    console.error('[open_swarm_board] fatal:', err);
    process.exit(1);
  });
}

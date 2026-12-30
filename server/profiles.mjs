import { lookup as dnsLookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import {
  atomicWriteJson,
  getProfilesPath,
  getSettingsPath,
  readJsonSafe,
  statMtimeMs,
  withFileLock,
} from './paths.mjs';
import { redactObject, redactSecrets, sanitizeUrl } from './redact.mjs';

const VALID_EFFORTS = new Set(['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const VALID_AUTH_TYPES = new Set(['none', 'api_key', 'env']);
const SAFE_MODEL_ID_RE = /^[A-Za-z0-9._:@/+-]{1,128}$/;

export function normalizeOptEffort(v) {
  if (typeof v !== 'string') return '';
  const c = v.trim().toLowerCase();
  if (c === 'auto' || VALID_EFFORTS.has(c)) return c;
  return '';
}

export function validateModelId(modelId) {
  if (typeof modelId !== 'string' || !modelId.trim()) {
    throw new Error('Invalid model identifier: model ID must be a non-empty string.');
  }
  const s = modelId.trim();
  if (!SAFE_MODEL_ID_RE.test(s) || /[\x00-\x1f\x7f<>'"`\\]/.test(s)) {
    throw new Error(`Invalid model identifier "${s.slice(0, 64)}": contains disallowed characters or exceeds 128 chars.`);
  }
  return s;
}

function stripResolvedSecrets(resolved, secrets = []) {
  if (!resolved || typeof resolved !== 'object') return resolved;
  const copy = { ...resolved };
  delete copy.apiKey;
  delete copy.rawApiKey;
  if (typeof copy.baseUrl === 'string' && copy.baseUrl) {
    copy.baseUrl = sanitizeUrl(copy.baseUrl, secrets);
  }
  return redactObject(copy, secrets);
}

export const MAX_WORKERS_DEFAULT = 32;
export const MAX_WORKERS_CEILING = 256;
export const TOKENS_PER_WORKER_DEFAULT = 500000;
export const MAX_TOTAL_TOKENS_DYNAMIC_CEILING = 128000000;

export function resolveMaxWorkers(defaults = {}) {
  const parsed = Number(defaults?.maxWorkers);
  return Number.isFinite(parsed) && parsed >= 1
    ? Math.min(MAX_WORKERS_CEILING, Math.floor(parsed))
    : MAX_WORKERS_DEFAULT;
}

export function resolveMaxTotalTokens(defaults = {}) {
  const raw = defaults?.maxTotalTokens;
  if (raw !== null && raw !== undefined && raw !== '' && raw !== 'auto') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  const maxWorkers = resolveMaxWorkers(defaults);
  return Math.min(MAX_TOTAL_TOKENS_DYNAMIC_CEILING, maxWorkers * TOKENS_PER_WORKER_DEFAULT);
}

export const DEFAULT_SETTINGS_CONFIG = {
  schemaVersion: 2,
  activeProvider: 'magpie',
  defaultModel: 'auto/deepseek-v4.1-flash',
  reasoningEffort: 'high',
  defaults: {
    timeoutMs: 120000,
    maxConcurrency: 5,
    maxTurnsPerWake: 40,
    maxOutputBytes: 16384,
    stallTimeoutMs: 120000,
    maxWorkers: MAX_WORKERS_DEFAULT,
    maxHelperDepth: 3,
    maxTotalTokens: null,
    maxTokensPerWorker: null,
    maxWakesPerWorker: 25,
    maxContextChars: 180000,
    autoCompactKeepTurns: 6,
    autoCompactToolChars: 1200,
    checkpointEveryTurns: 10,
    maxToolCallsPerTurn: 16,
    maxTurnWallMs: 300000,
    minTokensPerToolCall: 50,
    maxWorkerCostUsd: null,
    maxTotalCostUsd: null,
    stream: true,
    streamFirstTokenTimeoutMs: 90000,
    streamIdleTimeoutMs: 45000,
    streamWallTimeoutMs: 600000,
    autoVerify: false,
    verifyAllowlist: [],
  },
  pricing: {},
  providers: {
    magpie: {
      name: 'Magpie',
      baseUrl: 'http://127.0.0.1:3425/v1',
      authType: 'none',
      apiKey: '',
      envVar: '',
    },
  },
};

function expandEnvValue(val) {
  if (typeof val === 'string') {
    return val.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] ?? '');
  }
  if (Array.isArray(val)) return val.map(expandEnvValue);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = expandEnvValue(v);
    return out;
  }
  return val;
}

export function normalizeBaseUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
    if (!u.pathname || u.pathname === '/') {
      u.pathname = '/v1';
    } else {
      u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    }
    return u.toString();
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

export function buildEndpointUrl(baseUrl, suffixPath) {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return '';
  const u = new URL(normalized);
  const cleanSuffix = suffixPath.startsWith('/') ? suffixPath : `/${suffixPath}`;
  u.pathname = `${u.pathname.replace(/\/+$/, '')}${cleanSuffix}`;
  return u.toString();
}

function parseIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function expandIpv6ToHextets(ip) {
  let raw = ip.toLowerCase();
  const zoneIdx = raw.indexOf('%');
  if (zoneIdx >= 0) raw = raw.slice(0, zoneIdx);
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:169.254.169.254) into 2 hextets
  const lastColon = raw.lastIndexOf(':');
  if (lastColon >= 0 && raw.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4(raw.slice(lastColon + 1));
    if (!v4) return null;
    const h1 = ((v4[0] << 8) | v4[1]).toString(16);
    const h2 = ((v4[2] << 8) | v4[3]).toString(16);
    raw = `${raw.slice(0, lastColon)}:${h1}:${h2}`;
  }
  const halves = raw.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const fillCount = 8 - left.length - right.length;
  if (fillCount < 0) return null;
  const full = [...left, ...Array(fillCount).fill('0'), ...right];
  if (full.length !== 8) return null;
  const nums = full.map((h) => Number.parseInt(h, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

export function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (isIP(h) === 4) {
    const v4 = parseIpv4(h);
    return Boolean(v4 && v4[0] === 127);
  }
  if (isIP(h) === 6) {
    const hext = expandIpv6ToHextets(h);
    if (!hext) return false;
    if (hext.slice(0, 7).every((x) => x === 0) && hext[7] === 1) return true;
    // ::ffff:127.x.x.x
    if (hext.slice(0, 5).every((x) => x === 0) && hext[5] === 0xffff) {
      return ((hext[6] >> 8) & 0xff) === 127;
    }
  }
  return false;
}

function checkIpv4Bytes(v4, { allowLoopback = true, allowPrivateNet = false } = {}) {
  const [a, b, c, d] = v4;
  if (a === 0) return 'unspecified/this-network IPv4';
  if (a === 169 && b === 254) return 'link-local/cloud-metadata IPv4';
  if (a === 100 && b === 100 && c === 100 && d === 200) return 'cloud-metadata IPv4';
  if (a >= 224) return 'multicast/reserved IPv4 (224.0.0.0/4+)';
  if (a === 127) {
    return allowLoopback ? null : 'loopback redirect blocked';
  }
  if (!allowPrivateNet) {
    if (a === 10) return 'private RFC1918 IPv4 (10.0.0.0/8)';
    if (a === 100 && b >= 64 && b <= 127) return 'shared CGNAT IPv4 (100.64.0.0/10)';
    if (a === 172 && b >= 16 && b <= 31) return 'private RFC1918 IPv4 (172.16.0.0/12)';
    if (a === 192 && b === 168) return 'private RFC1918 IPv4 (192.168.0.0/16)';
    if (a === 198 && (b === 18 || b === 19)) return 'benchmarking/internal IPv4 (198.18.0.0/15)';
  }
  return null;
}

function normalizeAndCheckIp(rawIp, opts = {}) {
  const allowLoopback = opts.allowLoopback !== false;
  const allowPrivateNet = opts.allowPrivateNet ?? (process.env.OPEN_SWARM_ALLOW_PRIVATE_NET === '1');
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  const kind = isIP(ip);
  if (kind === 4) {
    const v4 = parseIpv4(ip);
    if (!v4) return 'invalid IPv4';
    return checkIpv4Bytes(v4, { allowLoopback, allowPrivateNet });
  }
  if (kind === 6) {
    const hext = expandIpv6ToHextets(ip);
    if (!hext) return 'invalid IPv6';
    if (hext.every((x) => x === 0)) return 'unspecified IPv6 (::)';
    if (hext.slice(0, 7).every((x) => x === 0) && hext[7] === 1) {
      return allowLoopback ? null : 'loopback IPv6 redirect blocked';
    }
    // IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:a9fe:a9fe) & NAT64 (64:ff9b::)
    const isMapped = hext.slice(0, 5).every((x) => x === 0) && hext[5] === 0xffff;
    const isCompat = hext.slice(0, 6).every((x) => x === 0);
    const isNat64 = hext[0] === 0x0064 && hext[1] === 0xff9b && hext.slice(2, 6).every((x) => x === 0);
    if (isMapped || isCompat || isNat64) {
      const v4 = [(hext[6] >> 8) & 0xff, hext[6] & 0xff, (hext[7] >> 8) & 0xff, hext[7] & 0xff];
      return checkIpv4Bytes(v4, { allowLoopback, allowPrivateNet });
    }
    if ((hext[0] & 0xffc0) === 0xfe80) return 'link-local IPv6 (fe80::/10)';
    if (hext[0] === 0xfd00 && hext[1] === 0x0ec2 && hext[7] === 0x0254) return 'AWS IPv6 metadata (fd00:ec2::254)';
    if (!allowPrivateNet && (hext[0] & 0xfe00) === 0xfc00) return 'unique-local IPv6 (fc00::/7)';
  }
  return null;
}

const METADATA_HOST_RE = /^(?:metadata|metadata\.google\.internal|metadata\.goog|metadata\.azure\.internal|instance-data)(?:\.|$)|\.metadata\./i;

export function validateProviderBaseUrl(rawUrl, { allowLoopback = true, allowPrivateNet } = {}) {
  const raw = String(rawUrl || '').trim();
  if (!raw) throw new Error('Base URL must start with http:// or https://');
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('Base URL must start with http:// or https://');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Base URL must start with http:// or https://');
  }
  if (u.username || u.password) {
    throw new Error('Base URL must not contain embedded username/password credentials.');
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('Base URL host is empty.');
  }
  if (
    METADATA_HOST_RE.test(host) ||
    (host.endsWith('.internal') && host.includes('metadata'))
  ) {
    throw new Error(`Blocked restricted/metadata host in Base URL: "${u.hostname}"`);
  }
  if (!allowLoopback && isLoopbackHost(host)) {
    throw new Error(`Blocked loopback redirect target: "${u.hostname}"`);
  }
  const ipReason = normalizeAndCheckIp(host, { allowLoopback, allowPrivateNet });
  if (ipReason) {
    throw new Error(`Blocked restricted IP (${ipReason}) in Base URL: "${u.hostname}"`);
  }
  return u;
}

export async function validateResolvedHost(urlObj, opts = {}) {
  const host = urlObj.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || isIP(host)) return;
  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (opts.allowLoopback === false) {
      throw new Error(`Blocked loopback redirect target: "${urlObj.hostname}"`);
    }
    return;
  }
  let records;
  try {
    records = await dnsLookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`DNS lookup failed for "${urlObj.hostname}": ${err?.message || String(err)}`);
  }
  for (const rec of records) {
    const reason = normalizeAndCheckIp(rec.address, opts);
    if (reason) {
      throw new Error(`Blocked restricted resolved IP ${rec.address} (${reason}) for "${urlObj.hostname}"`);
    }
  }
}

export async function readBodyTextLimited(resp, maxBytes = 4 * 1024 * 1024) {
  const contentLen = Number(resp.headers?.get?.('content-length'));
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    try { await resp.body?.cancel?.(); } catch { /* ignore */ }
    throw Object.assign(new Error(`Response body exceeds maximum size of ${maxBytes} bytes`), { code: 'RESPONSE_TOO_LARGE' });
  }
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    const txt = await resp.text();
    if (Buffer.byteLength(txt, 'utf-8') > maxBytes) {
      throw Object.assign(new Error(`Response body exceeds maximum size of ${maxBytes} bytes`), { code: 'RESPONSE_TOO_LARGE' });
    }
    return txt;
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw Object.assign(new Error(`Response body exceeds maximum size of ${maxBytes} bytes`), { code: 'RESPONSE_TOO_LARGE' });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return Buffer.concat(chunks, total).toString('utf-8');
}

/**
 * SSRF-hardened fetch with per-hop URL/IP/DNS redirect validation, cross-origin
 * Authorization header stripping, and bounded streaming response body helper (R3 #4).
 */
export async function safeFetch(rawUrl, init = {}, { maxRedirects = 5 } = {}) {
  const initialUrl = validateProviderBaseUrl(rawUrl, { allowLoopback: true });
  const initialLoopback = isLoopbackHost(initialUrl.hostname);
  const initialOrigin = initialUrl.origin;

  let curUrl = initialUrl;
  let curHeaders = new Headers(init.headers || {});
  let method = (init.method || 'GET').toUpperCase();
  let body = init.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const allowLoopback = hop === 0 ? true : initialLoopback;
    validateProviderBaseUrl(curUrl.toString(), { allowLoopback });
    await validateResolvedHost(curUrl, { allowLoopback });

    const resp = await fetch(curUrl.toString(), {
      ...init,
      method,
      headers: curHeaders,
      body,
      redirect: 'manual',
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      try { await resp.body?.cancel?.(); } catch { /* ignore */ }
      if (!loc) return resp;
      if (hop >= maxRedirects) {
        throw new Error(`Too many redirects (>${maxRedirects}) fetching "${rawUrl}"`);
      }
      const nextUrl = new URL(loc, curUrl);
      validateProviderBaseUrl(nextUrl.toString(), { allowLoopback: initialLoopback });
      await validateResolvedHost(nextUrl, { allowLoopback: initialLoopback });
      if (nextUrl.origin !== initialOrigin) {
        curHeaders.delete('authorization');
      }
      if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      curUrl = nextUrl;
      continue;
    }
    return resp;
  }
  throw new Error(`Too many redirects fetching "${rawUrl}"`);
}

function slugifyProviderName(name, existingMap = {}) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'provider';
  if (!existingMap[base]) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!existingMap[candidate]) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function resolveProviderAuth(prov, { expandEnv = true } = {}) {
  const authType = VALID_AUTH_TYPES.has(prov?.authType)
    ? prov.authType
    : (prov?.envVar ? 'env' : (prov?.apiKey ? (String(prov.apiKey).startsWith('${') ? 'env' : 'api_key') : 'none'));

  if (authType === 'none') {
    return { authType: 'none', apiKey: '', envVar: '', resolvedToken: '' };
  }

  if (authType === 'env') {
    let envVar = String(prov?.envVar || '').trim();
    if (!envVar && typeof prov?.apiKey === 'string') {
      const m = prov.apiKey.trim().match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/);
      if (m) envVar = m[1];
    }
    const resolvedToken = expandEnv && envVar ? String(process.env[envVar] ?? '') : '';
    return { authType: 'env', apiKey: '', envVar, resolvedToken };
  }

  const rawKey = typeof prov?.apiKey === 'string' ? prov.apiKey : '';
  const resolvedToken = expandEnv ? expandEnvValue(rawKey) : rawKey;
  return { authType: 'api_key', apiKey: rawKey, envVar: '', resolvedToken };
}

export class ProfileStore {
  constructor(filePath = null) {
    this._explicitPath = Boolean(filePath);
    if (filePath) {
      this.filePath = filePath;
    } else {
      const settingsPath = getSettingsPath();
      const legacyPath = getProfilesPath();
      if (!existsSync(settingsPath) && existsSync(legacyPath)) {
        const legacy = readJsonSafe(legacyPath, null);
        if (legacy && legacy.profiles && !legacy.providers) {
          throw Object.assign(
            new Error(
              `Legacy v1 profiles.json is retired in v1.3. Run "node scripts/install.mjs --target local --migrate-default" to migrate to v2 settings.json.`,
            ),
            { code: 'LEGACY_V1_UNSUPPORTED' },
          );
        }
      }
      this.filePath = settingsPath;
    }
    this._mtimeMs = -1;
    this._rawConfig = null;
    this._discoveredByGateway = new Map(); // cacheKey `${baseUrl}\0${resolvedToken}` -> { at, models: [] }
    this._inFlightDiscover = new Map();
    this.ensureInitialized();
  }

  ensureInitialized() {
    if (!existsSync(this.filePath)) {
      withFileLock(`${this.filePath}.lock`, () => {
        if (!existsSync(this.filePath)) {
          atomicWriteJson(this.filePath, DEFAULT_SETTINGS_CONFIG, { restrict: true });
        }
      });
    }
    this.reloadIfChanged(true);
  }

  _withWriteLock(fn) {
    return withFileLock(`${this.filePath}.lock`, () => {
      this.reloadIfChanged(true);
      return fn();
    });
  }

  reloadIfChanged(force = false) {
    // If constructed without explicit path and settings.json appeared, prefer settings.json
    if (!this._explicitPath) {
      const settingsPath = getSettingsPath();
      if (this.filePath !== settingsPath && existsSync(settingsPath)) {
        this.filePath = settingsPath;
        this._mtimeMs = -1;
      }
    }
    const mtime = statMtimeMs(this.filePath);
    if (!force && this._rawConfig && mtime === this._mtimeMs) return;

    if (existsSync(this.filePath)) {
      let rawText;
      try {
        rawText = readFileSync(this.filePath, 'utf-8').trim();
      } catch (err) {
        throw Object.assign(
          new Error(`Failed to read settings file (${err.message}): ${this.filePath}`),
          { code: 'SETTINGS_CORRUPTED' },
        );
      }
      if (!rawText) {
        throw Object.assign(
          new Error(`Settings file is corrupted (empty): ${this.filePath}`),
          { code: 'SETTINGS_CORRUPTED' },
        );
      }
      let loaded;
      try {
        loaded = JSON.parse(rawText);
      } catch (err) {
        throw Object.assign(
          new Error(`Settings file is corrupted (${err.message}): ${this.filePath}`),
          { code: 'SETTINGS_CORRUPTED' },
        );
      }
      if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
        throw Object.assign(
          new Error(`Settings file has invalid schema (expected object): ${this.filePath}`),
          { code: 'SETTINGS_CORRUPTED' },
        );
      }
      if (!loaded.providers || typeof loaded.providers !== 'object' || Array.isArray(loaded.providers)) {
        if (loaded.profiles && typeof loaded.profiles === 'object') {
          throw Object.assign(
            new Error(
              `Legacy v1 profiles format is retired in v1.3: ${this.filePath}. Run "node scripts/install.mjs --target local --migrate-default" to migrate to v2 settings.json.`,
            ),
            { code: 'LEGACY_V1_UNSUPPORTED' },
          );
        }
        throw Object.assign(
          new Error(`Settings file has invalid schema (missing providers): ${this.filePath}`),
          { code: 'SETTINGS_CORRUPTED' },
        );
      }
      this._rawConfig = loaded;
      this._mtimeMs = mtime;
    } else if (!this._rawConfig) {
      this._rawConfig = structuredClone(DEFAULT_SETTINGS_CONFIG);
      this._mtimeMs = mtime;
    }
  }

  _isV2() {
    return true;
  }

  getRawConfig() {
    this.reloadIfChanged();
    return structuredClone(this._rawConfig);
  }

  getDefaults() {
    this.reloadIfChanged();
    return {
      ...DEFAULT_SETTINGS_CONFIG.defaults,
      ...(this._rawConfig?.defaults || {}),
    };
  }

  getPricingTable() {
    this.reloadIfChanged();
    const raw = this._rawConfig?.pricing;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? structuredClone(raw) : {};
  }

  getModelPricing(providerKey, model) {
    const table = this.getPricingTable();
    const prov = String(providerKey || '').trim();
    const mod = String(model || '').trim();
    const candidates = [
      prov && mod ? `${prov}::${mod}` : null,
      mod || null,
      prov ? `${prov}::*` : null,
      '*',
    ].filter(Boolean);
    for (const key of candidates) {
      const entry = table[key];
      if (!entry || typeof entry !== 'object') continue;
      const inputPer1M = Number(entry.inputPer1M);
      const outputPer1M = Number(entry.outputPer1M);
      if (Number.isFinite(inputPer1M) && inputPer1M >= 0 && Number.isFinite(outputPer1M) && outputPer1M >= 0) {
        return { key, inputPer1M, outputPer1M };
      }
    }
    return null;
  }

  calculateTokenCost(providerKey, model, promptTokens = 0, completionTokens = 0) {
    const p = this.getModelPricing(providerKey, model);
    if (!p) return { costUsd: 0, priced: false };
    const inTok = Math.max(0, Number(promptTokens) || 0);
    const outTok = Math.max(0, Number(completionTokens) || 0);
    const rawUsd = (inTok / 1_000_000) * p.inputPer1M + (outTok / 1_000_000) * p.outputPer1M;
    return { costUsd: Number(rawUsd.toFixed(8)), priced: true };
  }

  getConfiguredEnvVars() {
    this.reloadIfChanged();
    const vars = new Set();
    for (const p of Object.values(this._rawConfig?.providers || {})) {
      if (typeof p?.envVar === 'string' && p.envVar.trim()) {
        vars.add(p.envVar.trim());
      }
      if (typeof p?.apiKey === 'string') {
        for (const m of p.apiKey.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
          vars.add(m[1]);
        }
      }
    }
    for (const prof of Object.values(this._rawConfig?.profiles || {})) {
      if (typeof prof?.apiKey === 'string') {
        for (const m of prof.apiKey.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
          vars.add(m[1]);
        }
      }
    }
    return [...vars];
  }

  getKnownSecrets() {
    this.reloadIfChanged();
    const secrets = new Set();
    const extractUrlSecrets = (rawUrl) => {
      if (typeof rawUrl !== 'string' || !rawUrl) return;
      try {
        const u = new URL(rawUrl);
        if (u.password) {
          secrets.add(u.password);
          try {
            const dec = decodeURIComponent(u.password);
            if (dec) secrets.add(dec);
          } catch { /* ignore */ }
        }
        for (const [k, v] of u.searchParams.entries()) {
          if (v && /^(?:key|api[_-]?key|apikey|x-api-key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth|auth[_-]?token|sig|signature|secret|client[_-]?secret|password|passwd|pwd|credential|credentials|session|session[_-]?id|sas|sv|se|sp|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential)$/i.test(k)) {
            secrets.add(v);
            try {
              const dec = decodeURIComponent(v);
              if (dec) secrets.add(dec);
            } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    };
    for (const p of Object.values(this.listProviders({ expandEnv: true }))) {
      if (p.apiKey) secrets.add(p.apiKey);
      if (p.rawApiKey && !p.rawApiKey.startsWith('${')) secrets.add(p.rawApiKey);
      extractUrlSecrets(p.baseUrl);
    }
    for (const p of Object.values(this.listProfiles({ expandEnv: true }))) {
      if (p.apiKey) secrets.add(p.apiKey);
      extractUrlSecrets(p.baseUrl);
    }
    return [...secrets];
  }

  getMaskedSettings() {
    this.reloadIfChanged();
    const secrets = this.getKnownSecrets();
    const raw = structuredClone(this._rawConfig || DEFAULT_SETTINGS_CONFIG);
    if (raw.providers && typeof raw.providers === 'object') {
      const masked = {};
      for (const [k, p] of Object.entries(raw.providers)) {
        if (!p || typeof p !== 'object') continue;
        const auth = resolveProviderAuth(p, { expandEnv: false });
        masked[k] = {
          name: String(p.name || k),
          baseUrl: sanitizeUrl(normalizeBaseUrl(p.baseUrl), secrets),
          authType: auth.authType,
          envVar: auth.envVar,
          hasApiKey: auth.authType === 'api_key' ? Boolean(auth.apiKey) : (auth.authType === 'env' ? Boolean(auth.envVar) : false),
        };
      }
      raw.providers = masked;
    }
    if (raw.profiles && typeof raw.profiles === 'object') {
      for (const p of Object.values(raw.profiles)) {
        if (p && typeof p === 'object') {
          if (p.apiKey) p.apiKey = '[REDACTED]';
          if (p.baseUrl) p.baseUrl = sanitizeUrl(normalizeBaseUrl(p.baseUrl), secrets);
        }
      }
    }
    if (raw.pricing && typeof raw.pricing === 'object') {
      raw.pricing = this.getPricingTable();
    }
    return redactObject(raw, secrets);
  }

  listProviders({ expandEnv = true } = {}) {
    this.reloadIfChanged();
    const raw = this._rawConfig.providers || {};
    const out = {};
    for (const [key, p] of Object.entries(raw)) {
      if (!p || typeof p !== 'object') continue;
      const auth = resolveProviderAuth(p, { expandEnv });
      out[key] = {
        key,
        name: String(p.name || key),
        baseUrl: normalizeBaseUrl(p.baseUrl),
        authType: auth.authType,
        apiKey: auth.resolvedToken,
        rawApiKey: auth.apiKey,
        envVar: auth.envVar,
        hasApiKey: auth.authType === 'api_key' ? Boolean(auth.apiKey) : (auth.authType === 'env' ? Boolean(auth.envVar) : false),
      };
    }
    return out;
  }

  getActiveProviderKey() {
    this.reloadIfChanged();
    const providers = this.listProviders({ expandEnv: false });
    const active = this._rawConfig?.activeProvider;
    if (active && Object.hasOwn(providers, active)) return active;
    return Object.keys(providers)[0] || 'magpie';
  }

  getDefaultModel() {
    this.reloadIfChanged();
    return String(this._rawConfig?.defaultModel || DEFAULT_SETTINGS_CONFIG.defaultModel);
  }

  getDefaultProfileName() {
    return this.getDefaultModel();
  }

  listProfiles({ expandEnv = true } = {}) {
    this.reloadIfChanged();
    const providers = this.listProviders({ expandEnv });
    const activeKey = this.getActiveProviderKey();
    const activeProv = (activeKey && Object.hasOwn(providers, activeKey) ? providers[activeKey] : null) || Object.values(providers)[0];
    const defModel = this.getDefaultModel();
    if (!activeProv) return {};
    return {
      [defModel]: {
        key: defModel,
        model: defModel,
        displayName: defModel,
        baseUrl: activeProv.baseUrl,
        apiKey: activeProv.apiKey,
        reasoningEffort: this._rawConfig?.reasoningEffort || 'auto',
      },
    };
  }

  _getGatewayCacheForProvider(providerKey = null) {
    const providers = this.listProviders({ expandEnv: true });
    const activeKey = this.getActiveProviderKey();
    const targetKey = providerKey || activeKey;
    const prov = (targetKey && Object.hasOwn(providers, targetKey) ? providers[targetKey] : null)
      || (!providerKey ? Object.values(providers)[0] : null);
    if (!prov || !prov.baseUrl) return null;
    return this._discoveredByGateway.get(`${prov.baseUrl}\0${prov.apiKey}`) || null;
  }

  _isKnownLiteralModelId(candidate, providerKey = null) {
    if (!candidate) return false;
    if (this._rawConfig?.profiles?.[candidate]) return true;
    const lower = candidate.toLowerCase();
    const lastColon = candidate.lastIndexOf(':');
    const tail = lastColon > 0 ? candidate.slice(lastColon + 1).trim().toLowerCase() : '';
    const tailIsEffort = Boolean(tail) && (VALID_EFFORTS.has(tail) || tail === 'auto');

    if (providerKey || tailIsEffort) {
      const cache = this._getGatewayCacheForProvider(providerKey);
      if (cache?.models?.some((m) => m && typeof m.id === 'string' && (m.id === candidate || m.id.toLowerCase() === lower))) {
        return true;
      }
    } else {
      for (const cache of this._discoveredByGateway.values()) {
        if (cache?.models?.some((m) => m && typeof m.id === 'string' && (m.id === candidate || m.id.toLowerCase() === lower))) {
          return true;
        }
      }
    }

    if (!tailIsEffort) {
      const activeKey = this.getActiveProviderKey();
      if ((!providerKey || providerKey === activeKey) && this._rawConfig?.defaultModel === candidate) {
        return true;
      }
      const rawModels = this._rawConfig?.models;
      if (rawModels && typeof rawModels === 'object' && !Array.isArray(rawModels)) {
        if (Object.hasOwn(rawModels, candidate)) return true;
        const effProv = providerKey || activeKey;
        if (effProv && Object.hasOwn(rawModels, `${effProv}::${candidate}`)) return true;
      }
    }
    return false;
  }

  _splitEffortSuffix(raw, providerKey = null) {
    if (!raw || this._isKnownLiteralModelId(raw, providerKey)) {
      return { model: raw, effortOverride: null };
    }
    const lastColon = raw.lastIndexOf(':');
    if (lastColon >= 0) {
      const suffix = raw.slice(lastColon + 1).trim();
      if (lastColon === 0 || !suffix) {
        throw new Error(
          `Invalid reasoning effort suffix ":${suffix}" in model "${raw}". Expected one of: auto, off, none, minimal, low, medium, high, xhigh, max (or a literal model ID in the discovered catalog).`,
        );
      }
      const maybeEffort = suffix.toLowerCase();
      if (VALID_EFFORTS.has(maybeEffort) || maybeEffort === 'auto') {
        return { model: raw.slice(0, lastColon).trim(), effortOverride: maybeEffort };
      }
      const cache = this._getGatewayCacheForProvider(providerKey);
      if (!Array.isArray(cache?.models) || cache.models.length === 0) {
        return { model: raw, effortOverride: null };
      }
      throw new Error(
        `Invalid reasoning effort suffix ":${suffix}" in model "${raw}". Expected one of: auto, off, none, minimal, low, medium, high, xhigh, max (or a literal model ID in the discovered catalog).`,
      );
    }
    return { model: raw, effortOverride: null };
  }

  resolve(spec, { providerKey: explicitProviderKey = null } = {}) {
    this.reloadIfChanged();
    const defaults = this.getDefaults();

    let raw = typeof spec === 'string' ? spec.trim() : '';
    let effortOverride = null;
    let providerOverride = explicitProviderKey ? String(explicitProviderKey).trim() : null;

    if (raw.includes('::')) {
      const idx = raw.indexOf('::');
      providerOverride = raw.slice(0, idx).trim();
      raw = raw.slice(idx + 2).trim();
    } else if (/^provider:([^/]+)\/(.+)$/i.test(raw)) {
      const m = raw.match(/^provider:([^/]+)\/(.+)$/i);
      providerOverride = m[1].trim();
      raw = m[2].trim();
    }

    if (raw) {
      const parsed = this._splitEffortSuffix(raw, providerOverride);
      raw = parsed.model;
      effortOverride = parsed.effortOverride;
    }

    if (raw) {
      validateModelId(raw);
    }

    if (this._isV2()) {
      const providers = this.listProviders({ expandEnv: true });
      const activeKey = this.getActiveProviderKey();
      if (providerOverride && !Object.hasOwn(providers, providerOverride)) {
        throw new Error(`Unknown provider "${providerOverride}".`);
      }
      const targetProv = providerOverride
        ? providers[providerOverride]
        : ((activeKey && Object.hasOwn(providers, activeKey) ? providers[activeKey] : null) || Object.values(providers)[0]);
      if (!targetProv || !targetProv.baseUrl) {
        throw new Error('No API provider configured.');
      }

      const targetModel = validateModelId(raw || this.getDefaultModel());
      let chosenProv = targetProv;
      if (!providerOverride && raw) {
        const activeCache = this._discoveredByGateway.get(`${targetProv.baseUrl}\0${targetProv.apiKey}`);
        const onActive = activeCache?.models?.some((m) => m.id === raw);
        if (!onActive) {
          let foundElsewhere = false;
          for (const p of Object.values(providers)) {
            const c = this._discoveredByGateway.get(`${p.baseUrl}\0${p.apiKey}`);
            if (c?.models?.some((m) => m.id === raw)) {
              chosenProv = p;
              foundElsewhere = true;
              break;
            }
          }
          // R3 #22: Reject unknown provider prefixes even on cold start when catalog cache is empty (M-17)
          if (!foundElsewhere && raw.includes('/') && raw !== this.getDefaultModel()) {
            const prefix = raw.split('/')[0];
            const knownPrefixes = new Set();
            const defModel = this.getDefaultModel();
            if (typeof defModel === 'string' && defModel.includes('/')) {
              knownPrefixes.add(defModel.split('/')[0]);
            }
            if (typeof targetProv.defaultModel === 'string' && targetProv.defaultModel.includes('/')) {
              knownPrefixes.add(targetProv.defaultModel.split('/')[0]);
            }
            for (const m of activeCache?.models || []) {
              if (typeof m?.id === 'string' && m.id.includes('/')) {
                knownPrefixes.add(m.id.split('/')[0]);
              }
            }
            if (knownPrefixes.size > 0 && !knownPrefixes.has(prefix)) {
              throw new Error(`Unknown provider prefix or undiscovered model "${raw}" on active provider "${activeKey}".`);
            }
          }
        }
      }

      const cache = this._discoveredByGateway.get(`${chosenProv.baseUrl}\0${chosenProv.apiKey}`);
      const meta = cache?.models?.find((m) => m.id === targetModel || m.id.toLowerCase() === targetModel.toLowerCase());
      const resolvedModel = meta?.id || targetModel;

      const rawProv = (this._rawConfig?.providers && Object.hasOwn(this._rawConfig.providers, chosenProv.key))
        ? this._rawConfig.providers[chosenProv.key]
        : {};
      const modelOverride = this.getMergedModelOverride(chosenProv.key, resolvedModel);
      const effectiveEffort = effortOverride || this.getEffectiveReasoningEffort(chosenProv.key, resolvedModel);
      // P1-8: Preserve :off and :none so wire-level reasoning_effort can explicitly disable reasoning
      const wireEffort = effectiveEffort && effectiveEffort !== 'auto' ? effectiveEffort : null;

      const rawFallback = Array.isArray(modelOverride.fallback)
        ? modelOverride.fallback
        : (Array.isArray(rawProv.fallback)
            ? rawProv.fallback
            : (Array.isArray(defaults.fallback) ? defaults.fallback : null));
      const fallback = rawFallback
        ? rawFallback.map((x) => String(x || '').trim()).filter(Boolean)
        : null;

      const rawCw = modelOverride.contextWindow ?? rawProv.contextWindow ?? meta?.context_window ?? defaults.contextWindow;
      const contextWindow = Number.isFinite(Number(rawCw)) && Number(rawCw) > 0 ? Number(rawCw) : null;

      return {
        ...defaults,
        key: resolvedModel,
        spec: resolvedModel,
        providerKey: chosenProv.key,
        displayName: meta?.display_name || resolvedModel,
        baseUrl: chosenProv.baseUrl,
        apiKey: chosenProv.apiKey || '',
        model: resolvedModel,
        effectiveEffort: effectiveEffort || 'auto',
        explicitEffort: Boolean(effortOverride),
        ...(wireEffort ? { reasoningEffort: wireEffort } : {}),
        ...(fallback && fallback.length > 0 ? { fallback } : {}),
        ...(contextWindow ? { contextWindow } : {}),
      };
    }

    throw new Error(`Legacy v1 profiles format is retired; migrate to v2 settings.json.`);
  }

  _lookupModelOverride(rawModels, targetKey) {
    if (!targetKey || !rawModels || typeof rawModels !== 'object' || Array.isArray(rawModels)) return {};
    if (Object.hasOwn(rawModels, targetKey)) {
      const v = rawModels[targetKey];
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    }
    const lower = targetKey.toLowerCase();
    for (const k of Object.keys(rawModels)) {
      if (k.toLowerCase() === lower && Object.hasOwn(rawModels, k)) {
        const v = rawModels[k];
        return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
      }
    }
    return {};
  }

  getMergedModelOverride(providerKey, modelId) {
    this.reloadIfChanged();
    const rawModels = this._rawConfig?.models;
    if (!rawModels || typeof rawModels !== 'object' || Array.isArray(rawModels)) return {};
    const mod = String(modelId || '').trim();
    const prov = String(providerKey || '').trim();
    const baseOverride = this._lookupModelOverride(rawModels, mod);
    const scopedKey = prov && mod ? `${prov}::${mod}` : '';
    const scopedOverride = this._lookupModelOverride(rawModels, scopedKey);
    const merged = { ...baseOverride, ...scopedOverride };
    const scopedEff = normalizeOptEffort(scopedOverride.reasoningEffort);
    const baseEff = normalizeOptEffort(baseOverride.reasoningEffort);
    if (scopedEff) merged.reasoningEffort = scopedEff;
    else if (baseEff) merged.reasoningEffort = baseEff;
    else delete merged.reasoningEffort;
    return merged;
  }

  getEffectiveReasoningEffort(providerKey, modelId) {
    this.reloadIfChanged();
    const prov = String(providerKey || '').trim();
    const rawProv = (this._rawConfig?.providers && prov && Object.hasOwn(this._rawConfig.providers, prov))
      ? this._rawConfig.providers[prov]
      : {};
    const modelOverride = this.getMergedModelOverride(prov, modelId);
    const modelEffort = normalizeOptEffort(modelOverride.reasoningEffort);
    const provEffort = normalizeOptEffort(rawProv.reasoningEffort);
    const globalEffort = normalizeOptEffort(this._rawConfig?.reasoningEffort);
    return modelEffort || provEffort || globalEffort || 'auto';
  }

  async _fetchModelsForProvider(prov) {
    const baseUrl = normalizeBaseUrl(prov.baseUrl);
    if (!baseUrl) return { ok: false, status: 0, models: [], error: 'Missing baseUrl', durationMs: 0 };
    try {
      validateProviderBaseUrl(baseUrl);
    } catch (err) {
      return { ok: false, status: 0, models: [], error: err.message, durationMs: 0 };
    }

    const headers = {};
    if (prov.apiKey) {
      headers.Authorization = `Bearer ${prov.apiKey}`;
    } else if (prov.authType === 'env' && prov.envVar) {
      return {
        ok: false,
        status: 0,
        models: [],
        error: `Environment variable "${prov.envVar}" is not set`,
        durationMs: 0,
      };
    }

    const started = Date.now();
    try {
      const modelsUrl = buildEndpointUrl(baseUrl, '/models');
      let resp = await safeFetch(modelsUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(4500),
      });
      const parsedBase = new URL(baseUrl);
      if (resp.status === 404 && !parsedBase.pathname.replace(/\/+$/, '').endsWith('/v1')) {
        const v1FallbackUrl = buildEndpointUrl(baseUrl, '/v1/models');
        resp = await safeFetch(v1FallbackUrl, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(4500),
        });
      }
      if (!resp.ok) {
        const errBody = await readBodyTextLimited(resp, 64 * 1024).catch(() => '');
        const safeErr = redactSecrets(errBody, this.getKnownSecrets());
        return {
          ok: false,
          status: resp.status,
          models: [],
          error: `HTTP ${resp.status}${safeErr ? `: ${safeErr.slice(0, 120)}` : ''}`,
          durationMs: Date.now() - started,
        };
      }
      const rawText = await readBodyTextLimited(resp, 4 * 1024 * 1024);
      let json;
      try {
        json = JSON.parse(rawText);
      } catch (parseErr) {
        return {
          ok: false,
          status: resp.status,
          models: [],
          error: `Invalid JSON: ${redactSecrets(parseErr.message, this.getKnownSecrets())}`,
          durationMs: Date.now() - started,
        };
      }
      const rawList = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
      // Sanitize model records so malformed entries cannot poison cache/resolve (M-18)
      const models = rawList
        .filter((m) => m && typeof m === 'object' && typeof m.id === 'string' && m.id.trim().length > 0)
        .map((m) => ({
          id: m.id.trim(),
          display_name: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : m.id.trim(),
          reasoning_levels: Array.isArray(m.reasoning_levels) ? m.reasoning_levels.filter((x) => typeof x === 'string') : [],
          context_window: Number(m.context_window || m.context_length) || null,
          owned_by: typeof m.owned_by === 'string' ? m.owned_by : null,
        }));
      return {
        ok: true,
        status: resp.status,
        models,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        models: [],
        error: redactSecrets(err instanceof Error ? err.message : String(err), this.getKnownSecrets()),
        durationMs: Date.now() - started,
      };
    }
  }

  async _discoverGatewayCached(cacheKey, prov) {
    let inflight = this._inFlightDiscover.get(cacheKey);
    if (!inflight) {
      inflight = this._fetchModelsForProvider(prov).finally(() => {
        if (this._inFlightDiscover.get(cacheKey) === inflight) {
          this._inFlightDiscover.delete(cacheKey);
        }
      });
      this._inFlightDiscover.set(cacheKey, inflight);
    }
    return inflight;
  }

  async discoverModels({ force = false } = {}) {
    this.reloadIfChanged();
    const now = Date.now();
    const gatewayErrors = {};

    const providers = this.listProviders({ expandEnv: true });
    const activeKey = this.getActiveProviderKey();
    const defaultModel = this.getDefaultModel();

    await Promise.all(
      Object.values(providers).map(async (prov) => {
        if (!prov.baseUrl) return;
        const cacheKey = `${prov.baseUrl}\0${prov.apiKey}`;
        const cached = this._discoveredByGateway.get(cacheKey);
        if (!force && cached && now - cached.at < 30000) return;

        const res = await this._discoverGatewayCached(cacheKey, prov);
        if (res.ok) {
          this._discoveredByGateway.set(cacheKey, { at: Date.now(), models: res.models });
        } else {
          // Retain last known good cache on transient failure (M-26)
          gatewayErrors[prov.key] = res.error;
        }
      }),
    );

    const catalog = [];
    const activeModels = [];
    const seen = new Set();
    const orderedProviders = [
      ...(activeKey && Object.hasOwn(providers, activeKey) ? [providers[activeKey]] : []),
      ...Object.values(providers).filter((p) => p.key !== activeKey),
    ];

    const secrets = this.getKnownSecrets();
    for (const prov of orderedProviders) {
      const cache = this._discoveredByGateway.get(`${prov.baseUrl}\0${prov.apiKey}`);
      for (const m of cache?.models || []) {
        if (!m || typeof m.id !== 'string') continue;
        const dedup = `${prov.key}\0${m.id}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        const isDef = prov.key === activeKey && m.id === defaultModel;
        const rawCw = m.context_window ?? m.context_length;
        const parsedCw = (typeof rawCw === 'number' || (typeof rawCw === 'string' && rawCw.trim() !== ''))
          ? Number(rawCw)
          : NaN;
        const safeContextWindow = Number.isFinite(parsedCw) && parsedCw > 0 ? Math.floor(parsedCw) : null;
        const item = {
          id: m.id,
          model: m.id,
          displayName: m.display_name || m.id,
          baseUrl: sanitizeUrl(prov.baseUrl, secrets),
          providerKey: prov.key,
          providerName: prov.name,
          reasoningLevels: Array.isArray(m.reasoning_levels) ? m.reasoning_levels : [],
          contextWindow: safeContextWindow,
          ownedBy: m.owned_by || null,
          isDefault: isDef,
          source: 'api',
        };
        catalog.push(item);
        if (prov.key === activeKey) {
          activeModels.push(item);
        }
      }
    }

    const maskedProviders = Object.values(this.listProviders({ expandEnv: false })).map((p) => ({
      key: p.key,
      name: p.name,
      baseUrl: sanitizeUrl(p.baseUrl, secrets),
      authType: p.authType,
      envVar: p.envVar,
      hasApiKey: p.hasApiKey,
    }));

    return {
      schemaVersion: 2,
      version: 2,
      activeProvider: activeKey,
      defaultProfile: defaultModel,
      defaultModel,
      reasoningEffort: this._rawConfig?.reasoningEffort || 'auto',
      profilesPath: this.filePath,
      providers: maskedProviders,
      activeModels,
      catalog,
      gatewayErrors: redactObject(gatewayErrors, secrets),
    };
  }

  async checkAllProvidersStatus() {
    this.reloadIfChanged();
    const providers = this.listProviders({ expandEnv: true });
    const entries = await Promise.all(
      Object.values(providers).map(async (prov) => {
        const res = await this._fetchModelsForProvider(prov);
        const cacheKey = `${prov.baseUrl}\0${prov.apiKey}`;
        if (res.ok) {
          this._discoveredByGateway.set(cacheKey, { at: Date.now(), models: res.models });
        }
        return [
          prov.key,
          {
            ok: res.ok,
            status: res.status,
            durationMs: res.durationMs,
            modelCount: res.models.length,
            ...(res.error ? { error: res.error } : {}),
          },
        ];
      }),
    );
    return Object.fromEntries(entries);
  }

  async testProvider(keyOrInline) {
    this.reloadIfChanged();
    let target;
    if (typeof keyOrInline === 'string') {
      const providers = this.listProviders({ expandEnv: true });
      target = Object.hasOwn(providers, keyOrInline) ? providers[keyOrInline] : null;
      if (!target) throw new Error(`Provider "${keyOrInline}" not found.`);
    } else if (keyOrInline && typeof keyOrInline === 'object') {
      if (
        keyOrInline.authType === 'env' ||
        Boolean(keyOrInline.envVar) ||
        (typeof keyOrInline.apiKey === 'string' && keyOrInline.apiKey.includes('${'))
      ) {
        throw new Error('Inline provider test forbids env authentication; save the provider first and test by key.');
      }
      const inlineUrl = normalizeBaseUrl(keyOrInline.baseUrl);
      validateProviderBaseUrl(inlineUrl);
      const configured = this.listProviders({ expandEnv: false });
      const matchesConfigured = Object.values(configured).some(
        (p) => normalizeBaseUrl(p.baseUrl) === inlineUrl,
      );
      if (!matchesConfigured) {
        throw new Error('Inline provider test baseUrl must match an already configured provider.');
      }
      const auth = resolveProviderAuth(keyOrInline, { expandEnv: false });
      target = {
        baseUrl: inlineUrl,
        authType: auth.authType,
        apiKey: auth.resolvedToken,
        envVar: '',
      };
    } else {
      throw new Error('Invalid provider test target.');
    }
    const res = await this._fetchModelsForProvider(target);
    return {
      ok: res.ok,
      status: res.status,
      durationMs: res.durationMs,
      modelCount: res.models.length,
      ...(res.error ? { error: res.error } : {}),
    };
  }

  setDefault(spec, opts = {}) {
    return this._withWriteLock(() => {
      const raw = this.getRawConfig();
      let nextModel = String(spec || '').trim();
      let nextProvider = opts.providerKey || raw.activeProvider;
      if (nextModel.includes('::')) {
        const idx = nextModel.indexOf('::');
        const parsedProvider = nextModel.slice(0, idx).trim();
        if (!parsedProvider) {
          throw new Error(`Invalid provider in model spec "${spec}".`);
        }
        nextProvider = parsedProvider;
        nextModel = nextModel.slice(idx + 2).trim();
      }
      if (nextModel) {
        nextModel = validateModelId(nextModel);
        this._splitEffortSuffix(nextModel, nextProvider);
      } else if (raw.defaultModel) {
        validateModelId(String(raw.defaultModel));
      }
      if (nextProvider) {
        if (!raw.providers || !Object.hasOwn(raw.providers, nextProvider)) {
          throw new Error(`Provider "${nextProvider}" not found.`);
        }
        raw.activeProvider = nextProvider;
      }
      if (nextModel) {
        raw.defaultModel = nextModel;
      }
      if (opts.reasoningEffort !== undefined) {
        const cleanEffort = String(opts.reasoningEffort || '').trim().toLowerCase();
        if (!cleanEffort || cleanEffort === 'auto') {
          delete raw.reasoningEffort;
        } else if (VALID_EFFORTS.has(cleanEffort)) {
          raw.reasoningEffort = cleanEffort;
        } else {
          throw new Error(`Invalid reasoningEffort "${opts.reasoningEffort}".`);
        }
      }
      raw.schemaVersion = 2;
      atomicWriteJson(this.filePath, raw, { restrict: true });
      this.reloadIfChanged(true);
      const resolved = stripResolvedSecrets(
        this.resolve(`${raw.activeProvider}::${raw.defaultModel}`),
        this.getKnownSecrets(),
      );
      return {
        schemaVersion: 2,
        activeProvider: raw.activeProvider,
        defaultProfile: raw.defaultModel,
        defaultModel: raw.defaultModel,
        reasoningEffort: raw.reasoningEffort || 'auto',
        resolved,
      };
    });
  }

  setReasoningEffort(effort) {
    return this._withWriteLock(() => {
      const clean = String(effort || '').trim().toLowerCase();
      const raw = this.getRawConfig();
      if (!clean || clean === 'auto') {
        delete raw.reasoningEffort;
      } else if (VALID_EFFORTS.has(clean)) {
        raw.reasoningEffort = clean;
      } else {
        throw new Error(`Invalid reasoningEffort "${effort}".`);
      }
      atomicWriteJson(this.filePath, raw, { restrict: true });
      this.reloadIfChanged(true);
      return { reasoningEffort: raw.reasoningEffort || 'auto' };
    });
  }

  upsertProvider(keyOrNull, data = {}) {
    return this._withWriteLock(() => {
      const raw = this.getRawConfig();
      if (!raw.providers || typeof raw.providers !== 'object') {
        raw.schemaVersion = 2;
        raw.providers = {};
        raw.defaultModel = raw.defaultModel || this.getDefaultModel();
      }

      const name = String(data.name || '').trim();
      if (!name && !keyOrNull) {
        throw new Error('Provider name is required.');
      }

      const cleanKey = keyOrNull && String(keyOrNull).trim()
        ? String(keyOrNull).trim()
        : slugifyProviderName(name, raw.providers);

      if (
        cleanKey === '__proto__' ||
        cleanKey === 'constructor' ||
        cleanKey === 'prototype' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(cleanKey)
      ) {
        throw new Error(`Invalid provider key "${cleanKey}".`);
      }

      const cleanUrl = normalizeBaseUrl(data.baseUrl);
      validateProviderBaseUrl(cleanUrl);

      const prev = Object.hasOwn(raw.providers, cleanKey) ? raw.providers[cleanKey] : undefined;

      const authType = VALID_AUTH_TYPES.has(data.authType)
        ? data.authType
        : (data.envVar ? 'env' : (data.apiKey ? 'api_key' : 'none'));

      let nextApiKey = '';
      let nextEnvVar = '';
      if (authType === 'api_key') {
        nextApiKey = data.apiKey !== undefined
          ? String(data.apiKey).trim()
          : (prev?.authType === 'api_key' ? (prev.apiKey || '') : '');
        if (!nextApiKey) {
          throw new Error('API key is required when authentication is set to API Key.');
        }
      } else if (authType === 'env') {
        nextEnvVar = String(data.envVar || '').trim();
        if (!nextEnvVar || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(nextEnvVar)) {
          throw new Error('Valid environment variable name (e.g. OPENAI_API_KEY) is required.');
        }
      }

      const nextFallback = data.fallback !== undefined
        ? (Array.isArray(data.fallback) ? data.fallback.map((x) => String(x || '').trim()).filter(Boolean) : undefined)
        : prev?.fallback;
      const nextCw = data.contextWindow !== undefined
        ? (Number.isFinite(Number(data.contextWindow)) && Number(data.contextWindow) > 0 ? Number(data.contextWindow) : undefined)
        : prev?.contextWindow;

      let cleanDefaultModel = null;
      if (data.defaultModel !== undefined && data.defaultModel !== null && String(data.defaultModel).trim() !== '') {
        cleanDefaultModel = validateModelId(String(data.defaultModel).trim());
      }

      // Evict stale discovery cache only AFTER all validation passes
      if (prev?.baseUrl) {
        const oldUrl = normalizeBaseUrl(prev.baseUrl);
        for (const ck of [...this._discoveredByGateway.keys()]) {
          if (ck.startsWith(`${oldUrl}\0`)) this._discoveredByGateway.delete(ck);
        }
      }
      for (const ck of [...this._discoveredByGateway.keys()]) {
        if (ck.startsWith(`${cleanUrl}\0`)) this._discoveredByGateway.delete(ck);
      }

      raw.providers[cleanKey] = {
        name: name || prev?.name || cleanKey,
        baseUrl: cleanUrl,
        authType,
        apiKey: nextApiKey,
        envVar: nextEnvVar,
        ...(Array.isArray(nextFallback) && nextFallback.length > 0 ? { fallback: nextFallback } : {}),
        ...(Number.isFinite(Number(nextCw)) && Number(nextCw) > 0 ? { contextWindow: Number(nextCw) } : {}),
      };

      if (data.setActive !== false || Object.keys(raw.providers).length === 1) {
        raw.activeProvider = cleanKey;
      }
      if (cleanDefaultModel) {
        raw.defaultModel = cleanDefaultModel;
      }
      if (data.reasoningEffort !== undefined) {
        const cleanEffort = String(data.reasoningEffort || '').trim().toLowerCase();
        if (!cleanEffort || cleanEffort === 'auto') {
          delete raw.reasoningEffort;
        } else if (VALID_EFFORTS.has(cleanEffort)) {
          raw.reasoningEffort = cleanEffort;
        } else {
          throw new Error(`Invalid reasoningEffort "${data.reasoningEffort}".`);
        }
      }
      raw.schemaVersion = 2;

      atomicWriteJson(this.filePath, raw, { restrict: true });
      this.reloadIfChanged(true);
      const saved = this.listProviders({ expandEnv: false })[cleanKey];
      const secrets = this.getKnownSecrets();
      return {
        schemaVersion: 2,
        activeProvider: raw.activeProvider,
        defaultModel: raw.defaultModel,
        provider: {
          key: saved.key,
          name: saved.name,
          baseUrl: sanitizeUrl(saved.baseUrl, secrets),
          authType: saved.authType,
          envVar: saved.envVar,
          hasApiKey: saved.hasApiKey,
        },
      };
    });
  }

  setActiveProvider(key) {
    return this._withWriteLock(() => {
      const raw = this.getRawConfig();
      if (!raw.providers || typeof key !== 'string' || !Object.hasOwn(raw.providers, key)) {
        throw new Error(`Provider "${key}" not found.`);
      }
      raw.activeProvider = key;
      atomicWriteJson(this.filePath, raw, { restrict: true });
      this.reloadIfChanged(true);
      return { activeProvider: key, defaultModel: raw.defaultModel };
    });
  }

  deleteProvider(key) {
    return this._withWriteLock(() => {
      const raw = this.getRawConfig();
      if (!raw.providers || typeof key !== 'string' || !Object.hasOwn(raw.providers, key)) {
        throw new Error(`Provider "${key}" not found.`);
      }
      if (Object.keys(raw.providers).length <= 1) {
        throw new Error('Cannot delete the last remaining API provider.');
      }
      const oldUrl = normalizeBaseUrl(raw.providers[key].baseUrl);
      for (const ck of [...this._discoveredByGateway.keys()]) {
        if (ck.startsWith(`${oldUrl}\0`)) this._discoveredByGateway.delete(ck);
      }
      delete raw.providers[key];
      if (raw.activeProvider === key) {
        raw.activeProvider = Object.keys(raw.providers)[0];
      }
      atomicWriteJson(this.filePath, raw, { restrict: true });
      this.reloadIfChanged(true);
      return { deleted: key, activeProvider: raw.activeProvider };
    });
  }

  upsertProfile(key, data) {
    return this.upsertProvider(key, {
      name: data.displayName || data.name || key,
      baseUrl: data.baseUrl,
      authType: data.apiKey ? 'api_key' : 'none',
      apiKey: data.apiKey,
      defaultModel: data.model,
      reasoningEffort: data.reasoningEffort,
      setActive: data.setDefault !== false,
    });
  }

  deleteProfile(key) {
    return this.deleteProvider(key);
  }

  async testProfile(spec, providerKey = null) {
    const fullSpec = providerKey && !String(spec || '').includes('::') ? `${providerKey}::${spec}` : spec;
    const p = this.resolve(fullSpec);
    const headers = { 'Content-Type': 'application/json' };
    if (p.apiKey) headers.Authorization = `Bearer ${p.apiKey}`;
    const started = Date.now();
    try {
      const resp = await safeFetch(buildEndpointUrl(p.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: p.model,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          max_tokens: 8,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const text = await readBodyTextLimited(resp, 1024 * 1024);
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          durationMs: Date.now() - started,
          error: redactSecrets(text.slice(0, 400), this.getKnownSecrets()),
          profile: p.spec,
          model: p.model,
          providerKey: p.providerKey,
        };
      }
      const parsed = JSON.parse(text);
      const reply = parsed?.choices?.[0]?.message?.content ?? '';
      return {
        ok: true,
        status: resp.status,
        durationMs: Date.now() - started,
        reply: String(reply).slice(0, 80),
        profile: p.spec,
        model: p.model,
        providerKey: p.providerKey,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        durationMs: Date.now() - started,
        error: redactSecrets(err instanceof Error ? err.message : String(err), this.getKnownSecrets()),
        profile: p.spec,
        model: p.model,
        providerKey: p.providerKey,
      };
    }
  }
}

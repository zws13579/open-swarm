import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const IS_WINDOWS = process.platform === 'win32';
export const IS_LINUX = process.platform === 'linux';

let cachedShell = null;

export function detectShell() {
  if (cachedShell) return cachedShell;
  if (IS_WINDOWS) {
    const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 3000,
    });
    if (probe.status === 0) {
      cachedShell = { bin: 'pwsh', kind: 'pwsh' };
    } else {
      cachedShell = { bin: 'powershell.exe', kind: 'powershell' };
    }
  } else {
    const bashPath = existsSync('/bin/bash') ? '/bin/bash' : (existsSync('/usr/bin/bash') ? '/usr/bin/bash' : '/bin/sh');
    cachedShell = { bin: bashPath, kind: bashPath.endsWith('bash') ? 'bash' : 'sh' };
  }
  return cachedShell;
}

function normalizeForComparison(p) {
  const norm = resolve(p);
  return IS_WINDOWS ? norm.toLowerCase() : norm;
}

function isWithinNormalized(rootReal, targetReal) {
  const normRoot = normalizeForComparison(rootReal);
  const normTarget = normalizeForComparison(targetReal);
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normTarget.startsWith(prefix);
}

function pathEntryExists(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

const WIN_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

function assertSafePathSegments(relOrTarget) {
  const parts = String(relOrTarget).split(/[/\\]+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg === '.' || seg === '..') continue;
    if (IS_WINDOWS) {
      // Allow leading drive letter `C:` only at segment index 0 of an absolute path
      const isDrive = i === 0 && /^[A-Za-z]:$/.test(seg) && isAbsolute(relOrTarget);
      if (!isDrive) {
        if (seg.includes(':')) {
          throw new Error(`Invalid Windows ADS/colon path segment: "${seg}"`);
        }
        if (WIN_RESERVED_DEVICE_RE.test(seg)) {
          throw new Error(`Invalid Windows reserved device name: "${seg}"`);
        }
        if (/[. ]$/.test(seg)) {
          throw new Error(`Invalid Windows trailing dot/space in path segment: "${seg}"`);
        }
      }
    }
  }
}

function resolvePathThroughSymlinkChain(startPath, maxHops = 40) {
  let current = resolve(startPath);
  for (let hop = 0; hop < maxHops; hop++) {
    // Walk up until an existing component (file, dir, or dangling symlink) is found
    const trailing = [];
    let probe = current;
    while (!pathEntryExists(probe)) {
      const parent = dirname(probe);
      if (parent === probe) break;
      trailing.unshift(probe.slice(parent.length).replace(/^[/\\]+/, ''));
      probe = parent;
    }

    try {
      const realProbe = realpathSync(probe);
      // If `realpathSync(probe)` succeeded, check no unresolved symlinks remain when joined
      return trailing.length > 0 ? join(realProbe, ...trailing) : realProbe;
    } catch {
      const lst = lstatSync(probe);
      if (!lst.isSymbolicLink()) {
        return trailing.length > 0 ? join(resolve(probe), ...trailing) : resolve(probe);
      }
      const linkTarget = readlinkSync(probe);
      const resolvedTarget = isAbsolute(linkTarget)
        ? resolve(linkTarget)
        : resolve(dirname(probe), linkTarget);
      current = trailing.length > 0 ? join(resolvedTarget, ...trailing) : resolvedTarget;
    }
  }
  throw new Error('Too many levels of symbolic links while resolving path.');
}

/**
 * Resolves `targetPath` safely within `workspaceRoot`.
 * Resolves symlinks (including multi-hop chained dangling symlinks via lstatSync + readlinkSync)
 * and rejects traversal or invalid OS special paths (L-13, M-35, L-15).
 */
export function resolveWithinWorkspace(workspaceRoot, targetPath = '.') {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    throw new Error('workspaceRoot is required');
  }
  const rawTarget = typeof targetPath === 'string' && targetPath.trim() ? targetPath.trim() : '.';
  if (/[\x00]/.test(rawTarget)) {
    throw new Error('Invalid path: contains NUL byte');
  }
  assertSafePathSegments(rawTarget);

  let rootReal;
  try {
    rootReal = realpathSync(resolve(workspaceRoot));
  } catch {
    rootReal = resolve(workspaceRoot);
  }

  const candidate = isAbsolute(rawTarget)
    ? resolve(rawTarget)
    : resolve(rootReal, rawTarget);

  const finalPath = resolvePathThroughSymlinkChain(candidate);

  if (!isWithinNormalized(rootReal, finalPath)) {
    throw new Error(`Path escapes workspace root: "${rawTarget}"`);
  }

  // R3 #10: Block hardlinked files (nlink > 1) on BOTH read and write to prevent hardlink escape
  try {
    const lst = lstatSync(finalPath);
    if (lst.isFile() && lst.nlink > 1) {
      throw new Error(`Refusing access to hardlinked file (nlink=${lst.nlink}): "${rawTarget}"`);
    }
  } catch (err) {
    if (err?.message?.includes('hardlinked file')) throw err;
  }

  return {
    root: rootReal,
    absolute: finalPath,
    relative: relative(rootReal, finalPath) || '.',
  };
}

function isProcessGroupAlive(pid) {
  if (!pid || IS_WINDOWS) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function killProcessTree(child) {
  if (!child || !child.pid) return Promise.resolve();
  try {
    if (IS_WINDOWS) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
      return Promise.resolve();
    }
    const pid = child.pid;
    let sentGroupTerm = false;
    try {
      process.kill(-pid, 'SIGTERM');
      sentGroupTerm = true;
    } catch {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
    return new Promise((resolveKill) => {
      let done = false;
      const finishKill = () => {
        if (done) return;
        done = true;
        resolveKill();
      };
      const killTimer = setTimeout(() => {
        if (sentGroupTerm) {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            // ESRCH: process group already exited
          }
        } else if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
        const postKillTimer = setTimeout(finishKill, 25);
        // P2-7: Do NOT unref postKillTimer so standalone ESM top-level await scripts settle cleanly (no exit code 13).
        void postKillTimer;
      }, 400);
      child.once('exit', () => {
        if (!sentGroupTerm || !isProcessGroupAlive(pid)) {
          clearTimeout(killTimer);
          finishKill();
        }
      });
    });
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
    return Promise.resolve();
  }
}

function sliceUtf8Safe(buf, start, end) {
  let s = Math.max(0, start);
  let e = Math.min(buf.length, end);
  // Advance start past any UTF-8 continuation bytes (0x80..0xBF)
  while (s < e && (buf[s] & 0xc0) === 0x80) s++;
  // Trim end if it splits a multi-byte UTF-8 sequence
  if (e < buf.length && e > s) {
    let lead = e - 1;
    while (lead >= s && (buf[lead] & 0xc0) === 0x80) lead--;
    if (lead >= s) {
      const b = buf[lead];
      const seqLen = (b & 0xe0) === 0xc0 ? 2 : (b & 0xf0) === 0xe0 ? 3 : (b & 0xf8) === 0xf0 ? 4 : 1;
      if (lead + seqLen > e) e = lead;
    }
  }
  return buf.subarray(s, e).toString('utf-8');
}

export function truncateOutput(text, maxBytes = 16384) {
  const str = String(text ?? '');
  const buf = Buffer.from(str, 'utf-8');
  if (buf.length <= maxBytes) {
    return { text: str, truncated: false, totalBytes: buf.length };
  }
  const half = Math.max(256, Math.floor((maxBytes - 160) / 2));
  const head = sliceUtf8Safe(buf, 0, half);
  const tail = sliceUtf8Safe(buf, buf.length - half, buf.length);
  const omitted = Math.max(0, buf.length - Buffer.byteLength(head, 'utf-8') - Buffer.byteLength(tail, 'utf-8'));
  return {
    text: `${head}\n\n... [truncated ${omitted} bytes of ${buf.length} total] ...\n\n${tail}`,
    truncated: true,
    totalBytes: buf.length,
  };
}

const SAFE_ENV_EXACT = new Set([
  'PWD', 'OLDPWD', 'PATH', 'HOME', 'USER', 'USERNAME', 'LOGNAME',
  'USERPROFILE', 'HOMEPATH', 'HOMEDRIVE', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE',
  'COMPUTERNAME', 'PUBLIC', 'ALLUSERSPROFILE', 'PSMODULEPATH',
  'TEMP', 'TMP', 'TMPDIR',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER',
  'PROCESSOR_LEVEL', 'PROCESSOR_REVISION',
  'NODE_ENV', 'TERM', 'COLORTERM', 'SHELL', 'LANG', 'LANGUAGE', 'TZ',
  'SHLVL', 'EDITOR', 'VISUAL', 'PAGER', 'NO_COLOR', 'FORCE_COLOR', 'CI',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
  'DRIVERDATA', 'ONEDRIVE',
  'WSL_DISTRO_NAME', 'WSL_INTEROP', 'WSLENV',
  'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'WT_SESSION', 'WT_PROFILE_ID',
  'DISPLAY', 'WAYLAND_DISPLAY', 'PULSE_SERVER',
  'NVM_DIR', 'NVM_BIN', 'NODE_PATH', 'GOPATH', 'GOROOT',
  'CARGO_HOME', 'RUSTUP_HOME', 'VIRTUAL_ENV', 'CONDA_PREFIX',
  'JAVA_HOME', 'DOTNET_ROOT', 'MSYSTEM', 'CHERE_INVOKING',
]);

export function isAllowedWorkerEnvKey(key) {
  const name = String(key || '');
  if (!name) return false;
  const upper = name.toUpperCase();
  if (SAFE_ENV_EXACT.has(upper) || upper.startsWith('LC_') || upper.startsWith('XDG_')) {
    return true;
  }
  const extraAllow = process.env.OPEN_SWARM_ENV_PASSTHROUGH;
  if (extraAllow && typeof extraAllow === 'string') {
    for (const item of extraAllow.split(',')) {
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (IS_WINDOWS ? upper === trimmed.toUpperCase() : name === trimmed) return true;
    }
  }
  return false;
}

const SENSITIVE_ENV_PREFIXES = [
  'ANTIGRAVITY_', 'OPEN_SWARM_', 'OPENAI_', 'ANTHROPIC_', 'GEMINI_',
  'GOOGLE_API', 'DEEPSEEK_', 'OPENROUTER_', 'AWS_', 'AZURE_', 'GCP_',
  'GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NPM_CONFIG_', 'HF_TOKEN',
  'MAGPIE_', 'DATABASE_', 'REDIS_', 'MONGODB_', 'MONGO_', 'POSTGRES_',
  'PGPASSWORD', 'MYSQL_', 'AMQP_', 'BROKER_', 'KUBECONFIG', 'DOCKER_AUTH',
  'SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'PIP_INDEX', 'VAULT_', 'STRIPE_',
  'SLACK_', 'TWILIO_', 'SENDGRID_', 'CLOUDFLARE_', 'SUPABASE_', 'FIREBASE_',
  'VERCEL_', 'NETLIFY_', 'DATADOG_', 'SENTRY_', 'JWT_', 'OAUTH_',
];

const SENSITIVE_ENV_RE =
  /(?:API_?KEY|ACCESS_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|CRED|AUTH|COOKIE|PRIVATE|BEARER|(?:^|_)PAT(?:$|_)|DSN|CONNECTION_?STRING|SIGNING_?KEY|ENCRYPTION_?KEY|MASTER_?KEY)/i;

const SENSITIVE_VAL_RE =
  /(?:\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|https?):\/\/[^:\s/@]+:[^@\s/]+@|\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{12,}|\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9]{16,}|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bAIza[0-9A-Za-z_-]{20,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}|\b(?:glpat-|xai-|nvapi-|dsk-)[A-Za-z0-9_-]{12,}|\b(?:gsk|npm|hf)_[A-Za-z0-9_-]{16,}|\bxapp-\d-[A-Za-z0-9-]{10,}|\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)/i;

export function isSensitiveEnvKey(key, extraKeys = []) {
  const name = String(key || '');
  if (!name) return false;
  const upper = name.toUpperCase();
  // Explicit sensitive keys & sensitive prefixes/patterns ALWAYS take precedence over the allowlist (R4 #6)
  if (Array.isArray(extraKeys)) {
    for (const extra of extraKeys) {
      if (!extra) continue;
      if (IS_WINDOWS ? upper === String(extra).toUpperCase() : name === String(extra)) {
        return true;
      }
    }
  }
  for (const prefix of SENSITIVE_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return true;
  }
  if (/_(?:URI|URL)$/i.test(upper) && /(?:DB|DATABASE|REDIS|MONGO|POSTGRES|MYSQL|AMQP|BROKER|AUTH|TOKEN|SECRET)/i.test(upper)) {
    return true;
  }
  if (SENSITIVE_ENV_RE.test(name)) return true;
  return false;
}

export function buildSanitizedWorkerEnv(extraEnv = {}, extraSensitiveKeys = []) {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    // R4 #6: Explicit sensitive check first, then strict allowlist, then value scan
    if (isSensitiveEnvKey(k, extraSensitiveKeys)) continue;
    if (!isAllowedWorkerEnvKey(k)) continue;
    if (typeof v === 'string' && SENSITIVE_VAL_RE.test(v)) continue;
    clean[k] = v;
  }
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [k, v] of Object.entries(extraEnv)) {
      clean[k] = v;
    }
  }
  return clean;
}

class BoundedOutputBuffer {
  constructor(headMax, tailMax) {
    this.headMax = Math.max(512, headMax);
    this.tailMax = Math.max(512, tailMax);
    this.head = Buffer.alloc(0);
    this.tail = Buffer.alloc(0);
    this.totalBytes = 0;
  }

  push(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (!buf.length) return;
    this.totalBytes += buf.length;

    if (this.head.length < this.headMax) {
      const take = Math.min(this.headMax - this.head.length, buf.length);
      this.head = Buffer.concat([this.head, buf.subarray(0, take)]);
      if (take < buf.length) {
        this._appendTail(buf.subarray(take));
      }
      return;
    }
    this._appendTail(buf);
  }

  _appendTail(buf) {
    if (buf.length >= this.tailMax) {
      this.tail = Buffer.from(buf.subarray(buf.length - this.tailMax));
      return;
    }
    const combined = this.tail.length ? Buffer.concat([this.tail, buf]) : buf;
    this.tail = combined.length > this.tailMax
      ? Buffer.from(combined.subarray(combined.length - this.tailMax))
      : Buffer.from(combined);
  }

  toString() {
    if (this.tail.length === 0) return this.head.toString('utf-8');
    const kept = this.head.length + this.tail.length;
    if (this.totalBytes <= kept) {
      return Buffer.concat([this.head, this.tail]).toString('utf-8');
    }
    const omitted = this.totalBytes - kept;
    return `${this.head.toString('utf-8')}\n\n... [omitted ${omitted} middle bytes of ${this.totalBytes} total] ...\n\n${this.tail.toString('utf-8')}`;
  }
}

export function runShellCommand({
  command,
  cwd,
  timeoutMs = 30000,
  maxOutputBytes = 16384,
  signal,
  env,
  sanitizeEnv = true,
  extraSensitiveEnvKeys = [],
}) {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise({
        exitCode: -1,
        timedOut: false,
        aborted: true,
        stdout: '',
        stderr: 'Command aborted before start',
        durationMs: 0,
      });
      return;
    }

    const startedAt = Date.now();
    const shell = detectShell();
    let args;
    if (IS_WINDOWS) {
      const wrapped = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false);\n${command}\n$ec = $LASTEXITCODE; if ($null -ne $ec -and $ec -ne 0) { exit $ec } elseif (-not $?) { exit 1 }`;
      args = ['-NoProfile', '-NonInteractive', '-Command', wrapped];
    } else {
      args = ['-c', command];
    }

    const childEnv = sanitizeEnv
      ? buildSanitizedWorkerEnv(env, extraSensitiveEnvKeys)
      : { ...process.env, ...env };

    const child = spawn(shell.bin, args, {
      cwd,
      env: childEnv,
      detached: !IS_WINDOWS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const keepSide = Math.max(Math.floor(maxOutputBytes * 2), 32768);
    const stdoutBuf = new BoundedOutputBuffer(keepSide, keepSide);
    const stderrBuf = new BoundedOutputBuffer(keepSide, keepSide);

    child.stdout?.on('data', (chunk) => stdoutBuf.push(chunk));
    child.stderr?.on('data', (chunk) => stderrBuf.push(chunk));

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let killPromise = null;
    let drainTimer = null;
    let forceFinishTimer = null;

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceFinishTimer) clearTimeout(forceFinishTimer);
      if (drainTimer) clearTimeout(drainTimer);
      signal?.removeEventListener('abort', onAbort);
      const out = truncateOutput(stdoutBuf.toString(), maxOutputBytes);
      const err = truncateOutput(stderrBuf.toString(), maxOutputBytes);
      resolvePromise({
        exitCode: exitCode ?? -1,
        timedOut,
        aborted,
        stdout: out.text,
        stderr: err.text,
        truncated: out.truncated || err.truncated || stdoutBuf.totalBytes > out.totalBytes || stderrBuf.totalBytes > err.totalBytes,
        durationMs: Date.now() - startedAt,
      });
    };

    const onAbort = () => {
      aborted = true;
      killPromise = killProcessTree(child);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killPromise = killProcessTree(child);
      forceFinishTimer = setTimeout(() => finish(-1), 650);
      forceFinishTimer.unref?.();
    }, Math.max(100, timeoutMs));
    timer.unref?.();

    child.on('error', (err) => {
      stderrBuf.push(Buffer.from(`\n[spawn error] ${err.message}`, 'utf-8'));
      finish(-1);
    });

    // When child exits while detached/setsid grandchildren keep pipe FDs open,
    // drain briefly (150ms, or after POSIX group SIGKILL on timeout/abort) so run_command never hangs forever (M-41 / P1-4 / P2-7).
    // Note: in non-root POSIX without cgroups/prctl subreaper, grandchildren that called setsid() live in a separate PGID
    // and cannot be reliably tracked/killed from pure zero-dep Node without fragile global ps polling.
    child.on('exit', (code) => {
      if (settled) return;
      if (!IS_WINDOWS && (timedOut || aborted) && killPromise && isProcessGroupAlive(child.pid)) {
        killPromise.finally(() => {
          try { child.stdout?.destroy(); } catch { /* ignore */ }
          try { child.stderr?.destroy(); } catch { /* ignore */ }
          finish(code);
        });
        return;
      }
      const drainDelayMs = (!IS_WINDOWS && (timedOut || aborted)) ? 500 : 150;
      drainTimer = setTimeout(() => {
        if (!IS_WINDOWS && !timedOut && !aborted && child.pid && isProcessGroupAlive(child.pid)) {
          try { process.kill(-child.pid, 'SIGTERM'); } catch { /* ignore */ }
        }
        try { child.stdout?.destroy(); } catch { /* ignore */ }
        try { child.stderr?.destroy(); } catch { /* ignore */ }
        finish(code);
      }, drainDelayMs);
    });

    child.on('close', (code) => {
      if (!IS_WINDOWS && (timedOut || aborted) && killPromise && isProcessGroupAlive(child.pid)) {
        killPromise.finally(() => finish(code));
        return;
      }
      finish(code);
    });
  });
}

const VERIFY_SHELL_META_RE = /[|&;`$><()\n\r\0]/;
const NODE_FORBIDDEN_FLAGS_RE = /^(?:-e|--eval|-p|--print|-r|--require|--import|--loader|--experimental-|-c|--check$|-i|--interactive|--inspect|--prof|--diagnostic-dir|--redirect-warnings|--cpu-prof|--heap-prof)/i;

const PYTEST_BOOL_FLAGS = new Set([
  '-q', '--quiet', '-v', '--verbose', '-vv', '-vvv', '-s', '-x', '--exitfirst',
  '--no-header', '--no-summary', '--collect-only', '--co', '--ff', '--failed-first',
  '--nf', '--new-first', '--lf', '--last-failed', '--strict-markers', '--strict-config',
  '-ra', '-rs', '-rf', '-rA', '-rN', '-l', '--showlocals',
]);
const PYTEST_VAL_VALIDATORS = {
  '-k': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_.\-\s]+$/.test(v) && !v.includes('..'),
  '-m': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_.\-\s]+$/.test(v) && !v.includes('..'),
  '--maxfail': (v) => /^\d+$/.test(v),
  '--durations': (v) => /^\d+$/.test(v),
  '--tb': (v) => /^(?:short|line|no|auto|native|long)$/.test(v),
  '--color': (v) => /^(?:yes|no|auto)$/.test(v),
  '--capture': (v) => /^(?:no|sys|fd|tee-sys)$/.test(v),
  '--show-capture': (v) => /^(?:no|stdout|stderr|all)$/.test(v),
};

const CARGO_BOOL_FLAGS = new Set([
  '--lib', '--bins', '--tests', '--doc', '--examples', '--all-targets', '--workspace',
  '--all', '--no-run', '--no-fail-fast', '--quiet', '-q', '--verbose', '-v', '--release',
  '--offline', '--frozen', '--locked', '--no-default-features', '--all-features',
  '--nocapture', '--ignored', '--include-ignored', '--exact', '--show-output', '--list',
]);
const CARGO_VAL_VALIDATORS = {
  '-p': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_.-]+$/.test(v) && !v.includes('..'),
  '--package': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_.-]+$/.test(v) && !v.includes('..'),
  '--test': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_.-]+$/.test(v) && !v.includes('..'),
  '--bin': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_.-]+$/.test(v) && !v.includes('..'),
  '--example': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_.-]+$/.test(v) && !v.includes('..'),
  '--features': (v) => v.length > 0 && v.length <= 256 && /^[A-Za-z0-9_.,\-/ ]+$/.test(v) && !v.includes('..'),
  '-j': (v) => /^\d+$/.test(v),
  '--jobs': (v) => /^\d+$/.test(v),
  '--test-threads': (v) => /^\d+$/.test(v),
  '--color': (v) => /^(?:auto|always|never)$/.test(v),
  '--format': (v) => /^(?:pretty|terse|json)$/.test(v),
};

const GO_BOOL_FLAGS = new Set([
  '-v', '-short', '-race', '-failfast', '-json', '-cover',
]);
const GO_VAL_VALIDATORS = {
  '-run': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_./^$+\-\[\]?*\\]+$/.test(v) && !v.includes('..'),
  '-skip': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_./^$+\-\[\]?*\\]+$/.test(v) && !v.includes('..'),
  '-bench': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_./^$+\-\[\]?*\\]+$/.test(v) && !v.includes('..'),
  '-list': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_./^$+\-\[\]?*\\]+$/.test(v) && !v.includes('..'),
  '-count': (v) => /^\d+$/.test(v),
  '-parallel': (v) => /^\d+$/.test(v),
  '-p': (v) => /^\d+$/.test(v),
  '-timeout': (v) => /^\d+(?:ns|us|ms|s|m|h)$/.test(v),
  '-tags': (v) => v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_,.-]+$/.test(v) && !v.includes('..'),
  '-covermode': (v) => /^(?:set|count|atomic)$/.test(v),
  '-vet': (v) => v === 'off',
  '-shuffle': (v) => /^(?:on|off)$/.test(v),
};

const CUSTOM_ALLOWED_TRAILING_FLAGS = new Set([
  '--', '-v', '--verbose', '-q', '--quiet', '--silent', '--run', '--bail', '--watch=false', '--no-watch',
]);

function tokenizeSimpleCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return { ok: false, error: 'Command is empty.' };
  if (VERIFY_SHELL_META_RE.test(s)) {
    return { ok: false, error: 'Rejected shell metacharacters in verify command.' };
  }
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    const quote = s[i] === '"' || s[i] === "'" ? s[i] : null;
    if (quote) {
      i++;
      let tok = '';
      while (i < s.length && s[i] !== quote) {
        tok += s[i++];
      }
      if (i >= s.length) {
        return { ok: false, error: 'Unterminated quote in verify command.' };
      }
      i++;
      tokens.push(tok);
    } else {
      let tok = '';
      while (i < s.length && !/\s/.test(s[i])) {
        tok += s[i++];
      }
      tokens.push(tok);
    }
  }
  if (tokens.length === 0) return { ok: false, error: 'Command is empty.' };
  return { ok: true, tokens };
}

function validateVerifyPathArg(cwd, arg, { allowPytestNodeId = false } = {}) {
  const s = String(arg ?? '');
  if (!s || /[\x00]/.test(s)) {
    throw new Error(`Verify command blocked: invalid empty/NUL path arg.`);
  }
  if (s.includes('..')) {
    throw new Error(`Rejected path traversal in verify command arg: "${s}"`);
  }
  if (allowPytestNodeId && s.includes('::')) {
    const firstSep = s.indexOf('::');
    const filePart = s.slice(0, firstSep);
    const nodePart = s.slice(firstSep + 2);
    if (!filePart || !nodePart || filePart.includes(':') || filePart.includes('..')) {
      throw new Error(`Verify command blocked: invalid pytest node ID "${s}".`);
    }
    resolveWithinWorkspace(cwd, filePart);
    const nodeSegs = nodePart.split('::');
    for (const seg of nodeSegs) {
      if (!seg || seg.includes(':') || seg.includes('..') || !/^[A-Za-z0-9_.\-\[\],=@/+\s]+$/.test(seg)) {
        throw new Error(`Verify command blocked: invalid pytest node segment "${seg}" in "${s}".`);
      }
    }
    return;
  }
  if (allowPytestNodeId && s.includes(':')) {
    throw new Error(`Verify command blocked: invalid colon/ADS path segment in "${s}".`);
  }
  resolveWithinWorkspace(cwd, s);
}

function validateVerifyArgsRelative(cwd, args) {
  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    validateVerifyPathArg(cwd, arg, { allowPytestNodeId: false });
  }
}

function validateGoTestArg(cwd, arg) {
  const s = String(arg ?? '');
  if (!s || /[\x00]/.test(s)) {
    throw new Error('Verify command blocked: invalid empty/NUL go test arg.');
  }
  if (s === '.' || s === './...' || (IS_WINDOWS && s === '.\\...')) return;
  // R7 #4: Restrict go test package patterns to relative workspace paths (block remote modules like github.com/evil/pkg, all, std)
  const isRelPrefix = s.startsWith('./') || (IS_WINDOWS && s.startsWith('.\\'));
  if (!isRelPrefix) {
    throw new Error(`Verify command blocked: go test package argument "${s}" must be a relative workspace path starting with "./" (e.g. ".", "./...", "./pkg/...").`);
  }
  if (s.endsWith('/...') || (IS_WINDOWS && s.endsWith('\\...'))) {
    const prefix = s.slice(0, -4);
    if (!prefix || prefix.includes('..')) {
      throw new Error(`Rejected path traversal in verify command arg: "${s}"`);
    }
    resolveWithinWorkspace(cwd, prefix);
    return;
  }
  if (s.includes('..')) {
    throw new Error(`Rejected path traversal in verify command arg: "${s}"`);
  }
  resolveWithinWorkspace(cwd, s);
}

function validateAllowlistedFlagsAndArgs(toolName, args, {
  boolFlags,
  valValidators,
  normalizeFlag = (f) => f,
  validatePositional,
  passThroughAfterDashDash = false,
}) {
  let afterDashDash = false;
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (!afterDashDash && raw === '--') {
      afterDashDash = true;
      continue;
    }
    if (!afterDashDash && raw.startsWith('-')) {
      const eqIdx = raw.indexOf('=');
      const rawFlag = eqIdx >= 0 ? raw.slice(0, eqIdx) : raw;
      const flag = normalizeFlag(rawFlag);
      if (eqIdx === -1 && boolFlags.has(flag)) {
        continue;
      }
      const validator = valValidators[flag];
      if (!validator) {
        throw new Error(`Verify command blocked: unsupported ${toolName} flag "${raw}".`);
      }
      let val;
      if (eqIdx >= 0) {
        val = raw.slice(eqIdx + 1);
      } else {
        if (i + 1 >= args.length) {
          throw new Error(`Verify command blocked: missing value for ${toolName} flag "${raw}".`);
        }
        val = args[++i];
      }
      if (!validator(val)) {
        throw new Error(`Verify command blocked: invalid value "${val}" for ${toolName} flag "${rawFlag}".`);
      }
      continue;
    }
    if (afterDashDash && passThroughAfterDashDash && raw.startsWith('-')) {
      const eqIdx = raw.indexOf('=');
      const rawFlag = eqIdx >= 0 ? raw.slice(0, eqIdx) : raw;
      if (eqIdx === -1 && boolFlags.has(rawFlag)) continue;
      const validator = valValidators[rawFlag];
      if (!validator) {
        throw new Error(`Verify command blocked: unsupported ${toolName} test-runner flag "${raw}".`);
      }
      const val = eqIdx >= 0 ? raw.slice(eqIdx + 1) : args[++i];
      if (val === undefined || !validator(val)) {
        throw new Error(`Verify command blocked: invalid value for ${toolName} test-runner flag "${rawFlag}".`);
      }
      continue;
    }
    validatePositional(raw);
  }
}

function matchCustomAllowlist(tokens, allowlist, cwd) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) return false;
  for (const rawEntry of allowlist) {
    if (typeof rawEntry !== 'string' || !rawEntry.trim()) continue;
    const parsed = tokenizeSimpleCommand(rawEntry);
    if (!parsed.ok || parsed.tokens.length === 0) continue;
    const prefix = parsed.tokens;
    if (tokens.length < prefix.length) continue;
    let matched = true;
    for (let i = 0; i < prefix.length; i++) {
      if (tokens[i] !== prefix[i]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    // Validate prefix never contains traversal
    for (const pTok of prefix) {
      if (pTok.includes('..')) {
        throw new Error(`Verify command blocked: path traversal "${pTok}".`);
      }
    }
    // Strictly inspect trailing arguments (R6 #1: block npm --prefix / make SHELL=... / path escapes)
    const extra = tokens.slice(prefix.length);
    for (const arg of extra) {
      if (arg.startsWith('-')) {
        if (!CUSTOM_ALLOWED_TRAILING_FLAGS.has(arg)) {
          throw new Error(`Verify command blocked: disallowed trailing flag "${arg}" on custom allowlist command.`);
        }
        continue;
      }
      if (arg.includes('=')) {
        throw new Error(`Verify command blocked: disallowed key=value trailing argument "${arg}" on custom allowlist command.`);
      }
      validateVerifyPathArg(cwd, arg, { allowPytestNodeId: false });
    }
    return true;
  }
  return false;
}

/**
 * P1-9 / R6 #1 / R6 #10: Restricted verification command runner for readonly @verifier workers.
 * NEVER spawns a shell (`shell: false`). Uses strict per-tool flag allowlists and
 * workspace-contained path validation.
 */
export async function runVerifyCommand({
  command,
  cwd,
  timeoutMs = 30000,
  maxOutputBytes = 16384,
  signal,
  allowlist = [],
  extraSensitiveEnvKeys = [],
}) {
  if (signal?.aborted) {
    return { exitCode: -1, timedOut: false, aborted: true, stdout: '', stderr: 'Command aborted before start', durationMs: 0 };
  }
  const parsed = tokenizeSimpleCommand(command);
  if (!parsed.ok) {
    throw new Error(`Verify command blocked: ${parsed.error}`);
  }
  const [bin, ...argv] = parsed.tokens;
  const baseBin = bin.toLowerCase().replace(/\.exe$/, '');

  let execBin = bin;
  let execArgv = argv;
  let isGit = false;
  let allowed = false;

  if (baseBin === 'node') {
    if (argv[0] !== '--test') {
      throw new Error('Verify command blocked: "node" is restricted to "node --test [files...]".');
    }
    const rest = argv.slice(1);
    for (const a of rest) {
      if (NODE_FORBIDDEN_FLAGS_RE.test(a)) {
        throw new Error(`Verify command blocked: forbidden node flag "${a}".`);
      }
      if (a.startsWith('-')) {
        if (!/^--test-name-pattern=[\w\s.,:/-]+$/.test(a) && a !== '--test-reporter=tap' && a !== '--test-reporter=spec') {
          throw new Error(`Verify command blocked: unsupported node --test flag "${a}".`);
        }
      } else {
        validateVerifyArgsRelative(cwd, [a]);
      }
    }
    execBin = process.execPath;
    allowed = true;
  } else if (baseBin === 'git') {
    const sub = argv[0];
    const okStatus = sub === 'status' && argv.slice(1).every((a) => a === '--short' || a === '--porcelain' || a === '-s');
    const okDiff = sub === 'diff' && argv.slice(1).every((a) => a === '--stat' || a === '--name-only' || a === '--no-ext-diff' || a === 'HEAD');
    if (!okStatus && !okDiff) {
      throw new Error('Verify command blocked: "git" is restricted to status (--short|--porcelain) and diff (--stat|--name-only).');
    }
    const { inspectRepoConfig } = await import('./worktree.mjs');
    const repoExtra = inspectRepoConfig(cwd);
    const nullHook = IS_WINDOWS ? 'NUL' : '/dev/null';
    execArgv = [
      '-c', 'core.fsmonitor=false',
      '-c', `core.hooksPath=${nullHook}`,
      '-c', 'core.pager=cat',
      '-c', 'diff.external=',
      ...repoExtra,
      ...argv,
    ];
    isGit = true;
    allowed = true;
  } else if (baseBin === 'pytest') {
    validateAllowlistedFlagsAndArgs('pytest', argv, {
      boolFlags: PYTEST_BOOL_FLAGS,
      valValidators: PYTEST_VAL_VALIDATORS,
      validatePositional: (a) => validateVerifyPathArg(cwd, a, { allowPytestNodeId: true }),
    });
    allowed = true;
  } else if (baseBin === 'cargo' && argv[0] === 'test') {
    validateAllowlistedFlagsAndArgs('cargo test', argv.slice(1), {
      boolFlags: CARGO_BOOL_FLAGS,
      valValidators: CARGO_VAL_VALIDATORS,
      passThroughAfterDashDash: true,
      validatePositional: (a) => {
        if (!a || a.includes('..') || (a.includes(':') && !a.includes('::'))) {
          throw new Error(`Verify command blocked: invalid cargo test arg "${a}".`);
        }
        if (a.includes('/') || a.includes('\\')) {
          validateVerifyPathArg(cwd, a, { allowPytestNodeId: false });
          return;
        }
        if (!/^[A-Za-z0-9_.:/\-]+$/.test(a)) {
          throw new Error(`Verify command blocked: invalid cargo test filter "${a}".`);
        }
      },
    });
    allowed = true;
  } else if (baseBin === 'go' && argv[0] === 'test') {
    validateAllowlistedFlagsAndArgs('go test', argv.slice(1), {
      boolFlags: GO_BOOL_FLAGS,
      valValidators: GO_VAL_VALIDATORS,
      normalizeFlag: (f) => (f.startsWith('--') ? f.slice(1) : f),
      validatePositional: (a) => validateGoTestArg(cwd, a),
    });
    allowed = true;
  } else if (matchCustomAllowlist(parsed.tokens, allowlist, cwd)) {
    allowed = true;
  }

  if (!allowed) {
    throw new Error(
      `Verify command blocked: "${bin}" is not in the readonly verifier allowlist (allowed: node --test, git status/diff, pytest, cargo test, go test, or configured verify_commands).`,
    );
  }

  return new Promise((resolvePromise) => {
    const startedAt = Date.now();
    const childEnv = buildSanitizedWorkerEnv({}, extraSensitiveEnvKeys);
    if (isGit) {
      for (const k of Object.keys(childEnv)) {
        if (/^GIT_/i.test(k)) delete childEnv[k];
      }
      childEnv.GIT_CONFIG_NOSYSTEM = '1';
      childEnv.GIT_TERMINAL_PROMPT = '0';
      childEnv.GIT_SSH_COMMAND = 'false';
      childEnv.GIT_ASKPASS = 'true';
    }

    const child = spawn(execBin, execArgv, {
      cwd,
      env: childEnv,
      shell: false,
      detached: !IS_WINDOWS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const keepSide = Math.max(Math.floor(maxOutputBytes * 2), 32768);
    const stdoutBuf = new BoundedOutputBuffer(keepSide, keepSide);
    const stderrBuf = new BoundedOutputBuffer(keepSide, keepSide);
    child.stdout?.on('data', (chunk) => stdoutBuf.push(chunk));
    child.stderr?.on('data', (chunk) => stderrBuf.push(chunk));

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let killPromise = null;
    let drainTimer = null;
    let forceFinishTimer = null;

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceFinishTimer) clearTimeout(forceFinishTimer);
      if (drainTimer) clearTimeout(drainTimer);
      signal?.removeEventListener('abort', onAbort);
      const out = truncateOutput(stdoutBuf.toString(), maxOutputBytes);
      const err = truncateOutput(stderrBuf.toString(), maxOutputBytes);
      resolvePromise({
        exitCode: exitCode ?? -1,
        timedOut,
        aborted,
        stdout: out.text,
        stderr: err.text,
        truncated: out.truncated || err.truncated || stdoutBuf.totalBytes > out.totalBytes || stderrBuf.totalBytes > err.totalBytes,
        durationMs: Date.now() - startedAt,
      });
    };

    const onAbort = () => {
      aborted = true;
      killPromise = killProcessTree(child);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killPromise = killProcessTree(child);
      forceFinishTimer = setTimeout(() => finish(-1), 650);
      forceFinishTimer.unref?.();
    }, Math.max(100, timeoutMs));
    timer.unref?.();

    child.on('error', (err) => {
      stderrBuf.push(Buffer.from(`\n[spawn error] ${err.message}`, 'utf-8'));
      finish(-1);
    });

    child.on('exit', (code) => {
      if (settled) return;
      if (!IS_WINDOWS && (timedOut || aborted) && killPromise && isProcessGroupAlive(child.pid)) {
        killPromise.finally(() => {
          try { child.stdout?.destroy(); } catch { /* ignore */ }
          try { child.stderr?.destroy(); } catch { /* ignore */ }
          finish(code);
        });
        return;
      }
      const drainDelayMs = (!IS_WINDOWS && (timedOut || aborted)) ? 500 : 150;
      drainTimer = setTimeout(() => {
        if (!IS_WINDOWS && !timedOut && !aborted && child.pid && isProcessGroupAlive(child.pid)) {
          try { process.kill(-child.pid, 'SIGTERM'); } catch { /* ignore */ }
        }
        try { child.stdout?.destroy(); } catch { /* ignore */ }
        try { child.stderr?.destroy(); } catch { /* ignore */ }
        finish(code);
      }, drainDelayMs);
    });

    child.on('close', (code) => {
      if (!IS_WINDOWS && (timedOut || aborted) && killPromise && isProcessGroupAlive(child.pid)) {
        killPromise.finally(() => finish(code));
        return;
      }
      finish(code);
    });
  });
}

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  link as linkAsync,
  mkdir as mkdirAsync,
  open as openAsync,
  readFile as readFileAsync,
  rename as renameAsync,
  rm as rmAsync,
  stat as statAsync,
  unlink as unlinkAsync,
} from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, ms);
}

function sleepAsync(ms) {
  return new Promise((resolvePromise) => {
    const t = setTimeout(resolvePromise, ms);
    t.unref?.();
  });
}

export function getConfigDir() {
  const override = process.env.OPEN_SWARM_CONFIG_DIR?.trim();
  if (override) return resolve(override);
  return join(homedir(), '.gemini', 'config', 'open-swarm');
}

export function getDataDir() {
  const override = process.env.OPEN_SWARM_DATA_DIR?.trim();
  if (override) return resolve(override);
  return join(getConfigDir(), 'runtime');
}

export function getSettingsPath() {
  return join(getConfigDir(), 'settings.json');
}

export function getProfilesPath() {
  return join(getConfigDir(), 'profiles.json');
}

export function getControlPath() {
  return join(getDataDir(), 'control.json');
}

export function getControlsDir() {
  return join(getDataDir(), 'controls');
}

export function getProcessControlPath(pid = process.pid) {
  return join(getControlsDir(), `pid-${pid}.json`);
}

/**
 * Validates and maps a conversationId into a safe relative path segments array.
 * Supports flat UUIDs/slugs and qualified `v1/<realm>/<actor>/<leaf>` IDs.
 */
export function sanitizeConvId(convId) {
  const raw = typeof convId === 'string' && convId.trim() ? convId.trim() : 'default';
  if (/[\x00-\x1f\x7f]/.test(raw) || raw.includes('\\') || raw.includes('..')) {
    throw new Error(`Invalid conversationId: ${raw}`);
  }
  const parts = raw.split('/').filter(Boolean);
  if (parts.length === 0) return 'default';
  const safeParts = parts.map((seg) => {
    if (seg === '.' || seg === '..') {
      throw new Error(`Invalid conversationId segment: ${seg}`);
    }
    const cleaned = seg.replace(/[^a-zA-Z0-9._@-]/g, '_');
    if (!cleaned || cleaned === '.' || cleaned === '..') {
      throw new Error(`Invalid conversationId segment: ${seg}`);
    }
    // Disambiguate segments whose special characters were collapsed (e.g. "a:b" vs "a_b") (M-37)
    if (cleaned !== seg) {
      const tag = createHash('sha256').update(seg).digest('hex').slice(0, 8);
      return `${cleaned}__${tag}`;
    }
    return cleaned;
  });
  return safeParts.join('/');
}

export function getSwarmDir(convId) {
  const rel = sanitizeConvId(convId);
  return join(getDataDir(), 'swarms', ...rel.split('/'));
}

export function getWorktreeBaseDir(convId) {
  const rel = sanitizeConvId(convId);
  return join(getDataDir(), 'worktrees', ...rel.split('/'));
}

export function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

export function restrictFilePermissions(filePath) {
  if (!filePath || !existsSync(filePath)) return;
  try {
    if (process.platform !== 'win32') {
      chmodSync(filePath, 0o600);
    } else {
      const username = userInfo().username;
      const principal = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${username}` : username;
      if (principal) {
        try {
          execFileSync('icacls', [filePath, '/inheritance:r', '/grant:r', `${principal}:(R,W)`], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 4000,
          });
        } catch {
          if (username && principal !== username) {
            execFileSync('icacls', [filePath, '/inheritance:r', '/grant:r', `${username}:(R,W)`], {
              stdio: 'ignore',
              windowsHide: true,
              timeout: 4000,
            });
          } else {
            throw new Error(`icacls failed for ${principal}`);
          }
        }
      }
    }
  } catch (err) {
    process.stderr.write(`[open-swarm] warning: failed to restrict permissions on ${filePath}: ${err?.message || err}\n`);
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function currentUid() {
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

function isLockOwnedByOtherOsUser(st, holder) {
  const uid = currentUid();
  if (uid === null) return false;
  if (st && typeof st.uid === 'number' && st.uid !== uid) return true;
  if (holder && holder.uid !== undefined && holder.uid !== null && Number(holder.uid) !== uid) return true;
  return false;
}

/**
 * Executes `fn` synchronously under an exclusive advisory lock file with PID + owner nonce + UID checks (R4 #9).
 */
function safeReclaimStaleLock(lockPath, expected = null) {
  let st;
  try {
    st = statSync(lockPath);
  } catch {
    return true;
  }
  const cur = readJsonSafe(lockPath, null);
  if (isLockOwnedByOtherOsUser(st, cur)) {
    return false;
  }
  // R5 #2: Never reclaim a lock held by a live PID regardless of age
  const curPid = Number(cur?.pid);
  if (Number.isInteger(curPid) && curPid > 0 && isPidAlive(curPid)) {
    return false;
  }
  if (expected) {
    if (expected.ino && st.ino && st.ino !== expected.ino) return false;
    if (expected.owner && cur?.owner && cur.owner !== expected.owner) return false;
  }
  const staleTmp = `${lockPath}.stale.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  try {
    renameSync(lockPath, staleTmp);
  } catch {
    return false;
  }
  try {
    const moved = readJsonSafe(staleTmp, null);
    const movedPid = Number(moved?.pid);
    if (
      (Number.isInteger(movedPid) && movedPid > 0 && isPidAlive(movedPid)) ||
      (expected?.owner && moved?.owner && moved.owner !== expected.owner)
    ) {
      // Lock belonged to a live holder or was replaced right before rename: best-effort restore if slot is empty
      if (!existsSync(lockPath)) {
        try { renameSync(staleTmp, lockPath); } catch { /* ignore */ }
      }
      return false;
    }
    unlinkSync(staleTmp);
    return true;
  } catch {
    try { unlinkSync(staleTmp); } catch { /* ignore */ }
    return true;
  }
}

const IN_PROCESS_ASYNC_LOCKS = new Set();
const IN_PROCESS_ASYNC_QUEUES = new Map();

function isLinkFallbackError(err) {
  return Boolean(err && (err.code === 'ENOSYS' || err.code === 'ENOTSUP' || err.code === 'EXDEV' || err.code === 'EPERM'));
}

function createLockFileAtomicSync(lockPath, payloadObj) {
  const payload = JSON.stringify(payloadObj);
  const tmpPath = `${lockPath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  const fd = openSync(tmpPath, 'wx', 0o600);
  try {
    writeFileSync(fd, payload, 'utf-8');
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmpPath, lockPath);
  } catch (err) {
    if (err?.code === 'EEXIST') throw err;
    if (!isLinkFallbackError(err)) throw err;
    const fallbackFd = openSync(lockPath, 'wx', 0o600);
    try {
      writeFileSync(fallbackFd, payload, 'utf-8');
    } finally {
      closeSync(fallbackFd);
    }
  } finally {
    try { unlinkSync(tmpPath); } catch { /* ignore */ }
  }
}

async function createLockFileAtomicAsync(lockPath, payloadObj) {
  const payload = JSON.stringify(payloadObj);
  const tmpPath = `${lockPath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  const fh = await openAsync(tmpPath, 'wx', 0o600);
  try {
    await fh.writeFile(payload, 'utf-8');
  } finally {
    await fh.close();
  }
  try {
    await linkAsync(tmpPath, lockPath);
  } catch (err) {
    if (err?.code === 'EEXIST') throw err;
    if (!isLinkFallbackError(err)) throw err;
    const fallbackFh = await openAsync(lockPath, 'wx', 0o600);
    try {
      await fallbackFh.writeFile(payload, 'utf-8');
    } finally {
      await fallbackFh.close();
    }
  } finally {
    try { await unlinkAsync(tmpPath); } catch { /* ignore */ }
  }
}

export function withFileLock(lockPath, fn, { timeoutMs = 4000, staleMs = 10000 } = {}) {
  const absLock = resolve(lockPath);
  if (IN_PROCESS_ASYNC_LOCKS.has(absLock)) {
    throw new Error(`Sync/async lock conflict: "${lockPath}" is currently held asynchronously in the same process.`);
  }
  ensureDir(dirname(lockPath));
  const deadline = Date.now() + Math.max(200, timeoutMs);
  const owner = randomBytes(12).toString('hex');
  const uid = currentUid();
  let user = '';
  try { user = userInfo().username || ''; } catch { /* ignore */ }
  let acquired = false;
  let lastOwnerMismatch = false;

  while (!acquired) {
    try {
      createLockFileAtomicSync(lockPath, { pid: process.pid, owner, uid, user, ts: Date.now() });
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;

      // R5 #2: Reclaim ONLY dead-PID locks (or unparseable/PID-less crash remnants older than staleMs).
      // A lock owned by a LIVE PID is NEVER reclaimed regardless of ageMs / staleMs.
      let reclaimed = false;
      try {
        const st = statSync(lockPath);
        const raw = readFileSync(lockPath, 'utf-8').trim();
        const holder = raw ? JSON.parse(raw) : null;
        if (isLockOwnedByOtherOsUser(st, holder)) {
          lastOwnerMismatch = true;
        } else {
          lastOwnerMismatch = false;
          const holderPid = Number(holder?.pid);
          const hasValidPid = Number.isInteger(holderPid) && holderPid > 0;
          if (hasValidPid) {
            if (!isPidAlive(holderPid)) {
              reclaimed = safeReclaimStaleLock(lockPath, {
                pid: holderPid,
                owner: holder?.owner || null,
                ino: st.ino,
              });
            }
          } else {
            const holderTs = Number(holder?.ts) || st.mtimeMs;
            const ageMs = holderTs > 0 ? Date.now() - holderTs : 0;
            if (staleMs > 0 && ageMs > staleMs) {
              reclaimed = safeReclaimStaleLock(lockPath, {
                owner: holder?.owner || null,
                ino: st.ino,
              });
            }
          }
        }
      } catch {
        try {
          const st = statSync(lockPath);
          if (isLockOwnedByOtherOsUser(st, null)) {
            lastOwnerMismatch = true;
          } else if (staleMs > 0 && Date.now() - st.mtimeMs > staleMs) {
            reclaimed = safeReclaimStaleLock(lockPath, { ino: st.ino });
          }
        } catch {
          reclaimed = true;
        }
      }
      if (reclaimed) continue;

      if (Date.now() >= deadline) {
        throw new Error(
          lastOwnerMismatch
            ? `Refusing to reclaim lock owned by another OS user: ${lockPath}`
            : `Timed out waiting for lock: ${lockPath}`,
        );
      }
      sleepSync(15);
    }
  }

  try {
    return fn();
  } finally {
    // R4 #9: Only unlink the lock file if we STILL own it (matching pid + owner nonce)
    try {
      const cur = readJsonSafe(lockPath, null);
      if (cur && cur.pid === process.pid && cur.owner === owner) {
        unlinkSync(lockPath);
      }
    } catch {
      // ignore unlock errors
    }
  }
}

async function readJsonSafeAsync(filePath, fallback = null) {
  try {
    const raw = (await readFileAsync(filePath, 'utf-8')).trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function safeReclaimStaleLockAsync(lockPath, expected = null) {
  let st;
  try {
    st = await statAsync(lockPath);
  } catch {
    return true;
  }
  const cur = await readJsonSafeAsync(lockPath, null);
  if (isLockOwnedByOtherOsUser(st, cur)) {
    return false;
  }
  // R5 #2: Never reclaim a lock held by a live PID regardless of age
  const curPid = Number(cur?.pid);
  if (Number.isInteger(curPid) && curPid > 0 && isPidAlive(curPid)) {
    return false;
  }
  if (expected) {
    if (expected.ino && st.ino && st.ino !== expected.ino) return false;
    if (expected.owner && cur?.owner && cur.owner !== expected.owner) return false;
  }
  const staleTmp = `${lockPath}.stale.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  try {
    await renameAsync(lockPath, staleTmp);
  } catch {
    return false;
  }
  try {
    const moved = await readJsonSafeAsync(staleTmp, null);
    const movedPid = Number(moved?.pid);
    if (
      (Number.isInteger(movedPid) && movedPid > 0 && isPidAlive(movedPid)) ||
      (expected?.owner && moved?.owner && moved.owner !== expected.owner)
    ) {
      if (!existsSync(lockPath)) {
        try { await renameAsync(staleTmp, lockPath); } catch { /* ignore */ }
      }
      return false;
    }
    await unlinkAsync(staleTmp);
    return true;
  } catch {
    try { await unlinkAsync(staleTmp); } catch { /* ignore */ }
    return true;
  }
}

/**
 * Fully asynchronous advisory file lock (P0-4) preserving all R4 #9 & R5 #2 invariants:
 * - Writes { pid, owner, uid, user, ts } with 0600
 * - Enforces POSIX OS-UID check
 * - NEVER reclaims a lock held by a live PID regardless of staleMs
 * - Releases ONLY when pid + owner nonce still match
 * - Uses non-blocking setTimeout backoff (never Atomics.wait)
 */
export async function withFileLockAsync(lockPath, fn, { timeoutMs = 4000, staleMs = 10000 } = {}) {
  const absLock = resolve(lockPath);
  const prev = IN_PROCESS_ASYNC_QUEUES.get(absLock) || Promise.resolve();
  let releaseQueue;
  const current = new Promise((r) => { releaseQueue = r; });
  const tail = prev.catch(() => {}).then(() => current);
  IN_PROCESS_ASYNC_QUEUES.set(absLock, tail);
  await prev.catch(() => {});

  try {
    await mkdirAsync(dirname(lockPath), { recursive: true });
    const deadline = Date.now() + Math.max(200, timeoutMs);
    const owner = randomBytes(12).toString('hex');
    const uid = currentUid();
    let user = '';
    try { user = userInfo().username || ''; } catch { /* ignore */ }
    let acquired = false;
    let lastOwnerMismatch = false;

    while (!acquired) {
      try {
        await createLockFileAtomicAsync(lockPath, { pid: process.pid, owner, uid, user, ts: Date.now() });
        acquired = true;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;

        let reclaimed = false;
        try {
          const st = await statAsync(lockPath);
          const raw = (await readFileAsync(lockPath, 'utf-8')).trim();
          const holder = raw ? JSON.parse(raw) : null;
          if (isLockOwnedByOtherOsUser(st, holder)) {
            lastOwnerMismatch = true;
          } else {
            lastOwnerMismatch = false;
            const holderPid = Number(holder?.pid);
            const hasValidPid = Number.isInteger(holderPid) && holderPid > 0;
            if (hasValidPid) {
              if (!isPidAlive(holderPid)) {
                reclaimed = await safeReclaimStaleLockAsync(lockPath, {
                  pid: holderPid,
                  owner: holder?.owner || null,
                  ino: st.ino,
                });
              }
            } else {
              const holderTs = Number(holder?.ts) || st.mtimeMs;
              const ageMs = holderTs > 0 ? Date.now() - holderTs : 0;
              if (staleMs > 0 && ageMs > staleMs) {
                reclaimed = await safeReclaimStaleLockAsync(lockPath, {
                  owner: holder?.owner || null,
                  ino: st.ino,
                });
              }
            }
          }
        } catch {
          try {
            const st = await statAsync(lockPath);
            if (isLockOwnedByOtherOsUser(st, null)) {
              lastOwnerMismatch = true;
            } else if (staleMs > 0 && Date.now() - st.mtimeMs > staleMs) {
              reclaimed = await safeReclaimStaleLockAsync(lockPath, { ino: st.ino });
            }
          } catch {
            reclaimed = true;
          }
        }
        if (reclaimed) continue;

        if (Date.now() >= deadline) {
          throw new Error(
            lastOwnerMismatch
              ? `Refusing to reclaim lock owned by another OS user: ${lockPath}`
              : `Timed out waiting for lock: ${lockPath}`,
          );
        }
        await sleepAsync(10 + Math.floor(Math.random() * 16));
      }
    }

    IN_PROCESS_ASYNC_LOCKS.add(absLock);
    try {
      return await fn();
    } finally {
      IN_PROCESS_ASYNC_LOCKS.delete(absLock);
      try {
        const cur = await readJsonSafeAsync(lockPath, null);
        if (cur && cur.pid === process.pid && cur.owner === owner) {
          await unlinkAsync(lockPath);
        }
      } catch {
        // ignore unlock errors
      }
    }
  } finally {
    releaseQueue();
    if (IN_PROCESS_ASYNC_QUEUES.get(absLock) === tail) {
      IN_PROCESS_ASYNC_QUEUES.delete(absLock);
    }
  }
}

const ACTIVE_IN_PROCESS_LOCKS = new Set();

export function inspectSessionLock(swarmDir, { staleGraceMs = 2000 } = {}) {
  const lockPath = resolve(join(swarmDir, '.session.lock'));
  let st = null;
  try {
    st = statSync(lockPath);
  } catch {
    return {
      exists: false,
      path: lockPath,
      holder: null,
      pid: null,
      alive: false,
      ownedByOtherUser: false,
      freshUnreadable: false,
      isActive: false,
    };
  }
  const holder = readJsonSafe(lockPath, null);
  const ownedByOtherUser = isLockOwnedByOtherOsUser(st, holder);
  const holderPid = Number(holder?.pid);
  const hasValidPid = Number.isInteger(holderPid) && holderPid > 0;
  const alive = hasValidPid && isPidAlive(holderPid);
  const ageMs = Date.now() - st.mtimeMs;
  const freshUnreadable = !hasValidPid && staleGraceMs > 0 && ageMs < staleGraceMs;
  return {
    exists: true,
    path: lockPath,
    holder,
    pid: hasValidPid ? holderPid : null,
    alive,
    ownedByOtherUser,
    freshUnreadable,
    isActive: Boolean(ownedByOtherUser || alive || freshUnreadable),
  };
}

export function acquireSessionLock(swarmDir, convId, { staleGraceMs = 2000 } = {}) {
  ensureDir(swarmDir);
  const lockPath = resolve(join(swarmDir, '.session.lock'));
  const owner = randomBytes(12).toString('hex');
  const uid = currentUid();
  let user = '';
  try { user = userInfo().username || ''; } catch { /* ignore */ }
  let sawFreshUnreadable = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      createLockFileAtomicSync(lockPath, {
        pid: process.pid,
        owner,
        uid,
        user,
        convId,
        startedAt: new Date().toISOString(),
      });
      restrictFilePermissions(lockPath);
      ACTIVE_IN_PROCESS_LOCKS.add(lockPath);
      return { lockPath, pid: process.pid, owner };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let st = null;
      try { st = statSync(lockPath); } catch { continue; }
      const holder = readJsonSafe(lockPath, null);
      if (isLockOwnedByOtherOsUser(st, holder)) {
        throw new Error(`Swarm conversation "${convId}" lock is owned by another OS user.`);
      }
      const holderPid = Number(holder?.pid);
      const hasValidPid = Number.isInteger(holderPid) && holderPid > 0;
      if (hasValidPid && holderPid !== process.pid && isPidAlive(holderPid)) {
        throw new Error(`Swarm conversation "${convId}" is already owned by live process PID ${holderPid}.`);
      }
      if (hasValidPid && holderPid === process.pid && ACTIVE_IN_PROCESS_LOCKS.has(lockPath)) {
        throw new Error(`Swarm conversation "${convId}" is already owned by live process PID ${holderPid}.`);
      }
      if (!hasValidPid) {
        const ageMs = Date.now() - st.mtimeMs;
        if (staleGraceMs > 0 && ageMs < staleGraceMs) {
          sawFreshUnreadable = true;
          sleepSync(25);
          continue;
        }
      }
      sawFreshUnreadable = false;
      if (!safeReclaimStaleLock(lockPath, { pid: hasValidPid ? holderPid : undefined, owner: holder?.owner || null, ino: st.ino })) {
        sleepSync(15);
      }
    }
  }
  if (sawFreshUnreadable) {
    throw new Error(`Swarm conversation "${convId}" lock is initializing / owned by another live process.`);
  }
  throw new Error(`Failed to acquire session lock for conversation "${convId}".`);
}

export function releaseSessionLock(lockHandle) {
  if (!lockHandle?.lockPath) return;
  const absLock = resolve(lockHandle.lockPath);
  ACTIVE_IN_PROCESS_LOCKS.delete(absLock);
  try {
    const holder = readJsonSafe(absLock, null);
    if (holder && holder.pid === process.pid && (!lockHandle.owner || holder.owner === lockHandle.owner)) {
      unlinkSync(absLock);
    }
  } catch {
    // ignore cleanup errors
  }
}

/**
 * Atomic file write via temp file + rename, retrying transient Windows locks.
 */
export function atomicWriteText(filePath, content, { mode = null, restrict = false } = {}) {
  ensureDir(dirname(filePath));
  const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${filePath}.tmp.${nonce}`;
  const writeOpts = { encoding: 'utf-8', ...(restrict ? { mode: 0o600 } : mode ? { mode } : {}) };
  const fd = openSync(tmpPath, 'w', writeOpts.mode ?? 0o666);
  try {
    writeFileSync(fd, content, 'utf-8');
    try { fsyncSync(fd); } catch { /* ignore fsync unsupported on virtual fs */ }
  } finally {
    closeSync(fd);
  }
  let lastErr = null;
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        renameSync(tmpPath, filePath);
        if (restrict) restrictFilePermissions(filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
          sleepSync(10 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  } finally {
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

export function atomicWriteJson(filePath, value, prettyOrOpts = true) {
  const opts = typeof prettyOrOpts === 'object' && prettyOrOpts !== null
    ? prettyOrOpts
    : { pretty: prettyOrOpts };
  const pretty = opts.pretty !== false;
  const text = pretty ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value);
  atomicWriteText(filePath, text, { restrict: Boolean(opts.restrict), mode: opts.mode || null });
}

export async function atomicWriteTextAsync(filePath, content, { mode = null, restrict = false } = {}) {
  await mkdirAsync(dirname(filePath), { recursive: true });
  const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${filePath}.tmp.${nonce}`;
  const writeMode = restrict ? 0o600 : (mode ?? 0o666);
  const fh = await openAsync(tmpPath, 'w', writeMode);
  try {
    await fh.writeFile(content, 'utf-8');
    try { await fh.sync(); } catch { /* ignore fsync unsupported on virtual fs */ }
  } finally {
    await fh.close();
  }
  let lastErr = null;
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await renameAsync(tmpPath, filePath);
        if (restrict) restrictFilePermissions(filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
          await sleepAsync(10 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  } finally {
    try {
      await rmAsync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

export function timingSafeStrEqual(a, b) {
  const b1 = Buffer.from(String(a || ''), 'utf-8');
  const b2 = Buffer.from(String(b || ''), 'utf-8');
  if (!b1.length || b1.length !== b2.length) return false;
  return timingSafeEqual(b1, b2);
}

function isPathInsideRoot(child, root) {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return process.platform === 'win32'
    ? child.toLowerCase().startsWith(prefix.toLowerCase())
    : child.startsWith(prefix);
}

function assertNoSymlinkSegments(rootDir, relSegments, safeRel) {
  let rootExists = false;
  try {
    const rootLst = lstatSync(rootDir);
    if (rootLst.isSymbolicLink()) {
      throw new Error(`Refusing to delete "${safeRel}": root directory "${rootDir}" is a symlink.`);
    }
    rootExists = true;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const realRoot = rootExists ? realpathSync(rootDir) : resolve(rootDir);
  let cur = resolve(rootDir);
  for (const seg of relSegments) {
    cur = join(cur, seg);
    let lst;
    try {
      lst = lstatSync(cur);
    } catch (err) {
      if (err?.code === 'ENOENT') break;
      throw err;
    }
    if (lst.isSymbolicLink()) {
      throw new Error(`Refusing to delete "${safeRel}": path segment "${cur}" is a symlink.`);
    }
    const realCur = realpathSync(cur);
    if (!isPathInsideRoot(realCur, realRoot)) {
      throw new Error(`Refusing to delete "${safeRel}": resolved path "${realCur}" escapes "${realRoot}".`);
    }
  }
}

export function assertSafeSwarmDeletePaths(convId) {
  const safeRel = sanitizeConvId(convId);
  if (safeRel === 'default') {
    throw new Error('Refusing to delete the default swarm directory.');
  }
  const dataDir = getDataDir();
  const swarmsRoot = resolve(join(dataDir, 'swarms'));
  const wtRoot = resolve(join(dataDir, 'worktrees'));
  const segs = safeRel.split('/');
  assertNoSymlinkSegments(swarmsRoot, segs, safeRel);
  assertNoSymlinkSegments(wtRoot, segs, safeRel);
  const swarmDir = resolve(getSwarmDir(convId));
  const worktreeDir = resolve(getWorktreeBaseDir(convId));
  if (!isPathInsideRoot(swarmDir, swarmsRoot)) {
    throw new Error(`Refusing to delete "${safeRel}": swarm path escapes swarms root.`);
  }
  if (!isPathInsideRoot(worktreeDir, wtRoot)) {
    throw new Error(`Refusing to delete "${safeRel}": worktree path escapes worktrees root.`);
  }
  return { safeRel, swarmsRoot, wtRoot, swarmDir, worktreeDir };
}

function isValidSubSwarmDir(childDir) {
  if (existsSync(join(childDir, '.session.lock')) || existsSync(join(childDir, 'board.jsonl'))) {
    return true;
  }
  const membersPath = join(childDir, 'members.json');
  if (!existsSync(membersPath)) return false;
  const parsed = readJsonSafe(membersPath, null);
  return Boolean(
    parsed &&
    typeof parsed === 'object' &&
    parsed.members &&
    typeof parsed.members === 'object' &&
    !Array.isArray(parsed.members),
  );
}

function findNestedSubSwarmRelPaths(swarmDir, relPrefix = '') {
  const found = [];
  let entries;
  try {
    entries = readdirSync(swarmDir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const childDir = join(swarmDir, ent.name);
    const childRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (isValidSubSwarmDir(childDir)) {
      found.push(childRel);
    }
    found.push(...findNestedSubSwarmRelPaths(childDir, childRel));
  }
  return found;
}

function dirHasDescendantGit(dir, maxDepth = 4) {
  if (maxDepth <= 0) return false;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (ent.name === '.git') return true;
    const child = join(dir, ent.name);
    if (existsSync(join(child, '.git'))) return true;
    if (dirHasDescendantGit(child, maxDepth - 1)) return true;
  }
  return false;
}

function findNestedWorktreeTopSegs(worktreeDir) {
  const protectedSegs = new Set();
  let entries;
  try {
    entries = readdirSync(worktreeDir, { withFileTypes: true });
  } catch {
    return protectedSegs;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const child = join(worktreeDir, ent.name);
    // An immediate worker worktree/clone has `.git` directly inside it;
    // a nested sub-swarm namespace has `.git` one or more levels deeper.
    if (!existsSync(join(child, '.git')) && dirHasDescendantGit(child)) {
      protectedSegs.add(ent.name);
    }
  }
  return protectedSegs;
}

export function removeSwarmDirsOnDisk(convId, { heldLock = null } = {}) {
  const { safeRel, swarmsRoot, wtRoot, swarmDir, worktreeDir } = assertSafeSwarmDeletePaths(convId);
  const hasSwarmDir = isPathInsideRoot(swarmDir, swarmsRoot) && existsSync(swarmDir);
  const hasWtDir = isPathInsideRoot(worktreeDir, wtRoot) && existsSync(worktreeDir);
  if (hasSwarmDir) {
    const lockInfo = inspectSessionLock(swarmDir);
    const heldByCaller = Boolean(
      heldLock &&
      lockInfo.holder?.pid === process.pid &&
      lockInfo.holder?.owner &&
      lockInfo.holder.owner === heldLock.owner,
    );
    if (lockInfo.isActive && !heldByCaller) {
      throw new Error(`Swarm conversation "${safeRel}" is actively owned by live process PID ${lockInfo.pid || 'unknown'}; close it first.`);
    }
  }
  const nestedSubSwarms = hasSwarmDir ? findNestedSubSwarmRelPaths(swarmDir) : [];
  const nestedWtTopSegs = hasWtDir ? findNestedWorktreeTopSegs(worktreeDir) : new Set();
  let swarmCleaned = false;
  let worktreeCleaned = false;

  if (nestedSubSwarms.length > 0 || nestedWtTopSegs.size > 0) {
    const protectedTopSegs = new Set([
      ...nestedSubSwarms.map((r) => r.split('/')[0]),
      ...nestedWtTopSegs,
    ]);
    const protectedWorkersSubSegs = new Set(
      nestedSubSwarms
        .filter((r) => r.startsWith('workers/'))
        .map((r) => r.split('/')[1])
        .filter(Boolean),
    );
    if (hasSwarmDir) {
      let ownEntries = [];
      try { ownEntries = readdirSync(swarmDir, { withFileTypes: true }); } catch { ownEntries = []; }
      for (const ent of ownEntries) {
        if (ent.name === 'workers' && ent.isDirectory() && protectedWorkersSubSegs.size > 0) {
          const workersDir = join(swarmDir, 'workers');
          let wEntries = [];
          try { wEntries = readdirSync(workersDir, { withFileTypes: true }); } catch { wEntries = []; }
          for (const wEnt of wEntries) {
            if (wEnt.isDirectory() && protectedWorkersSubSegs.has(wEnt.name)) continue;
            rmSync(join(workersDir, wEnt.name), { recursive: true, force: true });
            swarmCleaned = true;
          }
          continue;
        }
        if (ent.isDirectory() && protectedTopSegs.has(ent.name)) continue;
        if (ent.isFile() || ent.name === 'workers') {
          rmSync(join(swarmDir, ent.name), { recursive: true, force: true });
          swarmCleaned = true;
        }
      }
    }
    if (hasWtDir) {
      let wtEntries = [];
      try { wtEntries = readdirSync(worktreeDir, { withFileTypes: true }); } catch { wtEntries = []; }
      for (const ent of wtEntries) {
        if (ent.isDirectory() && protectedTopSegs.has(ent.name)) continue;
        rmSync(join(worktreeDir, ent.name), { recursive: true, force: true });
        worktreeCleaned = true;
      }
    }
  } else {
    if (hasSwarmDir) {
      rmSync(swarmDir, { recursive: true, force: true });
      swarmCleaned = true;
    }
    if (hasWtDir) {
      rmSync(worktreeDir, { recursive: true, force: true });
      worktreeCleaned = true;
    }
  }
  const swarmRemoved = hasSwarmDir && !existsSync(swarmDir);
  const worktreeRemoved = hasWtDir && !existsSync(worktreeDir);
  return {
    safeRel,
    swarmDir,
    worktreeDir,
    swarmRemoved,
    worktreeRemoved,
    swarmCleaned,
    worktreeCleaned,
    ...(nestedSubSwarms.length > 0 ? { preservedSubSwarms: nestedSubSwarms } : {}),
  };
}

export function appendJsonl(filePath, record, { fsync = false } = {}) {
  ensureDir(dirname(filePath));
  const line = `${JSON.stringify(record)}\n`;
  if (!fsync) {
    appendFileSync(filePath, line, 'utf-8');
    return;
  }
  const fd = openSync(filePath, 'a', 0o600);
  try {
    writeFileSync(fd, line, 'utf-8');
    try { fsyncSync(fd); } catch { /* ignore fsync unsupported on virtual fs */ }
  } finally {
    closeSync(fd);
  }
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf-8').trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function readJsonlSafe(filePath) {
  try {
    if (!existsSync(filePath)) return [];
    const raw = readFileSync(filePath, 'utf-8');
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        out.push(JSON.parse(trimmed));
      } catch {
        // skip corrupted tail line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function statMtimeMs(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return -1;
  }
}

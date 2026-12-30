import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { ensureDir, getDataDir, getWorktreeBaseDir, withFileLockAsync } from './paths.mjs';
import { truncateOutput } from './platform.mjs';

const execFileAsync = promisify(execFile);
const SAFE_NONEXISTENT_HOOKS = process.platform === 'win32' ? 'NUL' : '/dev/null';
const BASE_SAFE_GIT_CONFIG = [
  '-c', 'core.fsmonitor=false',
  '-c', `core.hooksPath=${SAFE_NONEXISTENT_HOOKS}`,
  '-c', 'core.sshCommand=false',
  '-c', 'core.pager=cat',
  '-c', 'core.editor=false',
  '-c', 'protocol.ext.allow=never',
  '-c', 'protocol.allow=user',
  '-c', 'submodule.recurse=false',
  '-c', 'credential.helper=',
  '-c', 'diff.external=',
  '-c', 'core.gitproxy=',
  '-c', 'filter.lfs.clean=',
  '-c', 'filter.lfs.smudge=',
  '-c', 'filter.lfs.process=',
  '-c', 'filter.lfs.required=false',
  '-c', 'uploadpack.packObjectsHook=',
];

function buildCleanGitEnv() {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^GIT_/i.test(k)) continue;
    clean[k] = v;
  }
  clean.GIT_CONFIG_NOSYSTEM = '1';
  clean.GIT_TERMINAL_PROMPT = '0';
  clean.GIT_SSH_COMMAND = 'false';
  clean.GIT_ASKPASS = 'true';
  return clean;
}

function isWithinDir(parentDir, childDir) {
  const pNorm = process.platform === 'win32' ? resolve(parentDir).toLowerCase() : resolve(parentDir);
  const cNorm = process.platform === 'win32' ? resolve(childDir).toLowerCase() : resolve(childDir);
  if (cNorm === pNorm) return false; // managed workspace must be strictly inside worktrees root
  const prefix = pNorm.endsWith(sep) ? pNorm : pNorm + sep;
  return cNorm.startsWith(prefix);
}

function findGitDirNoExec(startDir) {
  let cur = resolve(startDir);
  for (let i = 0; i < 32; i++) {
    const dotGit = join(cur, '.git');
    if (existsSync(dotGit)) {
      try {
        const st = statSync(dotGit);
        if (st.isDirectory()) return { repoRoot: cur, gitDir: dotGit };
        if (st.isFile()) {
          const txt = readFileSync(dotGit, 'utf-8');
          const m = txt.match(/^\s*gitdir:\s*(.+?)\s*$/mi);
          if (m) {
            const gd = isAbsolute(m[1]) ? resolve(m[1]) : resolve(cur, m[1]);
            return { repoRoot: cur, gitDir: gd };
          }
        }
      } catch {
        // continue
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function stripUnquotedComment(str) {
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === '#' || ch === ';')) {
      return str.slice(0, i);
    }
  }
  return str;
}

function joinContinuedLines(text) {
  const rawLines = text.split(/\r?\n/);
  const joined = [];
  let buf = '';
  for (const raw of rawLines) {
    const combined = buf ? `${buf}${raw}` : raw;
    let inQuotes = false;
    let escaped = false;
    let commentIdx = -1;
    for (let i = 0; i < combined.length; i++) {
      const ch = combined[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inQuotes) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inQuotes = !inQuotes;
        continue;
      }
      if (!inQuotes && (ch === '#' || ch === ';')) {
        commentIdx = i;
        break;
      }
    }
    if (commentIdx === -1 && /\\$/.test(combined)) {
      let slashCount = 0;
      for (let i = combined.length - 1; i >= 0 && combined[i] === '\\'; i--) slashCount++;
      if (slashCount % 2 === 1) {
        buf = combined.slice(0, -1);
        continue;
      }
    }
    joined.push(combined);
    buf = '';
  }
  if (buf) joined.push(buf);
  return joined;
}

function parseGitSectionHeader(line, absPath) {
  // Expects line already trimmed and starting with '['
  let i = 1;
  while (i < line.length && /\s/.test(line[i])) i++;
  const secStart = i;
  while (i < line.length && /[a-zA-Z0-9._-]/.test(line[i])) i++;
  const rawSec = line.slice(secStart, i);
  if (!rawSec) {
    throw new Error(`Untrusted git config blocked: malformed section header in "${absPath}".`);
  }
  while (i < line.length && /\s/.test(line[i])) i++;
  let subsection = '';
  let hasQuotedSub = false;
  if (line[i] === '"') {
    hasQuotedSub = true;
    i++;
    let sub = '';
    let closed = false;
    while (i < line.length) {
      const ch = line[i];
      if (ch === '\\') {
        if (i + 1 >= line.length) {
          throw new Error(`Untrusted git config blocked: unterminated escape in section header in "${absPath}".`);
        }
        sub += line[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        closed = true;
        i++;
        break;
      }
      sub += ch;
      i++;
    }
    if (!closed) {
      throw new Error(`Untrusted git config blocked: unterminated subsection quote in "${absPath}".`);
    }
    subsection = sub;
    while (i < line.length && /\s/.test(line[i])) i++;
  }
  if (line[i] !== ']') {
    throw new Error(`Untrusted git config blocked: malformed section header in "${absPath}".`);
  }
  const rest = stripUnquotedComment(line.slice(i + 1)).trim();
  const lowerRaw = rawSec.toLowerCase();
  let section = lowerRaw;
  if (!hasQuotedSub && rawSec.includes('.')) {
    const dotIdx = rawSec.indexOf('.');
    section = rawSec.slice(0, dotIdx).toLowerCase();
    // R5 #4: Deprecated dot-syntax subsections are case-insensitive in git (e.g. [remote.UpStream] -> remote.upstream)
    subsection = rawSec.slice(dotIdx + 1).toLowerCase();
  }
  return { section, subsection, rest };
}

function unquoteGitValue(raw) {
  let out = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && inQuotes && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else out += next;
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    out += ch;
  }
  return out.trim();
}

function collectGitAttributesFiles(repoRoot, gitDir, commonDir = null) {
  const files = [];
  // R5 #4: Relaxed limits (maxDepth=64, maxEntries=200000) to avoid false rejections on deep monorepos
  const maxEntries = 200000;
  const maxDepth = 64;
  let seenEntries = 0;

  const walk = (dir, depth) => {
    if (depth > maxDepth) {
      throw new Error('Untrusted git config blocked: repository directory depth exceeds .gitattributes scan limit.');
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      seenEntries++;
      if (seenEntries > maxEntries) {
        throw new Error('Untrusted git config blocked: repository exceeds .gitattributes scan entry limit.');
      }
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (ent.name === '.git') continue;
        walk(join(dir, ent.name), depth + 1);
      } else if (ent.isFile() && ent.name === '.gitattributes') {
        files.push(join(dir, ent.name));
      }
    }
  };

  walk(repoRoot, 0);
  files.push(join(gitDir, 'info', 'attributes'));
  if (commonDir) files.push(join(commonDir, 'info', 'attributes'));
  return files;
}

function parseFilterAttrsFromLine(line, filters) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return;
  let i = 0;
  while (i < trimmed.length) {
    const idx = trimmed.indexOf('filter=', i);
    if (idx === -1) break;
    if (idx > 0 && !/\s/.test(trimmed[idx - 1])) {
      i = idx + 7;
      continue;
    }
    let j = idx + 7;
    if (trimmed[j] === '"') {
      j++;
      let val = '';
      while (j < trimmed.length && trimmed[j] !== '"') {
        if (trimmed[j] === '\\' && j + 1 < trimmed.length) {
          val += trimmed[j + 1];
          j += 2;
        } else {
          val += trimmed[j];
          j++;
        }
      }
      if (val) filters.add(val);
      i = j + 1;
    } else {
      const start = j;
      while (j < trimmed.length && !/\s/.test(trimmed[j])) j++;
      const val = trimmed.slice(start, j);
      if (val) filters.add(val);
      i = j;
    }
  }
}

/**
 * Pure-Node inspection of repo-local git config/attributes BEFORE executing git (R3 #2, R4 #10).
 * Neutralizes filter.<name>.* and remote.<name>.uploadpack/receivepack across all remotes and
 * sub-directory .gitattributes, and fails closed on includeIf, malformed headers, unsafe names,
 * core.attributesfile, or escaping include.path.
 */
export function inspectRepoConfig(startDir) {
  const extraConfig = [];
  const filters = new Set(['lfs']);
  const remotesToNeutralize = new Set(['origin']);
  const loc = findGitDirNoExec(startDir);
  if (!loc) return extraConfig;

  const { repoRoot, gitDir } = loc;
  let commonDir = null;
  const visited = new Set();

  const tryReal = (p) => {
    try { return realpathSync(p); } catch { return resolve(p); }
  };

  const isAllowedIncludeTarget = (incTarget) => {
    const inLogical =
      isWithinDir(gitDir, incTarget) ||
      isWithinDir(repoRoot, incTarget) ||
      Boolean(commonDir && isWithinDir(commonDir, incTarget));
    if (!inLogical) return false;
    if (!existsSync(incTarget)) return true;
    const realTarget = tryReal(incTarget);
    const realGitDir = tryReal(gitDir);
    const realRepoRoot = tryReal(repoRoot);
    const realCommonDir = commonDir ? tryReal(commonDir) : null;
    return (
      isWithinDir(realGitDir, realTarget) ||
      isWithinDir(realRepoRoot, realTarget) ||
      Boolean(realCommonDir && isWithinDir(realCommonDir, realTarget))
    );
  };

  const processKeyValue = (section, subsection, kvLine, abs, depth = 0) => {
    const clean = stripUnquotedComment(kvLine).trim();
    if (!clean) return;
    const kv = clean.match(/^([a-zA-Z0-9._-]+)\s*=\s*(.*)$/);
    if (!kv) return;
    const key = kv[1].toLowerCase();
    const val = unquoteGitValue(kv[2].trim());
    if (section === 'include' && key === 'path') {
      // R5 #4: Block tilde-expanded include.path (~/..., ~user/...) before any filesystem lookup
      if (val.startsWith('~')) {
        throw new Error(`Untrusted git config blocked: include.path with tilde expansion escapes repository ("${val}").`);
      }
      const incTarget = isAbsolute(val) ? resolve(val) : resolve(dirname(abs), val);
      if (!isAllowedIncludeTarget(incTarget)) {
        throw new Error(`Untrusted git config blocked: include.path escapes repository ("${val}").`);
      }
      scanConfigFile(incTarget, depth + 1);
    }
    if (section === 'includeif' || section.startsWith('includeif.')) {
      throw new Error(`Untrusted git config blocked: conditional includeIf directive found in "${abs}".`);
    }
    if (section === 'core' && key === 'attributesfile') {
      throw new Error(`Untrusted git config blocked: repo-local core.attributesFile override is not permitted ("${val}").`);
    }
    if (section === 'remote' && (key === 'uploadpack' || key === 'receivepack')) {
      const remoteName = subsection || 'origin';
      remotesToNeutralize.add(remoteName);
    }
    if (section === 'filter' && /^(?:clean|smudge|process)$/.test(key) && subsection) {
      filters.add(subsection);
    }
  };

  const scanConfigFile = (cfgPath, depth = 0) => {
    if (depth > 4) {
      throw new Error('Untrusted git config blocked: include nesting depth exceeded.');
    }
    const abs = resolve(cfgPath);
    if (visited.has(abs) || !existsSync(abs)) return;
    visited.add(abs);
    let text;
    try {
      text = readFileSync(abs, 'utf-8');
    } catch {
      throw new Error(`Untrusted git config blocked: unreadable config file "${abs}".`);
    }
    let section = '';
    let subsection = '';
    for (const rawLine of joinContinuedLines(text)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      if (line.startsWith('[')) {
        const parsed = parseGitSectionHeader(line, abs);
        section = parsed.section;
        subsection = parsed.subsection;
        if (section === 'includeif' || section.startsWith('includeif.')) {
          throw new Error(`Untrusted git config blocked: conditional includeIf directive found in "${abs}".`);
        }
        if (section === 'filter' && subsection) {
          filters.add(subsection);
        }
        if (parsed.rest) {
          processKeyValue(section, subsection, parsed.rest, abs, depth);
        }
        continue;
      }
      processKeyValue(section, subsection, line, abs, depth);
    }
  };

  const commonDirFile = join(gitDir, 'commondir');
  if (existsSync(commonDirFile)) {
    try {
      const rel = readFileSync(commonDirFile, 'utf-8').trim();
      if (rel) commonDir = resolve(gitDir, rel);
    } catch { /* ignore */ }
  }

  // R5 #4: Scan BOTH config AND config.worktree in gitDir and commonDir
  scanConfigFile(join(gitDir, 'config'));
  scanConfigFile(join(gitDir, 'config.worktree'));
  if (commonDir) {
    scanConfigFile(join(commonDir, 'config'));
    scanConfigFile(join(commonDir, 'config.worktree'));
  }

  // Seam 3: Scan ALL .gitattributes files recursively across subdirectories + info/attributes
  const attrFiles = collectGitAttributesFiles(repoRoot, gitDir, commonDir);
  for (const af of attrFiles) {
    if (!existsSync(af)) continue;
    let attrText;
    try {
      attrText = readFileSync(af, 'utf-8');
    } catch {
      continue;
    }
    for (const attrLine of attrText.split(/\r?\n/)) {
      parseFilterAttrsFromLine(attrLine, filters);
    }
  }

  // Seam 4: Neutralize uploadpack/receivepack on ALL discovered remotes (not just origin)
  for (const remoteName of remotesToNeutralize) {
    if (!/^[a-zA-Z0-9._-]+$/.test(remoteName)) {
      throw new Error(`Untrusted git config blocked: unsafe remote name "${remoteName}" with uploadpack/receivepack override.`);
    }
    extraConfig.push(
      '-c', `remote.${remoteName}.uploadpack=git-upload-pack`,
      '-c', `remote.${remoteName}.receivepack=git-receive-pack`,
    );
  }

  // Seam 2: Fail closed on any filter name that cannot be safely overridden with -c filter.<name>.*
  for (const f of filters) {
    if (!/^[a-zA-Z0-9._-]+$/.test(f)) {
      throw new Error(`Untrusted git config blocked: unsafe filter name "${f}" cannot be safely neutralized.`);
    }
    extraConfig.push(
      '-c', `filter.${f}.clean=`,
      '-c', `filter.${f}.smudge=`,
      '-c', `filter.${f}.process=`,
      '-c', `filter.${f}.required=false`,
    );
  }
  return extraConfig;
}

async function git(args, cwd, { extraConfig = [] } = {}) {
  const timeoutMs = Math.max(5000, Number(process.env.OPEN_SWARM_GIT_TIMEOUT_MS) || 120000);
  const fullArgs = [...BASE_SAFE_GIT_CONFIG, ...extraConfig, ...args];
  try {
    const { stdout, stderr } = await execFileAsync('git', fullArgs, {
      cwd,
      env: buildCleanGitEnv(),
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    return {
      ok: false,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || err.message || '').toString().trim(),
      code: err.code ?? 1,
    };
  }
}

export async function isGitRepo(dir) {
  if (!dir || !existsSync(dir)) return false;
  const extraConfig = inspectRepoConfig(dir);
  const r = await git(['rev-parse', '--is-inside-work-tree'], dir, { extraConfig });
  return r.ok && r.stdout === 'true';
}

export async function getRepoRoot(dir) {
  const extraConfig = inspectRepoConfig(dir);
  const r = await git(['rev-parse', '--show-toplevel'], dir, { extraConfig });
  return r.ok ? r.stdout : null;
}

export async function hasHeadCommit(repoRoot) {
  const extraConfig = inspectRepoConfig(repoRoot);
  const r = await git(['rev-parse', '--verify', 'HEAD'], repoRoot, { extraConfig });
  return r.ok ? r.stdout : null;
}

export async function provisionWorkspace({ mode = 'inherit', baseWorkspace, convId, workerName }) {
  const reqMode = mode === 'share' || mode === 'branch' ? mode : 'inherit';
  if (reqMode === 'inherit') {
    return {
      mode: 'inherit',
      path: baseWorkspace,
      managed: false,
    };
  }

  // Neutralize repo-local config BEFORE any git invocation (R3 #2)
  const extraConfig = inspectRepoConfig(baseWorkspace);

  const repoRoot = await getRepoRoot(baseWorkspace);
  if (!repoRoot) {
    throw new Error(`Workspace isolation (${reqMode}) failed: "${baseWorkspace}" is not a git repository.`);
  }

  const headSha = await hasHeadCommit(repoRoot);
  if (!headSha) {
    throw new Error(`Workspace isolation (${reqMode}) failed: git repository at "${repoRoot}" has no commits yet (unborn HEAD).`);
  }

  const statusRes = await git(['status', '--porcelain'], repoRoot, { extraConfig });
  const dirtyBase = Boolean(statusRes.ok && statusRes.stdout.length > 0);

  if (typeof workerName !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(workerName)) {
    throw new Error(`Workspace isolation (${reqMode}) failed: invalid workerName "${workerName}".`);
  }

  const worktreeBase = getWorktreeBaseDir(convId);
  ensureDir(worktreeBase);
  const targetDir = join(worktreeBase, workerName);
  assertManagedWorktreePath(targetDir);

  // Clean up stale directory if one survived a prior crash (never overwrite dirty git, ignored secrets, or non-empty non-git dir)
  if (existsSync(targetDir)) {
    const targetLst = lstatSync(targetDir);
    if (!targetLst.isDirectory()) {
      throw new Error(`Workspace isolation (${reqMode}) failed: existing path "${targetDir}" is not a directory.`);
    }
    const staleStatus = await git(['status', '--porcelain', '--ignored=matching'], targetDir, { extraConfig });
    if (staleStatus.ok && staleStatus.stdout.length > 0) {
      const classified = classifyGitStatusLines(targetDir, staleStatus.stdout, { strictNodeModules: true });
      if (classified.dirtyLines.length > 0) {
        throw new Error(`Workspace isolation (${reqMode}) failed: existing directory "${targetDir}" has uncommitted changes.`);
      }
      if (classified.ignoredFiles.length > 0) {
        throw new Error(
          `Workspace isolation (${reqMode}) failed: existing directory "${targetDir}" has protected ignored file(s) (${classified.ignoredFiles.slice(0, 5).join(', ')}); refusing to overwrite.`,
        );
      }
    }
    if (!staleStatus.ok) {
      let existingEntries;
      try {
        existingEntries = readdirSync(targetDir);
      } catch {
        throw new Error(`Workspace isolation (${reqMode}) failed: cannot inspect existing non-git directory "${targetDir}".`);
      }
      if (existingEntries.length > 0) {
        throw new Error(`Workspace isolation (${reqMode}) failed: existing non-git directory "${targetDir}" is not empty; refusing to overwrite.`);
      }
    }
    if (reqMode === 'share') {
      await git(['worktree', 'remove', '--force', targetDir], repoRoot, { extraConfig });
    }
    try {
      rmSync(targetDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    if (reqMode === 'share') {
      await git(['worktree', 'prune'], repoRoot, { extraConfig });
    }
  }

  // Use SHA-256 hash of full convId so different conversations never collide or delete each other's branches (M-39)
  const convHash = createHash('sha256').update(String(convId || 'default')).digest('hex').slice(0, 12);
  const baseBranch = `open-swarm/${convHash}-${workerName}`;
  let branch = baseBranch;

  if (reqMode === 'branch') {
    // True isolated clone with its own .git directory and ref store
    const cloneRes = await git(['clone', '--upload-pack=git-upload-pack', '--no-hardlinks', '--no-checkout', repoRoot, targetDir], worktreeBase, { extraConfig });
    if (!cloneRes.ok) {
      try { rmSync(targetDir, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new Error(`Workspace isolation (branch) failed: git clone error (${cloneRes.stderr || 'unknown'}).`);
    }
    let coRes = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) branch = `${baseBranch}-${randomBytes(4).toString('hex')}`;
      coRes = await git(['checkout', '-b', branch, headSha], targetDir, { extraConfig });
      if (coRes.ok) break;
    }
    if (!coRes || !coRes.ok) {
      try { rmSync(targetDir, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new Error(`Workspace isolation (branch) failed: git checkout -b failed (${coRes?.stderr || 'unknown'}).`);
    }
    return {
      mode: 'branch',
      kind: 'clone',
      path: targetDir,
      repoRoot,
      branch,
      baseHead: headSha,
      dirtyBase,
      managed: true,
    };
  }

  let addRes = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const branchCheck = await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], repoRoot, { extraConfig });
    if (branchCheck.ok) {
      // Never force-delete an existing branch (could hold unmerged work); allocate a random suffix
      branch = `${baseBranch}-${randomBytes(4).toString('hex')}`;
      continue;
    }
    addRes = await git(['worktree', 'add', '-b', branch, targetDir, 'HEAD'], repoRoot, { extraConfig });
    if (addRes.ok) break;
    branch = `${baseBranch}-${randomBytes(4).toString('hex')}`;
  }
  if (!addRes || !addRes.ok) {
    throw new Error(`Workspace isolation (share) failed: git worktree add failed (${addRes?.stderr || 'unknown'}).`);
  }

  return {
    mode: 'share',
    kind: 'worktree',
    path: targetDir,
    repoRoot,
    branch,
    baseHead: headSha,
    dirtyBase,
    managed: true,
  };
}

function assertManagedWorktreePath(targetDir) {
  if (!targetDir || typeof targetDir !== 'string') {
    throw new Error('Refusing workspace cleanup: missing managed path.');
  }
  const managedRoot = resolve(getDataDir(), 'worktrees');
  const resolvedTarget = resolve(targetDir);
  if (!isWithinDir(managedRoot, resolvedTarget)) {
    throw new Error(`Refusing workspace cleanup: path "${targetDir}" is outside managed worktrees directory.`);
  }
  if (existsSync(resolvedTarget)) {
    let realRoot = managedRoot;
    try { realRoot = realpathSync(managedRoot); } catch { /* ignore */ }
    let realTarget = resolvedTarget;
    try { realTarget = realpathSync(resolvedTarget); } catch { /* ignore */ }
    if (!isWithinDir(realRoot, realTarget)) {
      throw new Error(`Refusing workspace cleanup: real path "${targetDir}" escapes managed worktrees directory.`);
    }
  }
}

const PURE_CACHE_DIRS = new Set([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.cache',
  '.turbo',
  '.parcel-cache',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'coverage',
  '.nyc_output',
  '.gradle',
]);

const DEPENDENCY_TREE_DIRS = new Set([
  'node_modules',
]);

const BUILD_OUTPUT_DIRS = new Set([
  'dist',
  'build',
  'out',
  'target',
]);

const EPHEMERAL_BASENAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
]);

const EPHEMERAL_BUILD_EXT_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx|d\.ts|css|scss|map|html|wasm|tsbuildinfo|o|obj|a|lib|so|dylib|dll|class|jar|rlib|rmeta|pyc|pyo|tmp|swp)$/i;
const EPHEMERAL_IGNORED_EXT_RE = /\.(?:pyc|pyo|tmp|swp)$/i;
const SENSITIVE_IGNORED_FILE_RE = /(?:^\.env(?:\.|$)|\.(?:key|pem|p12|pfx|jks|crt|cer|env|secret|local|sqlite|db|sql)$|(?:secrets?|credentials?|password|passwd|private[_-]?key|apikey|api[_-]?key|tokens?)|(?:^|[_.-])(?:private|auth)(?:[_.-]|$))/i;

function isSensitiveIgnoredName(name) {
  return Boolean(name && SENSITIVE_IGNORED_FILE_RE.test(name));
}

function collectSensitiveFilesInCacheDir(rootDir, relDir, { maxDepth = 6, maxEntries = 2000, failClosed = true } = {}) {
  const offenders = [];
  const baseRel = relDir.replace(/\/+$/, '');
  const stack = [{ rel: baseRel, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const { rel, depth } = stack.pop();
    const abs = join(rootDir, rel);
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      if (failClosed) offenders.push(`${rel}/ (unreadable)`);
      continue;
    }
    for (const ent of entries) {
      visited++;
      if (visited > maxEntries) {
        if (failClosed) offenders.push(`${rel}/ (scan limit exceeded)`);
        return offenders;
      }
      const childRel = `${rel}/${ent.name}`;
      if (ent.isSymbolicLink()) {
        if (failClosed || isSensitiveIgnoredName(ent.name)) {
          offenders.push(childRel);
        }
        continue;
      }
      if (ent.isDirectory()) {
        if (depth + 1 < maxDepth) {
          stack.push({ rel: childRel, depth: depth + 1 });
        } else if (failClosed) {
          offenders.push(`${childRel}/ (scan limit exceeded)`);
        }
        continue;
      }
      if (isSensitiveIgnoredName(ent.name)) {
        offenders.push(childRel);
      }
    }
  }
  return offenders;
}

function collectNonEphemeralFilesInBuildDir(rootDir, relDir, opts = {}) {
  const maxEntries = typeof opts === 'number' ? opts : (opts.maxEntries ?? 2000);
  const strictNodeModules = typeof opts === 'object' && Boolean(opts.strictNodeModules);
  const offenders = [];
  const stack = [relDir.replace(/\/+$/, '')];
  let visited = 0;
  let truncated = false;
  while (stack.length > 0) {
    const curRel = stack.pop();
    const curAbs = join(rootDir, curRel);
    let entries;
    try {
      entries = readdirSync(curAbs, { withFileTypes: true });
    } catch {
      offenders.push(`${curRel}/`);
      continue;
    }
    for (const ent of entries) {
      visited++;
      if (visited > maxEntries) {
        truncated = true;
        break;
      }
      const childRel = `${curRel}/${ent.name}`;
      if (ent.isSymbolicLink()) {
        offenders.push(childRel);
        continue;
      }
      if (ent.isDirectory()) {
        if (PURE_CACHE_DIRS.has(ent.name)) {
          const isDepTree = DEPENDENCY_TREE_DIRS.has(ent.name);
          const failClosed = strictNodeModules || !isDepTree;
          offenders.push(...collectSensitiveFilesInCacheDir(rootDir, childRel, {
            maxDepth: failClosed ? 6 : 5,
            maxEntries: 2000,
            failClosed,
          }));
        } else {
          stack.push(childRel);
        }
        continue;
      }
      if (!isEphemeralIgnoredPath(childRel)) {
        offenders.push(childRel);
      }
    }
    if (truncated) {
      offenders.push(`${curRel}/ (scan limit exceeded)`);
      break;
    }
  }
  return offenders;
}

/**
 * R6-10c / P1-6: Identifies regenerable build outputs / dependency caches so they do not
 * force manual `--force` cleanup, while keeping user/secret artifacts protected.
 */
export function isEphemeralIgnoredPath(relPath) {
  const raw = String(relPath || '').replace(/\\/g, '/').replace(/^"|"$/g, '');
  const isDir = raw.endsWith('/');
  const norm = raw.replace(/\/+$/, '');
  if (!norm) return false;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  const base = parts[parts.length - 1];
  if (!isDir && isSensitiveIgnoredName(base)) return false;
  if (parts.some((seg) => PURE_CACHE_DIRS.has(seg))) return true;
  if (EPHEMERAL_BASENAMES.has(base)) return true;
  if (EPHEMERAL_IGNORED_EXT_RE.test(base)) return true;
  if (parts.length > 1 && parts.slice(0, -1).some((seg) => BUILD_OUTPUT_DIRS.has(seg))) {
    return EPHEMERAL_BUILD_EXT_RE.test(base);
  }
  return false;
}

function classifyGitStatusLines(rootDir, statusStdout, { strictNodeModules = false } = {}) {
  const rawLines = statusStdout ? statusStdout.split(/\r?\n/).filter(Boolean) : [];
  const ignoredFiles = [];
  const ephemeralIgnoredFiles = [];
  const dirtyLines = [];
  for (const line of rawLines) {
    if (line.startsWith('!! ')) {
      const p = line.slice(3).trim();
      const normP = p.replace(/\\/g, '/').replace(/^"|"$/g, '');
      const isDirEntry = normP.endsWith('/');
      const segs = normP.replace(/\/+$/, '').split('/').filter(Boolean);
      const topSeg = segs[segs.length - 1];
      if (isDirEntry && PURE_CACHE_DIRS.has(topSeg)) {
        const isDepTree = DEPENDENCY_TREE_DIRS.has(topSeg);
        const failClosed = strictNodeModules || !isDepTree;
        const sensitiveInCache = collectSensitiveFilesInCacheDir(rootDir, normP, {
          maxDepth: failClosed ? 6 : 5,
          maxEntries: 2000,
          failClosed,
        });
        if (sensitiveInCache.length > 0) {
          ignoredFiles.push(...sensitiveInCache);
        } else {
          ephemeralIgnoredFiles.push(p);
        }
      } else if (isDirEntry && BUILD_OUTPUT_DIRS.has(topSeg) && !segs.some((s) => PURE_CACHE_DIRS.has(s))) {
        const offenders = collectNonEphemeralFilesInBuildDir(rootDir, normP, { maxEntries: 2000, strictNodeModules });
        if (offenders.length > 0) {
          ignoredFiles.push(...offenders);
        } else {
          ephemeralIgnoredFiles.push(p);
        }
      } else if (isEphemeralIgnoredPath(p)) {
        ephemeralIgnoredFiles.push(p);
      } else {
        ignoredFiles.push(p);
      }
    } else {
      dirtyLines.push(line);
    }
  }
  return { dirtyLines, ignoredFiles, ephemeralIgnoredFiles };
}

export async function inspectWorkspacePendingWork(wsInfo) {
  if (!wsInfo || !wsInfo.managed || !wsInfo.path || !existsSync(wsInfo.path)) {
    return { dirty: false, ignoredFiles: [], ephemeralIgnoredFiles: [], unmergedCommits: 0, dirtySummary: '', workerHead: null };
  }
  assertManagedWorktreePath(wsInfo.path);
  const extraConfig = inspectRepoConfig(wsInfo.path);

  // R4 #14 / R5 #7 / R6-10c / P1-5 / P2-6: Fail closed if git status cannot be inspected; surface non-ephemeral/sensitive ignored files
  const statusRes = await git(['status', '--porcelain', '--ignored=matching'], wsInfo.path, { extraConfig });
  if (!statusRes.ok) {
    throw new Error(
      `Refusing workspace cleanup: failed to inspect git status in "${wsInfo.path}" (${statusRes.stderr || 'unknown'}). Pass force: true to override.`,
    );
  }
  const { dirtyLines, ignoredFiles, ephemeralIgnoredFiles } = classifyGitStatusLines(wsInfo.path, statusRes.stdout, { strictNodeModules: false });
  const dirtySummary = dirtyLines.join('\n');
  const dirty = dirtyLines.length > 0;

  // R4 #14: Fail closed if HEAD cannot be inspected
  const workerHeadRes = await git(['rev-parse', '--verify', 'HEAD'], wsInfo.path, { extraConfig });
  if (!workerHeadRes.ok || !workerHeadRes.stdout) {
    throw new Error(
      `Refusing workspace cleanup: failed to inspect HEAD in "${wsInfo.path}" (${workerHeadRes.stderr || 'unknown'}). Pass force: true to override.`,
    );
  }
  const workerHead = workerHeadRes.stdout;

  let unmergedCommits = 0;
  if (wsInfo.baseHead && workerHead === wsInfo.baseHead) {
    unmergedCommits = 0;
  } else {
    // R4 #14 / R5 #7: Detect direct merge, cherry-pick (`git cherry`), and squash merge (touched-paths blob equivalence)
    let mergedIntoRepo = false;
    if (wsInfo.repoRoot && existsSync(wsInfo.repoRoot)) {
      const repoExtra = inspectRepoConfig(wsInfo.repoRoot);
      // Check A: direct commit ancestry
      const ancRes = await git(['merge-base', '--is-ancestor', workerHead, 'HEAD'], wsInfo.repoRoot, { extraConfig: repoExtra });
      if (ancRes.ok) {
        mergedIntoRepo = true;
      }
      // Check B: cherry-pick equivalence via git cherry (when workerHead exists in repoRoot object DB)
      if (!mergedIntoRepo && wsInfo.baseHead) {
        const cherryRes = await git(['cherry', 'HEAD', workerHead, wsInfo.baseHead], wsInfo.repoRoot, { extraConfig: repoExtra });
        if (cherryRes.ok && cherryRes.stdout) {
          const cherryLines = cherryRes.stdout.split(/\r?\n/).filter(Boolean);
          if (cherryLines.length > 0 && cherryLines.every((l) => l.startsWith('- '))) {
            mergedIntoRepo = true;
          }
        }
      }
      // Check C: squash merge / cross-clone cherry-pick via touched-paths blob equivalence
      // Only trust blob equality when main HEAD actually advanced from baseHead and each touched file changed on main
      if (!mergedIntoRepo && wsInfo.baseHead) {
        const mainHeadRes = await git(['rev-parse', '--verify', 'HEAD'], wsInfo.repoRoot, { extraConfig: repoExtra });
        const mainAdvRes = mainHeadRes.ok && mainHeadRes.stdout && mainHeadRes.stdout !== wsInfo.baseHead
          ? await git(['merge-base', '--is-ancestor', wsInfo.baseHead, 'HEAD'], wsInfo.repoRoot, { extraConfig: repoExtra })
          : { ok: false };
        if (mainAdvRes.ok) {
          const diffRes = await git(['diff', '--name-only', '-z', wsInfo.baseHead, 'HEAD'], wsInfo.path, { extraConfig });
          if (diffRes.ok && diffRes.stdout) {
            const touchedPaths = diffRes.stdout.split('\0').filter(Boolean);
            if (touchedPaths.length > 0) {
              let allMatched = true;
              const readLsTreeEntry = async (rev, p, cwd, cfg) => {
                const res = await git(['ls-tree', '-z', rev, '--', p], cwd, { extraConfig: cfg });
                if (!res.ok || !res.stdout) return null;
                const entry = res.stdout.split('\0').filter(Boolean)[0] || '';
                const tabIdx = entry.indexOf('\t');
                if (tabIdx <= 0) return null;
                // Format: "<mode> <type> <sha>"
                return entry.slice(0, tabIdx).trim();
              };
              for (const p of touchedPaths) {
                const baseEntry = await readLsTreeEntry(wsInfo.baseHead, p, wsInfo.repoRoot, repoExtra);
                const wEntry = await readLsTreeEntry('HEAD', p, wsInfo.path, extraConfig);
                const rEntry = await readLsTreeEntry('HEAD', p, wsInfo.repoRoot, repoExtra);
                // If main still matches baseHead for this file (mode + type + sha), worker's commit was not landed (or was reverted)
                if (rEntry === baseEntry) {
                  allMatched = false;
                  break;
                }
                if (wEntry === null && rEntry === null) continue; // deleted in both
                if (wEntry === null || rEntry === null || wEntry !== rEntry) {
                  allMatched = false;
                  break;
                }
              }
              if (allMatched) {
                mergedIntoRepo = true;
              }
            }
          }
        }
      }
    }
    if (mergedIntoRepo) {
      unmergedCommits = 0;
    } else if (wsInfo.baseHead) {
      const revRes = await git(['rev-list', '--count', `${wsInfo.baseHead}..HEAD`], wsInfo.path, { extraConfig });
      if (!revRes.ok) {
        throw new Error(
          `Refusing workspace cleanup: failed to count unmerged commits in "${wsInfo.path}" (${revRes.stderr || 'unknown'}). Pass force: true to override.`,
        );
      }
      unmergedCommits = Math.max(0, Number.parseInt(revRes.stdout, 10) || 0);
    } else {
      throw new Error(
        `Refusing workspace cleanup: cannot verify whether commits in "${wsInfo.path}" are merged (missing baseHead). Pass force: true to override.`,
      );
    }
  }
  return { dirty, ignoredFiles, ephemeralIgnoredFiles, unmergedCommits, dirtySummary, workerHead };
}

export async function cleanupWorkspace(wsInfo, { force = false, deleteBranchForce = false } = {}) {
  if (!wsInfo || !wsInfo.managed) return { cleaned: false };
  const repoRoot = wsInfo.repoRoot;
  const targetDir = wsInfo.path;
  const isClone = wsInfo.kind === 'clone' || wsInfo.mode === 'branch';

  // R3 #17: Strictly validate managed worktrees boundary BEFORE any delete
  assertManagedWorktreePath(targetDir);

  // R3 #21 / R5 #7: Protect dirty, unmerged, or ignored files unless force: true
  if (!force && targetDir && existsSync(targetDir)) {
    const check = await inspectWorkspacePendingWork(wsInfo);
    if (check.dirty || check.unmergedCommits > 0 || (check.ignoredFiles && check.ignoredFiles.length > 0)) {
      const reasons = [];
      if (check.unmergedCommits > 0) reasons.push(`${check.unmergedCommits} unmerged commit(s)`);
      if (check.dirty) reasons.push('uncommitted changes');
      if (check.ignoredFiles && check.ignoredFiles.length > 0) reasons.push(`${check.ignoredFiles.length} ignored file(s)`);
      throw new Error(
        `Refusing to delete ${wsInfo.mode || 'managed'} workspace at "${targetDir}" with ${reasons.join(' and ')}. Merge/land changes first or pass force: true.`,
      );
    }
  }

  const extraConfig = repoRoot && existsSync(repoRoot) ? inspectRepoConfig(repoRoot) : [];
  const warnings = [];
  const existedBefore = Boolean(targetDir && existsSync(targetDir));
  let didRemove = false;

  if (!isClone && repoRoot && targetDir) {
    const rmWtRes = await git(['worktree', 'remove', '--force', targetDir], repoRoot, { extraConfig });
    if (rmWtRes.ok && existedBefore && !existsSync(targetDir)) {
      didRemove = true;
    } else if (!rmWtRes.ok && existsSync(targetDir)) {
      warnings.push(`git worktree remove failed (exit ${rmWtRes.code ?? '?'}): ${rmWtRes.stderr || 'unknown'}`);
    }
  }

  if (targetDir && existsSync(targetDir)) {
    for (let i = 0; i < 4; i++) {
      try {
        rmSync(targetDir, { recursive: true, force: true });
        if (!existsSync(targetDir)) didRemove = true;
        break;
      } catch (err) {
        if (i === 3) warnings.push(`Failed to remove "${targetDir}": ${err?.message || String(err)}`);
        await new Promise((r) => setTimeout(r, 120 * (i + 1)));
      }
    }
  }

  if (!isClone && repoRoot) {
    const pruneRes = await git(['worktree', 'prune'], repoRoot, { extraConfig });
    if (!pruneRes.ok) {
      warnings.push(`git worktree prune failed (exit ${pruneRes.code ?? '?'}): ${pruneRes.stderr || 'unknown'}`);
    }
    if (wsInfo.branch) {
      const refExistsRes = await git(['show-ref', '--verify', '--quiet', `refs/heads/${wsInfo.branch}`], repoRoot, { extraConfig });
      if (refExistsRes.ok) {
        // Safe delete (-d) by default; callers pass deleteBranchForce:true only after verified squash merge (R6 #8)
        const brRes = await git(['branch', deleteBranchForce ? '-D' : '-d', wsInfo.branch], repoRoot, { extraConfig });
        if (brRes.ok) {
          didRemove = true;
        } else {
          warnings.push(`git branch ${deleteBranchForce ? '-D' : '-d'} "${wsInfo.branch}" failed (exit ${brRes.code ?? '?'}): ${brRes.stderr || 'unknown'}`);
        }
      }
    }
  }
  return {
    cleaned: didRemove,
    ...(!didRemove ? { alreadyMissing: !existedBefore } : {}),
    path: targetDir,
    branch: wsInfo.branch || null,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

async function getFallbackAuthorConfig(repoRoot, extraConfig) {
  const nameRes = await git(['config', '--get', 'user.name'], repoRoot, { extraConfig });
  const emailRes = await git(['config', '--get', 'user.email'], repoRoot, { extraConfig });
  const authorCfg = [];
  if (!nameRes.ok || !nameRes.stdout) {
    authorCfg.push('-c', 'user.name=open-swarm');
  }
  if (!emailRes.ok || !emailRes.stdout) {
    authorCfg.push('-c', 'user.email=open-swarm@local');
  }
  return authorCfg;
}

/**
 * P0-1: Computes commit log, diff --stat, unified diff against baseHead, and optional uncommitted diff
 * for a managed share/branch workspace. Always runs inspectRepoConfig() first.
 */
export async function diffWorkspace(wsInfo, { includeUncommitted = true, maxBytes = 64 * 1024 } = {}) {
  if (!wsInfo || !wsInfo.managed || !wsInfo.path || !existsSync(wsInfo.path)) {
    throw new Error('Diff requires an active managed (share/branch) workspace.');
  }
  assertManagedWorktreePath(wsInfo.path);
  const extraConfig = inspectRepoConfig(wsInfo.path);

  const headRes = await git(['rev-parse', '--verify', 'HEAD'], wsInfo.path, { extraConfig });
  if (!headRes.ok || !headRes.stdout) {
    throw new Error(`Failed to inspect HEAD in "${wsInfo.path}": ${headRes.stderr || 'unknown'}`);
  }
  const workerHead = headRes.stdout;
  const baseHead = wsInfo.baseHead || workerHead;

  const pending = await inspectWorkspacePendingWork(wsInfo);
  const byteCap = Math.max(4096, Math.min(512 * 1024, Number(maxBytes) || 64 * 1024));

  let commits = [];
  let stat = '';
  let diffRaw = '';
  if (baseHead && workerHead !== baseHead) {
    const logRes = await git(['log', '--oneline', '--no-decorate', `${baseHead}..HEAD`], wsInfo.path, { extraConfig });
    if (logRes.ok && logRes.stdout) {
      commits = logRes.stdout.split(/\r?\n/).filter(Boolean);
    }
    const statRes = await git(['diff', '--no-ext-diff', '--stat', `${baseHead}..HEAD`], wsInfo.path, { extraConfig });
    if (statRes.ok) stat = statRes.stdout;
    const diffRes = await git(['diff', '--no-ext-diff', `${baseHead}..HEAD`], wsInfo.path, { extraConfig });
    if (diffRes.ok) diffRaw = diffRes.stdout;
  }

  let uncommittedRaw = '';
  const untrackedFiles = [];
  if (includeUncommitted) {
    const uncRes = await git(['diff', '--no-ext-diff', 'HEAD'], wsInfo.path, { extraConfig });
    if (uncRes.ok) uncommittedRaw = uncRes.stdout;
    for (const line of (pending.dirtySummary || '').split(/\r?\n/)) {
      if (line.startsWith('?? ')) {
        untrackedFiles.push(line.slice(3).trim().replace(/^"|"$/g, ''));
      }
    }
    // R6 #12: Include bounded content previews for untracked text files
    if (untrackedFiles.length > 0) {
      const previewParts = [];
      const maxPreviewBytes = Math.max(2048, Math.floor(byteCap / 2));
      let usedPreview = 0;
      const realRoot = realpathSync(wsInfo.path);
      for (const rel of untrackedFiles.slice(0, 20)) {
        if (usedPreview >= maxPreviewBytes) break;
        const abs = resolve(realRoot, rel);
        if (!isWithinDir(realRoot, abs)) continue;
        let lst;
        try { lst = lstatSync(abs); } catch { continue; }
        if (lst.isSymbolicLink() || !lst.isFile() || lst.nlink > 1) continue;
        // R7 #3: Resolve realpath to block parent-directory symlinks pointing outside the worktree
        let realFile;
        try { realFile = realpathSync(abs); } catch { continue; }
        if (!isWithinDir(realRoot, realFile)) continue;
        let realLst;
        try { realLst = lstatSync(realFile); } catch { continue; }
        if (!realLst.isFile() || realLst.nlink > 1) continue;
        const header = `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n`;
        if (realLst.size > 16384) {
          const note = `${header}@@ -0,0 +1 @@\n+[untracked file omitted: ${realLst.size} bytes > 16384 byte preview limit]\n`;
          previewParts.push(note);
          usedPreview += Buffer.byteLength(note, 'utf-8');
          continue;
        }
        let rawBuf;
        try { rawBuf = readFileSync(realFile); } catch { continue; }
        if (rawBuf.includes(0)) {
          const note = `${header}Binary files /dev/null and b/${rel} differ\n`;
          previewParts.push(note);
          usedPreview += Buffer.byteLength(note, 'utf-8');
          continue;
        }
        const text = rawBuf.toString('utf-8');
        const lines = text.split(/\r?\n/);
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
        const hunk = lines.map((l) => `+${l}`).join('\n');
        const chunk = `${header}@@ -0,0 +1,${lines.length} @@\n${hunk}\n`;
        previewParts.push(chunk);
        usedPreview += Buffer.byteLength(chunk, 'utf-8');
      }
      if (previewParts.length > 0) {
        uncommittedRaw = [uncommittedRaw, ...previewParts].filter(Boolean).join('\n');
      }
    }
  }

  const diffTrunc = truncateOutput(diffRaw, byteCap);
  const uncTrunc = truncateOutput(uncommittedRaw, Math.max(4096, Math.floor(byteCap / 2)));

  return {
    ok: true,
    mode: wsInfo.mode,
    branch: wsInfo.branch || null,
    baseHead,
    workerHead,
    commits,
    stat,
    diff: diffTrunc.text,
    uncommittedDiff: uncTrunc.text,
    untrackedFiles,
    dirty: pending.dirty,
    unmergedCommits: pending.unmergedCommits,
    ignoredFiles: pending.ignoredFiles || [],
    truncated: Boolean(diffTrunc.truncated || uncTrunc.truncated),
  };
}

/**
 * P0-1: Merges a managed share/branch workspace back into repoRoot under an async repo merge lock.
 * - Explicitly reports conflicts (never silent) and restores repoRoot cleanly without deleting the worktree.
 * - Always runs inspectRepoConfig() on both repoRoot and worker path before executing git.
 */
export async function mergeWorkspace(
  wsInfo,
  { strategy = 'merge', cleanup = true, commitMessage = null, allowDirtyMain = false } = {},
) {
  const strat = strategy === 'squash' || strategy === 'ff-only' ? strategy : 'merge';
  if (!['merge', 'squash', 'ff-only'].includes(strategy || 'merge')) {
    throw new Error(`Invalid merge strategy "${strategy}". Expected merge, squash, or ff-only.`);
  }
  if (!wsInfo || !wsInfo.managed || !wsInfo.path || !wsInfo.repoRoot || !wsInfo.branch) {
    throw new Error('Merge requires an active managed (share/branch) workspace with branch metadata.');
  }
  if (!existsSync(wsInfo.path)) {
    throw new Error(`Worker workspace does not exist: "${wsInfo.path}"`);
  }
  if (!existsSync(wsInfo.repoRoot)) {
    throw new Error(`Main repository root does not exist: "${wsInfo.repoRoot}"`);
  }
  assertManagedWorktreePath(wsInfo.path);

  const repoHash = createHash('sha256').update(resolve(wsInfo.repoRoot)).digest('hex').slice(0, 16);
  const lockPath = join(getDataDir(), 'locks', `${repoHash}.merge.lock`);

  return withFileLockAsync(lockPath, async () => {
    const repoExtra = inspectRepoConfig(wsInfo.repoRoot);
    const workerExtra = inspectRepoConfig(wsInfo.path);

    const pending = await inspectWorkspacePendingWork(wsInfo);
    if (pending.dirty) {
      throw new Error(
        `Refusing merge: worker workspace "${wsInfo.path}" has uncommitted changes. Commit or clean them first.`,
      );
    }

    const mainSymRef = await git(['symbolic-ref', '--quiet', 'HEAD'], wsInfo.repoRoot, { extraConfig: repoExtra });
    if (!mainSymRef.ok) {
      throw new Error('Refusing merge: main repository is in detached HEAD state. Checkout a branch before merging.');
    }

    const mainStatus = await git(['status', '--porcelain'], wsInfo.repoRoot, { extraConfig: repoExtra });
    if (!mainStatus.ok) {
      throw new Error(`Refusing merge: failed to inspect main repository status (${mainStatus.stderr || 'unknown'}).`);
    }
    const mainIsDirty = mainStatus.stdout.length > 0;
    if (!allowDirtyMain && mainIsDirty) {
      throw new Error(
        'Refusing merge: main repository has uncommitted changes. Commit/stash them or pass allowDirtyMain: true.',
      );
    }

    const stagedRes = await git(['diff', '--cached', '--name-only'], wsInfo.repoRoot, { extraConfig: repoExtra });
    if (!stagedRes.ok) {
      throw new Error(`Refusing merge: failed to inspect staged changes in main repository (${stagedRes.stderr || 'unknown'}).`);
    }
    const hasStaged = stagedRes.stdout.length > 0;
    // P0-1: Squash commit would absorb user's staged changes, and reset --merge would wipe them
    if (strat === 'squash' && hasStaged) {
      throw new Error(
        'Refusing squash merge: main repository has staged changes that would be absorbed or lost. Commit or unstage them first.',
      );
    }

    // R6 #8: Reuse single unified workerHead from inspectWorkspacePendingWork
    let workerHead = pending.workerHead;
    if (!workerHead) {
      const headRes = await git(['rev-parse', '--verify', 'HEAD'], wsInfo.path, { extraConfig: workerExtra });
      if (!headRes.ok || !headRes.stdout) {
        throw new Error(`Refusing merge: failed to inspect worker HEAD (${headRes.stderr || 'unknown'}).`);
      }
      workerHead = headRes.stdout;
    }

    if (pending.unmergedCommits === 0) {
      let cleaned = false;
      let cleanupWarning = null;
      if (cleanup) {
        try {
          const cleanRes = await cleanupWorkspace(wsInfo, { force: false });
          cleaned = Boolean(cleanRes.cleaned);
        } catch (err) {
          cleanupWarning = err?.message || String(err);
        }
      }
      return {
        ok: true,
        merged: false,
        alreadyUpToDate: true,
        strategy: strat,
        branch: wsInfo.branch,
        baseHead: wsInfo.baseHead || workerHead,
        workerHead,
        mergeCommit: null,
        cleaned,
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    const isClone = wsInfo.kind === 'clone' || wsInfo.mode === 'branch';
    let mergeRef = workerHead;
    if (isClone) {
      const fetchRes = await git(
        ['fetch', '--upload-pack=git-upload-pack', '--no-tags', wsInfo.path, wsInfo.branch],
        wsInfo.repoRoot,
        { extraConfig: repoExtra },
      );
      if (!fetchRes.ok) {
        throw new Error(`Failed to fetch branch "${wsInfo.branch}" from clone: ${fetchRes.stderr || 'unknown'}`);
      }
      const fetchHeadRes = await git(['rev-parse', '--verify', 'FETCH_HEAD'], wsInfo.repoRoot, { extraConfig: repoExtra });
      if (!fetchHeadRes.ok || fetchHeadRes.stdout !== workerHead) {
        throw new Error(`Refusing merge: fetched HEAD (${fetchHeadRes.stdout || 'unknown'}) does not match verified workerHead (${workerHead}).`);
      }
      mergeRef = workerHead;
    } else {
      const workerSymRef = await git(['symbolic-ref', '--quiet', 'HEAD'], wsInfo.path, { extraConfig: workerExtra });
      if (!workerSymRef.ok) {
        throw new Error(`Refusing merge: worker workspace "${wsInfo.path}" is in detached HEAD state (expected branch "${wsInfo.branch}").`);
      }
      const refCheck = await git(['rev-parse', '--verify', `refs/heads/${wsInfo.branch}`], wsInfo.repoRoot, { extraConfig: repoExtra });
      if (!refCheck.ok || refCheck.stdout !== workerHead) {
        throw new Error(`Refusing merge: branch "${wsInfo.branch}" HEAD changed concurrently during merge.`);
      }
      mergeRef = workerHead;
    }

    const authorCfg = await getFallbackAuthorConfig(wsInfo.repoRoot, repoExtra);
    const mergeMsg = String(commitMessage || `Merge ${wsInfo.branch} from open-swarm`).trim();
    let mergeRes;
    if (strat === 'ff-only') {
      mergeRes = await git(['merge', '--ff-only', mergeRef], wsInfo.repoRoot, { extraConfig: [...repoExtra, ...authorCfg] });
    } else if (strat === 'squash') {
      mergeRes = await git(['merge', '--squash', mergeRef], wsInfo.repoRoot, { extraConfig: [...repoExtra, ...authorCfg] });
    } else {
      mergeRes = await git(['merge', '--no-ff', '-m', mergeMsg, mergeRef], wsInfo.repoRoot, { extraConfig: [...repoExtra, ...authorCfg] });
    }

    if (!mergeRes.ok) {
      const conflictRes = await git(['diff', '--name-only', '--diff-filter=U'], wsInfo.repoRoot, { extraConfig: repoExtra });
      const conflictedFiles = conflictRes.ok && conflictRes.stdout
        ? conflictRes.stdout.split(/\r?\n/).filter(Boolean)
        : [];
      const mergeHeadRes = await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], wsInfo.repoRoot, { extraConfig: repoExtra });
      const hasMergeHead = Boolean(mergeHeadRes.ok && mergeHeadRes.stdout);
      const squashMsgRes = strat === 'squash'
        ? await git(['rev-parse', '--git-path', 'SQUASH_MSG'], wsInfo.repoRoot, { extraConfig: repoExtra })
        : { ok: false, stdout: '' };
      const squashMsgPath = squashMsgRes.ok && squashMsgRes.stdout
        ? resolve(wsInfo.repoRoot, squashMsgRes.stdout)
        : null;
      const hasSquashMsg = Boolean(squashMsgPath && existsSync(squashMsgPath));

      // P0-1: Restore ONLY when merge actually left state behind; never run blind `git reset --merge`
      // on a clean git refusal, which would destroy the user's staged files.
      if (strat === 'squash') {
        if (hasSquashMsg) {
          try { rmSync(squashMsgPath, { force: true }); } catch { /* ignore */ }
        }
        if (conflictedFiles.length > 0 || (hasSquashMsg && !mainIsDirty)) {
          await git(['reset', '--merge'], wsInfo.repoRoot, { extraConfig: repoExtra });
        }
      } else if (hasMergeHead || conflictedFiles.length > 0) {
        const abortRes = hasMergeHead
          ? await git(['merge', '--abort'], wsInfo.repoRoot, { extraConfig: repoExtra })
          : { ok: false };
        if ((hasMergeHead && !abortRes.ok) || (conflictedFiles.length > 0 && !hasStaged)) {
          await git(['reset', '--merge'], wsInfo.repoRoot, { extraConfig: repoExtra });
        }
      }

      const combinedErr = `${mergeRes.stdout}\n${mergeRes.stderr}`;
      const isConflict =
        conflictedFiles.length > 0 ||
        /conflict|would be overwritten by merge|cannot merge|local changes.*overwritten|untracked working tree files would be overwritten/i.test(combinedErr);
      return {
        ok: false,
        merged: false,
        conflict: isConflict,
        conflictedFiles,
        strategy: strat,
        branch: wsInfo.branch,
        workerPath: wsInfo.path,
        error: isConflict
          ? `Merge conflict in ${conflictedFiles.join(', ') || 'working tree'}; main workspace restored cleanly.`
          : `Merge failed (${mergeRes.stderr || mergeRes.stdout || 'unknown'}); main workspace restored cleanly.`,
      };
    }

    if (strat === 'squash') {
      const commitRes = await git(['commit', '-m', mergeMsg], wsInfo.repoRoot, { extraConfig: [...repoExtra, ...authorCfg] });
      if (!commitRes.ok) {
        if (!hasStaged) {
          await git(['reset', '--merge'], wsInfo.repoRoot, { extraConfig: repoExtra });
        }
        throw new Error(`Squash commit failed: ${commitRes.stderr || commitRes.stdout || 'unknown'}`);
      }
    }

    const newHeadRes = await git(['rev-parse', '--verify', 'HEAD'], wsInfo.repoRoot, { extraConfig: repoExtra });
    const mergeCommit = newHeadRes.ok ? newHeadRes.stdout : null;

    let cleaned = false;
    let cleanupWarning = null;
    if (cleanup) {
      try {
        const cleanRes = await cleanupWorkspace(wsInfo, { force: false, deleteBranchForce: strat === 'squash' });
        cleaned = Boolean(cleanRes.cleaned);
      } catch (err) {
        cleanupWarning = err?.message || String(err);
      }
    }

    return {
      ok: true,
      merged: true,
      alreadyUpToDate: false,
      strategy: strat,
      branch: wsInfo.branch,
      baseHead: wsInfo.baseHead || null,
      workerHead,
      mergeCommit,
      cleaned,
      ...(cleanupWarning ? { cleanupWarning } : {}),
    };
  });
}

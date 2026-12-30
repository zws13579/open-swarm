import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson } from '../server/paths.mjs';
import { DEFAULT_SETTINGS_CONFIG, normalizeBaseUrl } from '../server/profiles.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..');

export const PLUGIN_ITEMS = [
  'plugin.json',
  'mcp_config.json',
  'assets',
  'skills',
  'server',
  'sidecars',
];

export function parseArgs(argv) {
  const opts = {
    target: process.platform === 'win32' ? 'win' : 'local',
    mode: 'copy',
    distro: 'Ubuntu',
    migrateDefault: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--target requires a value.');
      opts.target = argv[++i];
    } else if (a === '--mode') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--mode requires a value.');
      opts.mode = argv[++i];
    } else if (a === '--distro') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--distro requires a value.');
      opts.distro = argv[++i];
    } else if (a === '--migrate-default') {
      opts.migrateDefault = true;
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  if (!['win', 'wsl', 'local', 'both'].includes(opts.target)) {
    throw new Error(`Unknown --target "${opts.target}". Use win, wsl, local, or both.`);
  }
  if (!['copy', 'link'].includes(opts.mode)) {
    throw new Error(`Unknown --mode "${opts.mode}". Use copy or link.`);
  }
  if (!opts.distro || !/^[A-Za-z0-9._-]+$/.test(opts.distro)) {
    throw new Error(`Invalid --distro "${opts.distro}".`);
  }
  return opts;
}

export function toWslPath(winPath) {
  const normalized = resolve(winPath).replace(/\\/g, '/');
  const m = normalized.match(/^([A-Za-z]):\/(.*)$/);
  if (!m) return normalized;
  return `/mnt/${m[1].toLowerCase()}/${m[2]}`;
}

function normCase(p) {
  const abs = resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function isSameOrNested(a, b) {
  const na = normCase(a);
  const nb = normCase(b);
  const sepChar = process.platform === 'win32' ? '\\' : '/';
  return (
    na === nb ||
    na.startsWith(nb.endsWith(sepChar) ? nb : nb + sepChar) ||
    nb.startsWith(na.endsWith(sepChar) ? na : na + sepChar)
  );
}

function uniqueBackupPath(basePath) {
  if (!existsSync(basePath)) return basePath;
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = `${basePath}.${ts}`;
  let idx = 1;
  while (existsSync(candidate)) {
    candidate = `${basePath}.${ts}.${idx++}`;
  }
  return candidate;
}

function isExcludedInstallEntry(srcPath) {
  const name = basename(srcPath);
  if (name === 'node_modules') return true;
  if (/^\.env(?:\..+)?$/i.test(name)) return true;
  if (/\.(?:bak|tmp)(?:\..*)?$/i.test(name)) return true;
  return false;
}

function migrateLegacyConfigObject(leg) {
  const nextCfg = structuredClone(DEFAULT_SETTINGS_CONFIG);
  if (leg?.providers && typeof leg.providers === 'object') {
    nextCfg.providers = {};
    for (const [k, p] of Object.entries(leg.providers)) {
      if (!p || typeof p !== 'object') continue;
      nextCfg.providers[k] = {
        name: String(p.name || k),
        baseUrl: normalizeBaseUrl(p.baseUrl),
        authType: p.authType || (p.apiKey ? 'api_key' : (p.envVar ? 'env' : 'none')),
        apiKey: p.apiKey || '',
        envVar: p.envVar || '',
      };
    }
    if (leg.activeProvider && nextCfg.providers[leg.activeProvider]) {
      nextCfg.activeProvider = leg.activeProvider;
    }
    if (leg.defaultModel) nextCfg.defaultModel = leg.defaultModel;
    if (leg.reasoningEffort) nextCfg.reasoningEffort = leg.reasoningEffort;
    return nextCfg;
  }

  if (leg?.profiles && typeof leg.profiles === 'object') {
    const entries = Object.entries(leg.profiles).filter(([, p]) => p && typeof p === 'object');
    if (entries.length > 0) {
      nextCfg.providers = {};
      for (const [k, p] of entries) {
        nextCfg.providers[k] = {
          name: String(p.displayName || p.name || k),
          baseUrl: p.baseUrl ? normalizeBaseUrl(p.baseUrl) : DEFAULT_SETTINGS_CONFIG.providers.magpie.baseUrl,
          authType: p.authType || (p.apiKey ? 'api_key' : (p.envVar ? 'env' : 'none')),
          apiKey: p.apiKey || '',
          envVar: p.envVar || '',
        };
      }
      const defKey = leg.defaultProfile && nextCfg.providers[leg.defaultProfile]
        ? leg.defaultProfile
        : Object.keys(nextCfg.providers)[0];
      nextCfg.activeProvider = defKey;
      const sel = leg.profiles[defKey];
      if (sel?.model) nextCfg.defaultModel = sel.model;
      if (sel?.reasoningEffort) nextCfg.reasoningEffort = sel.reasoningEffort;
    }
    return nextCfg;
  }

  return null;
}

function removeSymlinkOnly(linkPath) {
  try {
    unlinkSync(linkPath);
  } catch {
    rmdirSync(linkPath);
  }
}

export function installLocal(
  mode,
  migrateDefault = false,
  { homeDir = homedir(), repoRoot = REPO_ROOT } = {},
) {
  const srcRoot = resolve(repoRoot);
  for (const item of PLUGIN_ITEMS) {
    if (!existsSync(join(srcRoot, item))) {
      throw new Error(`Missing required plugin source item "${item}" in ${srcRoot}`);
    }
  }

  const pluginDir = join(homeDir, '.gemini', 'config', 'plugins', 'open-swarm');
  const configDir = join(homeDir, '.gemini', 'config', 'open-swarm');
  const settingsPath = join(configDir, 'settings.json');
  const legacyProfilesPath = join(configDir, 'profiles.json');

  if (isSameOrNested(pluginDir, srcRoot)) {
    throw new Error(`Refusing install: target "${pluginDir}" overlaps source repository "${srcRoot}".`);
  }

  mkdirSync(dirname(pluginDir), { recursive: true });
  mkdirSync(configDir, { recursive: true });

  if (mode === 'link') {
    let linkExists = false;
    let isSym = false;
    try {
      const st = lstatSync(pluginDir);
      linkExists = true;
      isSym = st.isSymbolicLink();
    } catch {
      linkExists = false;
    }

    if (linkExists) {
      if (isSym) {
        let alreadyLinked = false;
        try {
          alreadyLinked = normCase(realpathSync(pluginDir)) === normCase(realpathSync(srcRoot));
        } catch {
          alreadyLinked = false;
        }
        if (!alreadyLinked) {
          removeSymlinkOnly(pluginDir);
          symlinkSync(srcRoot, pluginDir, process.platform === 'win32' ? 'junction' : 'dir');
        }
      } else {
        const backupDir = uniqueBackupPath(`${pluginDir}.bak`);
        renameSync(pluginDir, backupDir);
        symlinkSync(srcRoot, pluginDir, process.platform === 'win32' ? 'junction' : 'dir');
      }
    } else {
      symlinkSync(srcRoot, pluginDir, process.platform === 'win32' ? 'junction' : 'dir');
    }
  } else {
    // Stage copy first so partial source/copy failures never corrupt installed pluginDir
    const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    const stagingDir = join(dirname(pluginDir), `.open-swarm.staging.${nonce}`);
    const rollbackDir = join(dirname(pluginDir), `.open-swarm.rollback.${nonce}`);
    try {
      mkdirSync(stagingDir, { recursive: true });
      for (const item of PLUGIN_ITEMS) {
        cpSync(join(srcRoot, item), join(stagingDir, item), {
          recursive: true,
          force: true,
          filter: (src) => !isExcludedInstallEntry(src),
        });
      }
      if (existsSync(pluginDir)) {
        cpSync(pluginDir, rollbackDir, { recursive: true, force: true });
      }
      mkdirSync(pluginDir, { recursive: true });
      for (const item of PLUGIN_ITEMS) {
        cpSync(join(stagingDir, item), join(pluginDir, item), { recursive: true, force: true });
      }
      const staleReadme = join(pluginDir, 'README.md');
      if (existsSync(staleReadme)) {
        try { rmSync(staleReadme, { force: true }); } catch { /* ignore */ }
      }
    } catch (err) {
      if (existsSync(rollbackDir)) {
        try {
          cpSync(rollbackDir, pluginDir, { recursive: true, force: true });
        } catch {
          // best effort rollback
        }
      }
      throw err;
    } finally {
      try { if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
      try { if (existsSync(rollbackDir)) rmSync(rollbackDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  let settingsStatus = 'kept existing';
  if (!existsSync(settingsPath)) {
    let nextCfg = structuredClone(DEFAULT_SETTINGS_CONFIG);
    if (existsSync(legacyProfilesPath)) {
      const leg = JSON.parse(readFileSync(legacyProfilesPath, 'utf-8'));
      const migrated = migrateLegacyConfigObject(leg);
      if (!migrated) {
        throw new Error(`Legacy profiles file is invalid: ${legacyProfilesPath}`);
      }
      nextCfg = migrated;
      settingsStatus = 'migrated to clean v2 settings.json';
    } else {
      settingsStatus = 'created default v2';
    }
    atomicWriteJson(settingsPath, nextCfg, { restrict: true });
  } else if (migrateDefault) {
    const rawText = readFileSync(settingsPath, 'utf-8');
    const cur = JSON.parse(rawText);
    if (cur && !cur.schemaVersion && (cur.profiles || cur.providers)) {
      const bakPath = uniqueBackupPath(`${settingsPath}.bak`);
      copyFileSync(settingsPath, bakPath);
      const nextCfg = migrateLegacyConfigObject(cur);
      if (!nextCfg) {
        throw new Error(`Cannot migrate unrecognized settings format in ${settingsPath}`);
      }
      atomicWriteJson(settingsPath, nextCfg, { restrict: true });
      settingsStatus = `migrated to clean v2 (backup: ${basename(bakPath)})`;
    }
  }

  // Archive legacy profiles.json without ever overwriting existing .bak files
  if (existsSync(legacyProfilesPath)) {
    const bakPath = uniqueBackupPath(join(configDir, 'profiles.json.v1.bak'));
    renameSync(legacyProfilesPath, bakPath);
  }

  console.log(`[local] Installed open-swarm (${mode}) -> ${pluginDir}`);
  console.log(`[local] Settings (${settingsStatus}) -> ${settingsPath}`);
  return { pluginDir, settingsPath, settingsStatus };
}

function installWsl(distro, mode, migrateDefault = false) {
  if (process.platform !== 'win32') {
    installLocal(mode, migrateDefault);
    return;
  }
  const wslRepo = toWslPath(REPO_ROOT);
  const args = [
    '-d',
    distro,
    '--',
    'node',
    `${wslRepo}/scripts/install.mjs`,
    '--target',
    'local',
    '--mode',
    mode,
    ...(migrateDefault ? ['--migrate-default'] : []),
  ];
  execFileSync('wsl.exe', args, { stdio: 'inherit' });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.target === 'win' || opts.target === 'local') {
    installLocal(opts.mode, opts.migrateDefault);
  } else if (opts.target === 'wsl') {
    installWsl(opts.distro, opts.mode, opts.migrateDefault);
  } else if (opts.target === 'both') {
    installLocal(opts.mode, opts.migrateDefault);
    installWsl(opts.distro, opts.mode, opts.migrateDefault);
  }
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
  try {
    main();
  } catch (err) {
    console.error(`[open-swarm install] error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

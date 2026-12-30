/**
 * 1:1 parity with native_swarm's channels & mentions semantics
 * (copied/adapted from builtin/plugins/swarm/sidecars/swarm_board/channels.mjs).
 */

export const MAIN = 'main';
export const ALL = '*';

const NAME_RUNE = /[\p{L}\p{Nd}_-]/u;
const CHANNEL_NAME_RE = /^[a-z][a-z0-9-]{0,23}$/;
const MEMBER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const RESERVED_CHANNELS = new Set(['main', 'all', 'here']);
const RESERVED_MEMBERS = new Set(['all', 'coordinator', 'default', 'monitor', 'narrator', 'system', '__proto__', 'constructor', 'prototype']);
export const ALLOWED_WORKER_ROLES = new Set(['worker', 'reviewer', 'verifier', 'researcher', 'helper']);

export function validateChannelName(name) {
  if (typeof name !== 'string' || !CHANNEL_NAME_RE.test(name) || RESERVED_CHANNELS.has(name)) {
    return `Invalid channel name "${name}". Must match ^[a-z][a-z0-9-]{0,23}$ and not be main, all, or here.`;
  }
  return null;
}

export function validateMemberName(name) {
  if (
    typeof name !== 'string' ||
    !MEMBER_NAME_RE.test(name) ||
    RESERVED_MEMBERS.has(name) ||
    name.startsWith('all-') ||
    name.startsWith('coordinator-') ||
    name.startsWith('monitor-') ||
    name.startsWith('narrator-')
  ) {
    return `Invalid member name "${name}". Must match ^[a-z0-9][a-z0-9_-]{0,23}$ and not be all, all-*, coordinator, coordinator-*, monitor, monitor-*, narrator, narrator-*, system, or default.`;
  }
  return null;
}

export function validateWorkerRole(role = 'worker') {
  const r = typeof role === 'string' ? role.trim().toLowerCase() : '';
  if (!r || !ALLOWED_WORKER_ROLES.has(r)) {
    return `Invalid worker role "${role}". Allowed roles: ${[...ALLOWED_WORKER_ROLES].join(', ')}.`;
  }
  return null;
}

function namedToken(lowerText, lowerName) {
  if (!lowerName) return false;
  for (let i = lowerText.indexOf('@'); i >= 0; i = lowerText.indexOf('@', i + 1)) {
    if (i > 0) {
      const before = [...lowerText.slice(Math.max(0, i - 2), i)].pop();
      if (NAME_RUNE.test(before)) continue;
    }
    if (!lowerText.startsWith(lowerName, i + 1)) continue;
    const j = i + 1 + lowerName.length;
    if (j >= lowerText.length) return true;
    if (!NAME_RUNE.test(String.fromCodePoint(lowerText.codePointAt(j)))) return true;
  }
  return false;
}

function named(lowerText, lowerName, allNamesLower = null) {
  if (namedToken(lowerText, lowerName)) return true;
  const m = lowerName.match(/^(.+)-\d+$/);
  if (!m) return false;
  // Do not treat `@base` as a pool-prefix mention if an exact member `base` exists
  if (allNamesLower && allNamesLower.has(m[1])) return false;
  return namedToken(lowerText, m[1]);
}

export function mentionsOf(text, names) {
  const lower = String(text || '').toLowerCase();
  const allNamesLower = new Set(names.map((n) => String(n).toLowerCase()));
  return {
    mentions: names.filter((n) => named(lower, String(n).toLowerCase(), allNamesLower)),
    all: named(lower, 'all'),
  };
}

/**
 * Checks whether `text` mentions `@name`, `@<pool-prefix>` (for `<base>-N` workers), or `@all`.
 * Callers that have a member roster SHOULD always pass `allNames` so `@base` never falsely
 * matches `base-1` when an exact member named `base` exists.
 */
export function mentions(text, name, allNames = null) {
  const lower = String(text || '').toLowerCase();
  const allNamesLower = Array.isArray(allNames)
    ? new Set(allNames.map((n) => String(n).toLowerCase()))
    : null;
  return named(lower, String(name || '').toLowerCase(), allNamesLower) || named(lower, 'all');
}

export const channelOf = (m) => (typeof m?.channel === 'string' && m.channel ? m.channel : MAIN);

export const controlOf = (m) =>
  m?.control && typeof m.control === 'object' && !Array.isArray(m.control) ? m.control : null;

const ALL_BY_ROLE = new Set(['coordinator', 'narrator', 'monitor']);
const ROLE_WORKER_NAME = /^(?:narrator|monitor)(?:-\d+)?$/;

export function effectiveChannels(role, set, name) {
  if (Array.isArray(set)) return set;
  if (ALL_BY_ROLE.has(role)) return [ALL];
  if ((!role || role === 'worker') && ROLE_WORKER_NAME.test(String(name ?? ''))) return [ALL];
  return [];
}

function touches(m, name) {
  const c = controlOf(m);
  return !!c && (c.op === 'subscribe' || c.op === 'unsubscribe') && Array.isArray(c.members) && c.members.includes(name);
}

const storedSet = (map, name) => {
  const v = map && typeof map === 'object' ? map[name] : null;
  return Array.isArray(v) ? v : null;
};

export function channelsAt(name, current, msgs) {
  let set = Array.isArray(current) ? current : null;
  const first = msgs.find((m) => touches(m, name));
  if (first) set = storedSet(controlOf(first).prev, name);
  return msgs.map((m) => {
    if (touches(m, name)) set = storedSet(controlOf(m).next, name);
    return set;
  });
}

export function channelMentions(text) {
  const lower = String(text || '').toLowerCase();
  const out = [];
  for (let i = lower.indexOf('@#'); i >= 0; i = lower.indexOf('@#', i + 1)) {
    if (i > 0 && NAME_RUNE.test([...lower.slice(Math.max(0, i - 2), i)].pop())) continue;
    let j = i + 2;
    while (j < lower.length) {
      const r = String.fromCodePoint(lower.codePointAt(j));
      if (!NAME_RUNE.test(r)) break;
      j += r.length;
    }
    const name = lower.slice(i + 2, j);
    if ((name === MAIN || (CHANNEL_NAME_RE.test(name) && !RESERVED_CHANNELS.has(name))) && !out.includes(name)) {
      out.push(name);
    }
  }
  return out;
}

/**
 * Checks whether `text` directly mentions `name`, `@all`, or an active subscribed `@#channel`.
 * Callers with a member roster SHOULD always pass `allNames` (forwarded to `mentions()`).
 */
export function mentionsIn(text, name, set, active, allNames = null) {
  if (mentions(text, name, allNames)) return true;
  if (!active) return false;
  const all = set.includes(ALL);
  return channelMentions(text).some((c) => c !== MAIN && (all || set.includes(c)) && active(c));
}

export function activeAt(registry, msgs) {
  const reg = new Map((Array.isArray(registry) ? registry : []).map((c) => [c.name, c]));
  if (!reg.size) return msgs.map(() => null);
  const created = new Map();
  const archived = new Map();
  for (const m of msgs) {
    const c = controlOf(m);
    if (c?.op === 'create') created.set(c.channel, Number(m.seq) || 0);
    if (c?.op === 'archive') archived.set(c.channel, Number(m.seq) || 0);
  }
  return msgs.map((m) => {
    const seq = Number(m.seq) || 0;
    return (c) => {
      const ch = reg.get(c);
      if (!ch) return false;
      if (created.has(c) && seq < created.get(c)) return false;
      if (ch.archived) return archived.has(c) && seq < archived.get(c);
      return true;
    };
  });
}

/**
 * Checks whether `msg` is visible to `name` given their effective channel set.
 * `allNames` is retained for signature consistency with `mentionsIn()`/`memberView()`.
 */
export function seesIn(name, set, msg, active, allNames = null) {
  const ch = channelOf(msg);
  if (ch === MAIN || msg?.agent === name) return true;
  // R4 #3: Private channel visibility is strictly bounded by channel membership;
  // @name / @all / @#channel NEVER grants visibility to unsubscribed private channels.
  return set.includes(ALL) || set.includes(ch);
}

export const countsUnread = (msg) => !controlOf(msg);

export function memberView(name, role, current, msgs, registry, allNames = null) {
  const sets = channelsAt(name, current, msgs);
  const active = activeAt(registry, msgs);
  const visible = msgs.map((m, i) => seesIn(name, effectiveChannels(role, sets[i], name), m, active[i], allNames));
  return { visible, unread: msgs.map((m, i) => visible[i] && countsUnread(m)) };
}

export function channelRegistry(msgs) {
  const byName = new Map();
  for (const m of msgs) {
    const c = controlOf(m);
    if (!c || typeof c.channel !== 'string' || !c.channel) continue;
    if (c.op === 'create' && !byName.has(c.channel)) {
      byName.set(c.channel, {
        name: c.channel,
        topic: typeof c.topic === 'string' ? c.topic : '',
        created_by: String(m.agent ?? ''),
        archived: false,
      });
    } else if (c.op === 'archive') {
      const e = byName.get(c.channel) || { name: c.channel, topic: '', created_by: '', archived: false };
      e.archived = true;
      byName.set(c.channel, e);
    }
  }
  return [...byName.values()];
}

export function currentChannels(name, stored, msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (touches(msgs[i], name)) return storedSet(controlOf(msgs[i]).next, name);
  }
  return Array.isArray(stored) ? stored : null;
}

export function visibleUnread(name, role, current, msgs, lastRead, registry, allNames = null) {
  const { unread } = memberView(name, role, current, msgs, registry, allNames);
  let n = 0;
  for (let i = 0; i < msgs.length; i++) {
    if (unread[i] && (Number(msgs[i].seq) || 0) > lastRead) n++;
  }
  return n;
}

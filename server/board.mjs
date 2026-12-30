import { EventEmitter } from 'node:events';
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALL,
  MAIN,
  channelOf,
  channelRegistry,
  controlOf,
  countsUnread,
  effectiveChannels,
  memberView,
  mentionsIn,
  mentionsOf,
  channelMentions,
  seesIn,
  validateChannelName,
  validateMemberName,
} from './channels.mjs';
import {
  appendJsonl,
  atomicWriteJson,
  ensureDir,
  getSwarmDir,
  readJsonSafe,
  readJsonlSafe,
  sanitizeConvId,
  withFileLock,
} from './paths.mjs';
import { redactObject, redactSecrets } from './redact.mjs';

export const MAX_POST_BYTES = 32768;
export const DEFAULT_MAX_READ_BYTES = 128 * 1024;
const MAX_WORKER_LOG_BYTES = 5 * 1024 * 1024;
const LIFECYCLE_MEMBER_FIELDS = new Set(['status', 'paused', 'killed', 'failure', 'limit_reached', 'wake_mode', 'wait_since', 'model', 'profileKey', 'reasoningEffort', 'effectiveEffort', 'explicitEffort', 'pending_resume', 'channels', 'group', 'max_cost_usd', 'max_tokens', 'max_turns', 'verify_commands']);
export const VALID_TASK_STATUSES = new Set(['pending', 'running', 'done', 'blocked']);
const TASK_ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

function normalizeDeps(deps) {
  if (!Array.isArray(deps)) return [];
  const out = [];
  const seen = new Set();
  for (const d of deps) {
    const s = String(d || '').trim();
    if (!s || !TASK_ID_RE.test(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function assertAcyclicTasks(taskItems) {
  const byId = new Map(taskItems.map((t) => [t.id, t]));
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const dfs = (id) => {
    const st = state.get(id) || 0;
    if (st === 1) {
      throw new Error(`Task dependency cycle detected involving "${id}".`);
    }
    if (st === 2) return;
    state.set(id, 1);
    const task = byId.get(id);
    if (task && Array.isArray(task.depends_on)) {
      for (const dep of task.depends_on) {
        if (dep === id) {
          throw new Error(`Task "${id}" cannot depend on itself.`);
        }
        if (byId.has(dep)) dfs(dep);
      }
    }
    state.set(id, 2);
  };
  for (const t of taskItems) dfs(t.id);
}

export function formatBoardPost(msg) {
  const seq = Number(msg?.seq) || 0;
  const agent = String(msg?.agent || 'unknown').replace(/["<>\r\n]/g, '');
  const ch = channelOf(msg).replace(/["<>\r\n]/g, '');
  const taskAttr = typeof msg?.task_id === 'string' && msg.task_id
    ? ` task_id="${String(msg.task_id).replace(/["<>\r\n]/g, '')}"`
    : '';
  const safeText = String(msg?.text ?? '')
    .replace(/<\s*board_post\b([^>]*)>/gi, '&lt;board_post$1&gt;')
    .replace(/<\/\s*board_post\b[^>]*>/gi, '&lt;/board_post&gt;');
  return `<board_post seq="${seq}" agent="${agent}" channel="${ch}"${taskAttr}>\n${safeText}\n</board_post>`;
}

/**
 * R5 #6: Wraps untrusted metadata fields (activity, failure.message, channel topic)
 * before returning them into coordinator or worker LLM contexts.
 */
export function formatUntrustedField(field, value, attrs = {}) {
  const raw = String(value ?? '');
  if (!raw) return '';
  const safeField = String(field || 'field').replace(/["<>\r\n]/g, '');
  const attrParts = [`field="${safeField}"`];
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === '') continue;
    const sk = String(k).replace(/[^a-zA-Z0-9_-]/g, '');
    const sv = String(v).replace(/["<>\r\n]/g, '');
    if (sk) attrParts.push(`${sk}="${sv}"`);
  }
  const safeText = raw
    .replace(/<\s*untrusted_data\b([^>]*)>/gi, '&lt;untrusted_data$1&gt;')
    .replace(/<\/\s*untrusted_data\b[^>]*>/gi, '&lt;/untrusted_data&gt;')
    .replace(/<\s*board_post\b([^>]*)>/gi, '&lt;board_post$1&gt;')
    .replace(/<\/\s*board_post\b[^>]*>/gi, '&lt;/board_post&gt;');
  return `<untrusted_data ${attrParts.join(' ')}>${safeText}</untrusted_data>`;
}

export function defangMentions(s) {
  return String(s ?? '').replace(/@/g, '@\u200b');
}

function maxSeqOf(messages) {
  let max = 0;
  for (const m of messages) {
    const s = Number(m?.seq) || 0;
    if (s > max) max = s;
  }
  return max;
}

export class SwarmBoard extends EventEmitter {
  constructor(convId, workspaceRoot = process.cwd(), { getSecrets = null } = {}) {
    super();
    this.setMaxListeners(100);
    // P3-4: Validate convId before creating any directories on disk
    const safeConv = sanitizeConvId(convId);
    this.convId = convId;
    this._getSecrets = typeof getSecrets === 'function' ? getSecrets : () => [];
    this.dir = getSwarmDir(safeConv);
    this.membersFile = join(this.dir, 'members.json');
    this.boardFile = join(this.dir, 'board.jsonl');
    this.planFile = join(this.dir, 'plan.json');
    this.workersDir = join(this.dir, 'workers');
    this.scratchBaseDir = join(this.dir, 'scratch');

    ensureDir(this.dir);
    ensureDir(this.workersDir);

    this.cursorWarnings = [];
    this.head = 0;
    // P0-4: Incremental in-memory indexes so read/wait/status avoid O(N²) scans
    this._seqToIdx = new Map();
    this._isSeqSorted = true;
    this._lastIndexedSeq = 0;
    this._channelMap = new Map();
    this._channelCreatedSeq = new Map();
    this._channelArchivedSeq = new Map();
    this._memberChannelTimeline = new Map();
    this._postsByMember = new Map();
    this._saveDirty = false;
    // R4 #8: Repair unterminated crash-tail line & recover max seq BEFORE reading board.jsonl
    this._repairBoardTailOnDisk({ fullScan: true });
    this.messages = readJsonlSafe(this.boardFile);
    this.head = Math.max(this.head, maxSeqOf(this.messages), this.messages.length);
    if (existsSync(this.boardFile)) {
      const bStat = statSync(this.boardFile);
      this._boardByteOffset = bStat.size;
      this._boardIno = bStat.ino;
    } else {
      this._boardByteOffset = 0;
      this._boardIno = 0;
    }
    this._saveTimer = null;

    let savedRoster = null;
    if (existsSync(this.membersFile)) {
      try {
        savedRoster = JSON.parse(readFileSync(this.membersFile, 'utf-8'));
      } catch (parseErr) {
        // v1.2.2: Back up corrupted members.json before failing
        const corruptBackup = `${this.membersFile}.corrupt.${Date.now()}`;
        try { copyFileSync(this.membersFile, corruptBackup); } catch { /* ignore */ }
        throw new Error(`Corrupted members.json backed up to "${corruptBackup}": ${parseErr?.message || String(parseErr)}`);
      }
    }
    if (savedRoster && typeof savedRoster === 'object' && savedRoster.members) {
      this.title = savedRoster.title || '';
      this.workspaceRoot = savedRoster.workspaceRoot || workspaceRoot;
      this.channels = Array.isArray(savedRoster.channels) && savedRoster.channels.length
        ? savedRoster.channels
        : channelRegistry(this.messages);
      const rawBudget = savedRoster.budget && typeof savedRoster.budget === 'object' ? savedRoster.budget : {};
      this.budget = {
        limit: Number.isFinite(Number(rawBudget.limit)) && Number(rawBudget.limit) > 0 ? Math.floor(Number(rawBudget.limit)) : null,
        mode: rawBudget.mode === 'active_only' ? 'active_only' : 'all',
        max_cost_usd: Number.isFinite(Number(rawBudget.max_cost_usd)) && Number(rawBudget.max_cost_usd) > 0 ? Number(rawBudget.max_cost_usd) : null,
        max_cost_unlimited: Boolean(rawBudget.max_cost_unlimited),
      };
      this.members = savedRoster.members;
      // On reload from disk (process restart), any previously active/waiting non-killed worker is `stopped`
      for (const [name, m] of Object.entries(this.members)) {
        if (name === 'coordinator' || m.role === 'coordinator') continue;
        if (!m.killed && m.status !== 'killed') {
          m.status = 'stopped';
          m.activity = '';
          m.stream_state = null;
        }
      }
      // R6 #11: Remove stale streaming preview files left behind by a prior process crash
      try {
        for (const ent of readdirSync(this.workersDir)) {
          if (ent.endsWith('.stream.json')) {
            try { rmSync(join(this.workersDir, ent), { force: true }); } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
      this._saveMembers();
    } else {
      this.title = '';
      this.workspaceRoot = workspaceRoot;
      this.channels = channelRegistry(this.messages);
      this.budget = { limit: null, mode: 'all', max_cost_usd: null, max_cost_unlimited: false };
      this.members = {
        coordinator: {
          name: 'coordinator',
          role: 'coordinator',
          model: 'coordinator',
          profileKey: null,
          status: 'waiting',
          wake_mode: 'mentions',
          wait_since: 0,
          last_read_seq: 0,
          created_by: null,
          channels: [ALL],
          readonly: false,
          killed: false,
          steps: 0,
          tokens: { prompt: 0, completion: 0, total: 0, estimated: false, cost_usd: 0, by_model: {} },
          activity: '',
          failure: null,
          helper_depth: 0,
          wake_count: 0,
          limit_reached: null,
          last_activity_at: Date.now(),
          created_at: new Date().toISOString(),
        },
      };
      this._saveMembers();
    }

    this.plan = readJsonSafe(this.planFile, null);
    this._stallAlerts = new Map();
    this._rebuildIndex();
    // R4 #8: Heal any member cursor that drifted past board head (e.g. crash/truncate)
    this._healCursorsAgainstHead();
  }

  _rebuildChannelMap() {
    this._channelMap.clear();
    for (const c of this.channels || []) {
      if (c?.name) this._channelMap.set(c.name, c);
    }
  }

  _indexMessage(msg, idx) {
    if (!msg || typeof msg !== 'object') return;
    const seq = Number(msg.seq) || 0;
    if (seq > 0) {
      this._seqToIdx.set(seq, idx);
      if (seq < this._lastIndexedSeq) {
        this._isSeqSorted = false;
      } else {
        this._lastIndexedSeq = seq;
      }
    }
    const c = controlOf(msg);
    if (c) {
      if (c.op === 'create' && typeof c.channel === 'string' && c.channel) {
        if (!this._channelCreatedSeq.has(c.channel) || seq < this._channelCreatedSeq.get(c.channel)) {
          this._channelCreatedSeq.set(c.channel, seq);
        }
      } else if (c.op === 'archive' && typeof c.channel === 'string' && c.channel) {
        this._channelArchivedSeq.set(c.channel, seq);
      }
      if ((c.op === 'subscribe' || c.op === 'unsubscribe') && Array.isArray(c.members)) {
        for (const memberName of c.members) {
          let list = this._memberChannelTimeline.get(memberName);
          if (!list) {
            list = [];
            this._memberChannelTimeline.set(memberName, list);
          }
          const prevVal = c.prev && typeof c.prev === 'object' ? c.prev[memberName] : null;
          const nextVal = c.next && typeof c.next === 'object' ? c.next[memberName] : null;
          list.push({
            seq,
            prev: Array.isArray(prevVal) ? prevVal : null,
            next: Array.isArray(nextVal) ? nextVal : null,
          });
        }
      }
    } else if (msg.agent) {
      const prev = this._postsByMember.get(msg.agent);
      if (prev) {
        prev.count++;
        if (seq >= prev.lastSeq) {
          prev.lastSeq = seq;
          prev.lastTime = msg.time || prev.lastTime;
        }
      } else {
        this._postsByMember.set(msg.agent, {
          count: 1,
          lastSeq: seq,
          lastTime: msg.time || '',
        });
      }
    }
  }

  _rebuildIndex() {
    this._seqToIdx.clear();
    this._isSeqSorted = true;
    this._lastIndexedSeq = 0;
    this._channelCreatedSeq.clear();
    this._channelArchivedSeq.clear();
    this._memberChannelTimeline.clear();
    this._postsByMember.clear();
    this._rebuildChannelMap();
    for (let i = 0; i < this.messages.length; i++) {
      this._indexMessage(this.messages[i], i);
    }
    if (!this._isSeqSorted) {
      for (const list of this._memberChannelTimeline.values()) {
        list.sort((a, b) => a.seq - b.seq);
      }
    }
  }

  _firstIndexAfterSeq(sinceSeq) {
    const target = Number(sinceSeq) || 0;
    const msgs = this.messages;
    const len = msgs.length;
    if (len === 0) return 0;
    if (!this._isSeqSorted) return 0;
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((Number(msgs[mid]?.seq) || 0) <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  _memberChannelsAtSeq(memberName, currentChannels, seq) {
    const timeline = this._memberChannelTimeline.get(memberName);
    if (!timeline || timeline.length === 0) {
      return Array.isArray(currentChannels) ? currentChannels : null;
    }
    const target = Number(seq) || 0;
    if (target < timeline[0].seq) {
      return timeline[0].prev;
    }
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

  _isChannelActiveAtSeq(chName, seq) {
    const ch = this._channelMap.get(chName);
    if (!ch) return false;
    const target = Number(seq) || 0;
    const createdAt = this._channelCreatedSeq.get(chName);
    if (createdAt !== undefined && target < createdAt) return false;
    if (ch.archived) {
      const archivedAt = this._channelArchivedSeq.get(chName);
      return archivedAt !== undefined && target < archivedAt;
    }
    return true;
  }

  _repairBoardTailOnDisk({ fullScan = false } = {}) {
    if (!existsSync(this.boardFile)) return false;
    let st;
    try {
      st = statSync(this.boardFile);
    } catch {
      return false;
    }
    if (!st.size) return false;

    if (!fullScan) {
      // P1-9: O(1) fast path — inspect only the final byte when not doing full recovery
      let lastByte = 0;
      let fd;
      try {
        fd = openSync(this.boardFile, 'r');
        const one = Buffer.allocUnsafe(1);
        const bytesRead = readSync(fd, one, 0, 1, st.size - 1);
        if (bytesRead === 1) lastByte = one[0];
      } catch {
        return false;
      } finally {
        if (fd !== undefined) {
          try { closeSync(fd); } catch { /* ignore */ }
        }
      }
      if (lastByte === 10) return false;

      // Tail is unterminated: scan backward in 64 KiB chunks to find the last newline
      const CHUNK = 65536;
      let pos = st.size;
      let lastNlPos = -1;
      const tailChunks = [];
      let rfd;
      try {
        rfd = openSync(this.boardFile, 'r');
        while (pos > 0) {
          const readLen = Math.min(CHUNK, pos);
          const start = pos - readLen;
          const chunk = Buffer.allocUnsafe(readLen);
          const n = readSync(rfd, chunk, 0, readLen, start);
          const slice = n < readLen ? chunk.subarray(0, n) : chunk;
          const nlIdx = slice.lastIndexOf(10);
          if (nlIdx >= 0) {
            lastNlPos = start + nlIdx;
            tailChunks.unshift(slice.subarray(nlIdx + 1));
            break;
          }
          tailChunks.unshift(slice);
          pos = start;
        }
      } catch {
        return false;
      } finally {
        if (rfd !== undefined) {
          try { closeSync(rfd); } catch { /* ignore */ }
        }
      }
      const tailText = Buffer.concat(tailChunks).toString('utf-8');
      const seqMatch = tailText.match(/"seq"\s*:\s*(\d+)/);
      const recoveredSeq = seqMatch ? Number(seqMatch[1]) || 0 : 0;
      if (recoveredSeq > this.head) {
        this.head = recoveredSeq;
      }
      const truncateTo = lastNlPos === -1 ? 0 : lastNlPos + 1;
      try {
        truncateSync(this.boardFile, truncateTo);
        const tfd = openSync(this.boardFile, 'r+');
        try {
          try { fsyncSync(tfd); } catch { /* ignore fsync unsupported on virtual fs */ }
        } finally {
          closeSync(tfd);
        }
      } catch {
        return false;
      }
      const msg = `[open-swarm] warning: repaired unterminated crash tail in ${this.boardFile} (dropped ${st.size - truncateTo} bytes${recoveredSeq ? `, preserved seq >= ${recoveredSeq}` : ''}).`;
      this.cursorWarnings.push(msg);
      process.stderr.write(`${msg}\n`);
      return true;
    }

    let buf;
    try {
      buf = readFileSync(this.boardFile);
    } catch {
      return false;
    }
    if (!buf.length) return false;

    // Scan complete lines too so malformed mid-file lines never cause seq reuse
    const lastNl = buf.lastIndexOf(10);
    const completeText = lastNl >= 0 ? buf.subarray(0, lastNl + 1).toString('utf-8') : '';
    for (const rawLine of completeText.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed);
        const s = Number(rec?.seq) || 0;
        if (s > this.head) this.head = s;
      } catch {
        const sm = trimmed.match(/"seq"\s*:\s*(\d+)/);
        if (sm) {
          const s = Number(sm[1]) || 0;
          if (s > this.head) this.head = s;
        }
      }
    }

    if (buf[buf.length - 1] !== 10) {
      const tailText = buf.subarray(lastNl + 1).toString('utf-8');
      const seqMatch = tailText.match(/"seq"\s*:\s*(\d+)/);
      const recoveredSeq = seqMatch ? Number(seqMatch[1]) || 0 : 0;
      if (recoveredSeq > this.head) {
        this.head = recoveredSeq;
      }
      const truncateTo = lastNl === -1 ? 0 : lastNl + 1;
      try {
        truncateSync(this.boardFile, truncateTo);
        const fd = openSync(this.boardFile, 'r+');
        try {
          try { fsyncSync(fd); } catch { /* ignore fsync unsupported on virtual fs */ }
        } finally {
          closeSync(fd);
        }
      } catch {
        return false;
      }
      const msg = `[open-swarm] warning: repaired unterminated crash tail in ${this.boardFile} (dropped ${buf.length - truncateTo} bytes${recoveredSeq ? `, preserved seq >= ${recoveredSeq}` : ''}).`;
      this.cursorWarnings.push(msg);
      process.stderr.write(`${msg}\n`);
      return true;
    }
    return false;
  }

  _healCursorsAgainstHead() {
    let changed = false;
    for (const m of Object.values(this.members)) {
      if (!m || typeof m !== 'object') continue;
      const prevRead = Number(m.last_read_seq) || 0;
      const prevWait = Number(m.wait_since) || 0;
      if (prevRead > this.head || prevWait > this.head) {
        const nextRead = Math.min(prevRead, this.head);
        const nextWait = Math.min(prevWait, this.head);
        const warn = `[open-swarm] warning: healed cursor for "${m.name}" past head #${this.head} (last_read_seq ${prevRead}->${nextRead}, wait_since ${prevWait}->${nextWait}).`;
        this.cursorWarnings.push(warn);
        process.stderr.write(`${warn}\n`);
        m.last_read_seq = nextRead;
        m.wait_since = nextWait;
        changed = true;
        this.emit('cursor_healed', {
          member: m.name,
          prev_last_read_seq: prevRead,
          prev_wait_since: prevWait,
          head: this.head,
        });
      }
    }
    if (changed) {
      this._saveMembers();
    }
  }

  _buildMembersPayload() {
    return {
      schemaVersion: 2,
      version: 2,
      conversationId: this.convId,
      title: this.title,
      workspaceRoot: this.workspaceRoot,
      channels: this.channels,
      budget: this.budget || { limit: null, mode: 'all' },
      members: this.members,
      updated_at: new Date().toISOString(),
    };
  }

  setBudget({ limit, mode, maxCostUsd } = {}) {
    const next = {
      limit: this.budget?.limit ?? null,
      mode: this.budget?.mode === 'active_only' ? 'active_only' : 'all',
      max_cost_usd: this.budget?.max_cost_usd ?? null,
      max_cost_unlimited: Boolean(this.budget?.max_cost_unlimited),
    };
    if (limit !== undefined) {
      if (limit === null) {
        next.limit = null;
      } else {
        const n = Number(limit);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error('Invalid budget limit: must be a positive number or null.');
        }
        next.limit = Math.floor(n);
      }
    }
    if (mode !== undefined) {
      if (mode !== 'all' && mode !== 'active_only') {
        throw new Error('Invalid budget mode: expected "all" or "active_only".');
      }
      next.mode = mode;
    }
    if (maxCostUsd !== undefined) {
      if (maxCostUsd === null) {
        next.max_cost_usd = null;
        next.max_cost_unlimited = true;
      } else {
        const c = Number(maxCostUsd);
        if (!Number.isFinite(c) || c <= 0) {
          throw new Error('Invalid budget max_cost_usd: must be a positive number or null.');
        }
        next.max_cost_usd = c;
        next.max_cost_unlimited = false;
      }
    }
    this.budget = next;
    this._saveMembers();
    this.emit('roster');
    return { ...this.budget };
  }

  getWorkerScratchDir(name, { create = false } = {}) {
    const err = validateMemberName(name);
    if (err) throw new Error(err);
    const dir = join(this.scratchBaseDir, name);
    if (create) ensureDir(dir);
    return dir;
  }

  _saveMembers() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    // R6 #2 / R7 #5: Unified sync .members.lock channel; keep _saveDirty=true if write throws so flush() retries
    try {
      withFileLock(join(this.dir, '.members.lock'), () => {
        const payload = this._buildMembersPayload();
        atomicWriteJson(this.membersFile, payload);
      });
      this._saveDirty = false;
    } catch (err) {
      this._saveDirty = true;
      throw err;
    }
  }

  _scheduleSaveMembers() {
    this._saveDirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try {
        this._saveMembers();
      } catch (err) {
        process.stderr.write(`[open-swarm] warning: debounced members save failed: ${err?.message || err}\n`);
      }
    }, 100);
    this._saveTimer.unref?.();
  }

  flush() {
    if (this._saveTimer || this._saveDirty) {
      this._saveMembers();
    }
  }

  _syncBoardTailFromDisk() {
    if (!existsSync(this.boardFile)) {
      this._boardByteOffset = 0;
      this._boardIno = 0;
      return;
    }
    const bStat = statSync(this.boardFile);
    const size = bStat.size;
    const inoChanged = Boolean(this._boardIno && bStat.ino !== this._boardIno);
    if (!inoChanged && size === this._boardByteOffset) return;
    if (inoChanged || size < this._boardByteOffset) {
      this._repairBoardTailOnDisk({ fullScan: true });
      this.messages = readJsonlSafe(this.boardFile);
      this.head = Math.max(this.head, maxSeqOf(this.messages), this.messages.length);
      if (existsSync(this.boardFile)) {
        const nextStat = statSync(this.boardFile);
        this._boardByteOffset = nextStat.size;
        this._boardIno = nextStat.ino;
      } else {
        this._boardByteOffset = 0;
        this._boardIno = 0;
      }
      this._rebuildIndex();
      this._healCursorsAgainstHead();
      return;
    }
    const delta = size - this._boardByteOffset;
    const buf = Buffer.allocUnsafe(delta);
    const fd = openSync(this.boardFile, 'r');
    try {
      readSync(fd, buf, 0, delta, this._boardByteOffset);
    } finally {
      closeSync(fd);
    }
    // v1.2.2: Advance byte offset only through the last complete newline so half-written lines are retried next sync
    const lastNl = buf.lastIndexOf(10);
    if (lastNl === -1) return;
    const completeBuf = buf.subarray(0, lastNl + 1);
    this._boardByteOffset += completeBuf.length;
    this._boardIno = bStat.ino;
    const lines = completeBuf.toString('utf-8').split(/\r?\n/);
    let appended = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed);
        const idx = this.messages.length;
        this.messages.push(rec);
        this._indexMessage(rec, idx);
        appended = true;
        const s = Number(rec?.seq) || 0;
        if (s > this.head) this.head = s;
      } catch {
        const sm = trimmed.match(/"seq"\s*:\s*(\d+)/);
        if (sm) {
          const s = Number(sm[1]) || 0;
          if (s > this.head) this.head = s;
        }
      }
    }
    // R6 #9: Re-sort per-member channel timelines whenever out-of-order seqs are observed on tail sync
    if (appended && !this._isSeqSorted) {
      for (const list of this._memberChannelTimeline.values()) {
        list.sort((a, b) => a.seq - b.seq);
      }
    }
  }

  setWorkspaceRoot(workspaceRoot) {
    if (workspaceRoot && workspaceRoot !== this.workspaceRoot) {
      this.workspaceRoot = workspaceRoot;
      this._saveMembers();
    }
  }

  setTitle(title) {
    // R6-10b: Redact secrets in title before persisting to members.json
    this.title = redactSecrets(String(title || '').trim(), this._getSecrets());
    this._saveMembers();
    this.emit('roster');
    return this.title;
  }

  _normalizeTaskItem(raw, existing = null) {
    const id = String(raw?.id || existing?.id || '').trim();
    if (!id || !TASK_ID_RE.test(id)) {
      throw new Error(`Invalid task id "${id}". Must match ^[a-z0-9][a-z0-9._-]{0,47}$ (case-insensitive).`);
    }
    const status = String(raw?.status ?? existing?.status ?? 'pending').trim().toLowerCase();
    if (!VALID_TASK_STATUSES.has(status)) {
      throw new Error(`Invalid task status "${status}". Expected pending, running, done, or blocked.`);
    }
    const nowIso = new Date().toISOString();
    const secrets = this._getSecrets();
    const deps = raw?.depends_on !== undefined ? normalizeDeps(raw.depends_on) : (Array.isArray(existing?.depends_on) ? existing.depends_on : []);
    if (deps.includes(id)) {
      throw new Error(`Task "${id}" cannot depend on itself.`);
    }
    const boardSeqs = Array.isArray(raw?.board_seqs)
      ? raw.board_seqs.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
      : (Array.isArray(existing?.board_seqs) ? [...existing.board_seqs] : []);
    return {
      id,
      title: redactSecrets(String(raw?.title ?? existing?.title ?? id).trim().slice(0, 200), secrets),
      status,
      owner: raw?.owner !== undefined ? (raw.owner ? String(raw.owner).trim() : null) : (existing?.owner || null),
      depends_on: deps,
      result: raw?.result !== undefined ? redactSecrets(String(raw.result ?? '').slice(0, 1000), secrets) : (existing?.result || ''),
      board_seqs: [...new Set(boardSeqs)],
      created_by: existing?.created_by || String(raw?.created_by || 'coordinator'),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };
  }

  _assertValidTaskOwner(ownerName) {
    if (!ownerName) return;
    const mem = this.getMember(ownerName);
    if (!mem || mem.killed) {
      throw new Error(`Invalid task owner "${ownerName}": member does not exist or is killed.`);
    }
  }

  _validateTaskGraph(items, { isCoord = false, force = false, checkGateIds = null } = {}) {
    const byId = new Map();
    for (const t of items) {
      if (byId.has(t.id)) {
        throw new Error(`Duplicate task id "${t.id}".`);
      }
      byId.set(t.id, t);
    }
    // R6 #5: Reject phantom dependencies referencing unknown task IDs
    for (const t of items) {
      for (const depId of Array.isArray(t.depends_on) ? t.depends_on : []) {
        if (!byId.has(depId)) {
          throw new Error(`Task "${t.id}" depends on unknown task "${depId}".`);
        }
      }
    }
    assertAcyclicTasks(items);
    // R6 #5: Enforce unmet-dependency gate on running/done across create, update, and setPlan
    for (const t of items) {
      if (checkGateIds && !checkGateIds.has(t.id)) continue;
      if (t.status === 'running' || t.status === 'done') {
        const unmet = (Array.isArray(t.depends_on) ? t.depends_on : []).filter((depId) => {
          const d = byId.get(depId);
          return !d || d.status !== 'done';
        });
        if (unmet.length > 0 && !(isCoord && force)) {
          throw new Error(
            `Cannot set task "${t.id}" to "${t.status}": unmet dependencies (${unmet.join(', ')}).`,
          );
        }
      }
    }
  }

  _persistPlan(planObj) {
    // R6 #12: Protect plan.json updates with .plan.lock
    const saved = withFileLock(join(this.dir, '.plan.lock'), () => {
      const redacted = redactObject(planObj, this._getSecrets());
      this.plan = redacted;
      atomicWriteJson(this.planFile, redacted);
      return redacted;
    });
    this.emit('roster');
    return saved;
  }

  setPlan(plan) {
    const prev = this.plan && typeof this.plan === 'object' ? this.plan : {};
    const explicitTaskItems = Array.isArray(plan?.taskItems) || Array.isArray(plan?.tasks);
    const prevById = new Map((Array.isArray(prev.taskItems) ? prev.taskItems : []).map((t) => [t.id, t]));
    let taskItems = Array.isArray(plan?.taskItems)
      ? plan.taskItems.map((t) => this._normalizeTaskItem(t))
      : (Array.isArray(plan?.tasks)
          ? plan.tasks.map((t) => this._normalizeTaskItem(t))
          : (Array.isArray(prev.taskItems) ? prev.taskItems : undefined));
    // R7 #1: Only validate owners/graph when taskItems are explicitly supplied, and only check owner validity for new or reassigned owners
    if (explicitTaskItems && Array.isArray(taskItems)) {
      for (const t of taskItems) {
        if (!t.owner) continue;
        const prevTask = prevById.get(t.id);
        if (!prevTask || t.owner !== prevTask.owner) {
          this._assertValidTaskOwner(t.owner);
        }
      }
      this._validateTaskGraph(taskItems, { isCoord: true, force: Boolean(plan?.force) });
    }
    const clean = {
      goal: plan?.goal && typeof plan.goal === 'object'
        ? {
            title: String(plan.goal.title || '').slice(0, 120),
            line: String(plan.goal.line || '').slice(0, 200),
          }
        : prev.goal,
      tasks: plan?.tasks && typeof plan.tasks === 'object' && !Array.isArray(plan.tasks)
        ? plan.tasks
        : prev.tasks,
      ...(taskItems !== undefined ? { taskItems } : {}),
      ...(plan?.autoVerify !== undefined ? { autoVerify: Boolean(plan.autoVerify) } : (prev.autoVerify !== undefined ? { autoVerify: Boolean(prev.autoVerify) } : {})),
      threads: Array.isArray(plan?.threads) ? plan.threads : prev.threads,
      updated_at: new Date().toISOString(),
    };
    const saved = this._persistPlan(clean);
    this.emit('plan_updated', { plan: saved });
    return saved;
  }

  _getTaskItems() {
    return Array.isArray(this.plan?.taskItems) ? this.plan.taskItems : [];
  }

  _decorateTask(task, byId) {
    const unmet = (Array.isArray(task.depends_on) ? task.depends_on : []).filter((depId) => {
      const d = byId.get(depId);
      return !d || d.status !== 'done';
    });
    return {
      ...task,
      unmet_dependencies: unmet,
      ready: task.status === 'pending' && unmet.length === 0,
    };
  }

  _canActorSeeTask(actor, task) {
    const m = this.getMember(actor);
    const isCoord = actor === 'coordinator' || m?.role === 'coordinator';
    if (isCoord) return true;
    const eff = this._effectiveChannelsFor(actor);
    if (eff.includes(ALL)) return true;
    if (!task.owner || task.owner === actor || task.created_by === actor) return true;
    const owner = this.getMember(task.owner);
    if (!owner) return true;
    const ownerCh = Array.isArray(owner.channels) && owner.channels.length ? owner.channels : [MAIN];
    if (ownerCh.includes(MAIN) || ownerCh.includes(ALL)) return true;
    const allowed = new Set([MAIN, ...eff, ...this.channels.filter((c) => c.created_by === actor).map((c) => c.name)]);
    return ownerCh.some((c) => allowed.has(c));
  }

  getTasksSummary() {
    const items = this._getTaskItems();
    const summary = { total: items.length, pending: 0, running: 0, done: 0, blocked: 0 };
    for (const t of items) {
      if (summary[t.status] !== undefined) summary[t.status]++;
    }
    return summary;
  }

  listTasks(actor = 'coordinator') {
    const items = this._getTaskItems();
    const byId = new Map(items.map((t) => [t.id, t]));
    return items
      .filter((t) => this._canActorSeeTask(actor, t))
      .map((t) => this._decorateTask(t, byId));
  }

  taskOp(actor, { op = 'list', id, title, status, owner, depends_on, result, force = false } = {}) {
    const actorMember = this.getMember(actor);
    const isCoord = actor === 'coordinator' || actorMember?.role === 'coordinator';
    const cleanOp = String(op || 'list').trim().toLowerCase();

    if (cleanOp === 'list') {
      return { tasks: this.listTasks(actor), summary: this.getTasksSummary() };
    }

    const prevPlan = this.plan && typeof this.plan === 'object' ? structuredClone(this.plan) : {};
    const items = Array.isArray(prevPlan.taskItems) ? prevPlan.taskItems.map((t) => ({ ...t })) : [];
    const byId = new Map(items.map((t) => [t.id, t]));

    if (cleanOp === 'create') {
      const taskId = String(id || '').trim();
      if (!taskId || !TASK_ID_RE.test(taskId)) {
        throw new Error(`Invalid task id "${id}".`);
      }
      if (byId.has(taskId)) {
        throw new Error(`Task "${taskId}" already exists.`);
      }
      const nextOwner = owner !== undefined ? (owner ? String(owner).trim() : null) : (isCoord ? null : actor);
      if (!isCoord && nextOwner && nextOwner !== actor) {
        const ownerMem = this.getMember(nextOwner);
        if (!ownerMem || ownerMem.created_by !== actor) {
          throw new Error(`Permission denied: "${actor}" can only assign tasks to itself or helpers it added.`);
        }
      }
      if (nextOwner) {
        this._assertValidTaskOwner(nextOwner);
      }
      const task = this._normalizeTaskItem({
        id: taskId,
        title: title || taskId,
        status: status || 'pending',
        owner: nextOwner,
        depends_on: depends_on || [],
        result: result || '',
        created_by: actor,
      });
      items.push(task);
      this._validateTaskGraph(items, { isCoord, force, checkGateIds: new Set([taskId]) });
      prevPlan.taskItems = items;
      prevPlan.updated_at = new Date().toISOString();
      this._persistPlan(prevPlan);
      const updatedById = new Map(items.map((t) => [t.id, t]));
      this.emit('task_updated', { task, prevStatus: null, actor });
      return { created: this._decorateTask(task, updatedById), summary: this.getTasksSummary() };
    }

    if (cleanOp === 'update') {
      const taskId = String(id || '').trim();
      const idx = items.findIndex((t) => t.id === taskId);
      if (idx === -1) throw new Error(`Task "${taskId}" not found.`);
      const existing = items[idx];
      if (!isCoord && existing.owner !== actor && existing.created_by !== actor) {
        throw new Error(`Permission denied: "${actor}" can only update tasks it owns or created.`);
      }
      if (!isCoord && owner !== undefined && owner !== existing.owner) {
        const ownerMem = owner ? this.getMember(owner) : null;
        if (owner !== actor && (!ownerMem || ownerMem.created_by !== actor)) {
          throw new Error(`Permission denied: "${actor}" cannot reassign task "${taskId}" to "${owner}".`);
        }
      }
      if (owner !== undefined && owner && owner !== existing.owner) {
        this._assertValidTaskOwner(String(owner).trim());
      }
      const nextTask = this._normalizeTaskItem({
        id: existing.id,
        title: title !== undefined ? title : existing.title,
        status: status !== undefined ? status : existing.status,
        owner: owner !== undefined ? owner : existing.owner,
        depends_on: depends_on !== undefined ? depends_on : existing.depends_on,
        result: result !== undefined ? result : existing.result,
        board_seqs: existing.board_seqs,
      }, existing);
      items[idx] = nextTask;
      this._validateTaskGraph(items, { isCoord, force, checkGateIds: new Set([taskId]) });
      const updatedById = new Map(items.map((t) => [t.id, t]));
      prevPlan.taskItems = items;
      prevPlan.updated_at = new Date().toISOString();
      this._persistPlan(prevPlan);
      this.emit('task_updated', { task: nextTask, prevStatus: existing.status, actor });
      return { updated: this._decorateTask(nextTask, updatedById), summary: this.getTasksSummary() };
    }

    if (cleanOp === 'delete') {
      if (!isCoord) {
        throw new Error('Permission denied: only coordinator may delete tasks.');
      }
      const taskId = String(id || '').trim();
      const idx = items.findIndex((t) => t.id === taskId);
      if (idx === -1) throw new Error(`Task "${taskId}" not found.`);
      const dependents = items.filter((t) => Array.isArray(t.depends_on) && t.depends_on.includes(taskId)).map((t) => t.id);
      if (dependents.length > 0 && !force) {
        throw new Error(`Cannot delete task "${taskId}": depended on by (${dependents.join(', ')}). Pass force: true to override.`);
      }
      items.splice(idx, 1);
      if (force) {
        for (const t of items) {
          if (Array.isArray(t.depends_on)) {
            t.depends_on = t.depends_on.filter((d) => d !== taskId);
          }
        }
      }
      prevPlan.taskItems = items;
      prevPlan.updated_at = new Date().toISOString();
      this._persistPlan(prevPlan);
      return { deleted: taskId, summary: this.getTasksSummary() };
    }

    throw new Error(`Unknown task op "${op}". Expected create, list, update, or delete.`);
  }

  getMember(name) {
    return typeof name === 'string' && Object.hasOwn(this.members, name) ? this.members[name] : null;
  }

  registerMember(name, meta, { deferSave = false } = {}) {
    const nameErr = validateMemberName(name);
    if (nameErr) {
      throw new Error(nameErr);
    }
    this.members[name] = {
      name,
      role: meta.role || 'worker',
      model: meta.model || '',
      profileKey: meta.profileKey || '',
      providerKey: meta.providerKey || '',
      reasoningEffort: meta.reasoningEffort || '',
      effectiveEffort: meta.effectiveEffort || '',
      explicitEffort: Boolean(meta.explicitEffort),
      baseUrl: meta.baseUrl || '',
      status: meta.status || 'waiting',
      wake_mode: meta.wake_mode || 'mentions',
      wait_since: Number.isFinite(meta.wait_since) ? meta.wait_since : this.head,
      last_read_seq: Number.isFinite(meta.last_read_seq) ? meta.last_read_seq : this.head,
      created_by: meta.created_by || 'coordinator',
      group: meta.group || null,
      channels: Array.isArray(meta.channels) && meta.channels.length > 0 ? [...meta.channels] : null,
      workspace: meta.workspace || { mode: 'inherit', path: this.workspaceRoot, managed: false },
      readonly: Boolean(meta.readonly),
      killed: false,
      steps: 0,
      tokens: { prompt: 0, completion: 0, total: 0, estimated: false, cost_usd: 0, by_model: {} },
      max_cost_usd: Number.isFinite(Number(meta.max_cost_usd)) && Number(meta.max_cost_usd) > 0 ? Number(meta.max_cost_usd) : null,
      max_cost_unlimited: Boolean(meta.max_cost_unlimited),
      max_tokens: Number.isFinite(Number(meta.max_tokens)) && Number(meta.max_tokens) > 0 ? Math.floor(Number(meta.max_tokens)) : null,
      max_tokens_unlimited: Boolean(meta.max_tokens_unlimited),
      max_turns: Number.isFinite(Number(meta.max_turns)) && Number(meta.max_turns) > 0 ? Math.floor(Number(meta.max_turns)) : null,
      verify_commands: Array.isArray(meta.verify_commands) ? meta.verify_commands.map((x) => String(x)).filter(Boolean) : [],
      paused: false,
      pending_resume: Boolean(meta.pending_resume),
      dropped_steer_count: Number(meta.dropped_steer_count) || 0,
      activity: redactSecrets(meta.activity || '', this._getSecrets()),
      stream_state: null,
      failure: null,
      helper_depth: Number(meta.helper_depth) || 0,
      wake_count: Number(meta.wake_count) || 0,
      limit_reached: null,
      last_activity_at: Date.now(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (deferSave) {
      this._saveDirty = true;
    } else {
      this._saveMembers();
    }
    this.emit('roster');
    return this.members[name];
  }

  updateMember(name, patch) {
    const m = this.getMember(name);
    if (!m) return null;
    const now = Date.now();
    const secrets = this._getSecrets();
    const safePatch = patch && typeof patch === 'object' ? { ...patch } : {};
    // R6-10b: Redact activity and failure payloads before persisting to members.json
    if (typeof safePatch.activity === 'string') {
      safePatch.activity = redactSecrets(safePatch.activity, secrets);
    }
    if (safePatch.failure && typeof safePatch.failure === 'object') {
      safePatch.failure = redactObject(safePatch.failure, secrets);
    }
    const touchedActivity = safePatch.status === 'working' || safePatch.activity !== undefined || safePatch.steps !== undefined;
    Object.assign(
      m,
      safePatch,
      touchedActivity && safePatch.last_activity_at === undefined ? { last_activity_at: now } : {},
      { updated_at: new Date(now).toISOString() },
    );
    const keys = Object.keys(safePatch);
    const isLifecycle = keys.some((k) => LIFECYCLE_MEMBER_FIELDS.has(k));
    if (isLifecycle) {
      this._saveMembers();
    } else {
      this._scheduleSaveMembers();
    }
    this.emit('roster');
    return m;
  }

  deleteMember(name) {
    if (!this.getMember(name) || name === 'coordinator') return false;
    delete this.members[name];
    this._saveMembers();
    this.emit('roster');
    return true;
  }

  markKilled(name) {
    const m = this.getMember(name);
    if (!m) return null;
    m.killed = true;
    m.status = 'killed';
    m.activity = '';
    m.stream_state = null;
    m.updated_at = new Date().toISOString();
    this._saveMembers();
    this.emit('roster');
    return m;
  }

  appendWorkerLog(name, entry) {
    const logPath = join(this.workersDir, `${name}.jsonl`);
    try {
      if (existsSync(logPath) && statSync(logPath).size >= MAX_WORKER_LOG_BYTES) {
        const rotatedPath = `${logPath}.1`;
        if (existsSync(rotatedPath)) rmSync(rotatedPath, { force: true });
        renameSync(logPath, rotatedPath);
      }
    } catch {
      // ignore rotation error
    }
    const safeEntry = redactObject(entry, this._getSecrets());
    appendJsonl(logPath, {
      v: 2,
      ts: new Date().toISOString(),
      ...safeEntry,
    });
  }

  readWorkerLog(name, { offset = 0, limit = 100 } = {}) {
    const logPath = join(this.workersDir, `${name}.jsonl`);
    const backupPath = `${logPath}.1`;
    // R3 #19: Include rotated .jsonl.1 backup ahead of active .jsonl
    const all = [
      ...(existsSync(backupPath) ? readJsonlSafe(backupPath) : []),
      ...readJsonlSafe(logPath),
    ];
    const total = all.length;
    const start = Math.max(0, offset < 0 ? Math.max(0, total + offset) : offset);
    const entries = all.slice(start, start + limit);
    return { total, offset: start, entries };
  }

  _allMemberNames() {
    return Object.keys(this.members);
  }

  recordMemberUsage(name, {
    providerKey = '',
    model = '',
    prompt = 0,
    completion = 0,
    total = 0,
    estimated = false,
    costUsd = 0,
    priced = false,
    countCall = true,
  } = {}) {
    const m = this.getMember(name);
    if (!m) return null;
    const pInc = Math.max(0, Number(prompt) || 0);
    const cInc = Math.max(0, Number(completion) || 0);
    const tInc = Math.max(pInc + cInc, Number(total) || 0);
    const usdInc = Math.max(0, Number(costUsd) || 0);

    const prev = m.tokens && typeof m.tokens === 'object'
      ? m.tokens
      : { prompt: 0, completion: 0, total: 0, estimated: false, cost_usd: 0, by_model: {} };
    const byModel = prev.by_model && typeof prev.by_model === 'object' ? { ...prev.by_model } : {};
    const provKey = String(providerKey || m.providerKey || 'default');
    const modKey = String(model || m.model || 'unknown');
    const bucketKey = `${provKey}::${modKey}`;
    const prevBucket = byModel[bucketKey] || {
      providerKey: provKey,
      model: modKey,
      prompt: 0,
      completion: 0,
      total: 0,
      calls: 0,
      estimated: false,
      estimated_calls: 0,
      cost_usd: 0,
      priced: Boolean(priced),
    };
    byModel[bucketKey] = {
      providerKey: provKey,
      model: modKey,
      prompt: (Number(prevBucket.prompt) || 0) + pInc,
      completion: (Number(prevBucket.completion) || 0) + cInc,
      total: (Number(prevBucket.total) || 0) + tInc,
      calls: (Number(prevBucket.calls) || 0) + (countCall ? 1 : 0),
      estimated: Boolean(prevBucket.estimated || estimated),
      estimated_calls: (Number(prevBucket.estimated_calls) || 0) + (estimated && countCall ? 1 : 0),
      cost_usd: Number(((Number(prevBucket.cost_usd) || 0) + usdInc).toFixed(8)),
      priced: Boolean(prevBucket.priced || priced),
    };

    const nextTokens = {
      prompt: (Number(prev.prompt) || 0) + pInc,
      completion: (Number(prev.completion) || 0) + cInc,
      total: (Number(prev.total) || 0) + tInc,
      estimated: Boolean(prev.estimated || estimated),
      cost_usd: Number(((Number(prev.cost_usd) || 0) + usdInc).toFixed(8)),
      by_model: byModel,
    };
    this.updateMember(name, {
      ...(countCall ? { steps: (m.steps || 0) + 1 } : {}),
      last_activity_at: Date.now(),
      tokens: nextTokens,
    });
    return nextTokens;
  }

  _safeEmit(event, ...args) {
    for (const fn of this.listeners(event)) {
      try {
        fn.apply(this, args);
      } catch (err) {
        process.stderr.write(`[open-swarm] warning: board "${event}" listener threw: ${err?.message || err}\n`);
      }
    }
  }

  post(agent, text, { channel = MAIN, control = null, taskId = null, syncMembers = false, restrictMentionsTo = null } = {}) {
    if (agent !== 'coordinator' && agent !== 'monitor' && agent !== 'narrator') {
      const m = this.getMember(agent);
      if (m && m.killed) {
        throw new Error(`Killed worker "${agent}" cannot post to board.`);
      }
    }
    const rawBody = String(text ?? '');
    if (Buffer.byteLength(rawBody, 'utf-8') > MAX_POST_BYTES) {
      throw new Error(`Post text exceeds maximum size of ${MAX_POST_BYTES} bytes.`);
    }
    // R4 #12 / R5 #3: Redact secrets in BOTH body text AND structured control payload BEFORE storing/persisting
    const secrets = this._getSecrets();
    const body = redactSecrets(rawBody, secrets);
    const safeControl = control ? redactObject(control, secrets) : null;
    const ch = typeof channel === 'string' && channel.trim() ? channel.trim() : MAIN;
    const cleanTaskId = typeof taskId === 'string' && taskId.trim() ? taskId.trim() : null;

    if (cleanTaskId) {
      const task = this._getTaskItems().find((t) => t.id === cleanTaskId);
      if (!task) {
        throw new Error(`Task "${cleanTaskId}" does not exist.`);
      }
      if (agent !== 'coordinator' && agent !== 'monitor' && agent !== 'narrator') {
        if (!this._canActorSeeTask(agent, task)) {
          throw new Error(`Permission denied: "${agent}" cannot reference task "${cleanTaskId}".`);
        }
      }
    }

    if (!safeControl && ch !== MAIN) {
      const chObj = this.channels.find((c) => c.name === ch);
      if (!chObj) {
        throw new Error(`Channel "${ch}" does not exist.`);
      }
      if (chObj.archived) {
        throw new Error(`Channel "${ch}" is archived.`);
      }
      if (agent !== 'coordinator' && agent !== 'monitor' && agent !== 'narrator') {
        const eff = this._effectiveChannelsFor(agent);
        if (!eff.includes(ALL) && !eff.includes(ch)) {
          throw new Error(`Permission denied: "${agent}" is not subscribed to channel #${ch}.`);
        }
      }
    }

    // R6 #2: Bound synchronous .board.lock wait to 1500ms to limit worst-case freeze under external contention
    const record = withFileLock(join(this.dir, '.board.lock'), () => {
      // R4 #8 / P1-9: O(1) crash-tail check + incremental tail sync
      this._repairBoardTailOnDisk({ fullScan: false });
      this._syncBoardTailFromDisk();
      const seq = this.head + 1;

      const names = this._allMemberNames();
      const restrictedList = !safeControl && Array.isArray(restrictMentionsTo) && restrictMentionsTo.length > 0
        ? [...new Set(restrictMentionsTo.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))]
        : null;
      const { mentions, all } = safeControl
        ? { mentions: [], all: false }
        : (restrictedList && restrictedList.length > 0
            ? { mentions: restrictedList, all: false }
            : mentionsOf(body, names));
      const chMentions = safeControl || (restrictedList && restrictedList.length > 0) ? [] : channelMentions(body);

      const rec = {
        seq,
        agent,
        text: body,
        time: new Date().toISOString(),
        ...(ch !== MAIN ? { channel: ch } : {}),
        ...(safeControl ? { control: safeControl } : {}),
        ...(cleanTaskId ? { task_id: cleanTaskId } : {}),
        ...(mentions.length ? { mentions } : {}),
        ...(all ? { all: true } : {}),
        ...(chMentions.length ? { channel_mentions: chMentions } : {}),
        ...(restrictedList && restrictedList.length > 0 ? { restricted_mentions: restrictedList } : {}),
      };

      // R4 #8 / P3-2: Persist and fsync board.jsonl BEFORE updating in-memory state/indices
      appendJsonl(this.boardFile, rec, { fsync: true });
      this.head = seq;
      const idx = this.messages.length;
      this.messages.push(rec);
      this._indexMessage(rec, idx);
      try {
        const bStat = statSync(this.boardFile);
        this._boardByteOffset = bStat.size;
        this._boardIno = bStat.ino;
      } catch {
        // ignore
      }
      return rec;
    }, { timeoutMs: 1500 });

    // P1-3: Persist members.json right after board.jsonl commits, and isolate listener errors
    // so throwing listeners never trigger false memory rollback after disk commit.
    const poster = this.getMember(agent);
    if (poster) {
      poster.last_read_seq = Math.max(poster.last_read_seq || 0, record.seq);
      poster.updated_at = record.time;
    }
    if (poster || syncMembers) {
      try {
        this._saveMembers();
      } catch (err) {
        this._saveDirty = true;
        process.stderr.write(`[open-swarm] warning: post() members save failed after board commit: ${err?.message || err}\n`);
      }
    }

    if (cleanTaskId && this.plan && Array.isArray(this.plan.taskItems)) {
      const nextPlan = structuredClone(this.plan);
      const t = nextPlan.taskItems.find((x) => x.id === cleanTaskId);
      if (t) {
        t.board_seqs = Array.isArray(t.board_seqs) ? [...t.board_seqs] : [];
        if (!t.board_seqs.includes(record.seq)) t.board_seqs.push(record.seq);
        t.updated_at = record.time;
        nextPlan.updated_at = record.time;
        this._persistPlan(nextPlan);
      }
    }

    // R8 #4: Ordinary posts reset only the poster's own stall keys (plus
    // generic keys on coordinator posts). Clearing the whole table let an
    // unrelated post re-arm alerts for a still-stopped worker, producing
    // duplicate [stall] warnings for the same condition.
    if (!control && agent !== 'monitor') {
      for (const key of [...this._stallAlerts.keys()]) {
        const ownKey = key.includes(`:${agent}:`) || key.endsWith(`:${agent}`);
        const genericKey = /^(idle|unaddressed|blocked-tasks|error):/.test(key);
        if (ownKey || (agent === 'coordinator' && genericKey)) {
          this._stallAlerts.delete(key);
        }
      }
    }

    this._safeEmit('post', record);
    return record;
  }

  _effectiveChannelsFor(name) {
    const m = this.getMember(name);
    if (!m) return [];
    return effectiveChannels(m.role, m.channels, name);
  }

  _activeCheckerAtSeq(seq) {
    if (this._channelMap.size === 0) return null;
    const targetSeq = Number(seq) || 0;
    return (chName) => this._isChannelActiveAtSeq(chName, targetSeq);
  }

  _matchesViewer(viewer, msg, mentionsOnly = true, cachedAllNames = null) {
    if (!msg) return false;
    if (msg.agent === viewer) return false;
    if (!countsUnread(msg)) return false;

    const m = this.getMember(viewer);
    if (!m || m.killed) return false;

    const allNames = cachedAllNames || this._allMemberNames();
    const chAtSeq = this._memberChannelsAtSeq(viewer, m.channels, msg.seq);
    const eff = effectiveChannels(m.role, chAtSeq, viewer);
    const active = this._activeCheckerAtSeq(msg.seq);
    if (!seesIn(viewer, eff, msg, active, allNames)) return false;

    if (!mentionsOnly) return true;
    if (Array.isArray(msg.restricted_mentions) && msg.restricted_mentions.length > 0) {
      return msg.restricted_mentions.includes(viewer);
    }
    return mentionsIn(msg.text, viewer, eff, active, allNames);
  }

  read(viewer, { since = 0, limit = 100, channel = null, maxBytes = DEFAULT_MAX_READ_BYTES } = {}) {
    const m = this.getMember(viewer);
    const rawSince = Number.isFinite(Number(since)) ? Math.max(0, Math.floor(Number(since))) : 0;
    const clamped = rawSince > this.head;
    const startSeq = clamped ? this.head : rawSince;
    const cursorWarning = clamped
      ? `Requested since (#${rawSince}) exceeded board head (#${this.head}); clamped to #${this.head}.`
      : null;
    const maxItems = Math.max(1, Math.min(500, Number(limit) || 100));
    const byteLimit = Math.max(MAX_POST_BYTES, Math.min(256 * 1024, Number(maxBytes) || DEFAULT_MAX_READ_BYTES));

    let canReadAll = false;
    if (channel === '*') {
      canReadAll = viewer === 'coordinator' || m?.role === 'coordinator' || this._effectiveChannelsFor(viewer).includes(ALL);
      if (!canReadAll) {
        throw new Error('Permission denied: channel "*" is restricted to coordinator.');
      }
    }
    const allNames = m && !canReadAll ? this._allMemberNames() : null;
    const firstIdx = this._firstIndexAfterSeq(startSeq);

    const filtered = [];
    let accBytes = 0;
    let hasMore = false;
    let truncatedByBytes = false;
    for (let i = firstIdx; i < this.messages.length; i++) {
      const msg = this.messages[i];
      const seq = Number(msg.seq) || 0;
      if (seq <= startSeq) continue;
      if (channel && channel !== '*' && channelOf(msg) !== channel) continue;

      if (!canReadAll) {
        if (m) {
          const chAtSeq = this._memberChannelsAtSeq(viewer, m.channels, seq);
          const eff = effectiveChannels(m.role, chAtSeq, viewer);
          const active = this._activeCheckerAtSeq(seq);
          if (!seesIn(viewer, eff, msg, active, allNames)) continue;
        } else if (channelOf(msg) !== MAIN) {
          continue;
        }
      }

      if (filtered.length >= maxItems) {
        hasMore = true;
        break;
      }
      const postBytes = Buffer.byteLength(formatBoardPost(msg), 'utf-8');
      if (filtered.length > 0 && accBytes + postBytes > byteLimit) {
        hasMore = true;
        truncatedByBytes = true;
        break;
      }
      filtered.push(msg);
      accBytes += postBytes;
    }

    let lastReadSeq = Math.min(m?.last_read_seq || 0, this.head);
    const isUnfiltered = !channel || channel === '*';
    const isContiguous = startSeq <= lastReadSeq;
    // Only advance the persistent global read cursor on unfiltered contiguous reads (H-11)
    if (m && isUnfiltered && isContiguous) {
      const nextCursor = filtered.length > 0
        ? (hasMore ? (Number(filtered[filtered.length - 1].seq) || lastReadSeq) : Math.max(Number(filtered[filtered.length - 1].seq) || 0, this.head))
        : this.head;
      if (nextCursor > lastReadSeq) {
        m.last_read_seq = Math.min(nextCursor, this.head);
        lastReadSeq = m.last_read_seq;
        this._saveMembers();
      }
    }

    return {
      head: this.head,
      last_read_seq: lastReadSeq,
      messages: filtered,
      has_more: hasMore,
      ...(truncatedByBytes ? { truncated_by_bytes: true } : {}),
      ...(cursorWarning ? { cursor_warning: cursorWarning, clamped_since: startSeq } : {}),
    };
  }

  wait({ viewer, since = null, mentionsOnly = true, timeoutMs = 120000, maxBytes = DEFAULT_MAX_READ_BYTES, signal = null } = {}) {
    const m = this.getMember(viewer);
    const rawSince = since !== null && since !== undefined && Number.isFinite(Number(since))
      ? Math.max(0, Math.floor(Number(since)))
      : Math.min(this.head, m?.last_read_seq || 0);
    const clamped = rawSince > this.head;
    const startSeq = clamped ? this.head : rawSince;
    const cursorWarning = clamped
      ? `Requested since (#${rawSince}) exceeded board head (#${this.head}); clamped to #${this.head}.`
      : null;
    const byteLimit = Math.max(MAX_POST_BYTES, Math.min(256 * 1024, Number(maxBytes) || DEFAULT_MAX_READ_BYTES));

    // P0-4: Binary search to startSeq + O(1) indexed visibility checks (deduplicated by seq, bounded by maxBytes)
    const existing = [];
    const seenSeqs = new Set();
    let accBytes = 0;
    let hasMore = false;
    let truncatedByBytes = false;
    const allNames = this._allMemberNames();
    const firstIdx = this._firstIndexAfterSeq(startSeq);
    for (let i = firstIdx; i < this.messages.length; i++) {
      const msg = this.messages[i];
      const seq = Number(msg.seq) || 0;
      if (seq > startSeq && !seenSeqs.has(seq) && this._matchesViewer(viewer, msg, mentionsOnly, allNames)) {
        const postBytes = Buffer.byteLength(formatBoardPost(msg), 'utf-8');
        if (existing.length > 0 && accBytes + postBytes > byteLimit) {
          hasMore = true;
          truncatedByBytes = true;
          break;
        }
        seenSeqs.add(seq);
        existing.push(msg);
        accBytes += postBytes;
      }
    }
    if (existing.length > 0) {
      return Promise.resolve({
        woken: true,
        timedOut: false,
        aborted: false,
        head: this.head,
        matched: existing,
        ...(hasMore ? { has_more: true } : {}),
        ...(truncatedByBytes ? { truncated_by_bytes: true } : {}),
        ...(cursorWarning ? { cursor_warning: cursorWarning, clamped_since: startSeq } : {}),
      });
    }

    if (signal?.aborted) {
      return Promise.resolve({
        woken: false,
        timedOut: false,
        aborted: true,
        head: this.head,
        matched: [],
        ...(cursorWarning ? { cursor_warning: cursorWarning, clamped_since: startSeq } : {}),
      });
    }

    if (m) {
      m.wake_mode = mentionsOnly ? 'mentions' : 'anything';
      m.wait_since = startSeq;
      this._saveMembers();
    }

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this.off('post', onPost);
        signal?.removeEventListener('abort', onAbort);
        resolve({
          ...result,
          ...(cursorWarning ? { cursor_warning: cursorWarning, clamped_since: startSeq } : {}),
        });
      };

      const onPost = (msg) => {
        const seq = Number(msg?.seq) || 0;
        if (seq > startSeq && !seenSeqs.has(seq) && this._matchesViewer(viewer, msg, mentionsOnly)) {
          seenSeqs.add(seq);
          finish({
            woken: true,
            timedOut: false,
            aborted: false,
            head: this.head,
            matched: [msg],
          });
        }
      };

      const onAbort = () => {
        finish({
          woken: false,
          timedOut: false,
          aborted: true,
          head: this.head,
          matched: [],
        });
      };

      this.on('post', onPost);
      signal?.addEventListener('abort', onAbort, { once: true });

      timer = setTimeout(() => {
        finish({
          woken: false,
          timedOut: true,
          aborted: false,
          head: this.head,
          matched: [],
        });
      }, Math.max(200, timeoutMs));
    });
  }

  channelOp(actor, { op, channel, topic = '', name = null } = {}) {
    const actorMember = this.getMember(actor);
    const isCoordinator = actor === 'coordinator' || actorMember?.role === 'coordinator';

    if (op === 'list') {
      const eff = this._effectiveChannelsFor(actor);
      const visibleChannels = isCoordinator || eff.includes(ALL)
        ? this.channels
        : this.channels.filter((ch) => ch.created_by === actor || eff.includes(ch.name));
      const counts = {};
      for (const ch of visibleChannels) counts[ch.name] = 0;
      for (const m of Object.values(this.members)) {
        if (m.killed || !Array.isArray(m.channels)) continue;
        for (const c of m.channels) {
          if (counts[c] !== undefined) counts[c]++;
        }
      }
      return {
        channels: visibleChannels.map((ch) => ({
          ...ch,
          subscribers: counts[ch.name] || 0,
        })),
      };
    }

    if (op === 'create') {
      const err = validateChannelName(channel);
      if (err) throw new Error(err);
      if (this.channels.some((c) => c.name === channel)) {
        throw new Error(`Channel "${channel}" already exists.`);
      }
      const entry = {
        name: channel,
        topic: redactSecrets(String(topic || '').trim(), this._getSecrets()),
        created_by: actor,
        archived: false,
      };
      const postText = `created channel #${channel}${entry.topic ? `: ${entry.topic}` : ''}`;
      if (Buffer.byteLength(postText, 'utf-8') > MAX_POST_BYTES) {
        throw new Error(`Channel creation post exceeds maximum size of ${MAX_POST_BYTES} bytes.`);
      }
      // R6 #9: Register channel in table/map BEFORE posting so 'post' listeners see it immediately
      this.channels.push(entry);
      this._channelMap.set(entry.name, entry);
      let post;
      try {
        post = this.post(actor, postText, {
          channel,
          control: { op: 'create', channel, topic: entry.topic },
          syncMembers: true,
        });
      } catch (err) {
        const idx = this.channels.indexOf(entry);
        if (idx >= 0) this.channels.splice(idx, 1);
        this._channelMap.delete(entry.name);
        throw err;
      }
      return { created: entry, seq: post.seq };
    }

    if (op === 'archive') {
      const ch = this.channels.find((c) => c.name === channel);
      if (!ch) throw new Error(`Channel "${channel}" not found.`);
      if (!isCoordinator && ch.created_by !== actor) {
        throw new Error(`Only coordinator or channel creator (${ch.created_by}) may archive #${channel}.`);
      }
      const postText = `archived channel #${channel}`;
      const prevArchived = Boolean(ch.archived);
      ch.archived = true;
      this._channelMap.set(ch.name, ch);
      let post;
      try {
        post = this.post(actor, postText, {
          channel,
          control: { op: 'archive', channel },
          syncMembers: true,
        });
      } catch (err) {
        ch.archived = prevArchived;
        this._channelMap.set(ch.name, ch);
        throw err;
      }
      return { archived: channel, seq: post.seq };
    }

    if (op === 'subscribe' || op === 'unsubscribe') {
      const ch = this.channels.find((c) => c.name === channel);
      if (!ch) throw new Error(`Channel "${channel}" not found.`);
      if (op === 'subscribe' && ch.archived) throw new Error(`Channel "${channel}" is archived.`);
      const targetName = name || actor;
      const target = this.getMember(targetName);
      if (!target || target.killed) throw new Error(`Active member "${targetName}" not found.`);
      if (!isCoordinator && targetName !== actor && target.created_by !== actor) {
        throw new Error(`Permission denied: "${actor}" can only change subscriptions for itself or helpers it added.`);
      }
      if (op === 'subscribe' && !isCoordinator) {
        const effActor = this._effectiveChannelsFor(actor);
        if (ch.created_by !== actor && !effActor.includes(ALL) && !effActor.includes(channel)) {
          throw new Error(`Permission denied: "${actor}" cannot subscribe "${targetName}" to unsubscribed channel #${channel}.`);
        }
      }
      const prevSet = Array.isArray(target.channels) ? [...target.channels] : null;
      const currentList = Array.isArray(target.channels) ? [...target.channels] : [];
      let nextList;
      if (op === 'subscribe') {
        nextList = currentList.includes(channel) ? currentList : [...currentList, channel];
      } else {
        nextList = currentList.filter((c) => c !== channel);
      }
      const nextSet = nextList.length > 0 ? nextList : null;
      const postText = `${op}d ${targetName} ${op === 'subscribe' ? 'to' : 'from'} #${channel}`;
      if (Buffer.byteLength(postText, 'utf-8') > MAX_POST_BYTES) {
        throw new Error(`Channel control post exceeds maximum size of ${MAX_POST_BYTES} bytes.`);
      }
      let post;
      try {
        target.channels = nextSet;
        this._saveMembers();
        post = this.post(actor, postText, {
          channel,
          control: {
            op,
            channel,
            members: [targetName],
            prev: { [targetName]: prevSet },
            next: { [targetName]: nextSet },
          },
        });
      } catch (err) {
        target.channels = prevSet;
        try {
          this._saveMembers();
        } catch {
          /* ignore rollback save failure; preserve original error */
        }
        throw err;
      }
      return { op, channel, member: targetName, channels: nextSet || [], seq: post.seq };
    }

    throw new Error(`Unknown channel op "${op}". Expected create, list, subscribe, unsubscribe, or archive.`);
  }

  _countUnreadIndexed(name, role, currentChannels, lastReadSeq, allNames, viewerView = null) {
    const firstIdx = this._firstIndexAfterSeq(lastReadSeq);
    let n = 0;
    for (let i = firstIdx; i < this.messages.length; i++) {
      const msg = this.messages[i];
      const seq = Number(msg.seq) || 0;
      if (seq <= lastReadSeq) continue;
      if (controlOf(msg)) continue;
      if (viewerView && !viewerView.visible[i]) continue;
      const chAtSeq = this._memberChannelsAtSeq(name, currentChannels, seq);
      const eff = effectiveChannels(role, chAtSeq, name);
      if (seesIn(name, eff, msg, this._activeCheckerAtSeq(seq), allNames)) n++;
    }
    return n;
  }

  getBoardStatusTable(viewer = 'coordinator') {
    const viewerMember = this.getMember(viewer);
    const isCoord = viewer === 'coordinator' || viewerMember?.role === 'coordinator';
    const viewerEff = isCoord ? [ALL] : this._effectiveChannelsFor(viewer);
    const canSeeAll = isCoord || viewerEff.includes(ALL);
    const allNames = this._allMemberNames();
    const viewerVisible = canSeeAll
      ? null
      : new Set([
          MAIN,
          ...viewerEff,
          ...this.channels.filter((c) => c.created_by === viewer).map((c) => c.name),
        ]);
    const viewerView = canSeeAll
      ? null
      : memberView(viewer, viewerMember?.role, viewerMember?.channels, this.messages, this.channels, allNames);
    const visibleSeqs = [];
    const peerPosts = canSeeAll ? null : new Map();
    const peerHasHiddenPost = canSeeAll ? null : new Set();
    const peerHasVisiblePost = canSeeAll ? null : new Set();
    let viewerVisibleHead = 0;
    if (viewerView) {
      for (let i = 0; i < this.messages.length; i++) {
        const msg = this.messages[i];
        const s = Number(msg?.seq) || 0;
        if (viewerView.visible[i]) {
          visibleSeqs.push(s);
          if (s > viewerVisibleHead) viewerVisibleHead = s;
          if (msg.agent) {
            peerHasVisiblePost.add(msg.agent);
            if (!controlOf(msg)) {
              const p = peerPosts.get(msg.agent);
              if (p) {
                p.count++;
                if (s >= p.lastSeq) {
                  p.lastSeq = s;
                  p.lastTime = msg.time || p.lastTime;
                }
              } else {
                peerPosts.set(msg.agent, { count: 1, lastSeq: s, lastTime: msg.time || '' });
              }
            }
          }
        } else if (msg.agent) {
          peerHasHiddenPost.add(msg.agent);
        }
      }
      visibleSeqs.sort((a, b) => a - b);
    }
    const floorVisibleSeq = (rawSeq) => {
      const target = Number(rawSeq) || 0;
      let lo = 0;
      let hi = visibleSeqs.length - 1;
      let best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (visibleSeqs[mid] <= target) {
          best = visibleSeqs[mid];
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return best;
    };
    const hiddenChannelNames = canSeeAll
      ? []
      : this.channels.filter((c) => !viewerVisible.has(c.name)).map((c) => c.name);
    const secrets = this._getSecrets();
    const live = [];
    const visibleKilledTokens = [];
    let killedCount = 0;
    for (const [name, m] of Object.entries(this.members)) {
      if (m.killed) {
        // R5 #8: Do not leak existence or spend of private-channel-only killed workers to unsubscribed peers
        if (canSeeAll || name === viewer) {
          killedCount++;
          if (m.tokens) visibleKilledTokens.push(m.tokens);
        } else {
          const kRawCh = m.channels || (m.role === 'coordinator' ? ['*'] : ['main']);
          const sharesChannel = kRawCh.some((c) => viewerVisible.has(c));
          if (sharesChannel || peerHasVisiblePost.has(name)) {
            killedCount++;
            const kHasHidden =
              peerHasHiddenPost.has(name) ||
              kRawCh.some((c) => !viewerVisible.has(c)) ||
              this.channels.some((c) => c.created_by === name && !viewerVisible.has(c.name));
            if (!kHasHidden && m.tokens) visibleKilledTokens.push(m.tokens);
          }
        }
        continue;
      }
      const isSelfOrAll = canSeeAll || name === viewer;
      const postStats = isSelfOrAll
        ? (this._postsByMember.get(name) || { count: 0, lastSeq: 0, lastTime: '' })
        : (peerPosts.get(name) || { count: 0, lastSeq: 0, lastTime: '' });
      const rawChannels = m.channels || (m.role === 'coordinator' ? ['*'] : ['main']);
      const visibleChannels = isSelfOrAll
        ? rawChannels
        : rawChannels.filter((c) => viewerVisible.has(c));
      const hasHiddenChannel = !isSelfOrAll && (
        peerHasHiddenPost.has(name) ||
        rawChannels.some((c) => !viewerVisible.has(c)) ||
        this.channels.some((c) => c.created_by === name && !viewerVisible.has(c.name))
      );

      let unread;
      let activity;
      let failure;
      let readCursor;
      let parkedOn;
      let liveStreamState = null;
      const formatStreamActivity = (baseAct) => {
        if (m.status === 'working' && m.stream_state?.active && Number(m.stream_state.last_chunk_at) > 0) {
          const agoMs = Math.max(0, Date.now() - Number(m.stream_state.last_chunk_at));
          const tok = Number(m.stream_state.tokens) || 0;
          liveStreamState = {
            tokens: tok,
            last_chunk_ago_ms: agoMs,
          };
          return `Thinking (${m.model}, ~${tok} tok, last chunk ${(agoMs / 1000).toFixed(1)}s ago)`;
        }
        if (m.status !== 'working' && m.limit_reached && /^Thinking \(/.test(baseAct)) {
          return m.limit_reached === 'token_budget'
            ? 'Paused (token budget)'
            : m.limit_reached === 'worker_token_budget'
              ? 'Paused (worker token budget)'
              : m.limit_reached === 'cost_budget'
                ? 'Paused (cost budget)'
                : baseAct;
        }
        return baseAct;
      };
      if (isSelfOrAll) {
        unread = this._countUnreadIndexed(name, m.role, m.channels, m.last_read_seq || 0, allNames, null);
        activity = formatStreamActivity(m.activity || '');
        failure = m.failure || null;
        readCursor = `#${m.last_read_seq || 0}`;
        parkedOn = `${m.wake_mode || 'mentions'} after #${m.wait_since ?? 0}`;
      } else {
        unread = this._countUnreadIndexed(name, m.role, m.channels, m.last_read_seq || 0, allNames, viewerView);
        if (hasHiddenChannel) {
          activity = m.status === 'working' ? 'Working' : '';
          failure = m.failure ? { code: m.failure.code || 'ERROR', at: m.failure.at } : null;
        } else {
          const safeAct = redactSecrets(formatStreamActivity(m.activity || ''), secrets);
          const mentionsHidden = hiddenChannelNames.some((ch) => new RegExp(`#${ch}\\b`, 'i').test(safeAct));
          activity = mentionsHidden ? (m.status === 'working' ? 'Working' : '') : safeAct;
          if (mentionsHidden) liveStreamState = null;
          failure = m.failure
            ? {
                ...m.failure,
                message: redactSecrets(m.failure.message || '', secrets),
              }
            : null;
        }
        // R5 #8: Snap cursor numbers strictly to viewer's visible seq set (never leak hidden private seqs)
        readCursor = `#${floorVisibleSeq(m.last_read_seq || 0)}`;
        parkedOn = `${m.wake_mode || 'mentions'} after #${floorVisibleSeq(m.wait_since ?? 0)}`;
      }

      live.push({
        name,
        role: m.role,
        model: m.model,
        profileKey: m.profileKey,
        reasoning_effort: m.reasoningEffort || 'auto',
        status: m.status,
        parked_on: parkedOn,
        read: readCursor,
        unread,
        posts: postStats.count,
        last_post: postStats.lastSeq > 0 ? `#${postStats.lastSeq} (${postStats.lastTime})` : '—',
        channels: visibleChannels,
        workspace: m.workspace?.mode || 'inherit',
        paused: Boolean(m.paused),
        max_cost_usd: m.max_cost_usd ?? null,
        max_tokens: m.max_tokens ?? null,
        max_turns: m.max_turns ?? null,
        // R5 #8: Mask peer tokens/steps when peer participates in hidden private channels
        tokens: hasHiddenChannel ? null : (m.tokens || { prompt: 0, completion: 0, total: 0, estimated: false, cost_usd: 0, by_model: {} }),
        steps: hasHiddenChannel ? null : (m.steps || 0),
        activity,
        ...(liveStreamState ? { stream_state: liveStreamState } : {}),
        failure,
      });
    }

    // P0-3 + R11-2: Aggregate cost_summary over all members visible to this viewer (including killed members so totals stay traceable)
    let totalTokens = 0;
    let totalCostUsd = 0;
    let anyEstimated = false;
    const aggByModel = {};
    const tokenRows = [
      ...live.map((row) => row.tokens).filter(Boolean),
      ...visibleKilledTokens,
    ];
    for (const tok of tokenRows) {
      totalTokens += Number(tok.total) || 0;
      totalCostUsd += Number(tok.cost_usd) || 0;
      if (tok.estimated) anyEstimated = true;
      for (const [mk, b] of Object.entries(tok.by_model || {})) {
        const prev = aggByModel[mk] || {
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
        aggByModel[mk] = {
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

    return {
      head: isCoord || canSeeAll ? this.head : viewerVisibleHead,
      killed_count: killedCount,
      cost_summary: {
        total_tokens: totalTokens,
        total_cost_usd: Number(totalCostUsd.toFixed(8)),
        estimated: anyEstimated,
        by_model: aggByModel,
      },
      ...(isCoord || canSeeAll ? { tasks_summary: this.getTasksSummary() } : {}),
      members: live,
    };
  }

  /**
   * Checks whether the swarm is stalled (all non-system workers waiting/stopped/error,
   * job not marked `[done]` by coordinator, and either unanswered @mentions or unaddressed results exist).
   * Returns a stall alert string or null.
   */
  detectStall({ stallTimeoutMs = 120000, mentionGraceMs = 0, busyWorkers = null } = {}) {
    const coord = this.members.coordinator;
    const workers = Object.values(this.members).filter(
      (m) => !m.killed && m.role !== 'coordinator' && m.role !== 'narrator' && m.role !== 'monitor',
    );
    if (workers.length === 0) return null;

    // Detect workers stuck in `working` state beyond stallTimeoutMs (e.g. hung LLM or long command)
    const now = Date.now();
    const timeoutThreshold = Math.max(200, Number(stallTimeoutMs) || 120000);
    for (const w of workers) {
      if (w.status !== 'working') continue;
      const baseAct = Number(w.last_activity_at) || Date.parse(w.updated_at) || 0;
      const streamChunkAt = Number(w.stream_state?.last_chunk_at) || 0;
      const lastAct = Math.max(baseAct, streamChunkAt);
      if (lastAct > 0 && now - lastAct >= timeoutThreshold) {
        const secs = Math.round((now - lastAct) / 1000);
        const key = `stuck-working:${w.name}:${w.steps || 0}`;
        const prevCount = this._stallAlerts.get(key) || 0;
        // R8 #4 merge: stuck-working keeps a 2-alert throttle (a truly hung
        // worker gets one repeat in case the coordinator missed the first);
        // other stall branches alert once per condition.
        if (prevCount >= 2) continue;
        this._stallAlerts.set(key, prevCount + 1);
        return `@coordinator [stall] Worker "${defangMentions(w.name)}" has been stuck in working state (${defangMentions(w.activity || 'running')}) for ${secs}s without progress.`;
      }
    }

    if (workers.some((w) => w.status === 'working')) return null;

    // P0-2: Structured task state replaces [done] regex when tasks are defined
    const structuredTasks = this._getTaskItems();
    if (structuredTasks.length > 0) {
      if (structuredTasks.every((t) => t.status === 'done')) {
        return null;
      }
      const blockedTasks = structuredTasks.filter((t) => t.status === 'blocked');
      if (blockedTasks.length > 0) {
        const ids = blockedTasks.map((t) => defangMentions(t.id)).join(', ');
        const key = `blocked-tasks:${ids}`;
        const prevCount = this._stallAlerts.get(key) || 0;
        if (prevCount < 1) {
          this._stallAlerts.set(key, prevCount + 1);
          return `@coordinator [stall] Blocked task(s): ${ids}. Review blockers and update or reassign.`;
        }
      }
    } else {
      // Fallback when no structured tasks exist: coordinator [done] closes swarm
      for (let i = this.messages.length - 1; i >= 0; i--) {
        const msg = this.messages[i];
        if (msg.agent === 'coordinator' && /^\s*\[done\]/i.test(msg.text || '')) {
          return null;
        }
        if (!controlOf(msg) && msg.agent === 'coordinator') break;
      }
    }

    let lastUserPost = null;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (!controlOf(m) && m.agent !== 'monitor') {
        lastUserPost = m;
        break;
      }
    }
    if (!lastUserPost) return null;

    // 1. Check if a worker posted after coordinator's last_read_seq without mentioning coordinator or anyone
    const coordRead = coord?.last_read_seq || 0;
    // If an unread post already @mentions coordinator (e.g., @coordinator [done]), coordinator is being woken — not a stall
    if (
      lastUserPost.seq > coordRead &&
      lastUserPost.agent !== 'coordinator' &&
      (lastUserPost.all || (lastUserPost.mentions && lastUserPost.mentions.includes('coordinator')))
    ) {
      return null;
    }
    const unaddressed = [];
    const startIdx = this._firstIndexAfterSeq(coordRead);
    for (let i = startIdx; i < this.messages.length; i++) {
      const m = this.messages[i];
      if (
        m.seq > coordRead &&
        m.agent !== 'coordinator' &&
        m.agent !== 'monitor' &&
        !controlOf(m) &&
        !(m.mentions && m.mentions.length) &&
        !m.all &&
        !(m.channel_mentions && m.channel_mentions.length)
      ) {
        unaddressed.push(m);
      }
    }
    if (unaddressed.length > 0) {
      const seqs = unaddressed.map((m) => `#${m.seq}`).join(', ');
      const key = `unaddressed:${seqs}`;
      const prevCount = this._stallAlerts.get(key) || 0;
      if (prevCount < 1) {
        this._stallAlerts.set(key, prevCount + 1);
        return `@coordinator [stall] ${seqs} posted without an @mention while everyone is waiting.`;
      }
    }

    // R3 #12: Use last non-monitor, non-control seq for dedupe keys so monitor's own stall alerts never reset the key
    const lastNonMonitorSeq = lastUserPost.seq;

    // 2. Check if any worker errored/hit quota and hasn't recovered
    const errored = workers.filter((w) => w.failure);
    if (errored.length > 0) {
      const names = errored.map((w) => `${defangMentions(w.name)} (${defangMentions(w.failure.code || 'error')})`).join(', ');
      const key = `error:${names}:${lastNonMonitorSeq}`;
      const prevCount = this._stallAlerts.get(key) || 0;
      if (prevCount < 1) {
        this._stallAlerts.set(key, prevCount + 1);
        return `@coordinator [stall] Workers stopped with errors: ${names}. Switch model with open_swarm{action:"model"} or re-assign.`;
      }
    }

    // 3. Check unanswered @mention to a waiting worker (R11-3 + R12-1: skip paused/limit-parked/queued workers and respect mentionGraceMs)
    const graceMs = Math.max(0, Number(mentionGraceMs) || 0);
    const busySet = busyWorkers ? new Set(busyWorkers) : null;
    const allNames = this._allMemberNames();
    for (const w of workers) {
      if (w.paused || w.limit_reached) continue;
      if (busySet && busySet.has(w.name)) continue;
      const wStats = this._postsByMember.get(w.name);
      const wLastSeq = wStats ? wStats.lastSeq : 0;
      const wStartIdx = this._firstIndexAfterSeq(wLastSeq);
      let pendingMention = null;
      for (let i = this.messages.length - 1; i >= wStartIdx; i--) {
        const m = this.messages[i];
        if (
          m.seq > wLastSeq &&
          m.agent !== w.name &&
          !controlOf(m) &&
          this._matchesViewer(w.name, m, true, allNames)
        ) {
          pendingMention = m;
          break;
        }
      }
      if (pendingMention) {
        if (graceMs > 0) {
          const mentionTs = Date.parse(pendingMention.time || '') || 0;
          const workerCreatedTs = Date.parse(w.created_at || '') || 0;
          const newestRef = Math.max(mentionTs, workerCreatedTs);
          if (newestRef > 0 && now - newestRef < graceMs) continue;
        }
        const key = `unanswered:${w.name}:${pendingMention.seq}`;
        const prevCount = this._stallAlerts.get(key) || 0;
        if (prevCount >= 1) continue;
        this._stallAlerts.set(key, prevCount + 1);
        return `@coordinator [stall] ${defangMentions(w.name)} has an unanswered mention in #${pendingMention.seq} and is now ${w.status}.`;
      }
    }

    // 4. Generic stall if last post was to coordinator or all workers waiting
    if (busySet && workers.some((w) => busySet.has(w.name))) return null;
    if (workers.every((w) => w.paused || w.limit_reached)) return null;
    if (graceMs > 0) {
      const lastPostTs = Date.parse(lastUserPost.time || '') || 0;
      const newestWorkerTs = workers.reduce((mx, w) => Math.max(mx, Date.parse(w.created_at || '') || 0), 0);
      const newestRef = Math.max(lastPostTs, newestWorkerTs);
      if (newestRef > 0 && now - newestRef < graceMs) return null;
    }
    const key = `idle:${lastNonMonitorSeq}`;
    const prevCount = this._stallAlerts.get(key) || 0;
    if (prevCount >= 1) return null;
    this._stallAlerts.set(key, prevCount + 1);
    return `@coordinator [stall] All ${workers.length} worker(s) are idle/waiting (head #${lastNonMonitorSeq}).`;
  }
}

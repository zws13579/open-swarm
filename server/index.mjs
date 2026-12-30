import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SwarmManager } from './manager.mjs';
import { resolveWithinWorkspace } from './platform.mjs';

const CONV_META_KEY = 'antigravity.google/conversation_id';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const MAX_RPC_LINE_BYTES = 1024 * 1024;

const MCP_TOOLS = [
  {
    name: 'open_swarm',
    description:
      'Manage an Open Swarm: status, models, add (single, n copies, tasks pool, fork, workspace: inherit|share|branch, channels, readonly, max_turns, max_tokens), model (hot-switch worker or default model, optional interrupt), interrupt (steer/redirect working worker immediately), budget (adjust swarm or per-worker token budget at runtime), kill, pause, resume, diff, merge, task, title, channel, or plan.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'models', 'add', 'model', 'interrupt', 'budget', 'kill', 'pause', 'resume', 'diff', 'merge', 'task', 'title', 'channel', 'plan'],
          description: 'Swarm management action.',
        },
        name: {
          type: 'string',
          description: 'Worker name (exact member name, or pooled group name created via n/tasks for model/kill, or "default" for global default model).',
        },
        names: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 256,
          description: 'For kill: array of exact worker names (or pooled group names) to kill in one call.',
        },
        brief: {
          type: 'string',
          description: 'Self-contained assignment for the worker (required for add).',
        },
        model: {
          type: 'string',
          description: 'Model or profile name (e.g. "auto/deepseek-v4.1-flash", "magpie-kimi", "auto/qwen4-max:high").',
        },
        n: {
          type: 'integer',
          minimum: 1,
          maximum: 256,
          description: 'Spawn n homogeneous copies (<name>-1..<name>-n).',
        },
        tasks: {
          oneOf: [
            { type: 'array', items: { type: 'string' }, maxItems: 256 },
            { type: 'object', additionalProperties: { type: 'string' } },
          ],
          description: 'For add: array of work slices (<name>-1..<name>-k). For plan: optional task summary map (prefer tasks_map).',
        },
        fork: {
          type: 'string',
          description: 'Fork conversation context from an existing member name (or "coordinator").',
        },
        workspace: {
          type: 'string',
          enum: ['inherit', 'share', 'branch'],
          description: 'Workspace isolation mode: "inherit" (shared dir), "share" (git worktree sharing parent repo objects), or "branch" (isolated git clone).',
        },
        workspace_root: {
          type: 'string',
          description: 'Optional workspace root path (defaults to current working directory).',
        },
        channels: {
          type: 'array',
          items: { type: 'string' },
          description: 'Channels to subscribe the new worker to.',
        },
        readonly: {
          type: 'boolean',
          description: 'If true, worker cannot edit files or run shell commands (ideal for verifiers/reviewers).',
        },
        role: {
          type: 'string',
          enum: ['worker', 'reviewer', 'verifier', 'researcher', 'helper'],
          description: 'Optional member role (default "worker").',
        },
        title: {
          type: 'string',
          description: 'Swarm title (for action:"title") or task title (for action:"task").',
        },
        op: {
          type: 'string',
          enum: ['create', 'list', 'update', 'delete', 'subscribe', 'unsubscribe', 'archive'],
          description: 'Operation for action:"channel" (create|list|subscribe|unsubscribe|archive) or action:"task" (create|list|update|delete).',
        },
        channel: {
          type: 'string',
          description: 'Channel name (for action:"channel").',
        },
        topic: {
          type: 'string',
          description: 'Channel topic (for channel op:"create").',
        },
        goal: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            line: { type: 'string' },
          },
          description: 'Overview goal (for action:"plan").',
        },
        tasks_map: {
          type: 'object',
          description: 'Optional task summary map (or pass `tasks` object with action:"plan").',
        },
        threads: {
          type: 'array',
          items: { type: 'object' },
          description: 'Overview threads (for action:"plan").',
        },
        force: {
          type: 'boolean',
          description: 'For action:"models": force live gateway re-discovery. For action:"kill": force delete dirty/unmerged share/branch workspace. For action:"task": override dependency/dependent guards.',
        },
        reason: {
          type: 'string',
          description: 'Reason for switching model.',
        },
        strategy: {
          type: 'string',
          enum: ['merge', 'squash', 'ff-only'],
          description: 'Merge strategy (for action:"merge", default "merge").',
        },
        cleanup: {
          type: 'boolean',
          description: 'Clean up managed workspace after successful merge (default true).',
        },
        commit_message: {
          type: 'string',
          description: 'Optional commit message (for action:"merge").',
        },
        include_uncommitted: {
          type: 'boolean',
          description: 'Include uncommitted working-tree diff (for action:"diff", default true).',
        },
        task_id: {
          type: 'string',
          description: 'Structured task ID (for action:"task").',
        },
        task_status: {
          type: 'string',
          enum: ['pending', 'running', 'done', 'blocked'],
          description: 'Structured task status (for action:"task").',
        },
        owner: {
          type: 'string',
          description: 'Task owner member name (for action:"task").',
        },
        depends_on: {
          type: 'array',
          items: { type: 'string' },
          description: 'Task dependency IDs (for action:"task").',
        },
        result: {
          type: 'string',
          description: 'Task completion/blocker result summary (for action:"task").',
        },
        max_cost_usd: {
          oneOf: [
            { type: 'number', minimum: 0 },
            { type: 'null' },
          ],
          description: 'Optional cost ceiling in USD (for action:"add" per-worker, or action:"budget" for swarm/worker; pass null in action:"budget" to clear the ceiling).',
        },
        max_tokens: {
          oneOf: [
            { type: 'integer', minimum: 1000 },
            { type: 'null' },
          ],
          description: 'Optional per-worker token ceiling (for action:"add", or action:"budget" with name; pass null in action:"budget" to clear the ceiling).',
        },
        max_turns: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Optional max turns per wake (for action:"add", e.g. 6 for short-lived specialist helpers).',
        },
        add_tokens: {
          type: 'integer',
          minimum: 1,
          description: 'For action:"budget": increment the current swarm token limit by this many tokens.',
        },
        limit: {
          oneOf: [
            { type: 'integer', minimum: 1000 },
            { type: 'null' },
          ],
          description: 'For action:"budget": set the swarm total token limit directly, or pass null to clear the runtime override back to the settings.json default.',
        },
        budget_mode: {
          type: 'string',
          enum: ['all', 'active_only'],
          description: 'For action:"budget": "all" counts all members (including killed); "active_only" counts only live non-killed workers.',
        },
        message: {
          type: 'string',
          description: 'For action:"interrupt": urgent steering message posted to @name before interrupting its in-flight turn.',
        },
        interrupt: {
          type: 'boolean',
          description: 'For action:"model": if true, immediately interrupt a working worker to switch models now instead of waiting for next turn.',
        },
        search: {
          type: 'string',
          description: 'For action:"models": case-insensitive substring filter on model ID or name.',
        },
        provider: {
          type: 'string',
          description: 'For action:"models": filter catalog to a specific provider key.',
        },
        verbose: {
          type: 'boolean',
          description: 'For action:"models": return full verbose model metadata (default false for compact output).',
        },
        verify_commands: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional allowlisted verification command prefixes for @verifier workers.',
        },
        auto_verify: {
          type: 'boolean',
          description: 'Enable automatic @verifier nudge when all structured tasks complete (for action:"plan").',
        },
        conversation_id: {
          type: 'string',
          description: 'Optional explicit conversation ID override.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'open_swarm_post',
    description: 'Post a message to the Open Swarm shared board. Use @name, @all, or @#channel to wake recipients.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Message content.' },
        channel: { type: 'string', description: 'Target channel (defaults to "main").' },
        task_id: { type: 'string', description: 'Optional structured task ID linked to this post.' },
        conversation_id: { type: 'string', description: 'Optional explicit conversation ID override.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'open_swarm_read',
    description: 'Read messages from the Open Swarm shared board (or pass status:true for the live roster table).',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'integer', minimum: 0, description: 'Return posts with seq > since (default 0).' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max posts to return (default 100).' },
        channel: { type: 'string', description: 'Channel filter (or "*" for all).' },
        status: { type: 'boolean', description: 'Return roster status table instead of messages.' },
        conversation_id: { type: 'string', description: 'Optional explicit conversation ID override.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'open_swarm_wait',
    description:
      'Block up to 150s waiting for a matching board post (uses 0 coordinator tokens while waiting; stays safely under 180s MCP transport timeouts and returns live workers_summary on return/timeout). Call again on timeout; ending a turn without open_swarm_wait waits for the user.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'integer', minimum: 0, description: 'Highest seq you have read so far.' },
        mentions_only: {
          type: 'boolean',
          description: 'If true (default), wake only on @coordinator/@all/@#channel; if false, wake on any post.',
        },
        timeout_ms: {
          type: 'integer',
          minimum: 200,
          maximum: 150000,
          description: 'Max wait time in milliseconds (default 90000, max 150000).',
        },
        conversation_id: {
          type: 'string',
          description: 'Optional explicit conversation ID override.',
        },
      },
      additionalProperties: false,
    },
  },
];

function extractConversationId(params) {
  const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  const meta = params?._meta && typeof params._meta === 'object' ? params._meta : {};
  const metaConv = typeof meta[CONV_META_KEY] === 'string' && meta[CONV_META_KEY].trim()
    ? meta[CONV_META_KEY].trim()
    : '';
  let argConv = '';
  for (const key of ['conversation_id', 'conversationId']) {
    if (typeof args[key] === 'string' && args[key].trim()) {
      argConv = args[key].trim();
      break;
    }
  }
  if (metaConv) {
    if (argConv && argConv !== metaConv) {
      throw Object.assign(
        new Error(`Permission denied: conversation_id argument ("${argConv}") cannot override host conversation ("${metaConv}").`),
        { code: 'CONV_OVERRIDE_DENIED' },
      );
    }
    return metaConv;
  }
  if (argConv && process.env.OPEN_SWARM_ALLOW_EXPLICIT_CONV_ID === '1') {
    return argConv;
  }
  throw Object.assign(
    new Error('Missing conversation_id: host _meta did not supply antigravity.google/conversation_id.'),
    { code: 'MISSING_CONV_ID' },
  );
}

function extractMetaWorkspaceRoot(meta) {
  for (const k of ['antigravity.google/workspace_root', 'workspace_root', 'cwd']) {
    if (typeof meta[k] === 'string' && meta[k].trim()) return meta[k].trim();
  }
  const uris = meta['antigravity.google/workspace_uris'] || meta.workspaceUris;
  if (Array.isArray(uris) && typeof uris[0] === 'string' && uris[0].startsWith('file://')) {
    try {
      return fileURLToPath(uris[0]);
    } catch {
      // ignore invalid URI
    }
  }
  return '';
}

function extractWorkspaceRoot(params) {
  const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  const meta = params?._meta && typeof params._meta === 'object' ? params._meta : {};
  const metaRoot = extractMetaWorkspaceRoot(meta);
  const argRoot = typeof args.workspace_root === 'string' && args.workspace_root.trim()
    ? args.workspace_root.trim()
    : '';

  if (metaRoot) {
    if (argRoot) {
      // Restrict any argument workspace_root to reside inside host workspace root (M-45)
      const resolved = resolveWithinWorkspace(metaRoot, argRoot);
      return resolved.absolute;
    }
    return resolve(metaRoot);
  }

  if (argRoot) {
    const abs = resolve(argRoot);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      throw new Error(`Invalid workspace_root directory: "${argRoot}"`);
    }
    return abs;
  }

  const envWorkspace = process.env.OPEN_SWARM_WORKSPACE_ROOT?.trim();
  if (envWorkspace) return resolve(envWorkspace);
  return null;
}

function validateSchemaValue(key, val, schema) {
  if (!schema || typeof schema !== 'object') return null;
  if (Array.isArray(schema.oneOf)) {
    const errors = schema.oneOf.map((branch) => validateSchemaValue(key, val, branch));
    if (errors.some((e) => e === null)) return null;
    if (val !== null) {
      const nonNullIdx = schema.oneOf.findIndex((b) => b?.type !== 'null');
      if (nonNullIdx >= 0 && errors[nonNullIdx]) return errors[nonNullIdx];
    }
    return `Invalid value for "${key}": does not match any allowed schema.`;
  }
  if (schema.enum && !schema.enum.includes(val)) {
    return `Invalid value for "${key}": expected one of [${schema.enum.join(', ')}].`;
  }
  switch (schema.type) {
    case 'string':
      if (typeof val !== 'string') return `Invalid type for "${key}": expected string.`;
      break;
    case 'boolean':
      if (typeof val !== 'boolean') return `Invalid type for "${key}": expected boolean.`;
      break;
    case 'null':
      if (val !== null) return `Invalid type for "${key}": expected null.`;
      break;
    case 'number':
      if (typeof val !== 'number' || !Number.isFinite(val)) return `Invalid type for "${key}": expected finite number.`;
      if (schema.minimum !== undefined && val < schema.minimum) return `Invalid value for "${key}": must be >= ${schema.minimum}.`;
      if (schema.maximum !== undefined && val > schema.maximum) return `Invalid value for "${key}": must be <= ${schema.maximum}.`;
      break;
    case 'integer':
      if (typeof val !== 'number' || !Number.isInteger(val)) return `Invalid type for "${key}": expected integer.`;
      if (schema.minimum !== undefined && val < schema.minimum) return `Invalid value for "${key}": must be >= ${schema.minimum}.`;
      if (schema.maximum !== undefined && val > schema.maximum) return `Invalid value for "${key}": must be <= ${schema.maximum}.`;
      break;
    case 'array':
      if (!Array.isArray(val)) return `Invalid type for "${key}": expected array.`;
      if (schema.maxItems !== undefined && val.length > schema.maxItems) return `Invalid value for "${key}": exceeds maxItems (${schema.maxItems}).`;
      if (schema.items) {
        for (let i = 0; i < val.length; i++) {
          const itemErr = validateSchemaValue(`${key}[${i}]`, val[i], schema.items);
          if (itemErr) return itemErr;
        }
      }
      break;
    case 'object':
      if (val === null || typeof val !== 'object' || Array.isArray(val)) return `Invalid type for "${key}": expected object.`;
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        for (const [subK, subV] of Object.entries(val)) {
          const subErr = validateSchemaValue(`${key}.${subK}`, subV, schema.additionalProperties);
          if (subErr) return subErr;
        }
      }
      break;
    default:
      break;
  }
  return null;
}

function validateToolArgs(toolDef, args) {
  const schema = toolDef?.inputSchema;
  if (!schema || typeof schema !== 'object') return null;
  const props = schema.properties || {};
  if (schema.additionalProperties === false) {
    for (const k of Object.keys(args)) {
      if (!Object.hasOwn(props, k)) {
        return `Unknown argument "${k}" for tool "${toolDef.name}".`;
      }
    }
  }
  for (const reqKey of schema.required || []) {
    if (args[reqKey] === undefined) {
      return `Missing required argument "${reqKey}" for tool "${toolDef.name}".`;
    }
  }
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || !Object.hasOwn(props, k)) continue;
    const err = validateSchemaValue(k, v, props[k]);
    if (err) return err;
  }
  return null;
}

function okResult(id, payload) {
  const pretty = JSON.stringify(payload, null, 2);
  const text = pretty.length > 3500 ? JSON.stringify(payload) : pretty;
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text }],
    },
  };
}

function errorResult(id, code, message) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message },
  };
}

class RpcSessionState {
  constructor() {
    this.initialized = false;
    this.inFlight = new Map(); // idStr -> AbortController
    this.convQueues = new Map(); // convId -> Promise
    this.activeTasks = new Set();
  }

  enqueueConv(convId, fn) {
    const prev = this.convQueues.get(convId) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const wrapped = next.finally(() => {
      if (this.convQueues.get(convId) === wrapped) {
        this.convQueues.delete(convId);
      }
    });
    // R8 #1: wrapped mirrors next's rejection; nobody awaits it (callers await
    // `next`), so without this catch a tool error becomes an unhandled
    // rejection that kills the MCP server process.
    wrapped.catch(() => {});
    this.convQueues.set(convId, wrapped);
    return next;
  }

  awaitConvTail(convId) {
    return (this.convQueues.get(convId) || Promise.resolve()).catch(() => {});
  }
}

async function handleRpc(msg, manager, state) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return errorResult(null, -32600, 'Invalid Request');
  }
  const hasId = msg.id !== undefined && msg.id !== null;
  const id = hasId ? msg.id : null;
  const method = typeof msg.method === 'string' ? msg.method : '';
  const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};

  if (method === 'notifications/initialized') {
    state.initialized = true;
    return null;
  }
  if (method === 'notifications/cancelled') {
    const reqId = params.requestId;
    if (reqId !== undefined && reqId !== null) {
      const ac = state.inFlight.get(String(reqId));
      ac?.abort();
    }
    return null;
  }
  if (method === 'ping') {
    return hasId ? { jsonrpc: '2.0', id, result: {} } : null;
  }
  if (method === 'initialize') {
    state.initialized = true;
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : '2024-11-05';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'open-swarm-mcp', version: '1.5.5' },
      },
    };
  }
  if (method === 'tools/list') {
    if (!state.initialized) {
      return hasId ? errorResult(id, -32002, 'Server not initialized') : null;
    }
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }
  if (method !== 'tools/call') {
    if (!hasId) return null;
    return errorResult(id, -32601, `Method not found: ${method}`);
  }

  // Notification-form tools/call (missing id) must never execute side effects (M-16)
  if (!hasId) {
    return null;
  }
  if (!state.initialized) {
    return errorResult(id, -32002, 'Server not initialized');
  }
  if (
    params.arguments !== undefined &&
    (params.arguments === null || typeof params.arguments !== 'object' || Array.isArray(params.arguments))
  ) {
    return errorResult(id, -32602, 'Invalid params: "arguments" must be a JSON object.');
  }

  const toolName = typeof params.name === 'string' ? params.name : '';
  const toolDef = MCP_TOOLS.find((t) => t.name === toolName);
  if (!toolDef) {
    return errorResult(id, -32602, `Unknown tool: ${toolName}`);
  }
  const args = params.arguments ? { ...params.arguments } : {};
  const schemaErr = validateToolArgs(toolDef, args);
  if (schemaErr) {
    return errorResult(id, -32602, `Invalid params: ${schemaErr}`);
  }

  let ctx;
  const isSessionlessModels = toolName === 'open_swarm' && (args.action === 'models');
  try {
    if (isSessionlessModels) {
      // R3 #18: action:"models" is global and must work without conversation_id or workspace_root
      ctx = { conversationId: null, workspaceRoot: null };
    } else {
      const meta = params?._meta && typeof params._meta === 'object' ? params._meta : {};
      const hostRoot = extractMetaWorkspaceRoot(meta);
      const effectiveRoot = extractWorkspaceRoot(params);
      ctx = {
        conversationId: extractConversationId(params),
        // R3 #11: Keep authoritative host workspace root distinct from sub-directory arg root
        workspaceRoot: hostRoot ? resolve(hostRoot) : effectiveRoot,
        requestedWorkspaceRoot: effectiveRoot,
      };
    }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      },
    };
  }

  const ac = new AbortController();
  const idKey = String(id);
  state.inFlight.set(idKey, ac);
  ctx.signal = ac.signal;

  try {
    switch (toolName) {
      case 'open_swarm': {
        if (args.action === 'plan' && !args.tasks && args.tasks_map) {
          args.tasks = args.tasks_map;
        }
        const out = isSessionlessModels
          ? await manager.handleSwarmTool(args, ctx)
          : await manager.enqueueConv(ctx.conversationId, () => {
              if (ac.signal.aborted) throw new Error('Request cancelled');
              return manager.handleSwarmTool(args, ctx);
            });
        return okResult(id, out);
      }
      case 'open_swarm_post': {
        const out = await manager.enqueueConv(ctx.conversationId, () => {
          if (ac.signal.aborted) throw new Error('Request cancelled');
          return manager.handlePostTool(args, ctx);
        });
        return okResult(id, out);
      }
      case 'open_swarm_read': {
        const out = await manager.enqueueConv(ctx.conversationId, () => {
          if (ac.signal.aborted) throw new Error('Request cancelled');
          return manager.handleReadTool(args, ctx);
        });
        return okResult(id, out);
      }
      case 'open_swarm_wait': {
        await manager.awaitConvTail(ctx.conversationId);
        if (ac.signal.aborted) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: 'Request cancelled' }],
            },
          };
        }
        const out = await manager.handleWaitTool(args, ctx);
        return okResult(id, out);
      }
      default:
        return errorResult(id, -32602, `Unknown tool: ${toolName}`);
    }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      },
    };
  } finally {
    state.inFlight.delete(idKey);
  }
}

async function main() {
  const manager = new SwarmManager();
  await manager.startControlServer();
  const state = new RpcSessionState();

  const writeMsg = (obj) => {
    if (obj !== null && obj !== undefined) {
      process.stdout.write(`${JSON.stringify(obj)}\n`);
    }
  };

  const trackTask = (promise) => {
    state.activeTasks.add(promise);
    promise.finally(() => state.activeTasks.delete(promise)).catch(() => {}); // R8 #1: see enqueueConv
    return promise;
  };

  const processLine = (trimmed) => {
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      writeMsg(errorResult(null, -32700, `Parse error: ${err.message}`));
      return;
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        writeMsg(errorResult(null, -32600, 'Invalid Request: empty batch'));
        return;
      }
      const p = trackTask(
        Promise.all(parsed.map((item) => handleRpc(item, manager, state)))
          .then((results) => {
            const nonNull = results.filter((r) => r !== null && r !== undefined);
            if (nonNull.length > 0) writeMsg(nonNull);
          })
          .catch((err) => {
            writeMsg(errorResult(null, -32603, err?.message || 'Internal error'));
          }),
      );
      return p;
    }

    if (!parsed || typeof parsed !== 'object') {
      writeMsg(errorResult(null, -32600, 'Invalid Request'));
      return;
    }

    trackTask(
      handleRpc(parsed, manager, state)
        .then(writeMsg)
        .catch((err) => {
          writeMsg(errorResult(parsed.id ?? null, -32603, err?.message || 'Internal error'));
        }),
    );
  };

  // Bounded line reader enforcing MAX_RPC_LINE_BYTES without unbounded readline buffering
  let lineBuf = Buffer.alloc(0);
  let droppingOversizeLine = false;

  const handleChunk = (chunk) => {
    let start = 0;
    while (start < chunk.length) {
      const nlIdx = chunk.indexOf(10, start);
      if (nlIdx === -1) {
        const rem = chunk.subarray(start);
        if (!droppingOversizeLine) {
          if (lineBuf.length + rem.length > MAX_RPC_LINE_BYTES) {
            lineBuf = Buffer.alloc(0);
            droppingOversizeLine = true;
          } else {
            lineBuf = lineBuf.length ? Buffer.concat([lineBuf, rem]) : Buffer.from(rem);
          }
        }
        break;
      }
      const part = chunk.subarray(start, nlIdx);
      start = nlIdx + 1;
      if (droppingOversizeLine) {
        droppingOversizeLine = false;
        lineBuf = Buffer.alloc(0);
        writeMsg(errorResult(null, -32600, `Request line exceeds ${MAX_RPC_LINE_BYTES} bytes.`));
        continue;
      }
      if (lineBuf.length + part.length > MAX_RPC_LINE_BYTES) {
        lineBuf = Buffer.alloc(0);
        writeMsg(errorResult(null, -32600, `Request line exceeds ${MAX_RPC_LINE_BYTES} bytes.`));
        continue;
      }
      const fullLine = lineBuf.length ? Buffer.concat([lineBuf, part]) : part;
      lineBuf = Buffer.alloc(0);
      processLine(fullLine.toString('utf-8').trim());
    }
  };

  process.stdin.on('data', handleChunk);

  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    for (const ac of state.inFlight.values()) {
      try { ac.abort(); } catch { /* ignore */ }
    }
    if (!droppingOversizeLine && lineBuf.length > 0) {
      processLine(lineBuf.toString('utf-8').trim());
      lineBuf = Buffer.alloc(0);
    }
    if (state.activeTasks.size > 0) {
      await Promise.race([
        Promise.allSettled([...state.activeTasks]),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    }
    await manager.shutdown();
    process.exit(0);
  };

  process.stdin.on('end', cleanup);
  process.stdin.on('close', cleanup);
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

main().catch((err) => {
  process.stderr.write(`[open-swarm-mcp] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});

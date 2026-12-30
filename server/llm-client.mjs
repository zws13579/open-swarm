import { buildEndpointUrl, readBodyTextLimited, safeFetch } from './profiles.mjs';
import { redactSecrets } from './redact.mjs';

export function estimateTokensFromText(str) {
  if (!str) return 0;
  const cjk = (str.match(/[\u2E80-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g) || []).length;
  const rest = Math.max(0, str.length - cjk);
  return Math.ceil(cjk * 0.7 + rest / 4);
}

/**
 * OpenAI-compatible HTTP chat/completions client with:
 * - Bounded concurrency semaphore (acquired per HTTP attempt, released before retry sleep)
 * - reasoning_content preservation & automatic reasoning_effort fallback
 * - Exponential backoff with jitter + Retry-After (seconds or HTTP-date)
 * - AbortSignal cancellation
 */

export class Semaphore {
  constructor(max = 5) {
    this.max = Math.max(1, Number(max) || 5);
    this.active = 0;
    this.queue = [];
  }

  setMax(nextMax) {
    this.max = Math.max(1, Number(nextMax) || 5);
    this._drain();
  }

  acquire(signal = null) {
    if (signal?.aborted) {
      return Promise.reject(Object.assign(new Error('Aborted while waiting for LLM slot'), { code: 'ABORTED' }));
    }
    const makeLease = () => {
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release();
      };
    };
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve(makeLease());
    }
    return new Promise((resolve, reject) => {
      const entry = { resolve: null, reject, onAbort: null };
      entry.resolve = () => {
        if (entry.onAbort) signal?.removeEventListener('abort', entry.onAbort);
        this.active++;
        resolve(makeLease());
      };
      if (signal) {
        entry.onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(Object.assign(new Error('Aborted while waiting for LLM slot'), { code: 'ABORTED' }));
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.queue.push(entry);
    });
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    this._drain();
  }

  _drain() {
    while (this.active < this.max && this.queue.length > 0) {
      const next = this.queue.shift();
      next.resolve();
    }
  }
}

const unsupportedReasoningEffort = new Set(); // `${baseUrl}\0${model}`
const unsupportedStreamOptions = new Set(); // `${baseUrl}\0${model}`

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { code: 'ABORTED' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { code: 'ABORTED' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerVal, fallbackMs) {
  if (headerVal === null || headerVal === undefined || headerVal === '') return fallbackMs;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(15000, secs * 1000);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(15000, delta);
  }
  return fallbackMs;
}

function classifyHttpError(status, bodyText) {
  const lower = String(bodyText || '').toLowerCase();
  if (status === 401 || status === 403) return 'AUTH_ERROR';
  if (
    status === 400 &&
    /context[_ -]?length|maximum context|too many tokens|prompt is too long|context window|token limit/.test(lower)
  ) {
    return 'CONTEXT_LENGTH_EXCEEDED';
  }
  if (
    status === 429 ||
    status === 402 ||
    lower.includes('resource_exhausted') ||
    lower.includes('insufficient_quota') ||
    lower.includes('rate_limit_exceeded')
  ) {
    return 'QUOTA_EXHAUSTED';
  }
  return 'HTTP_ERROR';
}

function sanitizeMessagesForWire(messages) {
  return messages.map((msg) => {
    const out = { role: msg.role };
    if (msg.content !== undefined) out.content = msg.content;
    if (msg.name !== undefined) out.name = msg.name;
    if (msg.tool_call_id !== undefined) out.tool_call_id = msg.tool_call_id;
    if (msg.tool_calls !== undefined) out.tool_calls = msg.tool_calls;
    if (msg.reasoning_content !== undefined) out.reasoning_content = msg.reasoning_content;
    return out;
  });
}

export async function readSseChatCompletion(resp, { firstChunkTimeoutMs = 90000, configuredFirstChunkTimeoutMs = null, idleTimeoutMs = 45000, maxBytes = 8 * 1024 * 1024, onDelta = null, signal = null, onTimeoutAbort = null } = {}) {
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    throw Object.assign(new Error('Streaming response has no readable body'), { code: 'INVALID_RESPONSE' });
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let totalBytes = 0;
  let content = '';
  let reasoning = '';
  let finishReason = null;
  let rawModel = null;
  let usage = null;
  let hasReceivedChunk = false;
  let parseErrors = 0;
  const toolCallMap = new Map(); // index -> { id, type, function: { name, arguments } }
  const toolCallIdToIdx = new Map(); // id -> index (R6 #7: merge when tc.index is missing)
  let lastToolCallIdx = null;
  const ttftDeadline = Date.now() + Math.max(50, Number(firstChunkTimeoutMs) || 90000);
  let idleDeadline = Date.now() + Math.max(50, Number(idleTimeoutMs) || 45000);

  const reportedTtftMs = configuredFirstChunkTimeoutMs ?? firstChunkTimeoutMs;
  const makeTimeoutErr = (isTtft) =>
    Object.assign(
      new Error(
        isTtft
          ? `LLM stream first-token (TTFT) timeout after ${reportedTtftMs}ms`
          : `LLM stream idle timeout after ${idleTimeoutMs}ms`,
      ),
      { code: isTtft ? 'STREAM_TTFT_TIMEOUT' : 'STREAM_IDLE_TIMEOUT' },
    );

  const readWithTimeout = () => new Promise((resolvePromise, rejectPromise) => {
    const isTtft = !hasReceivedChunk;
    const activeDeadline = isTtft ? ttftDeadline : idleDeadline;
    const remainingMs = activeDeadline - Date.now();
    if (remainingMs <= 0) {
      try { onTimeoutAbort?.(); } catch { /* ignore */ }
      rejectPromise(makeTimeoutErr(isTtft));
      return;
    }
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(Object.assign(new Error('Stream aborted'), { code: 'ABORTED' }));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try { onTimeoutAbort?.(); } catch { /* ignore */ }
      rejectPromise(makeTimeoutErr(isTtft));
    }, remainingMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolvePromise(res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        rejectPromise(err);
      },
    );
  });

  const handleEventLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return false;
    const data = trimmed.slice(5).trim();
    if (!data) return false;
    if (data === '[DONE]') return true;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      parseErrors++;
      if (parseErrors >= 5) {
        throw Object.assign(
          new Error(`Malformed SSE stream: ${parseErrors} invalid JSON frames`),
          { code: 'INVALID_RESPONSE' },
        );
      }
      return false;
    }
    if (parsed?.model && !rawModel) rawModel = parsed.model;
    if (parsed?.usage && typeof parsed.usage === 'object') usage = parsed.usage;
    const choice = parsed?.choices?.[0];
    if (!choice) return false;
    const delta = choice.delta || choice.message;
    const hasContent = typeof delta?.content === 'string' && delta.content.length > 0;
    const rChunk = delta?.reasoning_content ?? delta?.reasoning;
    const hasReasoning = typeof rChunk === 'string' && rChunk.length > 0;
    const hasToolCalls =
      Array.isArray(delta?.tool_calls) &&
      delta.tool_calls.some(
        (tc) =>
          (typeof tc?.function?.name === 'string' && tc.function.name.length > 0) ||
          (typeof tc?.function?.arguments === 'string' && tc.function.arguments.length > 0),
      );
    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
    // v1.5.4 P2-2: Only substantive content/reasoning/tool_call name|args renew TTFT/idle;
    // repeated finish_reason or id-only tool_call frames never extend idleDeadline.
    if (hasContent || hasReasoning || hasToolCalls) {
      hasReceivedChunk = true;
      idleDeadline = Date.now() + Math.max(50, Number(idleTimeoutMs) || 45000);
    }
    if (!delta || typeof delta !== 'object') return false;

    if (hasContent) {
      content += delta.content;
      try { onDelta?.({ type: 'content', text: delta.content }); } catch { /* ignore */ }
    }
    if (hasReasoning) {
      reasoning += rChunk;
      try { onDelta?.({ type: 'reasoning', text: rChunk }); } catch { /* ignore */ }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        let idx;
        if (Number.isInteger(tc?.index)) {
          idx = tc.index;
        } else if (tc?.id && toolCallIdToIdx.has(tc.id)) {
          idx = toolCallIdToIdx.get(tc.id);
        } else if (!tc?.id && !tc?.function?.name && lastToolCallIdx !== null) {
          idx = lastToolCallIdx;
        } else {
          idx = toolCallMap.size;
          while (toolCallMap.has(idx)) idx++;
        }
        const entry = toolCallMap.get(idx) || {
          id: tc?.id || `call_${idx}`,
          type: tc?.type || 'function',
          function: { name: '', arguments: '' },
        };
        if (tc?.id) {
          entry.id = tc.id;
          toolCallIdToIdx.set(tc.id, idx);
        }
        if (tc?.type) entry.type = tc.type;
        if (tc?.function?.name) entry.function.name += tc.function.name;
        if (tc?.function?.arguments) entry.function.arguments += tc.function.arguments;
        toolCallMap.set(idx, entry);
        lastToolCallIdx = idx;
        const tcDeltaText = `${tc?.function?.name || ''}${tc?.function?.arguments || ''}`;
        if (tcDeltaText) {
          try { onDelta?.({ type: 'tool_call', text: tcDeltaText }); } catch { /* ignore */ }
        }
      }
    }
    return false;
  };

  let streamReachedEof = false;
  let readerCancelled = false;
  try {
    let doneStreaming = false;
    while (!doneStreaming) {
      const { done, value } = await readWithTimeout();
      if (done) {
        streamReachedEof = true;
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try { onTimeoutAbort?.(); } catch { /* ignore */ }
        throw Object.assign(new Error(`Response stream exceeds maximum size of ${maxBytes} bytes`), { code: 'RESPONSE_TOO_LARGE' });
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (handleEventLine(line)) {
          doneStreaming = true;
          break;
        }
      }
    }
    buffer += decoder.decode();
    if (!doneStreaming && buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        if (handleEventLine(line)) break;
      }
    }
  } catch (err) {
    // R7 #2 / P1-4: Abort the attempt first, then cancel reader (bounded 150ms) BEFORE finally releases the lock
    try { onTimeoutAbort?.(); } catch { /* ignore */ }
    readerCancelled = true;
    await Promise.race([
      reader.cancel().catch(() => {}),
      new Promise((r) => {
        const t = setTimeout(r, 150);
        t.unref?.();
      }),
    ]);
    throw err;
  } finally {
    // P1-8: Cancel reader on early exit (e.g. data: [DONE] before EOF) to prevent socket/FD leaks
    if (!streamReachedEof && !readerCancelled) {
      await Promise.race([
        reader.cancel().catch(() => {}),
        new Promise((r) => {
          const t = setTimeout(r, 150);
          t.unref?.();
        }),
      ]);
    }
    try { reader.releaseLock(); } catch { /* ignore */ }
  }

  const toolCalls = [...toolCallMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  if (parseErrors > 0 && !content && !reasoning && toolCalls.length === 0) {
    throw Object.assign(
      new Error(`Malformed SSE stream: ${parseErrors} invalid JSON frame(s) and no content`),
      { code: 'INVALID_RESPONSE' },
    );
  }

  // P1-1: Never silently return content: null on empty / finish-only / [DONE]-only / keepalive-only SSE streams
  if (!content && !reasoning && toolCalls.length === 0) {
    throw Object.assign(
      new Error('Empty SSE stream: received no content, reasoning, or tool calls'),
      { code: 'EMPTY_RESPONSE' },
    );
  }

  return {
    model: rawModel,
    usage,
    ...(parseErrors > 0 ? { streamParseErrors: parseErrors } : {}),
    choices: [
      {
        finish_reason: finishReason,
        message: {
          role: 'assistant',
          content: content.length > 0 ? content : null,
          ...(reasoning.length > 0 ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
  };
}

/**
 * v1.5.4 P2-6: Reads a non-SSE HTTP response body with absolute TTFT (first non-whitespace
 * byte), idle (between substantive chunks), wall-clock, and max-byte enforcement.
 */
async function readBodyTextWithDeadlines(
  resp,
  {
    maxBytes = 8 * 1024 * 1024,
    firstByteTimeoutMs = 90000,
    configuredFirstByteTimeoutMs = null,
    idleTimeoutMs = 45000,
    wallDeadline = Date.now() + 120000,
    signal = null,
    onTimeoutAbort = null,
  } = {},
) {
  const cl = Number(resp.headers?.get?.('content-length'));
  if (Number.isFinite(cl) && cl > maxBytes) {
    try { onTimeoutAbort?.(); } catch { /* ignore */ }
    try { await resp.body?.cancel?.(); } catch { /* ignore */ }
    throw Object.assign(
      new Error(`Response body exceeds maximum size of ${maxBytes} bytes (Content-Length: ${cl})`),
      { code: 'RESPONSE_TOO_LARGE' },
    );
  }
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    return readBodyTextLimited(resp, maxBytes);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const chunks = [];
  let totalBytes = 0;
  let hasSubstantive = false;
  const ttftDeadline = Date.now() + Math.max(50, Number(firstByteTimeoutMs) || 90000);
  let idleDeadline = Date.now() + Math.max(50, Number(idleTimeoutMs) || 45000);
  const reportedTtftMs = configuredFirstByteTimeoutMs ?? firstByteTimeoutMs;

  const makeTimeoutErr = (kind) => {
    if (kind === 'wall') {
      return Object.assign(new Error('LLM request timed out'), { code: 'TIMEOUT' });
    }
    const isTtft = kind === 'ttft';
    return Object.assign(
      new Error(
        isTtft
          ? `LLM response first-token (TTFT) timeout after ${reportedTtftMs}ms`
          : `LLM response idle timeout after ${idleTimeoutMs}ms`,
      ),
      { code: isTtft ? 'STREAM_TTFT_TIMEOUT' : 'STREAM_IDLE_TIMEOUT' },
    );
  };

  const readNext = () => new Promise((resolvePromise, rejectPromise) => {
    const phaseDeadline = !hasSubstantive ? ttftDeadline : idleDeadline;
    const kind = wallDeadline <= phaseDeadline ? 'wall' : (!hasSubstantive ? 'ttft' : 'idle');
    const activeDeadline = Math.min(wallDeadline, phaseDeadline);
    const remainingMs = activeDeadline - Date.now();
    if (remainingMs <= 0) {
      try { onTimeoutAbort?.(); } catch { /* ignore */ }
      rejectPromise(makeTimeoutErr(kind));
      return;
    }
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(Object.assign(new Error('Request aborted'), { code: 'ABORTED' }));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try { onTimeoutAbort?.(); } catch { /* ignore */ }
      rejectPromise(makeTimeoutErr(kind));
    }, remainingMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolvePromise(res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        rejectPromise(err);
      },
    );
  });

  let reachedEof = false;
  let cancelled = false;
  try {
    while (true) {
      const { done, value } = await readNext();
      if (done) {
        reachedEof = true;
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try { onTimeoutAbort?.(); } catch { /* ignore */ }
        throw Object.assign(new Error(`Response body exceeds maximum size of ${maxBytes} bytes`), { code: 'RESPONSE_TOO_LARGE' });
      }
      const textChunk = decoder.decode(value, { stream: true });
      chunks.push(textChunk);
      if (/\S/.test(textChunk)) {
        hasSubstantive = true;
        idleDeadline = Date.now() + Math.max(50, Number(idleTimeoutMs) || 45000);
      }
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } catch (err) {
    try { onTimeoutAbort?.(); } catch { /* ignore */ }
    cancelled = true;
    await Promise.race([
      reader.cancel().catch(() => {}),
      new Promise((r) => {
        const t = setTimeout(r, 150);
        t.unref?.();
      }),
    ]);
    throw err;
  } finally {
    if (!reachedEof && !cancelled) {
      await Promise.race([
        reader.cancel().catch(() => {}),
        new Promise((r) => {
          const t = setTimeout(r, 150);
          t.unref?.();
        }),
      ]);
    }
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

export class LlmClient {
  constructor(maxConcurrency = 5) {
    this.semaphore = new Semaphore(maxConcurrency);
  }

  setMaxConcurrency(n) {
    this.semaphore.setMax(n);
  }

  async chatCompletion({ profile, messages, tools = [], signal = null, onDelta = null, onAttemptStart = null, onRetryWait = null }) {
    const started = Date.now();
    const baseUrl = String(profile.baseUrl || '').replace(/\/+$/, '');
    const endpoint = buildEndpointUrl(profile.baseUrl, '/chat/completions');
    const modelKey = `${baseUrl}\0${profile.model}`;

    const headers = { 'Content-Type': 'application/json' };
    if (profile.apiKey) {
      headers.Authorization = `Bearer ${profile.apiKey}`;
    }

    // P1-8: Allow :off and :none wire-level pass-through; keep 400 fallback for incompatible endpoints
    let includeEffort =
      Boolean(profile.reasoningEffort) &&
      profile.reasoningEffort !== 'auto' &&
      !unsupportedReasoningEffort.has(modelKey);
    const useStream = Boolean(profile.stream);
    let includeStreamOptions = useStream && !unsupportedStreamOptions.has(modelKey);
    const streamFirstTokenTimeoutMs = Math.max(100, Number(profile.streamFirstTokenTimeoutMs) || 90000);
    const streamIdleTimeoutMs = Math.max(100, Number(profile.streamIdleTimeoutMs) || 45000);
    const timeoutMs = Math.max(5000, Number(profile.timeoutMs) || 120000);
    const streamWallTimeoutMs = Math.max(timeoutMs, Number(profile.streamWallTimeoutMs) || 600000);
    const effectiveTimeoutMs = useStream ? streamWallTimeoutMs : timeoutMs;
    const overallDeadline = Date.now() + effectiveTimeoutMs;
    const maxAttempts = Number.isInteger(profile.maxAttempts) && profile.maxAttempts >= 1
      ? Math.min(5, profile.maxAttempts)
      : 3;
    let attempt = 0;
    let effortDowngraded = false;
    let streamOptionsDowngraded = false;
    let lastError = null;

    while (attempt < maxAttempts) {
      const remainingWallMs = overallDeadline - Date.now();
      if (remainingWallMs <= 0) {
        throw lastError || Object.assign(new Error(`LLM request timed out after ${effectiveTimeoutMs}ms`), { code: 'TIMEOUT' });
      }
      try { onAttemptStart?.({ attempt }); } catch { /* ignore */ }
      const bodyObj = {
        model: profile.model,
        messages: sanitizeMessagesForWire(messages),
        stream: useStream,
      };
      if (includeStreamOptions) {
        bodyObj.stream_options = { include_usage: true };
      }
      if (Array.isArray(tools) && tools.length > 0) {
        bodyObj.tools = tools;
        bodyObj.tool_choice = 'auto';
      }
      if (includeEffort && profile.reasoningEffort) {
        bodyObj.reasoning_effort = profile.reasoningEffort;
      }
      if (Number.isFinite(profile.temperature)) {
        bodyObj.temperature = profile.temperature;
      }
      if (Number.isFinite(profile.maxTokens)) {
        bodyObj.max_tokens = profile.maxTokens;
      }

      const attemptStartedAt = Date.now();
      const attemptController = new AbortController();
      const timeoutSignal = AbortSignal.any([
        AbortSignal.timeout(Math.max(100, remainingWallMs)),
      ]);
      const combinedSignal = AbortSignal.any([
        attemptController.signal,
        timeoutSignal,
        ...(signal ? [signal] : []),
      ]);

      let resp = null;
      let rawText = '';
      let streamedJson = null;
      let retryWaitMs = null;
      let retryWithoutConsumingAttempt = false;
      let headerTimer = null;
      let bodyTimer = null;
      let headerTimedOut = false;
      let bodyTimedOut = false;

      const release = await this.semaphore.acquire(signal);
      try {
        try {
          let fetchSignal = combinedSignal;
          const effTtftBudgetMs = Math.min(remainingWallMs, streamFirstTokenTimeoutMs);
          const enforceHeaderTtft = useStream || streamFirstTokenTimeoutMs < timeoutMs;
          const headerTimeoutMs = Math.max(100, useStream ? effTtftBudgetMs : Math.min(timeoutMs, effTtftBudgetMs));
          const headerAbort = new AbortController();
          if (enforceHeaderTtft) {
            headerTimer = setTimeout(() => {
              headerTimedOut = true;
              headerAbort.abort();
            }, headerTimeoutMs);
            headerTimer.unref?.();
            fetchSignal = AbortSignal.any([combinedSignal, headerAbort.signal]);
          }
          try {
            resp = await safeFetch(endpoint, {
              method: 'POST',
              headers,
              body: JSON.stringify(bodyObj),
              signal: fetchSignal,
            });
          } finally {
            if (headerTimer) {
              clearTimeout(headerTimer);
              headerTimer = null;
            }
          }
          const ct = String(resp.headers?.get?.('content-type') || '').toLowerCase();
          if (resp.ok && useStream && ct.includes('text/event-stream')) {
            const elapsedHeaderMs = Date.now() - attemptStartedAt;
            const remWallAfterHeader = Math.max(100, overallDeadline - Date.now());
            const remTtftMs = Math.max(50, Math.min(remWallAfterHeader, streamFirstTokenTimeoutMs - elapsedHeaderMs));
            const effIdleMs = Math.max(100, Math.min(remWallAfterHeader, streamIdleTimeoutMs));
            streamedJson = await readSseChatCompletion(resp, {
              firstChunkTimeoutMs: remTtftMs,
              configuredFirstChunkTimeoutMs: effTtftBudgetMs,
              idleTimeoutMs: effIdleMs,
              maxBytes: 8 * 1024 * 1024,
              onDelta,
              signal: combinedSignal,
              onTimeoutAbort: () => attemptController.abort(),
            });
          } else {
            // Read non-SSE body under absolute TTFT, idle, wall-clock, and size limits (M-22 / R3 #4 / v1.5.4 P2-6)
            const elapsedHeaderMs = Date.now() - attemptStartedAt;
            const bodyWallDeadline = Math.min(overallDeadline, attemptStartedAt + timeoutMs);
            const remWallAfterHeader = Math.max(100, bodyWallDeadline - Date.now());
            const remTtftMs = Math.max(50, Math.min(remWallAfterHeader, streamFirstTokenTimeoutMs - elapsedHeaderMs));
            const effIdleMs = Math.max(100, Math.min(remWallAfterHeader, streamIdleTimeoutMs));
            rawText = await readBodyTextWithDeadlines(resp, {
              maxBytes: 8 * 1024 * 1024,
              firstByteTimeoutMs: remTtftMs,
              configuredFirstByteTimeoutMs: Math.min(timeoutMs, effTtftBudgetMs),
              idleTimeoutMs: effIdleMs,
              wallDeadline: bodyWallDeadline,
              signal: combinedSignal,
              onTimeoutAbort: () => attemptController.abort(),
            });
          }
        } catch (err) {
          if (headerTimer) {
            clearTimeout(headerTimer);
            headerTimer = null;
          }
          if (bodyTimer) {
            clearTimeout(bodyTimer);
            bodyTimer = null;
          }
          if (signal?.aborted) {
            throw Object.assign(new Error('Request aborted'), { code: 'ABORTED' });
          }
          // R6 #7: Never retry non-transient size or malformed-response failures
          if (err?.code === 'RESPONSE_TOO_LARGE' || err?.code === 'INVALID_RESPONSE') {
            throw err;
          }
          const isTtftTimeout = err?.code === 'STREAM_TTFT_TIMEOUT' || headerTimedOut;
          const isIdleTimeout = err?.code === 'STREAM_IDLE_TIMEOUT';
          const isEmptyResponse = err?.code === 'EMPTY_RESPONSE';
          const isTimeout = isTtftTimeout || isIdleTimeout || bodyTimedOut || err?.name === 'TimeoutError' || timeoutSignal.aborted;
          const errCode = isTtftTimeout
            ? 'STREAM_TTFT_TIMEOUT'
            : (isIdleTimeout ? 'STREAM_IDLE_TIMEOUT' : (isEmptyResponse ? 'EMPTY_RESPONSE' : (isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR')));
          const safeErrMsg = redactSecrets(err?.message || String(err), profile.apiKey ? [profile.apiKey] : []);
          const msg = headerTimedOut
            ? `LLM stream first-token (TTFT) timeout after ${Math.min(remainingWallMs, streamFirstTokenTimeoutMs)}ms`
            : (bodyTimedOut
                ? `LLM request timed out after ${Math.min(remainingWallMs, timeoutMs)}ms`
                : ((isTtftTimeout || isIdleTimeout || isEmptyResponse)
                    ? safeErrMsg
                    : (isTimeout ? `LLM request timed out after ${effectiveTimeoutMs}ms` : `Network error: ${safeErrMsg}`)));
          lastError = Object.assign(new Error(msg), { code: errCode });
          if (attempt < maxAttempts - 1) {
            const jitter = 0.75 + Math.random() * 0.5;
            retryWaitMs = Math.round(800 * 2 ** attempt * jitter);
          } else {
            throw lastError;
          }
        }

        if (retryWaitMs === null) {
          const safeText = redactSecrets(rawText, profile.apiKey ? [profile.apiKey] : []);
          if (!resp.ok) {
            const code = classifyHttpError(resp.status, safeText);
            // Compatibility downgrade when endpoint rejects reasoning_effort (does NOT consume retry budget - M-21)
            if (
              resp.status === 400 &&
              includeEffort &&
              !effortDowngraded &&
              /reasoning_effort|reasoning/i.test(safeText)
            ) {
              unsupportedReasoningEffort.add(modelKey);
              includeEffort = false;
              effortDowngraded = true;
              lastError = null;
              retryWithoutConsumingAttempt = true;
            } else if (
              resp.status === 400 &&
              includeStreamOptions &&
              !streamOptionsDowngraded &&
              /stream_options|include_usage/i.test(safeText)
            ) {
              // R6 #7: Auto-downgrade when endpoint rejects stream_options / include_usage
              unsupportedStreamOptions.add(modelKey);
              includeStreamOptions = false;
              streamOptionsDowngraded = true;
              lastError = null;
              retryWithoutConsumingAttempt = true;
            } else {
              lastError = Object.assign(
                new Error(`LLM HTTP ${resp.status} (${profile.model}): ${safeText.slice(0, 400)}`),
                { code, status: resp.status, body: safeText },
              );

              const retryable = resp.status === 429 || resp.status >= 500;
              if (retryable && attempt < maxAttempts - 1) {
                const jitter = 0.75 + Math.random() * 0.5;
                const expWait = Math.round(1000 * 2 ** attempt * jitter);
                retryWaitMs = parseRetryAfterMs(resp.headers.get('retry-after'), expWait);
              } else {
                throw lastError;
              }
            }
          } else {
            let json;
            if (streamedJson) {
              json = streamedJson;
            } else {
              try {
                json = JSON.parse(rawText);
              } catch (err) {
                throw Object.assign(
                  new Error(`Invalid JSON from LLM endpoint: ${err.message}; body=${safeText.slice(0, 200)}`),
                  { code: 'INVALID_JSON' },
                );
              }
            }

            const choice = json?.choices?.[0];
            if (!choice || !choice.message) {
              const summary = safeText
                ? safeText.slice(0, 300)
                : redactSecrets(JSON.stringify(streamedJson ?? json ?? null), profile.apiKey ? [profile.apiKey] : []).slice(0, 300);
              throw Object.assign(
                new Error(`Unexpected LLM response without choices[0].message: ${summary}`),
                { code: 'INVALID_RESPONSE' },
              );
            }

            const rawMsg = choice.message;
            const normalizedMsg = {
              role: 'assistant',
              content: rawMsg.content ?? null,
            };
            const reasoning = rawMsg.reasoning_content ?? rawMsg.reasoning;
            if (typeof reasoning === 'string' && reasoning.length > 0) {
              normalizedMsg.reasoning_content = reasoning;
            }
            if (Array.isArray(rawMsg.tool_calls) && rawMsg.tool_calls.length > 0) {
              normalizedMsg.tool_calls = rawMsg.tool_calls;
            }

            // R4 #5 / R5 #5: Always floor usage accounting at max(reported, estimated), including tools schema
            const toolsJson = Array.isArray(bodyObj.tools) && bodyObj.tools.length > 0
              ? JSON.stringify(bodyObj.tools)
              : '';
            const estPrompt = Math.max(
              1,
              estimateTokensFromText(JSON.stringify(bodyObj.messages)) +
                (toolsJson ? estimateTokensFromText(toolsJson) : 0),
            );
            const outStr = `${normalizedMsg.content || ''}${normalizedMsg.reasoning_content || ''}${normalizedMsg.tool_calls ? JSON.stringify(normalizedMsg.tool_calls) : ''}`;
            const estCompletion = Math.max(1, estimateTokensFromText(outStr));
            const reportedPrompt = Math.max(0, Number(json?.usage?.prompt_tokens) || 0);
            const reportedCompletion = Math.max(0, Number(json?.usage?.completion_tokens) || 0);
            const reportedTotal = Math.max(0, Number(json?.usage?.total_tokens) || 0);
            const rawCached = json?.usage?.prompt_tokens_details?.cached_tokens ?? json?.usage?.cached_tokens;
            const rawReasoning = json?.usage?.completion_tokens_details?.reasoning_tokens ?? json?.usage?.reasoning_tokens;
            const cachedTokens = Number.isFinite(Number(rawCached)) && Number(rawCached) >= 0 ? Number(rawCached) : undefined;
            const reasoningTokens = Number.isFinite(Number(rawReasoning)) && Number(rawReasoning) >= 0 ? Number(rawReasoning) : undefined;
            const prompt = Math.max(reportedPrompt, estPrompt);
            const completion = Math.max(reportedCompletion, estCompletion);
            const total = Math.max(reportedTotal, prompt + completion);
            const estimated = reportedTotal <= 0 || prompt > reportedPrompt || completion > reportedCompletion;

            return {
              message: normalizedMsg,
              finishReason: choice.finish_reason || null,
              usage: {
                prompt,
                completion,
                total,
                estimated,
                ...(cachedTokens !== undefined ? { cached_tokens: cachedTokens } : {}),
                ...(reasoningTokens !== undefined ? { reasoning_tokens: reasoningTokens } : {}),
              },
              rawModel: json?.model || profile.model,
              retries: attempt,
              durationMs: Date.now() - started,
              ...(json?.streamParseErrors ? { streamParseErrors: json.streamParseErrors } : {}),
            };
          }
        }
      } finally {
        release();
      }

      if (retryWithoutConsumingAttempt) {
        continue;
      }
      if (retryWaitMs !== null) {
        const remainingForRetry = overallDeadline - Date.now();
        if (remainingForRetry <= 100) {
          throw lastError || Object.assign(new Error(`LLM request timed out after ${effectiveTimeoutMs}ms`), { code: 'TIMEOUT' });
        }
        const sleepMs = Math.min(retryWaitMs, Math.max(50, remainingForRetry - 50));
        try { onRetryWait?.({ attempt, waitMs: sleepMs }); } catch { /* ignore */ }
        await sleep(sleepMs, signal);
        attempt++;
      }
    }

    throw lastError || Object.assign(new Error('LLM call failed'), { code: 'HTTP_ERROR' });
  }
}

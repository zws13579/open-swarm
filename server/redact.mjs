// R6-10e: Matches standard and compound camelCase/snake_case secret keys while explicitly
// avoiding token-usage counters (tokens, maxTokens, maxTotalTokens, minTokensPerToolCall,
// prompt_tokens, completion_tokens, total_tokens, token_budget, estimated, cost_usd).
const SENSITIVE_KEY_RE =
  /^(?:api[_-]?key|apikey|rawApiKey|x-api-key|x[_-]?api[_-]?token|access[_-]?key(?:[_-]?id)?|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|auth[_-]?header|service[_-]?token|oauth[_-]?token|vault[_-]?token|client[_-]?secret|webhook[_-]?secret|jwt[_-]?secret|private[_-]?key|signing[_-]?key|encryption[_-]?key|master[_-]?key|secret[_-]?key|secret[_-]?access[_-]?key|hmac[_-]?key|stripe[_-]?key|openai[_-]?key|secret|password(?:[_-]?hash)?|passwd|pass[_-]?hash|passphrase|db[_-]?pass(?:word)?|redis[_-]?pass(?:word)?|custom[_-]?passwd|credentials?|auth|authorization|bearer|cookie|set-cookie|session[_-]?id|dsn|connection[_-]?string|pat|pin|x-open-swarm-token|x-sidecar-token|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|signature|token)$/i;

const COMPOUND_SECRET_KEY_RE =
  /(?:secret|passwd|password(?:_?hash)?|pass_?hash|passphrase|apikey|api_key|api-key|private_?key|signing_?key|encryption_?key|master_?key|hmac_?key|access_?key(?:_?id)?|secret_?access_?key|auth_?header|db_?pass|redis_?pass|webhook_?secret|client_?secret|service_?token|oauth_?token|vault_?token|access_?token|refresh_?token|id_?token|auth_?token|x_?api_?token|credentials?)$/i;

const NON_SECRET_TOKEN_KEY_RE =
  /^(?:tokens|max[_-]?tokens|max[_-]?total[_-]?tokens|min[_-]?tokens[_-]?per[_-]?tool[_-]?call|prompt[_-]?tokens|completion[_-]?tokens|total[_-]?tokens|token[_-]?budget|estimated|estimated[_-]?calls|cost[_-]?usd|max[_-]?cost[_-]?usd|max[_-]?worker[_-]?cost[_-]?usd|max[_-]?total[_-]?cost[_-]?usd|total[_-]?tokens|total[_-]?cost[_-]?usd)$/i;

function isSensitiveKey(k) {
  if (!k || NON_SECRET_TOKEN_KEY_RE.test(k)) return false;
  return SENSITIVE_KEY_RE.test(k) || COMPOUND_SECRET_KEY_RE.test(k);
}

const KV_KEY_PREFIX_SUFFIX_RE =
  /(?:api[_-]?key|apikey|x-api-key|access[_-]?key[_-]?id|secret[_-]?access[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|webhook[_-]?secret|client[_-]?secret|private[_-]?key|secret[_-]?key|hmac[_-]?key|db[_-]?pass(?:word)?|redis[_-]?pass(?:word)?|credentials?|passphrase|password(?:[_-]?hash)?|pass[_-]?hash|passwd|secret)$/i;

const KV_KEY_EXACT_RE = /^(?:pwd|token|auth|authorization|cookie|dsn|connection[_-]?string|pin|signature|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential)$/i;

const KV_SHORT_PASS_KEY_RE = /(?:password|passwd|pwd|pin|passphrase)$/i;

const KNOWN_PLACEHOLDERS = new Set(['[REDACTED]', '[REDACTED_JWT]', '[REDACTED_PRIVATE_KEY]']);

const NON_SECRET_UNQUOTED_VALUES = new Set(['true', 'false', 'null', 'undefined']);

function isSensitiveKvKey(key) {
  if (!key || NON_SECRET_TOKEN_KEY_RE.test(key)) return false;
  return KV_KEY_EXACT_RE.test(key) || KV_KEY_PREFIX_SUFFIX_RE.test(key);
}

/**
 * Linear-time KV redactor (no prefix/password length caps, closes [REDACTED]suffix bypass,
 * and safely redacts truncated unclosed quoted credentials to end of string).
 */
function redactKvPairs(text) {
  const headRe = /(?<![A-Za-z0-9_-])(["']?)([A-Za-z0-9_-]+)(["']?)\s*([:=])\s*/g;
  const unquotedValRe = /(?:[^\s"',;}\]\`>)\[]+|\[REDACTED(?:_[A-Z0-9_]+)?\]|\[)+/y;
  const unquotedBareEqValRe = /(?:[^\s"',;}\]\`>)\[&#]+|\[REDACTED(?:_[A-Z0-9_]+)?\]|\[)+/y;
  let out = '';
  let lastPos = 0;
  let m;
  while ((m = headRe.exec(text)) !== null) {
    const key = m[2];
    const isBareEqSecretKey = !m[1] && !m[3] && m[4] === '=' && /^(?:key|sig)$/i.test(key);
    if (!isSensitiveKvKey(key) && !isBareEqSecretKey) continue;
    const valStart = headRe.lastIndex;
    if (valStart >= text.length) break;
    const isShortPass = KV_SHORT_PASS_KEY_RE.test(key);
    const ch = text[valStart];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let closedAt = -1;
      for (let j = valStart + 1; j < text.length; j++) {
        const c = text[j];
        if (c === '\\') {
          j++;
          continue;
        }
        if (c === quote) {
          closedAt = j;
          break;
        }
      }
      if (closedAt !== -1) {
        const val = text.slice(valStart + 1, closedAt);
        if (val.length === 0 || KNOWN_PLACEHOLDERS.has(val) || (!isShortPass && val.length < 4)) {
          headRe.lastIndex = closedAt + 1;
          continue;
        }
        out += `${text.slice(lastPos, valStart)}${quote}[REDACTED]${quote}`;
        lastPos = closedAt + 1;
        headRe.lastIndex = closedAt + 1;
      } else {
        const val = text.slice(valStart + 1);
        if (val.length > 0 && !KNOWN_PLACEHOLDERS.has(val) && (isShortPass || val.length >= 4)) {
          out += `${text.slice(lastPos, valStart)}${quote}[REDACTED]${quote}`;
          lastPos = text.length;
        }
        break;
      }
      continue;
    }

    const isQueryParamEq =
      !m[1] && !m[3] && m[4] === '=' &&
      (isBareEqSecretKey || /^(?:x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|signature)$/i.test(key));
    const valRe = isQueryParamEq ? unquotedBareEqValRe : unquotedValRe;
    valRe.lastIndex = valStart;
    const vm = valRe.exec(text);
    if (!vm) continue;
    const val = vm[0];
    const valEnd = valRe.lastIndex;
    if (
      KNOWN_PLACEHOLDERS.has(val) ||
      (isQueryParamEq && val === 'REDACTED') ||
      NON_SECRET_UNQUOTED_VALUES.has(val.toLowerCase()) ||
      (!isShortPass && val.length < 4)
    ) {
      headRe.lastIndex = valEnd;
      continue;
    }
    out += `${text.slice(lastPos, valStart)}[REDACTED]`;
    lastPos = valEnd;
    headRe.lastIndex = valEnd;
  }
  if (lastPos === 0) return text;
  return out + text.slice(lastPos);
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SENSITIVE_QUERY_KEY_RE =
  /^(?:key|api[_-]?key|apikey|x-api-key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth|auth[_-]?token|sig|signature|secret|client[_-]?secret|password|passwd|pwd|credential|credentials|session|session[_-]?id|sas|sv|se|sp|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential)$/i;
const SENSITIVE_QUERY_PARAM_INLINE_RE =
  /([?&#](?:key|api[_-]?key|apikey|x-api-key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth|auth[_-]?token|sig|signature|secret|client[_-]?secret|password|passwd|pwd|credential|credentials|session|session[_-]?id|sas|sv|se|sp|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential)=)[^&#\s"'<>)]+/gi;

/**
 * Sanitizes URLs by stripping embedded username/password credentials (including passwords
 * containing '@') and redacting sensitive query & fragment parameters, then running redactSecrets().
 */
export function sanitizeUrl(url, extraSecrets = []) {
  if (typeof url !== 'string' || !url) return url;
  try {
    const u = new URL(url);
    const hadCreds = Boolean(u.username || u.password);
    u.username = '';
    u.password = '';
    for (const k of [...u.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEY_RE.test(k) || isSensitiveKey(k)) {
        u.searchParams.set(k, 'REDACTED');
      }
    }
    if (u.hash && u.hash.length > 1) {
      u.hash = u.hash.replace(SENSITIVE_QUERY_PARAM_INLINE_RE, '$1REDACTED');
    }
    let out = u.toString();
    if (hadCreds) {
      const prefix = `${u.protocol}//`;
      if (out.startsWith(prefix)) {
        out = `${prefix}[REDACTED]@${out.slice(prefix.length)}`;
      }
    }
    return redactSecrets(out, extraSecrets);
  } catch {
    let fallback = url.replace(/\/\/[^/\s?#]+@/g, '//[REDACTED]@');
    fallback = fallback.replace(SENSITIVE_QUERY_PARAM_INLINE_RE, '$1[REDACTED]');
    return redactSecrets(fallback, extraSecrets);
  }
}

/**
 * Redacts credentials, bearer/basic tokens, API keys, JWTs, PEM blocks, URL passwords,
 * short/non-standard secrets, and explicit secrets from arbitrary text (M-43 / R5 #3 / R6-10e).
 */
export function redactSecrets(input, extraSecrets = []) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  if (!text) return '';

  const secrets = Array.isArray(extraSecrets)
    ? extraSecrets.filter((s) => typeof s === 'string' && s.length >= 4)
    : [];
  // Sort longest first so shorter substrings do not leave partial leftovers
  secrets.sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    if (text.includes(secret)) {
      text = text.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]');
    }
  }

  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
  text = text.replace(/\b(Bearer|Basic)\s+(?!(?:token|auth|credentials?|header|invalid|missing|expired)\b)[A-Za-z0-9._~+/=-]{4,}/gi, (_, scheme) => `${scheme} [REDACTED]`);
  text = text.replace(
    /(\b(?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|ftps?|sftp):\/\/)([^:\s/@"'<>]+):([^\s/"'<>]+)@((?:[^\s/"'<>@]+))/gi,
    '$1[REDACTED]:[REDACTED]@$4',
  );
  text = text.replace(SENSITIVE_QUERY_PARAM_INLINE_RE, '$1[REDACTED]');
  // Protocol-less DSN credentials e.g. admin:s3cr3tPass@localhost:5432/prod or admin:p@ss@localhost:5432/prod (unbounded, linear-time)
  text = text.replace(
    /(?<![A-Za-z0-9._+/-])([A-Za-z0-9_.-]+):([^\s/"'<>:]+)@((?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::\d{1,5})?(?:\/[^\s"'<>)]*)?)(?![A-Za-z0-9.-])/gi,
    (_, _user, _pass, hostPath) => `[REDACTED]:[REDACTED]@${hostPath}`,
  );
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_JWT]');
  text = text.replace(/\bsk-(?:ant-|proj-|live-|test-|svcacct-)?[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
  text = text.replace(/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, '[REDACTED]');
  text = text.replace(/\bwhsec_[A-Za-z0-9]{16,}\b/g, '[REDACTED]');
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED]');
  text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]');
  text = text.replace(/\bsbp_[A-Za-z0-9]{16,}\b/g, '[REDACTED]');
  text = text.replace(/\bdop_v1_[a-f0-9]{16,}\b/g, '[REDACTED]');
  text = text.replace(/\bbot\d+:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]');
  text = text.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]');
  text = text.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED]');
  text = text.replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED]');
  text = text.replace(/\bxapp-\d-[A-Za-z0-9-]{10,}\b/g, '[REDACTED]');
  text = text.replace(/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]');
  text = text.replace(/\b(?:glpat-|xai-|nvapi-|dsk-)[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]');
  text = text.replace(/\b(?:gsk|npm|hf)_[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]');
  text = text.replace(/\bpypi-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]');
  text = redactKvPairs(text);
  return text;
}

/**
 * Deep-clones a JSON-like value while redacting sensitive keys and string secrets.
 */
export function redactObject(obj, extraSecrets = [], _seen = new WeakSet()) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return redactSecrets(obj, extraSecrets);
  if (typeof obj !== 'object') return obj;
  if (obj instanceof Date) return new Date(obj.getTime());
  if (obj instanceof RegExp) return new RegExp(obj.source, obj.flags);
  if (_seen.has(obj)) return '[Circular]';
  _seen.add(obj);
  try {
    if (obj instanceof Error) {
      const errOut = {
        name: redactSecrets(obj.name || 'Error', extraSecrets),
        message: redactSecrets(obj.message || '', extraSecrets),
      };
      if (typeof obj.stack === 'string') {
        errOut.stack = redactSecrets(obj.stack, extraSecrets);
      }
      if (obj.code !== undefined) {
        errOut.code = typeof obj.code === 'string' ? redactSecrets(obj.code, extraSecrets) : obj.code;
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'name' || k === 'message' || k === 'stack' || k === 'code') continue;
        if (isSensitiveKey(k) && v !== null && v !== undefined && v !== '' && typeof v !== 'boolean') {
          errOut[k] = '[REDACTED]';
        } else {
          errOut[k] = redactObject(v, extraSecrets, _seen);
        }
      }
      return errOut;
    }

    if (Array.isArray(obj)) {
      return obj.map((item) => redactObject(item, extraSecrets, _seen));
    }

    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (isSensitiveKey(k) && v !== null && v !== undefined && v !== '' && typeof v !== 'boolean') {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactObject(v, extraSecrets, _seen);
      }
    }
    return out;
  } finally {
    _seen.delete(obj);
  }
}

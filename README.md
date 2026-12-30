# Open Swarm

English | [简体中文](README.zh-CN.md)

Official-parity Antigravity plugin for running an autonomous agent swarm coordinated by **your active Antigravity model**, with **hot-swappable OpenAI-compatible worker models** (live-tested on local **Magpie** gateway; other compatible endpoints untested), **Windows + WSL / Linux** support (Windows & Ubuntu verified in CI; macOS untested), and a **live Sidecar Board UI**.

## Requirements

- **Google Antigravity** desktop app (provides `agy-node` and `sidecar_sdk`)
- **Node.js `>= 20`** (only needed when running `scripts/install.mjs` or standalone scripts from CLI; zero third-party `npm` dependencies)
- **`git`** (required only when spawning workers with `workspace: "share"` worktrees or `workspace: "branch"` isolated clones)

## Key Features

- **Coordinator Model Agnostic**: Works with whatever model is active in your Antigravity conversation (Gemini, Claude, Orchestrator, etc.).
- **Hot-Swappable External Worker Models**:
  - Designed for any OpenAI-compatible `/v1/models` + `/v1/chat/completions` endpoint (`none`, `api_key`, or `env` auth). Ships with a local Magpie gateway preset (`http://127.0.0.1:3425/v1`, `auto/deepseek-v4.1-flash`) that you can edit or replace directly from the Sidecar **Providers** UI or `~/.gemini/config/open-swarm/settings.json`.
  - **Testing note**: Live end-to-end testing has **only** been performed against a local **Magpie** gateway (`http://127.0.0.1:3425/v1`). Other OpenAI-compatible providers/gateways (Ollama, OpenRouter, DeepSeek, Kimi, Qwen, vLLM, etc.) are supported at the protocol level and covered by mock tests, but have **not** been live-verified yet. Issues and PRs for compatibility quirks are welcome.
  - Dynamic `/v1/models` gateway discovery from configured providers.
  - Switch a running or waiting worker's model mid-flight via `open_swarm{action:"model", name, model}` (with optional `interrupt: true`) or from the Sidecar UI — preserving conversation history, compacting context if needed, stripping cross-provider `reasoning_content`, and keeping idle `waiting` workers asleep.
  - Switch the global default worker model anytime (`name:"default"` or header dropdown).
- **Official Swarm Parity & End-to-End Delivery Workflow**:
  - 4 core MCP tools: `open_swarm`, `open_swarm_post`, `open_swarm_read`, `open_swarm_wait` (blocks up to `150s` per call — default `90s`, safely under the `180s` MCP transport timeout — using `0` coordinator tokens while waiting and returning live `workers_summary` on timeout; call again on timeout, or end the turn to hand control back to the user).
  - Pools (`n`, `tasks` with automatic rollback on failure), context `fork`, `interrupt` live steering, runtime `budget` governance (`limit`, `add_tokens`, `active_only`, per-worker/swarm `max_tokens` & `max_cost_usd` with automatic unblock/resume), `workspace: inherit` (shared dir) | `share` (git worktree) | `branch` (isolated git clone), **one-click `diff`/`merge` loop** (`merge`/`squash`/`ff-only`, explicit conflict reporting + clean main-repo restore, post-merge cleanup), worker **`pause`/`resume`**, **structured task state** (`pending|running|done|blocked`, acyclic `depends_on`, `task_id` links on board posts), **per-model cost ledger** (`member.tokens.by_model`, `estimated` flag, `settings.pricing`), **`@verifier` restricted verification tier** (`run_verify_command` with `shell: false` allowlist & `autoVerify`), **`profiles v2` `fallback`/`contextWindow` & `:off`/`:none`/`:auto`/`:xhigh` effort controls**, and **SSE streaming** (both worker LLM `stream: true` with absolute TTFT/idle deadlines and sidecar `/api/events` + `/api/worker/stream` live push).
  - Incremental board index (`wait`/`read` at 20k posts `< 20ms`) + incremental redacted sidecar snapshot cache + async file locks (`withFileLockAsync`).
  - Sidecar aux-pane UI (`Overview` with Tasks/Cost/Stall badge, `Board` with `+ Channel`, `Members` with Pause/Resume/Diff/Merge/Kill, `Graph [Hive + Mentions + Replay]`, `Raw`) plus `+ Worker`/`+ New Swarm` modal, 1v1 Worker Inspector drawer (with live stream preview), and Providers/Models manager modal.
- **Upgrade-Safe & Non-Destructive**: Installs strictly into `~/.gemini/config/plugins/open-swarm/` and stores user providers & model settings in `~/.gemini/config/open-swarm/settings.json`.

## Installation

### Option A — Release `.zip` Drag-and-Drop (Easiest, No Git / CLI Required)

1. Download **`open-swarm-v1.5.5.zip`** from **[GitHub Releases](https://github.com/zws13579/open-swarm/releases/latest)** and extract it to get the **`open-swarm`** folder.
2. Drag and drop the **`open-swarm`** folder directly into your Antigravity plugins directory:
   - **Windows**: `%USERPROFILE%\.gemini\config\plugins\` *(paste into the File Explorer address bar)*
   - **macOS / Linux / WSL**: `~/.gemini/config/plugins/`
   - *(Project-only scope)*: `<your-workspace>/.agents/plugins/`
   - *(Or via Antigravity CLI)*: `agy plugin install open-swarm-v1.5.5.zip`

### Option B — Installer Script (Recommended for Windows + WSL Dual Setup)

```bash
git clone https://github.com/zws13579/open-swarm.git
cd open-swarm

# Windows only
node scripts/install.mjs --target win

# WSL (Ubuntu) only
node scripts/install.mjs --target wsl

# Both Windows and WSL
node scripts/install.mjs --target both

# Current OS user home (macOS / Linux / Windows)
node scripts/install.mjs --target local
```

### Option C — Direct `git clone` into Antigravity Plugins Directory

```bash
# macOS / Linux / WSL
git clone https://github.com/zws13579/open-swarm.git ~/.gemini/config/plugins/open-swarm
```

```powershell
# Windows (PowerShell)
git clone https://github.com/zws13579/open-swarm.git "$env:USERPROFILE\.gemini\config\plugins\open-swarm"
```

Then open [Open Swarm](customization://open-swarm) in Antigravity **Customizations -> Plugins** to enable it (refresh or restart the desktop app if the new folder has not appeared yet), and run `/open-swarm <task>` in chat.

## Configuration (`~/.gemini/config/open-swarm/settings.json`)

You can add, test, and switch OpenAI-compatible providers directly in the Sidecar **Providers** modal, or edit `~/.gemini/config/open-swarm/settings.json` (hot-reloads automatically on save without restarting Antigravity).

> **Compatibility notice**: Only a local **Magpie** gateway (`http://127.0.0.1:3425/v1`) has been live-tested end-to-end. The Ollama / OpenRouter snippet below is an illustrative OpenAI-compatible config example and has **not** been verified against live services.

```json
{
  "schemaVersion": 2,
  "activeProvider": "ollama",
  "defaultModel": "qwen2.5-coder:32b",
  "reasoningEffort": "high",
  "providers": {
    "ollama": {
      "name": "Ollama (Local)",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "authType": "none",
      "apiKey": "",
      "envVar": ""
    },
    "openrouter": {
      "name": "OpenRouter",
      "baseUrl": "https://openrouter.ai/api/v1",
      "authType": "env",
      "apiKey": "",
      "envVar": "OPENROUTER_API_KEY"
    }
  }
}
```

> **Note on Legacy `profiles.json` Retirement (v1.3)**: [server/profiles.mjs](server/profiles.mjs) retired v1 runtime dual mode in `v1.3.0` and throws `LEGACY_V1_UNSUPPORTED` if only a legacy v1 `profiles.json` exists. Run `node scripts/install.mjs --target local --migrate-default` to migrate one-way to v2 `settings.json` (archiving the old file as `profiles.json.v1.bak`).

## Security & Trust Model

See [SECURITY.md](SECURITY.md) for vulnerability reporting and full trust boundaries. Key highlights:

- **Local Execution Privilege (Non-`readonly`)**: Non-`readonly` workers execute shell commands (`run_command`) directly under the current OS user account — **NOT inside a VM or container sandbox**. Workspace path checks apply to `read_file`/`write_file`/`edit_file`/`list_dir`/`search_text` (rejecting symlinks and hardlinks `nlink > 1`).
- **Readonly & `@verifier` Containment**: `readonly: true` disables write and arbitrary shell tools, blocks cross-provider model switches/helper spawns, cross-provider `fallback` hops, and reasoning-effort self-escalation (failing closed when provider or reasoning-effort baseline metadata is missing or unresolvable, and scoping discovered catalog literal exemptions strictly to the target provider), and propagates downward to helpers. `role: "verifier"` with `readonly: true` gains `run_verify_command` restricted to `shell: false` allowlists (`node --test`, `git status/diff`, `pytest`, `cargo test`, `go test`, or configured `verify_commands`) inside an isolated `share` git worktree when available (still executing repository test code under local OS user privilege).
- **Environment Allowlist & Secret Isolation**: Worker shell commands run with a strict allowlist environment (`SAFE_ENV_EXACT`, `LC_*`, `XDG_*`, plus optional `OPEN_SWARM_ENV_PASSTHROUGH`), with sensitive keys/prefixes and configured provider `envVar`s stripped first. Board posts, `members.json`, `plan.json`, URLs, and Sidecar snapshots are redacted before persistence/output, and `settings.json` / `runtime/controls/pid-<pid>.json` use owner-only permissions (`0600` / Windows owner ACLs).
- **Fail-Closed, HTTP/Git Hardening & Resource Caps**: Enforces loopback + `Origin`/`Referer`/`Sec-Fetch-Site` + `x-sidecar-token` header checks on Sidecar endpoints, SSRF/DNS-rebinding guards on non-loopback provider fetches, untrusted `.git/config` + `.gitattributes` neutralization, private-channel visibility isolation, `<board_post>` / `<untrusted_data>` prompt-injection fencing, crash-tail `board.jsonl` recovery, and bounded worker/token/cost/turn/SSE deadlines.

## License

Released under the [MIT License](LICENSE).

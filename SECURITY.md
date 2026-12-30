# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.5.x` | Yes |
| `< 1.5.0` | No (upgrade to latest `1.5.x`) |

## Trust Boundaries & Local Execution Model

Open Swarm orchestrates autonomous coding workers on your local machine. Before enabling non-`readonly` workers on untrusted repositories or gateways, review these boundaries:

1. **Local OS User Privilege (Non-`readonly` Workers)**:
   - Workers without `readonly: true` can execute shell commands (`run_command`) directly under your current OS user account — **not** inside a VM or container sandbox.
   - Built-in file tools (`read_file`, `write_file`, `edit_file`, `list_dir`, `search_text`) enforce workspace-root containment and reject symlinks, hardlinks (`nlink > 1`), and Windows ADS/reserved device paths.
2. **`readonly` & `@verifier` Containment**:
   - `readonly: true` disables write and arbitrary shell tools, blocks cross-provider model switching and reasoning-effort self-escalation (failing closed when baseline metadata is unverifiable), and propagates permanently to spawned helpers.
   - `role: "verifier"` with `readonly: true` exposes `run_verify_command` (`shell: false` allowlist only) and auto-provisions an isolated `share` git worktree when the workspace is a git repository with a valid `HEAD`. Running repository test/build suites still executes under your local OS user account.
3. **Secrets, Network & Untrusted Content Guardrails**:
   - Worker subprocesses receive a strict environment allowlist (`SAFE_ENV_EXACT`, `LC_*`, `XDG_*`, plus explicit `OPEN_SWARM_ENV_PASSTHROUGH`), with sensitive keys/prefixes and configured provider `envVar`s stripped first.
   - `settings.json` and per-PID `runtime/controls/pid-<pid>.json` are written with `0600` (POSIX) or owner-only NTFS ACLs (Windows), and secrets are redacted before disk persistence or Sidecar snapshots.
   - Sidecar HTTP/SSE endpoints bind to loopback (`127.0.0.1`) and enforce `Host`, `Origin`/`Referer`/`Sec-Fetch-Site`, and constant-time `x-sidecar-token` header checks.
   - Untrusted git configs (`core.fsmonitor`, `core.hooksPath`, `filter.*`, `uploadpack`/`receivepack`, unsafe `include`/`includeIf`) are inspected and neutralized/rejected before running git operations.
   - Board posts and gateway/member metadata entering LLM tool outputs are wrapped in `<board_post>` / `<untrusted_data>` tags.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities (such as sandbox/path escapes, token leaks, CSRF/SSRF bypasses, or privilege escalation across `readonly` / private channel boundaries).

Instead, report vulnerabilities privately via **[GitHub Private Vulnerability Reporting](https://github.com/zws13579/open-swarm/security/advisories/new)** on the repository's **Security -> Advisories** tab, including:

- Affected version and OS (Windows / Linux / WSL / macOS)
- Minimal reproduction steps or proof-of-concept
- Expected vs. actual security boundary behavior

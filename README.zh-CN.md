# Open Swarm

[English](README.md) | 简体中文

与官方蜂群体验对齐的 Antigravity 插件：由你**当前对话中激活的任意主模型**担任协调者（Coordinator），调度**可热切换的 OpenAI 兼容外部 Worker 模型**（目前仅实测本地 **Magpie** 网关，其他兼容接口未经过实网验证），支持 **Windows + WSL / Linux**（CI 已覆盖 Windows 与 Ubuntu；macOS 暂未实测），并提供**实时 Sidecar 面板 UI**。

## 环境要求

- **Google Antigravity** 桌面端（内置 `agy-node` 与 `sidecar_sdk`）
- **Node.js `>= 20`**（仅在使用 `scripts/install.mjs` 或命令行独立脚本时需要；零第三方 `npm` 依赖）
- **`git`**（仅在使用 `workspace: "share"` worktree 或 `workspace: "branch"` 独立克隆隔离工作区时需要）

## 核心特性

- **主模型无关（Coordinator Agnostic）**：支持 Antigravity 当前对话中选中的任意主模型（Gemini、Claude、Orchestrator 等）。
- **可热切换的外部 Worker 模型**：
  - 面向任意 OpenAI 协议 `/v1/models` + `/v1/chat/completions` 接口（支持 `none`、`api_key`、`env` 三种鉴权）。内置本地 Magpie 网关预设（`http://127.0.0.1:3425/v1`、`auto/deepseek-v4.1-flash`），可在 Sidecar **Providers** 弹窗或 `~/.gemini/config/open-swarm/settings.json` 中直接编辑替换。
  - **实测范围说明**：目前真实端到端联调**仅测试过本地 Magpie 网关**（`http://127.0.0.1:3425/v1`）。其他 OpenAI 兼容服务/网关（Ollama、OpenRouter、DeepSeek、Kimi、Qwen、vLLM 等）仅按协议适配并通过 mock 测试，**尚未经过真实接口验证**；如遇兼容性差异欢迎提 Issue / PR。
  - 自动通过 `/v1/models` 动态发现各网关可用模型。
  - 运行中可通过 `open_swarm{action:"model", name, model}`（支持 `interrupt: true`）或 Sidecar 界面随时热切单个 Worker 模型——保留对话上下文、必要时自动压缩、剥离跨 provider 的 `reasoning_content`，且不会无故唤醒空闲 `waiting` Worker。
  - 随时切换全局默认 Worker 模型（`name:"default"` 或顶部下拉菜单）。
- **官方蜂群对齐与端到端交付流**：
  - 4 个核心 MCP 工具：`open_swarm`、`open_swarm_post`、`open_swarm_read`、`open_swarm_wait`（单次阻塞上限 `150s`，默认 `90s`，安全低于 `180s` MCP 传输超时；阻塞期间消耗 **0 主模型 Token**，超时返回实时 `workers_summary`；可继续调用，或结束回合将控制权交还用户）。
  - Worker 池（`n` / `tasks`，失败自动回滚）、上下文 `fork`、`interrupt` 实时纠偏、运行时 `budget` 治理（`limit`、`add_tokens`、`active_only`、单 Worker / 全局 `max_tokens` 与 `max_cost_usd`，提高额度自动解封续跑）、`workspace: inherit`（共享目录）| `share`（git worktree）| `branch`（独立 git clone）、**一键 `diff`/`merge` 闭环**（`merge`/`squash`/`ff-only`、显式冲突上报与主仓干净恢复、合并后自动清理）、**`pause`/`resume`**、**结构化任务状态**（`pending|running|done|blocked`、无环 `depends_on`、帖子关联 `task_id`）、**按模型成本账本**（`member.tokens.by_model`、`estimated` 标记、`settings.pricing`）、**`@verifier` 受限验证层级**（`shell: false` 白名单 `run_verify_command` 与 `autoVerify`）、**`profiles v2` `fallback`/`contextWindow` 与 `:off`/`:none`/`:auto`/`:xhigh` 思考强度控制**，以及**全链路 SSE 流式推送**（LLM `stream: true` 绝对 TTFT/idle 超时 + Sidecar `/api/events` 与 `/api/worker/stream` 实时推送）。
  - 增量消息板索引（2 万条帖子 `wait`/`read` `< 20ms`）+ 增量脱敏 Sidecar 快照缓存 + 异步文件锁（`withFileLockAsync`）。
  - Sidecar 侧栏面板（`Overview` 总览/任务/成本/卡死告警、`Board` 频道与 `+ Channel`、`Members` 暂停/恢复/Diff/Merge/Kill、`Graph [Hive + Mentions + Replay]`、`Raw`），叠加 `+ Worker`/`+ New Swarm` 弹窗、1v1 Worker 实时流式抽屉及 Providers/Models 管理弹窗。
- **升级安全、零破坏**：仅安装到 `~/.gemini/config/plugins/open-swarm/`，用户配置独立存放在 `~/.gemini/config/open-swarm/settings.json`，覆盖更新不丢失配置。

## 安装方式

### 方式 A — 下载 Release `.zip` 解压拖放（最简单，无需 Git / CLI）

1. 前往 **[GitHub Releases](https://github.com/zws13579/open-swarm/releases/latest)** 下载 **`open-swarm-v1.5.5.zip`** 并解压，得到 **`open-swarm`** 文件夹。
2. 将 **`open-swarm`** 文件夹直接拖放（复制）到 Antigravity 插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\`（直接粘贴到资源管理器地址栏回车）
   - **macOS / Linux / WSL**：`~/.gemini/config/plugins/`
   - *（仅当前项目生效）*：`<你的工作区>/.agents/plugins/`
   - *（或使用 Antigravity CLI）*：`agy plugin install open-swarm-v1.5.5.zip`

### 方式 B — 安装脚本（推荐 Windows + WSL 双端用户）

```bash
git clone https://github.com/zws13579/open-swarm.git
cd open-swarm

# 仅安装到 Windows
node scripts/install.mjs --target win

# 仅安装到 WSL (Ubuntu)
node scripts/install.mjs --target wsl

# 同时安装到 Windows 和 WSL
node scripts/install.mjs --target both

# 安装到当前系统用户目录（macOS / Linux / Windows）
node scripts/install.mjs --target local
```

### 方式 C — 直接 `git clone` 到插件目录

```bash
# macOS / Linux / WSL
git clone https://github.com/zws13579/open-swarm.git ~/.gemini/config/plugins/open-swarm
```

```powershell
# Windows (PowerShell)
git clone https://github.com/zws13579/open-swarm.git "$env:USERPROFILE\.gemini\config\plugins\open-swarm"
```

安装完成后，在 Antigravity 打开 [Open Swarm](customization://open-swarm)（**Customizations -> Plugins**）启用插件（若新目录尚未显示，刷新或重启一次桌面端），然后在对话中输入 `/open-swarm <任务>` 即可开始使用。

## 配置（`~/.gemini/config/open-swarm/settings.json`）

可在 Sidecar 的 **Providers** 弹窗中可视化添加、测试和切换 OpenAI 兼容网关，也可直接编辑 `~/.gemini/config/open-swarm/settings.json`（保存后自动热重载，无需重启 Antigravity）。

> **兼容性说明**：当前**仅实际验证过本地 Magpie 网关**（`http://127.0.0.1:3425/v1`）。以下 Ollama / OpenRouter 片段仅作 OpenAI 兼容配置格式示例，**未经真实服务实测**。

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

> **关于旧版 `profiles.json` 退役（v1.3）**：[server/profiles.mjs](server/profiles.mjs) 已在 `v1.3.0` 退役 v1 双模运行；若仅存在旧版 v1 `profiles.json`，将显式抛出 `LEGACY_V1_UNSUPPORTED`。可执行 `node scripts/install.mjs --target local --migrate-default` 单向迁移至 v2 `settings.json`（原文件会备份为 `profiles.json.v1.bak`）。

## 安全与信任模型

完整的信任边界与漏洞披露方式见 [SECURITY.md](SECURITY.md)。核心要点：

- **本机执行权限（非 `readonly`）**：未设置 `readonly: true` 的 Worker 会直接以当前操作系统用户权限执行 `run_command`（**并非** VM 或容器沙箱）。内置文件工具（`read_file`/`write_file`/`edit_file`/`list_dir`/`search_text`）强制限制在工作区根目录内，并拒绝符号链接与硬链接（`nlink > 1`）。
- **`readonly` 与 `@verifier` 限制**：`readonly: true` 禁用写入与任意 Shell 工具，阻断跨 provider 切模型/派生 helper、跨 provider `fallback` 跳转与思考强度自提权（基线元数据缺失或无法解析时 fail-closed 拒绝，且已发现目录的字面量豁免严格限定在目标 provider 作用域），并向下遗传给所有子 helper。`role: "verifier"` + `readonly: true` 可使用受 `shell: false` 白名单限制的 `run_verify_command`（`node --test`、`git status/diff`、`pytest`、`cargo test`、`go test` 或配置的 `verify_commands`），并在可用时自动隔离到 `share` git worktree（但运行仓库测试代码仍具有本机 OS 用户权限）。
- **环境变量白名单与密钥脱敏**：Worker 子进程严格采用环境变量白名单（`SAFE_ENV_EXACT`、`LC_*`、`XDG_*` 及可选 `OPEN_SWARM_ENV_PASSTHROUGH`），优先剥离敏感键/前缀与已配置的 provider `envVar`。消息板、`members.json`、`plan.json`、URL 及 Sidecar 快照在落盘/输出前统一脱敏；`settings.json` 与按 PID 隔离的 `runtime/controls/pid-<pid>.json` 采用仅当前用户可读权限（`0600` / Windows owner ACL）。
- **Fail-Closed、HTTP/Git 加固与资源上限**：Sidecar 强制校验回环 `Host`、`Origin`/`Referer`/`Sec-Fetch-Site` 及 `x-sidecar-token` 请求头；对非回环 provider 请求启用 SSRF / DNS 重绑定防护；执行 git 操作前检测并中和/拦截不安全 `.git/config` 与 `.gitattributes`；私有频道严格隔离可见性；进入 LLM 工具输出的帖子与元数据使用 `<board_post>` / `<untrusted_data>` 围栏；`board.jsonl` 支持崩溃尾部修复，并强制限制 Worker 数、Token/成本/回合数与 SSE 超时。

## 开源协议

基于 [MIT License](LICENSE) 发布。

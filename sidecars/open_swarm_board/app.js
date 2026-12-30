(function () {
  const qs = (s) => document.querySelector(s);
  const qsa = (s) => Array.from(document.querySelectorAll(s));

  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  const hashToken = hashParams.get('token') || '';
  const urlToken = params.get('token') || '';
  // Scrub any stray meta tag defensively (R3 #3: server no longer injects meta token)
  const metaTokenEl = document.querySelector('meta[name="open-swarm-ui-token"]');
  if (metaTokenEl) metaTokenEl.remove();
  if ((hashToken || urlToken) && typeof window.history?.replaceState === 'function') {
    try {
      const cleanUrl = new URL(window.location.href);
      if (urlToken) cleanUrl.searchParams.delete('token');
      if (hashToken) {
        hashParams.delete('token');
        const restHash = hashParams.toString();
        cleanUrl.hash = restHash ? `#${restHash}` : '';
      }
      window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    } catch {
      // ignore
    }
  }
  const bootstrapToken = hashToken || urlToken;
  const hostInjectedToken = Boolean(
    typeof window.__ANTIGRAVITY_SIDECAR_CONFIG__ === 'object' &&
    window.__ANTIGRAVITY_SIDECAR_CONFIG__ !== null &&
    typeof window.__ANTIGRAVITY_SIDECAR_CONFIG__.token === 'string' &&
    window.__ANTIGRAVITY_SIDECAR_CONFIG__.token,
  );

  // ==========================================================================
  // Complete i18n (100% pure zh / en, zero mixed labels)
  // ==========================================================================

  const I18N = {
    zh: {
      'nav.allSwarms': '全部蜂群',
      'nav.switchSwarm': '切换蜂群会话',
      'nav.views': 'Open Swarm 视图',
      'switcher.search': '筛选蜂群会话…',
      'switcher.empty': '暂无其他蜂群会话',
      'switcher.returnHost': '返回当前对话',
      'switcher.deleteConfirm': '确认删除?',
      'switcher.active': '进行中',
      'switcher.idle': '待命',
      'switcher.ended': '已结束',
      'switcher.postsUnit': '条消息',
      'switcher.workersUnit': '个活跃成员',
      'switcher.killedUnit': '个历史成员',
      'status.stalled': '已停滞',
      'status.liveTitle': '实时推送连接状态',
      'header.pickModel': '切换默认模型',
      'header.providersBtn': '提供商',
      'header.themeToggle': '切换浅色/深色模式',
      'header.themeLight': '已切换为浅色模式',
      'header.themeDark': '已切换为深色模式',
      'header.addMember': '+ 成员',
      'header.addMemberTitle': '新建蜂群或添加成员',
      'switcher.deleteTitle': '删除会话及本地文件',
      'del.title': '删除蜂群会话',
      'del.desc': '确认后将永久删除以下本地会话文件：',
      'del.safeNote': '不会影响你的代码仓库文件或 settings.json 模型配置。',
      'del.activeWarn': '检测到该会话仍标记为「进行中」。如果原会话已退出或卡死，可勾选下方强制清理。',
      'del.forceCheck': '强制删除（同时关闭关联内存会话）',
      'del.confirm': '永久删除',
      'del.deleting': '删除中…',
      'del.removedExtra': '（含工作树目录）',
      'picker.search': '搜索当前提供商模型…',
      'picker.empty': '暂无匹配模型，请检查右上角「提供商与模型」连接。',
      'picker.current': '当前',
      'picker.choose': '选择模型',
      'tab.overview': '总览',
      'tab.board': '看板',
      'tab.members': '成员',
      'tab.graph': '关系图',
      'tab.raw': '原始数据',
      'hub.title': 'Open Swarm 蜂群中心',
      'hub.subtitle': '选择已有蜂群会话继续查看，或新建一个并行协作蜂群。',
      'hub.newSwarm': '+ 新建蜂群',
      'hub.returnCurrent': '返回当前会话',
      'hub.recentTitle': '历史蜂群会话',
      'hub.totalCount': '共 {n} 个会话',
      'hub.pickFirst': '请先选择一个蜂群会话，或点击「+ 新建蜂群」',
      'hub.deleted': '已删除会话：{name}',
      'hub.deleteFail': '删除失败：{err}',
      'ov.goalLabel': '目标',
      'ov.tasksProgress': '{done} / {total} 项任务已完成',
      'ov.threads': '工作线',
      'ov.team': '团队成员',
      'ov.coordinator': '协调者',
      'ov.coordIdle': '当前无进行中任务，等待指令。',
      'ov.coordActive': '{working} 名成员工作中，{waiting} 名待命中。',
      'ov.costTitle': '模型用量统计',
      'ov.callsUnit': '次调用',
      'ov.estimated': '估算',
      'ov.unpriced': '未定价',
      'ov.threadDone': '已完成',
      'ov.threadWorking': '进行中',
      'ov.threadIdle': '待命',
      'ov.deps': '依赖',
      'ov.noGoalSummary': '共 {live} 名活跃成员，{posts} 条消息。',
      'board.search': '搜索消息（#序号、@成员、正文）…',
      'board.newChannel': '+ 频道',
      'board.newChannelTitle': '创建频道',
      'board.filters': '筛选',
      'board.chNamePlaceholder': '频道名（如 parser）',
      'board.chTopicPlaceholder': '主题（可选）',
      'board.follow': '自动滚动',
      'board.compose': '发送消息到看板（如 @parser 检查测试，或 @all …）',
      'board.fromAnyone': '来自所有人',
      'board.toAnyone': '发送给所有人',
      'board.allChannels': '全部',
      'board.loadEarlier': '加载更早的消息（还有 {hidden} 条，共 {total} 条）',
      'board.expand': '展开全文',
      'board.collapse': '收起',
      'board.empty': '暂无匹配消息',
      'members.search': '搜索成员…',
      'members.showKilled': '显示已停用',
      'members.groupWorking': '工作中',
      'members.groupWaiting': '待命中',
      'members.groupPaused': '已暂停',
      'members.groupKilled': '已停用',
      'members.hostModel': '当前主对话模型',
      'members.pause': '暂停',
      'members.resume': '恢复',
      'members.diff': '变更',
      'members.merge': '合并',
      'members.mergeConfirm': '确认合并?',
      'members.inspect': '详情',
      'members.kill': '停用',
      'members.killConfirm': '确认停用?',
      'members.steps': '步数',
      'members.posts': '发言',
      'members.unread': '未读',
      'members.showing': '已显示 {vis} / {total} 名成员',
      'members.loadMore': '加载更多 (+50)',
      'members.showAll': '显示全部',
      'members.empty': '暂无匹配成员',
      'status.working': '工作中',
      'status.waiting': '待命中',
      'status.paused': '已暂停',
      'status.stopped': '已停止',
      'status.killed': '已停用',
      'role.coordinator': '协调者',
      'role.worker': '执行成员',
      'role.verifier': '验收成员',
      'role.reviewer': '审查成员',
      'role.researcher': '调研成员',
      'role.helper': '辅助成员',
      'ws.inherit': '共享目录',
      'ws.share': '隔离工作树 (worktree)',
      'ws.branch': '独立克隆 (clone)',
      'ws.merged': '已合并',
      'ws.readonly': '只读',
      'task.pending': '待开始',
      'task.running': '进行中',
      'task.done': '已完成',
      'task.blocked': '阻塞中',
      'graph.replayStart': '回到开头',
      'graph.replayPrev': '上一条',
      'graph.replayPlay': '播放/暂停',
      'graph.replayNext': '下一条',
      'graph.replaySlider': '回放进度',
      'graph.live': '实时',
      'graph.modeLabel': '视图模式',
      'graph.hive': '蜂巢',
      'graph.mentions': '协作关系',
      'graph.hideInactive': '隐藏已停用',
      'graph.hiddenNotice': '已隐藏 {n} 个历史已停用节点',
      'graph.showAllNodes': '显示全部',
      'graph.zoomControls': '画布缩放控制',
      'graph.zoomIn': '放大',
      'graph.zoomOut': '缩小',
      'graph.expandAll': '展开 @all',
      'graph.speed': '回放速度',
      'graph.resetZoom': '自适应居中',
      'graph.statsLive': '{n} 条消息 · 实时',
      'graph.statsReplay': '第 {cur} / {total} 条',
      'graph.legendDone': '任务完成',
      'graph.legendActive': '最新消息 / 进行中',
      'graph.legendMention': '@提及（线宽=次数）',
      'graph.legendAll': 'via @all / 频道广播',
      'graph.legendSilent': '无提及发言',
      'graph.legendAllBadge': '存在 {n} 条 @all 广播',
      'graph.otherWorkers': '其他成员',
      'graph.noMembers': '暂无可展示成员',
      'graph.edgesCapped': '已按权重显示前 {n} 条连线',
      'raw.settings': '设置（脱敏）',
      'inspector.aria': '成员详情',
      'inspector.compose': '直接 @ 此成员发消息…',
      'inspector.reasoning': '思考过程',
      'inspector.streaming': '流式输出中',
      'inspector.empty': '暂无执行日志',
      'settings.title': '提供商与模型',
      'settings.categories': '设置分类',
      'settings.tabModels': '模型',
      'settings.tabProviders': '提供商与网关',
      'settings.effort': '推理强度',
      'settings.searchModels': '搜索模型名称或 ID…',
      'settings.providersHeading': '模型提供商与网关',
      'settings.providersSub': '连接到兼容 OpenAI 的模型端点，模型列表直接从端点实时拉取',
      'settings.unconfigured': '未配置提供商',
      'settings.modelsCount': '{n} 个模型',
      'settings.noModels': '当前提供商未返回可用模型，请检查端点连接或点击「刷新」。',
      'settings.noMatchModels': '没有匹配搜索条件的模型。',
      'settings.noProviders': '暂无已配置的提供商，点击右上角「添加」新建。',
      'settings.setDefault': '设为默认',
      'settings.currentDefault': '当前默认',
      'settings.test': '测试',
      'settings.testing': '测试中…',
      'settings.fetchFail': '拉取模型失败：',
      'effort.auto': '自动',
      'effort.off': '关闭',
      'effort.low': '低',
      'effort.medium': '中',
      'effort.high': '高',
      'effort.max': '极高',
      'provider.setActive': '设为当前',
      'provider.test': '测试连接',
      'provider.checking': '正在检查…',
      'provider.unchecked': '未检查',
      'provider.connected': '已连接 · {n} 个模型 ({ms}ms)',
      'provider.failed': '连接失败：{err}',
      'provider.authNone': '无鉴权',
      'provider.authKey': 'API 密钥',
      'provider.authEnv': '环境变量：{v}',
      'provider.deleteConfirm': '再次点击确认删除',
      'pe.addTitle': '添加网关或自定义提供商',
      'pe.editTitle': '编辑网关或自定义提供商',
      'pe.subtitle': '兼容 OpenAI 的模型端点',
      'pe.name': '名称',
      'pe.namePlaceholder': '例如 Magpie',
      'pe.baseUrl': '基础 URL',
      'pe.auth': '身份验证',
      'pe.authSub': '选择向此网关发送请求时使用的身份验证方式',
      'pe.authNone': '无',
      'pe.authKey': 'API 密钥',
      'pe.authEnv': '环境变量',
      'pe.envVar': 'API 密钥环境变量',
      'pe.apiKey': 'API 密钥',
      'pe.apiKeyKeep': '留空则保留现有密钥',
      'pe.toggleKey': '显示或隐藏密钥',
      'pe.setActive': '设为当前服务提供商',
      'aw.newTitle': '新建蜂群',
      'aw.addTitle': '添加成员',
      'aw.swarmTitle': '蜂群标题',
      'aw.swarmTitlePlaceholder': '例如 Parser 重构',
      'aw.wsRoot': '工作区路径（可选）',
      'aw.wsRootPlaceholder': '默认当前目录',
      'aw.name': '成员名称',
      'aw.namePlaceholder': '例如 parser 或 verifier',
      'aw.role': '角色',
      'aw.workspace': '工作区隔离',
      'aw.channels': '频道（逗号分隔，可选）',
      'aw.readonly': '只读模式（禁用写文件与任意命令）',
      'aw.brief': '任务简报',
      'aw.briefPlaceholder': '自包含的任务说明、文件范围与完成标准…',
      'diff.title': '工作区变更',
      'common.create': '创建',
      'common.cancel': '取消',
      'common.save': '保存',
      'common.saving': '保存中…',
      'common.send': '发送',
      'common.copy': '复制',
      'common.close': '关闭',
      'common.refresh': '刷新',
      'common.add': '添加',
      'common.edit': '编辑',
      'common.delete': '删除',
      'common.loading': '加载中…',
      'common.empty': '（空）',
      'meta.summary': '{working} 工作中 · {waiting} 待命中 · {posts} 条消息',
      'meta.empty': '当前会话：{id}',
      'toast.copied': '已复制到剪贴板',
      'toast.copyFail': '复制失败',
      'toast.defaultModel': '已设为默认模型：{m}',
      'toast.switched': '已切换 {w} → {m}',
      'toast.paused': '已暂停 {w}',
      'toast.resumed': '已恢复 {w}',
      'toast.killed': '已停用 {w}',
      'toast.channelCreated': '已创建频道 #{c}',
      'toast.swarmCreated': '已创建蜂群并添加 {w}',
      'toast.workerAdded': '已添加 {w}',
      'toast.mergeConflict': '合并冲突：{files}',
      'toast.mergeFail': '合并失败: {err}',
      'toast.mergeUpToDate': '{w} 已是最新',
      'toast.merged': '已合并 {w}',
      'toast.replaySpeed': '回放速度：{s}',
    },
    en: {
      'nav.allSwarms': 'All Swarms',
      'nav.switchSwarm': 'Switch swarm session',
      'nav.views': 'Open Swarm views',
      'switcher.search': 'Filter swarm sessions…',
      'switcher.empty': 'No other swarm sessions',
      'switcher.returnHost': 'Return to current chat',
      'switcher.deleteConfirm': 'Confirm delete?',
      'switcher.active': 'Active',
      'switcher.idle': 'Idle',
      'switcher.ended': 'Ended',
      'switcher.postsUnit': 'posts',
      'switcher.workersUnit': 'live',
      'switcher.killedUnit': 'retired',
      'status.stalled': 'Stalled',
      'status.liveTitle': 'Live stream connection',
      'header.pickModel': 'Switch default model',
      'header.providersBtn': 'Providers',
      'header.themeToggle': 'Toggle light/dark theme',
      'header.themeLight': 'Switched to light mode',
      'header.themeDark': 'Switched to dark mode',
      'header.addMember': '+ Member',
      'header.addMemberTitle': 'New swarm or add member',
      'switcher.deleteTitle': 'Delete session & local files',
      'del.title': 'Delete Swarm Session',
      'del.desc': 'This will permanently delete the following local session files:',
      'del.safeNote': 'Your repository files and settings.json will NOT be touched.',
      'del.activeWarn': 'This session is still marked as Active. If it has exited or is stuck, check below to force cleanup.',
      'del.forceCheck': 'Force delete (also closes linked in-memory session)',
      'del.confirm': 'Delete permanently',
      'del.deleting': 'Deleting…',
      'del.removedExtra': ' (incl. worktree dir)',
      'picker.search': 'Search models in active provider…',
      'picker.empty': 'No matching models. Check Providers & Models.',
      'picker.current': 'Active',
      'picker.choose': 'Select model',
      'tab.overview': 'Overview',
      'tab.board': 'Board',
      'tab.members': 'Members',
      'tab.graph': 'Graph',
      'tab.raw': 'Raw',
      'hub.title': 'Open Swarm Hub',
      'hub.subtitle': 'Pick an existing swarm session to inspect, or start a new one.',
      'hub.newSwarm': '+ New Swarm',
      'hub.returnCurrent': 'Back to active swarm',
      'hub.recentTitle': 'Swarm Sessions',
      'hub.totalCount': '{n} sessions',
      'hub.pickFirst': 'Select a swarm session first, or click + New Swarm',
      'hub.deleted': 'Deleted session: {name}',
      'hub.deleteFail': 'Delete failed: {err}',
      'ov.goalLabel': 'Goal',
      'ov.tasksProgress': '{done} of {total} tasks done',
      'ov.threads': 'Threads',
      'ov.team': 'The team',
      'ov.coordinator': 'Coordinator',
      'ov.coordIdle': 'No active tasks running right now.',
      'ov.coordActive': '{working} working, {waiting} standing by.',
      'ov.costTitle': 'Usage by Model',
      'ov.callsUnit': 'calls',
      'ov.estimated': 'est',
      'ov.unpriced': 'unpriced',
      'ov.threadDone': 'Done',
      'ov.threadWorking': 'Running',
      'ov.threadIdle': 'Idle',
      'ov.deps': 'deps',
      'ov.noGoalSummary': '{live} live workers, {posts} posts.',
      'board.search': 'Search posts (#seq, @name, text)…',
      'board.newChannel': '+ Channel',
      'board.newChannelTitle': 'Create channel',
      'board.filters': 'Filters',
      'board.chNamePlaceholder': 'Channel name (e.g. parser)',
      'board.chTopicPlaceholder': 'Topic (optional)',
      'board.follow': 'Auto-follow',
      'board.compose': 'Post to board (e.g. @parser check tests, or @all …)',
      'board.fromAnyone': 'From anyone',
      'board.toAnyone': 'To anyone',
      'board.allChannels': 'All',
      'board.loadEarlier': 'Load earlier ({hidden} more, {total} total)',
      'board.expand': 'Show more',
      'board.collapse': 'Show less',
      'board.empty': 'No matching posts',
      'members.search': 'Search members…',
      'members.showKilled': 'Show retired',
      'members.groupWorking': 'Working',
      'members.groupWaiting': 'Standing by',
      'members.groupPaused': 'Paused',
      'members.groupKilled': 'Retired',
      'members.hostModel': 'Active host model',
      'members.pause': 'Pause',
      'members.resume': 'Resume',
      'members.diff': 'Diff',
      'members.merge': 'Merge',
      'members.mergeConfirm': 'Confirm Merge?',
      'members.inspect': 'Inspect',
      'members.kill': 'Kill',
      'members.killConfirm': 'Confirm Kill?',
      'members.steps': 'Steps',
      'members.posts': 'Posts',
      'members.unread': 'Unread',
      'members.showing': 'Showing {vis} / {total} members',
      'members.loadMore': 'Load more (+50)',
      'members.showAll': 'Show all',
      'members.empty': 'No matching members',
      'status.working': 'Working',
      'status.waiting': 'Standing by',
      'status.paused': 'Paused',
      'status.stopped': 'Stopped',
      'status.killed': 'Retired',
      'role.coordinator': 'Coordinator',
      'role.worker': 'Worker',
      'role.verifier': 'Verifier',
      'role.reviewer': 'Reviewer',
      'role.researcher': 'Researcher',
      'role.helper': 'Helper',
      'ws.inherit': 'Shared dir',
      'ws.share': 'Worktree (share)',
      'ws.branch': 'Clone (branch)',
      'ws.merged': 'merged',
      'ws.readonly': 'readonly',
      'task.pending': 'Pending',
      'task.running': 'Running',
      'task.done': 'Done',
      'task.blocked': 'Blocked',
      'graph.replayStart': 'Jump to start',
      'graph.replayPrev': 'Previous post',
      'graph.replayPlay': 'Play / pause',
      'graph.replayNext': 'Next post',
      'graph.replaySlider': 'Replay position',
      'graph.live': 'Live',
      'graph.modeLabel': 'Graph view mode',
      'graph.hive': 'Hive',
      'graph.mentions': 'Mentions',
      'graph.hideInactive': 'Hide inactive',
      'graph.hiddenNotice': '{n} retired node(s) hidden',
      'graph.showAllNodes': 'Show all',
      'graph.zoomControls': 'Canvas zoom controls',
      'graph.zoomIn': 'Zoom in',
      'graph.zoomOut': 'Zoom out',
      'graph.expandAll': 'Expand @all',
      'graph.speed': 'Playback speed',
      'graph.resetZoom': 'Reset pan & zoom',
      'graph.statsLive': '{n} posts · Live',
      'graph.statsReplay': '{cur} / {total}',
      'graph.legendDone': 'Tasks done',
      'graph.legendActive': 'Latest message / active',
      'graph.legendMention': '@mention (width = count)',
      'graph.legendAll': 'via @all / channel',
      'graph.legendSilent': 'No mention',
      'graph.legendAllBadge': '{n} @all broadcast(s)',
      'graph.otherWorkers': 'Other',
      'graph.noMembers': 'No members to display',
      'graph.edgesCapped': 'Top {n} edges shown',
      'raw.settings': 'settings (masked)',
      'inspector.aria': 'Worker Inspector',
      'inspector.compose': 'Send direct @mention…',
      'inspector.reasoning': 'Reasoning',
      'inspector.streaming': 'Streaming',
      'inspector.empty': 'No logs yet',
      'settings.title': 'Providers & Models',
      'settings.categories': 'Settings sections',
      'settings.tabModels': 'Models',
      'settings.tabProviders': 'Providers & Gateways',
      'settings.effort': 'Reasoning',
      'settings.searchModels': 'Search model name or ID…',
      'settings.providersHeading': 'Providers & Gateways',
      'settings.providersSub': 'Connect OpenAI-compatible endpoints; models load live from each endpoint.',
      'settings.unconfigured': 'No provider configured',
      'settings.modelsCount': '{n} models',
      'settings.noModels': 'No models returned. Check endpoint connection or click Refresh.',
      'settings.noMatchModels': 'No models match your search.',
      'settings.noProviders': 'No providers configured yet. Click Add to create one.',
      'settings.setDefault': 'Set default',
      'settings.currentDefault': 'Default',
      'settings.test': 'Test',
      'settings.testing': 'Testing…',
      'settings.fetchFail': 'Failed to load models: ',
      'effort.auto': 'Auto',
      'effort.off': 'Off',
      'effort.low': 'Low',
      'effort.medium': 'Medium',
      'effort.high': 'High',
      'effort.max': 'Max',
      'provider.setActive': 'Set active',
      'provider.test': 'Test connection',
      'provider.checking': 'Checking…',
      'provider.unchecked': 'Not checked',
      'provider.connected': 'Connected · {n} models ({ms}ms)',
      'provider.failed': 'Failed: {err}',
      'provider.authNone': 'No auth',
      'provider.authKey': 'API key',
      'provider.authEnv': 'Env: {v}',
      'provider.deleteConfirm': 'Click again to delete',
      'pe.addTitle': 'Add Gateway or Provider',
      'pe.editTitle': 'Edit Gateway or Provider',
      'pe.subtitle': 'OpenAI-compatible model endpoint',
      'pe.name': 'Name',
      'pe.namePlaceholder': 'e.g. Magpie',
      'pe.baseUrl': 'Base URL',
      'pe.auth': 'Authentication',
      'pe.authSub': 'Choose how requests to this gateway are authenticated',
      'pe.authNone': 'None',
      'pe.authKey': 'API key',
      'pe.authEnv': 'Environment variable',
      'pe.envVar': 'API key env var',
      'pe.apiKey': 'API key',
      'pe.apiKeyKeep': 'Leave blank to keep existing key',
      'pe.toggleKey': 'Show or hide key',
      'pe.setActive': 'Set as active provider',
      'aw.newTitle': 'New Swarm',
      'aw.addTitle': 'Add Member',
      'aw.swarmTitle': 'Swarm title',
      'aw.swarmTitlePlaceholder': 'e.g. Parser rewrite',
      'aw.wsRoot': 'Workspace root (optional)',
      'aw.wsRootPlaceholder': 'Current workspace by default',
      'aw.name': 'Member name',
      'aw.namePlaceholder': 'e.g. parser or verifier',
      'aw.role': 'Role',
      'aw.workspace': 'Workspace isolation',
      'aw.channels': 'Channels (comma-separated, optional)',
      'aw.readonly': 'Read-only (disable writes and shell)',
      'aw.brief': 'Brief',
      'aw.briefPlaceholder': 'Self-contained assignment, scope, and done criteria…',
      'diff.title': 'Workspace Diff',
      'common.create': 'Create',
      'common.cancel': 'Cancel',
      'common.save': 'Save',
      'common.saving': 'Saving…',
      'common.send': 'Send',
      'common.copy': 'Copy',
      'common.close': 'Close',
      'common.refresh': 'Refresh',
      'common.add': 'Add',
      'common.edit': 'Edit',
      'common.delete': 'Delete',
      'common.loading': 'Loading…',
      'common.empty': '(empty)',
      'meta.summary': '{working} working · {waiting} standing by · {posts} posts',
      'meta.empty': 'Session: {id}',
      'toast.copied': 'Copied to clipboard',
      'toast.copyFail': 'Copy failed',
      'toast.defaultModel': 'Default model: {m}',
      'toast.switched': 'Switched {w} → {m}',
      'toast.paused': 'Paused {w}',
      'toast.resumed': 'Resumed {w}',
      'toast.killed': 'Retired {w}',
      'toast.channelCreated': 'Created channel #{c}',
      'toast.swarmCreated': 'Created swarm with {w}',
      'toast.workerAdded': 'Added {w}',
      'toast.mergeConflict': 'Merge conflict: {files}',
      'toast.mergeFail': 'Merge failed: {err}',
      'toast.mergeUpToDate': '{w} is already up to date',
      'toast.merged': 'Merged {w}',
      'toast.replaySpeed': 'Replay speed: {s}',
    },
  };

  let lang = 'zh';
  try {
    const saved = window.localStorage?.getItem('open-swarm-lang');
    if (saved === 'en' || saved === 'zh') lang = saved;
  } catch {
    // ignore (unavailable in sandboxed/VM environments)
  }

  function t(key, vars = null) {
    const dict = I18N[lang] || I18N.zh;
    let out = dict[key] !== undefined ? dict[key] : (I18N.zh[key] !== undefined ? I18N.zh[key] : key);
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        out = out.replaceAll(`{${k}}`, String(v ?? ''));
      }
    }
    return out;
  }

  function applyI18n() {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    const langBtn = qs('#btn-lang');
    if (langBtn) langBtn.textContent = lang === 'zh' ? 'EN' : '中';
    qsa('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    qsa('[data-i18n-placeholder]').forEach((el) => {
      el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
    });
    qsa('[data-i18n-title]').forEach((el) => {
      el.setAttribute('title', t(el.dataset.i18nTitle));
    });
    qsa('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });
  }

  // ==========================================================================
  // State
  // ==========================================================================

  const hostConvId = params.get('conversationId') || window.sidecar?.conversationId || 'default';
  let activeConvId = hostConvId;
  let activeTab = 'feed';
  let activeSettingsTab = 'models';
  let graphMode = 'hive';
  let rawFile = 'members';
  let activeChannelFilter = '';
  let forceHubView = false;
  let cachedSwarmsList = [];
  let autoHideInactiveApplied = false;
  let lastEtag = '';
  let currentSnap = null;
  let lastModelsData = null;
  let providerStatuses = {};
  let providerStatusLoading = false;
  let modelTestResults = {};
  let contextMenuTargetKey = null;
  let editingProviderKey = null;
  let editingHasApiKey = false;
  let editingOrigAuthType = 'none';
  let inspectorTarget = null;
  let inspectorLastEntriesSig = '';
  let workerStreamAbort = null;
  let workerStreamReader = null;
  let workerStreamPollTimer = null;
  let workerStreamReconnectTimer = null;
  let workerStreamRetryAttempt = 0;
  let workerStreamKey = '';
  let replayIndex = -1; // -1 = live
  let replayTimer = null;
  let refreshInFlight = false;
  let refreshSeq = 0;
  let lastRefreshStatus = 0;
  let lastOverviewSig = '';
  let lastFeedSig = '';
  let lastFilterMemberSig = '';
  let lastMembersSig = '';
  let lastGraphSig = '';
  let lastRawSig = '';
  let lastPickerSig = '';
  let boardRenderLimit = 200;
  let membersRenderLimit = 50;
  let expandedMsgSeqs = new Set();
  let killConfirmTarget = null;
  let killConfirmTimer = null;
  let mergeConfirmTarget = null;
  let mergeConfirmTimer = null;
  let pendingDeleteSwarm = null;
  let deleteProvConfirmKey = null;
  let sseAbortController = null;
  let sseReader = null;
  let sseRetryTimer = null;
  let sseRetryMs = 1000;
  let sseFirstPacketTimer = null;
  let sseIdleTimer = null;
  let sseFirstPacketTimeouts = 0;
  let sseDisabled = false;
  let sseFallbackPollTimer = null;
  let sseKey = '';

  function resetRenderSigs() {
    lastOverviewSig = '';
    lastFeedSig = '';
    lastFilterMemberSig = '';
    lastMembersSig = '';
    lastGraphSig = '';
    lastRawSig = '';
    lastPickerSig = '';
  }

  function clearSwarmPanels() {
    ['#ov-attention', '#ov-goal', '#ov-tasks', '#ov-threads-wrap', '#ov-cost-details', '#stall-pill', '#graph-hidden-pill', '#replay-caption'].forEach((sel) => {
      qs(sel)?.classList.add('hidden');
    });
    ['#ov-goal', '#ov-tasks', '#ov-threads', '#ov-members-summary', '#ov-cost', '#feed', '#members-list', '#graph-svg', '#graph-legend'].forEach((sel) => {
      const el = qs(sel);
      if (el) el.innerHTML = '';
    });
    const rawPre = qs('#raw-pre');
    if (rawPre) rawPre.textContent = '';
  }

  // ==========================================================================
  // Theme Sync
  // ==========================================================================

  function parseColorLuminance(str) {
    if (!str) return null;
    const s = str.trim();
    if (!s || s === 'transparent' || s === 'rgba(0, 0, 0, 0)') return null;
    if (s.startsWith('#')) {
      let hex = s.slice(1);
      if (hex.length === 3 || hex.length === 4) {
        hex = hex.slice(0, 3).split('').map((c) => c + c).join('');
      }
      if (hex.length >= 6) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
          return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        }
      }
    }
    const rgb = s.match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i);
    if (rgb) {
      return (0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3])) / 255;
    }
    const srgb = s.match(/color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
    if (srgb) {
      return 0.299 * Number(srgb[1]) + 0.587 * Number(srgb[2]) + 0.114 * Number(srgb[3]);
    }
    const hsl = s.match(/hsla?\(\s*[\d.]+(?:deg|grad|rad|turn)?\s*[,\s]\s*[\d.]+%\s*[,\s]\s*([\d.]+)%/i);
    if (hsl) {
      return Number(hsl[1]) / 100;
    }
    const triplet = s.match(/^[\d.]+\s+[\d.]+%\s+([\d.]+)%(?:\s*\/\s*[\d.]+%?)?$/);
    if (triplet) {
      return Number(triplet[1]) / 100;
    }
    return null;
  }

  function resolveHostBgLuminance() {
    try {
      const style = getComputedStyle(document.documentElement);
      const varBg = (
        style.getPropertyValue('--background').trim() ||
        style.getPropertyValue('--vscode-editor-background').trim()
      );
      if (!varBg) return null;
      const direct = parseColorLuminance(varBg);
      if (direct !== null) return direct;
      // Resolve oklch(), color-mix(), etc. via a hidden probe element
      if (document.body && typeof document.createElement === 'function' && typeof document.body.appendChild === 'function') {
        const probe = document.createElement('div');
        if (probe && probe.style) {
          probe.style.display = 'none';
          probe.style.color = varBg;
          document.body.appendChild(probe);
          try {
            const computed = getComputedStyle(probe).color;
            return parseColorLuminance(computed);
          } finally {
            if (typeof probe.remove === 'function') probe.remove();
            else if (typeof document.body.removeChild === 'function') document.body.removeChild(probe);
          }
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  function getSavedTheme() {
    try {
      const saved = window.localStorage?.getItem('open-swarm-theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // ignore
    }
    return null;
  }

  function syncThemeButtonAria() {
    const btn = qs('#btn-theme');
    if (btn) {
      btn.setAttribute('aria-pressed', String(document.documentElement.dataset.theme === 'dark'));
    }
  }

  let isApplyingTheme = false;
  function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    isApplyingTheme = true;
    try {
      if (document.documentElement.dataset.theme !== next) {
        document.documentElement.dataset.theme = next;
      }
      if (document.documentElement.style && document.documentElement.style.colorScheme !== next) {
        document.documentElement.style.colorScheme = next;
      }
      syncThemeButtonAria();
    } catch {
      // ignore
    } finally {
      isApplyingTheme = false;
    }
  }

  let hostThemeObserver = null;
  function syncHostTheme() {
    const saved = getSavedTheme();
    if (saved) {
      if (hostThemeObserver) {
        hostThemeObserver.disconnect();
        hostThemeObserver = null;
      }
      applyTheme(saved);
      return;
    }
    const urlTheme = params.get('theme');
    if (urlTheme === 'dark' || urlTheme === 'light') {
      applyTheme(urlTheme);
      return;
    }
    const lum = resolveHostBgLuminance();
    if (lum !== null) {
      applyTheme(lum < 0.5 ? 'dark' : 'light');
      return;
    }
    const clsDark = Boolean(
      document.documentElement?.classList?.contains?.('dark') ||
      document.body?.classList?.contains?.('dark'),
    );
    if (clsDark) {
      applyTheme('dark');
      return;
    }
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(prefersDark ? 'dark' : 'light');
  }

  window.addEventListener('message', (event) => {
    if (event.data?.type === 'theme-change') {
      setTimeout(syncHostTheme, 0);
    }
  });
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', syncHostTheme);
  }
  syncHostTheme();
  if (!getSavedTheme() && typeof MutationObserver === 'function' && document.documentElement) {
    try {
      hostThemeObserver = new MutationObserver(() => {
        if (isApplyingTheme) return;
        if (getSavedTheme()) {
          hostThemeObserver?.disconnect();
          hostThemeObserver = null;
          return;
        }
        syncHostTheme();
      });
      hostThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    } catch {
      hostThemeObserver = null;
    }
  }
  applyI18n();
  const hubEmblemEl = qs('#hub-emblem');
  if (hubEmblemEl && window.OpenSwarmAvatar?.avatarSvg) {
    hubEmblemEl.innerHTML = window.OpenSwarmAvatar.avatarSvg('coordinator', { role: 'coordinator', size: 38, badge: false });
  }

  // ==========================================================================
  // Fetch & Feedback Helpers
  // ==========================================================================

  function apiFetch(url, options = {}) {
    const { timeoutMs, ...restOptions } = options || {};
    const headers = { 'Content-Type': 'application/json', ...(restOptions.headers || {}) };
    if (!hostInjectedToken && bootstrapToken && !headers['X-Sidecar-Token'] && !headers['x-sidecar-token']) {
      headers['X-Sidecar-Token'] = bootstrapToken;
    }
    const doFetch = (opts) => (
      window.sidecar && typeof window.sidecar.fetch === 'function'
        ? window.sidecar.fetch(url, opts)
        : fetch(url, opts)
    );
    const effectiveTimeoutMs = timeoutMs === undefined
      ? (restOptions.signal ? 0 : (Number(window.__OPEN_SWARM_FETCH_TIMEOUT_MS__) || 10000))
      : Number(timeoutMs) || 0;
    if (!restOptions.signal && effectiveTimeoutMs > 0 && typeof AbortController === 'function') {
      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try { ac.abort(); } catch { /* ignore */ }
      }, effectiveTimeoutMs);
      return Promise.resolve()
        .then(() => doFetch({ ...restOptions, headers, signal: ac.signal }))
        .catch((err) => {
          if (timedOut) {
            const timeoutErr = new Error(`请求超时 (${Math.max(1, Math.round(effectiveTimeoutMs / 1000))}s)`);
            timeoutErr.name = 'TimeoutError';
            throw timeoutErr;
          }
          throw err;
        })
        .finally(() => clearTimeout(timer));
    }
    return doFetch({
      ...restOptions,
      headers,
    });
  }

  function showApiError(message) {
    const banner = qs('#api-error-banner');
    if (banner) {
      banner.textContent = message;
      banner.classList.remove('hidden');
    }
  }

  function clearApiError() {
    const banner = qs('#api-error-banner');
    if (banner) {
      banner.classList.add('hidden');
      banner.textContent = '';
    }
  }

  function toast(msg) {
    const el = qs('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBodyHtml(text) {
    const blocks = [];
    let html = escapeHtml(text);
    let tokPrefix = `\x01OSW_${Math.random().toString(36).slice(2, 10)}_`;
    while (html.includes(tokPrefix)) tokPrefix += 'x';
    const tokEnd = '\x01';
    const escTok = tokPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stash = (htmlFrag) => {
      const token = `${tokPrefix}${blocks.length}${tokEnd}`;
      blocks.push(htmlFrag);
      return token;
    };
    // Protect fenced code blocks first (swallow one adjacent newline to avoid double gap with pre-wrap)
    html = html.replace(/\n?```[^\n]*\n?([\s\S]*?)```\n?/g, (_m, code) =>
      stash(`<pre class="md-pre"><code>${code.replace(/\n$/, '')}</code></pre>`),
    );
    // Protect inline code spans so mentions/#seq/bold inside code stay literal
    html = html.replace(/`([^`\n]+)`/g, (_m, code) =>
      stash(`<code class="md-code">${code}</code>`),
    );
    // Badges
    html = html.replace(/\[done\]/gi, '<span class="pill-done">[done]</span>');
    html = html.replace(/\[(checkpoint|stall|error)\]/gi, '<span class="pill-tag">[$1]</span>');
    // Subtle bold
    html = html.replace(/\*\*([^*\n]{1,120})\*\*/g, '<strong>$1</strong>');
    // Bullet line prefix (also matches right after a stashed block token)
    html = html.replace(new RegExp(`(^|\\n|${escTok}\\d+${tokEnd})[ \\t]*[-*][ \\t]+`, 'g'), (_m, lead) => `${lead}<span class="md-bullet">•</span>`);
    // Mentions
    html = html.replace(/(^|[^a-zA-Z0-9_-])(@#?[a-zA-Z0-9_-]+)/g, '$1<span class="pill-mention">$2</span>');
    // R3 #5: Exclude leading '&' and word chars so HTML entities like '&#39;' are never mangled
    html = html.replace(/(^|[^&\w])#(\d+)\b/g, '$1<button type="button" class="pill-seq" data-jump-seq="$2">#$2</button>');
    // Restore stashed code blocks & inline spans
    html = html.replace(new RegExp(`${escTok}(\\d+)${tokEnd}`, 'g'), (_m, i) => blocks[Number(i)] || '');
    return html;
  }

  function avatarFor(m, size = 30, badge = true) {
    if (window.OpenSwarmAvatar && typeof window.OpenSwarmAvatar.avatarSvg === 'function') {
      return window.OpenSwarmAvatar.avatarSvg(m?.name || 'worker', {
        role: m?.role,
        status: m?.killed ? 'killed' : m?.status,
        paused: Boolean(m?.paused || m?.status === 'paused'),
        size,
        badge,
      });
    }
    const ch = String(m?.name || '?').slice(0, 1).toUpperCase();
    return `<span class="bee-avatar" style="width:${size}px;height:${size}px;font-size:11px;font-weight:700;">${escapeHtml(ch)}</span>`;
  }

  function formatRelativeTime(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (diffSec < 60) return lang === 'zh' ? '刚刚' : 'just now';
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return lang === 'zh' ? `${diffMin} 分钟前` : `${diffMin}m ago`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 24) return lang === 'zh' ? `${diffHr} 小时前` : `${diffHr}h ago`;
    const diffDay = Math.round(diffHr / 24);
    return lang === 'zh' ? `${diffDay} 天前` : `${diffDay}d ago`;
  }

  function roleLabel(role) {
    const key = `role.${role || 'worker'}`;
    return I18N[lang][key] || role || 'worker';
  }

  function statusLabel(status, paused) {
    if (paused) return t('status.paused');
    const key = `status.${status || 'waiting'}`;
    return I18N[lang][key] || status || '';
  }

  async function postControl(payload) {
    const resp = await apiFetch('/api/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: activeConvId, ...payload }),
    });
    const json = await resp.json().catch(() => null);
    if (!resp.ok || !json?.ok) {
      throw new Error(json?.error || `HTTP ${resp.status} ${resp.statusText || 'Action failed'}`);
    }
    return json.result;
  }

  // ==========================================================================
  // Swarms List / Switcher / Hub (Exit & Switch)
  // ==========================================================================

  async function fetchSwarmsList() {
    try {
      const resp = await apiFetch('/api/swarms');
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok && Array.isArray(data.swarms)) {
        cachedSwarmsList = data.swarms;
        if (currentSnap && !currentSnap.swarm) renderHub(currentSnap);
        renderSwitcherList();
      }
    } catch {
      // ignore transient error
    }
  }

  function trashSvgIcon() {
    return '<svg width="13" height="13" aria-hidden="true"><use href="#osw-ic-trash"/></svg>';
  }

  function formatSwarmMetaParts(item, includeStatus = false) {
    const st = item.status || (item.activeCount > 0 ? 'active' : item.workerCount > 0 ? 'idle' : 'ended');
    const parts = includeStatus ? [t(`switcher.${st}`)] : [];
    if (item.workerCount > 0) parts.push(`${item.workerCount} ${t('switcher.workersUnit')}`);
    else if (item.killedCount > 0) parts.push(`${item.killedCount} ${t('switcher.killedUnit')}`);
    if (Number.isFinite(item.postCount)) parts.push(`${item.postCount} ${t('switcher.postsUnit')}`);
    const rel = formatRelativeTime(item.updated_at);
    if (rel) parts.push(rel);
    return { st, metaText: parts.join(' · ') };
  }

  function renderSwitcherList() {
    const listEl = qs('#switcher-list');
    if (!listEl) return;
    const filter = (qs('#switcher-search')?.value || '').trim().toLowerCase();
    const source = cachedSwarmsList.length > 0 ? cachedSwarmsList : (currentSnap?.recentSwarms || []);
    const filtered = source.filter((s) => {
      if (!filter) return true;
      return `${s.title || ''} ${s.id || ''}`.toLowerCase().includes(filter);
    });

    let topHtml = '';
    if (activeConvId !== hostConvId) {
      topHtml = `<button type="button" class="switcher-item" data-switch-conv="${escapeHtml(hostConvId)}">
        <span class="switcher-item-main">
          <span class="sw-dot active"></span>
          <span class="switcher-item-text">
            <span class="switcher-item-title">${escapeHtml(t('switcher.returnHost'))}</span>
            <span class="switcher-item-sub mono">${escapeHtml(hostConvId.slice(0, 14))}</span>
          </span>
        </span>
      </button>`;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = topHtml + `<div class="muted-label" style="padding:12px 8px;text-align:center;">${escapeHtml(t('switcher.empty'))}</div>`;
      return;
    }

    listEl.innerHTML = topHtml + filtered.map((s) => {
      const isCur = s.id === activeConvId && !forceHubView;
      const { st, metaText } = formatSwarmMetaParts(s, true);

      return `<div class="switcher-item ${isCur ? 'active' : ''}" data-switch-conv="${escapeHtml(s.id)}" role="menuitem">
        <span class="switcher-item-main">
          <span class="sw-dot ${escapeHtml(st)}"></span>
          <span class="switcher-item-text">
            <span class="switcher-item-title">${escapeHtml(s.title || 'Open Swarm')}</span>
            <span class="switcher-item-sub">${escapeHtml(metaText)}</span>
          </span>
        </span>
        <span class="switcher-item-actions">
          <button type="button" class="btn-danger-ghost btn-del-swarm" data-del-swarm="${escapeHtml(s.id)}" title="${escapeHtml(t('switcher.deleteTitle'))}" aria-label="${escapeHtml(t('switcher.deleteTitle'))}">${trashSvgIcon()}</button>
        </span>
      </div>`;
    }).join('');
  }

  function renderHub(snap) {
    const returnBtn = qs('#btn-hub-return');
    if (returnBtn) {
      returnBtn.classList.toggle('hidden', !(currentSnap && currentSnap.swarm && forceHubView));
    }
    const source = cachedSwarmsList.length > 0 ? cachedSwarmsList : (snap?.recentSwarms || []);
    const recentWrap = qs('#recent-swarms');
    const recentList = qs('#recent-list');
    const countEl = qs('#recent-count');
    if (!recentWrap || !recentList) return;

    if (source.length === 0) {
      recentWrap.classList.add('hidden');
      return;
    }
    recentWrap.classList.remove('hidden');
    if (countEl) countEl.textContent = t('hub.totalCount', { n: source.length });
    recentList.innerHTML = source.map((r) => {
      const { st, metaText } = formatSwarmMetaParts(r, false);

      return `<div class="recent-item" data-conv="${escapeHtml(r.id)}">
        <div class="recent-item-left">
          <span class="sw-dot ${escapeHtml(st)}"></span>
          <div class="recent-item-info">
            <span class="recent-item-title">${escapeHtml(r.title || 'Open Swarm')}</span>
            <span class="recent-item-meta">${escapeHtml(metaText)}</span>
          </div>
        </div>
        <div class="recent-item-right">
          <span class="sw-status-tag ${escapeHtml(st)}">${escapeHtml(t(`switcher.${st}`))}</span>
          <button type="button" class="btn-danger-ghost btn-del-swarm" data-del-swarm="${escapeHtml(r.id)}" title="${escapeHtml(t('switcher.deleteTitle'))}" aria-label="${escapeHtml(t('switcher.deleteTitle'))}">${trashSvgIcon()}</button>
        </div>
      </div>`;
    }).join('');
  }

  function enterHubView() {
    forceHubView = true;
    closeAllPopovers();
    closeInspector();
    qs('#app')?.classList.add('in-hub');
    qs('#empty-state')?.classList.remove('hidden');
    qsa('.tab-panel').forEach((p) => p.classList.add('hidden'));
    renderHub(currentSnap || { recentSwarms: cachedSwarmsList });
    fetchSwarmsList();
  }

  function switchToSwarm(convId) {
    if (!convId) return;
    closeAllPopovers();
    // Tear down old SSE socket BEFORE switching so HTTP/1.1 pool is never congested
    if (typeof stopEventStream === 'function') stopEventStream({ keepFallbackPoll: false });
    sseDisabled = false;
    sseFirstPacketTimeouts = 0;
    forceHubView = false;
    activeConvId = convId;
    activeChannelFilter = '';
    autoHideInactiveApplied = false;
    replayIndex = -1;
    expandedMsgSeqs.clear();
    clearInterval(replayTimer);
    replayTimer = null;
    if (qs('#replay-play')) qs('#replay-play').textContent = '▶';
    closeInspector();
    lastEtag = '';
    resetRenderSigs();
    refreshSwarm(true).then(() => {
      if (currentSnap && typeof connectEventStream === 'function') connectEventStream();
    });
  }

  function openDeleteSwarmModal(targetId) {
    if (!targetId) return;
    closeAllPopovers();
    const source = cachedSwarmsList.length > 0 ? cachedSwarmsList : (currentSnap?.recentSwarms || []);
    const info = source.find((x) => x.id === targetId) || { id: targetId, title: targetId, activeCount: 0 };
    pendingDeleteSwarm = info;

    qs('#del-swarm-target').textContent = `${info.title || 'Open Swarm'} · ${info.id}`;
    const pathsEl = qs('#del-swarm-paths');
    const paths = [info.swarmPath || `runtime/swarms/${info.id}/`];
    if (info.hasWorktree || info.worktreePath) {
      paths.push(info.worktreePath || `runtime/worktrees/${info.id}/`);
    }
    if (pathsEl) {
      pathsEl.innerHTML = paths.map((p) => `<li>${escapeHtml(p)}</li>`).join('');
    }
    const isActive = (Number(info.activeCount) || 0) > 0;
    const warnEl = qs('#del-swarm-active-warn');
    const forceCb = qs('#del-swarm-force');
    const confirmBtn = qs('#del-swarm-confirm');
    const errEl = qs('#del-swarm-error');
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    if (warnEl) warnEl.classList.toggle('hidden', !isActive);
    if (forceCb) forceCb.checked = false;
    if (confirmBtn) {
      confirmBtn.disabled = isActive;
      confirmBtn.textContent = t('del.confirm');
    }
    qs('#delete-swarm-modal')?.classList.remove('hidden');
  }

  function closeDeleteSwarmModal() {
    pendingDeleteSwarm = null;
    qs('#delete-swarm-modal')?.classList.add('hidden');
  }

  async function confirmDeleteSwarm() {
    if (!pendingDeleteSwarm) return;
    const targetId = pendingDeleteSwarm.id;
    const targetTitle = pendingDeleteSwarm.title || targetId.slice(0, 12);
    const force = Boolean(qs('#del-swarm-force')?.checked);
    const confirmBtn = qs('#del-swarm-confirm');
    const errEl = qs('#del-swarm-error');
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = t('del.deleting');
    }
    if (errEl) errEl.classList.add('hidden');
    try {
      const res = await postControl({ action: 'deleteSwarm', targetConversationId: targetId, force });
      cachedSwarmsList = cachedSwarmsList.filter((x) => x.id !== targetId);
      closeDeleteSwarmModal();
      const extra = res?.worktreeRemoved ? t('del.removedExtra') : '';
      toast(t('hub.deleted', { name: targetTitle }) + extra);
      if (targetId === activeConvId) {
        currentSnap = null;
        enterHubView();
      } else {
        renderSwitcherList();
        if (forceHubView || !currentSnap?.swarm) renderHub(currentSnap);
      }
      await fetchSwarmsList();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Delete failed';
        errEl.classList.remove('hidden');
      }
      toast(t('hub.deleteFail', { err: err.message }));
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = t('del.confirm');
      }
    }
  }

  function handleDeleteSwarmClick(targetId) {
    openDeleteSwarmModal(targetId);
  }

  function closeAllPopovers() {
    qs('#model-picker-popover')?.classList.add('hidden');
    qs('#model-picker-btn')?.setAttribute('aria-expanded', 'false');
    qs('#swarm-switcher-popover')?.classList.add('hidden');
    qs('#btn-swarm-switcher')?.setAttribute('aria-expanded', 'false');
    closeProviderContextMenu();
  }

  // ==========================================================================
  // Model Picker
  // ==========================================================================

  function isPickerModelDefault(m, snap) {
    const curDefault = snap?.defaultModel || '';
    if (!curDefault) return false;
    const modelId = m.model || m.id || m.key;
    if (snap?.activeProvider && m.providerKey) {
      return m.providerKey === snap.activeProvider && modelId === curDefault;
    }
    return modelId === curDefault;
  }

  function pinDefaultFirst(list, isDefaultFn) {
    const pinned = [];
    const rest = [];
    for (const item of list) {
      if (isDefaultFn(item)) pinned.push(item);
      else rest.push(item);
    }
    return pinned.length > 0 ? [...pinned, ...rest] : list;
  }

  function renderModelPicker(snap) {
    const models = Array.isArray(snap?.availableModels) ? snap.availableModels : [];
    const curDefault = snap?.defaultModel || '';
    const match = models.find((m) => isPickerModelDefault(m, snap));
    const lbl = qs('#model-picker-label');
    if (lbl) lbl.textContent = match ? (match.displayName || match.model) : (curDefault || t('picker.choose'));

    const filter = (qs('#model-picker-search')?.value || '').trim().toLowerCase();
    const sig = `${lang}|${snap?.activeProvider || ''}|${curDefault}|${models.length}|${filter}`;
    if (sig === lastPickerSig) return;
    lastPickerSig = sig;

    const filtered = models.filter((m) => {
      if (!filter) return true;
      return `${m.displayName || ''} ${m.model || ''} ${m.id || ''} ${m.providerName || ''}`.toLowerCase().includes(filter);
    });

    const listEl = qs('#model-picker-list');
    if (!listEl) return;
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="muted-label" style="padding:10px 8px;text-align:center;">${escapeHtml(t('picker.empty'))}</div>`;
      return;
    }

    const ordered = pinDefaultFirst(filtered, (m) => isPickerModelDefault(m, snap));
    listEl.innerHTML = ordered
      .slice(0, 150)
      .map((m) => {
        const modelId = m.model || m.id || m.key;
        const isAct = isPickerModelDefault(m, snap);
        return `
          <button type="button" class="picker-item ${isAct ? 'active' : ''}" data-pick-model="${escapeHtml(modelId)}" data-pick-prov="${escapeHtml(m.providerKey || '')}">
            <span class="picker-item-title">
              <span>${escapeHtml(m.displayName || modelId)}</span>
              ${isAct ? `<span class="pill-done">${escapeHtml(t('picker.current'))}</span>` : ''}
            </span>
            <span class="picker-item-sub">${escapeHtml(modelId)}${m.providerName ? ` · ${escapeHtml(m.providerName)}` : ''}</span>
          </button>`;
      })
      .join('');
  }

  // ==========================================================================
  // View: Overview
  // ==========================================================================

  function renderOverview(snap) {
    const ovSig = `${lang}|${activeConvId}|${snap.etag || ''}`;
    if (ovSig === lastOverviewSig) return;
    lastOverviewSig = ovSig;

    const attEl = qs('#ov-attention');
    if (attEl) {
      if (snap.systemAttention && snap.systemAttention.length > 0) {
        attEl.classList.remove('hidden');
        attEl.innerHTML = snap.systemAttention
          .map((a) => `<div class="att-item ${a.kind === 'error' ? 'error' : ''}"><strong>${escapeHtml(a.member)}:</strong> ${escapeHtml(a.text)}</div>`)
          .join('');
      } else {
        attEl.classList.add('hidden');
        attEl.innerHTML = '';
      }
    }

    const goalEl = qs('#ov-goal');
    if (goalEl) {
      const hasGoal = Boolean(snap.plan?.goal?.title);
      goalEl.classList.remove('hidden');
      const liveWorkers = snap.members.filter((m) => m.role !== 'coordinator' && !m.killed);
      const goalTitle = hasGoal ? snap.plan.goal.title : (snap.title || 'Open Swarm');
      const goalLine = hasGoal
        ? (snap.plan.goal.line || '')
        : t('ov.noGoalSummary', { live: liveWorkers.length, posts: snap.head || 0 });
      goalEl.innerHTML = `<div class="ov-goal-eyebrow">${escapeHtml(t('ov.goalLabel'))}</div>
        <h3 class="ov-goal-title">${escapeHtml(goalTitle)}</h3>
        ${goalLine ? `<p class="ov-goal-line">${escapeHtml(goalLine)}</p>` : ''}`;
    }

    const tasksEl = qs('#ov-tasks');
    const taskItems = Array.isArray(snap.tasks) ? snap.tasks : [];
    if (tasksEl && taskItems.length > 0) {
      tasksEl.classList.remove('hidden');
      const sum = snap.tasksSummary || {};
      const done = Number(sum.done) || 0;
      tasksEl.innerHTML = `<details open>
        <summary class="ov-tasks-head">
          <span class="ov-tasks-left">
            <span class="ov-check-circle">✓</span>
            <strong>${escapeHtml(t('ov.tasksProgress', { done, total: taskItems.length }))}</strong>
          </span>
          <span class="muted-label">▾</span>
        </summary>
        <div class="ov-tasks-list">
          ${taskItems.map((ti) => {
            const deps = Array.isArray(ti.depends_on) && ti.depends_on.length ? ` · ${t('ov.deps')}: ${escapeHtml(ti.depends_on.join(', '))}` : '';
            const owner = ti.owner ? ` · @${escapeHtml(ti.owner)}` : '';
            const seqs = Array.isArray(ti.board_seqs) && ti.board_seqs.length
              ? ' ' + ti.board_seqs.map((s) => `<button type="button" class="pill-seq" data-jump-seq="${escapeHtml(s)}">#${escapeHtml(s)}</button>`).join(' ')
              : '';
            return `<div class="task-row">
              <div><span class="mono muted-label">${escapeHtml(ti.id)}</span> <strong>${escapeHtml(ti.title)}</strong><span class="muted-label">${owner}${deps}</span>${seqs}</div>
              <span class="task-status ${escapeHtml(ti.status)}">${escapeHtml(t(`task.${ti.status}`))}</span>
            </div>`;
          }).join('')}
        </div>
      </details>`;
    } else if (tasksEl) {
      tasksEl.classList.add('hidden');
      tasksEl.innerHTML = '';
    }

    const threadsWrap = qs('#ov-threads-wrap');
    const threadsEl = qs('#ov-threads');
    const threads = Array.isArray(snap.plan?.threads) ? snap.plan.threads : [];
    const tasksMap = snap.plan?.tasks || {};
    if (threadsWrap && threadsEl) {
      if (threads.length > 0) {
        threadsWrap.classList.remove('hidden');
        const claimedUnthreaded = new Set();
        threadsEl.innerHTML = threads.map((th) => {
          const names = Array.isArray(th.tasks) ? th.tasks : [];
          const mems = names.map((n) => snap.members.find((m) => m.name === n)).filter(Boolean);
          const linked = taskItems.filter((ti) => {
            const matches = (ti.thread ? ti.thread === th.id : names.includes(ti.owner));
            if (!matches) return false;
            if (!ti.thread) {
              const key = ti.id || `${ti.owner}:${ti.title || ''}`;
              if (claimedUnthreaded.has(key)) return false;
              claimedUnthreaded.add(key);
            }
            return true;
          });
          const done = linked.length > 0
            ? linked.filter((ti) => ti.status === 'done').length
            : mems.filter((m) => m.killed || (m.status === 'waiting' && m.posts > 0)).length;
          const total = linked.length > 0 ? linked.length : Math.max(1, names.length);
          const isWorking = mems.some((m) => !m.killed && m.status === 'working');
          const isDone = total > 0 && done >= total && !isWorking;
          const pct = Math.min(100, Math.round((done / Math.max(1, total)) * 100));
          const stateKey = isDone ? 'done' : isWorking ? 'working' : 'idle';
          const stateText = t(isDone ? 'ov.threadDone' : isWorking ? 'ov.threadWorking' : 'ov.threadIdle');
          const memberLines = names.map((w) => {
            const mem = snap.members.find((m) => m.name === w);
            return `<div class="thread-member-line">${avatarFor(mem || { name: w, role: 'worker' }, 18, false)} <strong>@${escapeHtml(w)}</strong> <span class="muted-label">${escapeHtml(tasksMap[w] || statusLabel(mem?.status, mem?.paused))}</span></div>`;
          }).join('');
          return `<div class="card thread-card">
            <div class="thread-card-top">
              <div class="thread-card-title-row">
                <span class="thread-dot ${stateKey}"></span>
                <h4>${escapeHtml(th.title || th.id)}</h4>
                <span class="thread-state-label">${escapeHtml(stateText)}</span>
              </div>
              <div class="thread-progress-wrap">
                <div class="progress-track"><div class="progress-fill ${stateKey}" style="width:${pct}%"></div></div>
                <span class="muted-label mono">${done}/${total}</span>
              </div>
            </div>
            ${th.goal ? `<p>${escapeHtml(th.goal)}</p>` : ''}
            ${memberLines ? `<div class="thread-members">${memberLines}</div>` : ''}
          </div>`;
        }).join('');
      } else {
        threadsWrap.classList.add('hidden');
        threadsEl.innerHTML = '';
      }
    }

    // Team summary section (Official style: Coordinator card + avatar strip)
    const teamEl = qs('#ov-members-summary');
    if (teamEl) {
      const coord = snap.members.find((m) => m.role === 'coordinator') || { name: 'coordinator', role: 'coordinator', status: 'waiting' };
      const allWorkers = snap.members.filter((m) => m.role !== 'coordinator');
      const liveWorkers = allWorkers.filter((m) => !m.killed);
      const workingCount = liveWorkers.filter((m) => m.status === 'working').length;
      const chipWorkers = (liveWorkers.length > 0 ? liveWorkers : allWorkers).slice(0, 18);
      const subText = workingCount > 0
        ? t('ov.coordActive', { working: workingCount, waiting: liveWorkers.length - workingCount })
        : t('ov.coordIdle');

      teamEl.innerHTML = `
        <div class="team-coord-card">
          ${avatarFor(coord, 40, true)}
          <div class="team-coord-info">
            <div class="team-coord-name">${escapeHtml(t('ov.coordinator'))}</div>
            <div class="team-coord-sub">${escapeHtml(subText)}</div>
          </div>
          <button type="button" class="btn-ghost xs" data-goto-tab="members">${escapeHtml(t('tab.members'))} (${liveWorkers.length})</button>
        </div>
        ${chipWorkers.length > 0 ? `<div class="team-chips-row">
          ${chipWorkers.map((m) => `<button type="button" class="team-chip" data-inspect-member="${escapeHtml(m.name)}" title="${escapeHtml(m.name)} (${escapeHtml(statusLabel(m.status, m.paused))})">
            ${avatarFor(m, 34, true)}
            <span class="team-chip-label">@${escapeHtml(m.name)}</span>
          </button>`).join('')}
        </div>` : ''}`;
    }

    // Collapsible Usage / Cost card at bottom
    const costDetails = qs('#ov-cost-details');
    const costSummary = qs('#ov-cost-summary');
    const costEl = qs('#ov-cost');
    const cs = snap.costSummary;
    const modelEntries = cs?.byModel ? Object.values(cs.byModel) : [];
    if (costDetails && costSummary && costEl && (modelEntries.length > 0 || (cs?.totalTokens || 0) > 0)) {
      costDetails.classList.remove('hidden');
      const totalTokStr = (Number(cs.totalTokens) || 0).toLocaleString();
      const totalCost = Number(cs.totalCostUsd) || 0;
      const costPart = totalCost > 0 ? ` · $${totalCost.toFixed(4)}` : '';
      const estTag = cs.estimated ? ` (${t('ov.estimated')})` : '';
      costSummary.innerHTML = `<span>${escapeHtml(t('ov.costTitle'))}</span><span class="mono muted-label">${escapeHtml(totalTokStr)} tok${escapeHtml(costPart)}${escapeHtml(estTag)} ▾</span>`;
      costEl.innerHTML = modelEntries
        .sort((a, b) => (b.cost_usd || 0) - (a.cost_usd || 0) || (b.total || 0) - (a.total || 0))
        .map((b) => {
          const rowCost = Number(b.cost_usd) || 0;
          const priceStr = b.priced && rowCost > 0 ? ` · $${rowCost.toFixed(4)}` : (!b.priced ? ` · ${t('ov.unpriced')}` : '');
          return `<div class="cost-row">
            <span class="mono">${escapeHtml(b.model || b.providerKey || 'model')}</span>
            <span class="mono">${escapeHtml((b.total || 0).toLocaleString())} tok · ${escapeHtml(b.calls || 0)} ${escapeHtml(t('ov.callsUnit'))}${escapeHtml(priceStr)}</span>
          </div>`;
        }).join('');
    } else if (costDetails) {
      costDetails.classList.add('hidden');
    }
  }

  // ==========================================================================
  // View: Board (Editorial Feed + Pixel-Bee Avatars + Safe Markdown)
  // ==========================================================================

  function renderBoard(snap) {
    const channelTabs = qs('#channel-tabs');
    if (channelTabs) {
      if (snap.channels && snap.channels.length > 0) {
        channelTabs.classList.remove('hidden');
        const items = [
          { name: '', label: t('board.allChannels') },
          { name: 'main', label: '#main' },
          ...snap.channels.map((c) => ({ name: c.name, label: `#${c.name}` })),
        ];
        channelTabs.innerHTML = items
          .map((it) => `<button type="button" class="ch-tab ${activeChannelFilter === it.name ? 'active' : ''}" data-ch="${escapeHtml(it.name)}">${escapeHtml(it.label)}</button>`)
          .join('');
      } else {
        channelTabs.classList.add('hidden');
      }
    }

    const agentSel = qs('#f-agent');
    const mentionSel = qs('#f-mention');
    const names = snap.members.map((m) => m.name);
    const memberSig = `${lang}|${names.join('\0')}`;
    if (agentSel && mentionSel && memberSig !== lastFilterMemberSig) {
      lastFilterMemberSig = memberSig;
      const prevA = agentSel.value;
      const prevM = mentionSel.value;
      agentSel.innerHTML = `<option value="">${escapeHtml(t('board.fromAnyone'))}</option>` + names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
      mentionSel.innerHTML = `<option value="">${escapeHtml(t('board.toAnyone'))}</option>` + names.map((n) => `<option value="${escapeHtml(n)}">@${escapeHtml(n)}</option>`).join('');
      agentSel.value = prevA;
      mentionSel.value = prevM;
    }

    const search = (qs('#f-search')?.value || '').trim().toLowerCase();
    const fromFilter = agentSel?.value || '';
    const toFilter = mentionSel?.value || '';

    const filtered = snap.messages.filter((m) => {
      if (activeChannelFilter && (m.channel || 'main') !== activeChannelFilter) return false;
      if (fromFilter && m.agent !== fromFilter) return false;
      if (toFilter && !(m.all || (m.mentions || []).includes(toFilter))) return false;
      if (search) {
        const hay = `#${m.seq} ${m.agent} ${m.text}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const feed = qs('#feed');
    if (!feed) return;
    const totalFiltered = filtered.length;
    const hiddenEarlier = Math.max(0, totalFiltered - boardRenderLimit);
    const visibleMsgs = hiddenEarlier > 0 ? filtered.slice(hiddenEarlier) : filtered;
    const firstSeq = visibleMsgs.length ? visibleMsgs[0].seq : 0;
    const lastSeq = visibleMsgs.length ? visibleMsgs[visibleMsgs.length - 1].seq : 0;
    const expSig = [...expandedMsgSeqs].sort((a, b) => a - b).join(',');
    const feedSig = `${lang}|${activeConvId}|${activeChannelFilter}|${fromFilter}|${toFilter}|${search}|${totalFiltered}|${hiddenEarlier}|${firstSeq}|${lastSeq}|${expSig}`;
    if (feedSig === lastFeedSig) return;
    lastFeedSig = feedSig;

    const memberByName = new Map(snap.members.map((m) => [m.name, m]));
    const wasAtBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
    const loadEarlierHtml = hiddenEarlier > 0
      ? `<div class="msg control load-earlier-row"><button type="button" class="btn-ghost xs btn-load-earlier-msgs">${escapeHtml(t('board.loadEarlier', { hidden: hiddenEarlier, total: totalFiltered }))}</button></div>`
      : '';

    if (visibleMsgs.length === 0) {
      feed.innerHTML = loadEarlierHtml + `<div class="msg control" style="text-align:center;padding:32px 16px;">${escapeHtml(t('board.empty'))}</div>`;
      return;
    }

    feed.innerHTML = loadEarlierHtml + visibleMsgs
      .map((m) => {
        const seqStr = escapeHtml(m.seq);
        if (m.control) {
          return `<div class="msg control" data-seq="${seqStr}">#${seqStr} · ${escapeHtml(m.agent)} ${escapeHtml(m.text)}</div>`;
        }
        const authorMem = memberByName.get(m.agent) || { name: m.agent, role: m.agent === 'coordinator' ? 'coordinator' : 'worker', status: 'waiting' };
        const chTag = m.channel && m.channel !== 'main' ? `<span class="msg-ch-badge">#${escapeHtml(m.channel)}</span>` : '';
        const mentionCoord = (m.mentions || []).includes('coordinator');
        const targetList = [];
        if (m.all) targetList.push('@all');
        if (Array.isArray(m.channel_mentions)) m.channel_mentions.forEach((c) => targetList.push(`@#${c}`));
        if (Array.isArray(m.mentions)) m.mentions.slice(0, 3).forEach((n) => targetList.push(`@${n}`));
        const extraTargets = Array.isArray(m.mentions) && m.mentions.length > 3 ? ` +${m.mentions.length - 3}` : '';
        const targetsHtml = targetList.length > 0
          ? `<span class="msg-arrow">→</span><span class="msg-targets">${escapeHtml(targetList.join(' ') + extraTargets)}</span>`
          : '';
        const timeStr = m.time ? new Date(m.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const textStr = String(m.text || '');
        const isLong = textStr.length > 520 || (textStr.match(/\n/g) || []).length >= 9;
        const isExpanded = expandedMsgSeqs.has(String(m.seq));
        const clampedCls = isLong && !isExpanded ? ' is-clamped' : '';
        const expandBtn = isLong
          ? `<button type="button" class="msg-expand-btn" data-toggle-expand="${seqStr}">${escapeHtml(isExpanded ? t('board.collapse') : t('board.expand'))}</button>`
          : '';

        return `<div class="msg ${mentionCoord ? 'mention-me' : ''}" data-seq="${seqStr}">
          <div class="msg-row">
            ${avatarFor(authorMem, 30, false)}
            <div class="msg-content">
              <div class="msg-head">
                <div class="msg-who">
                  <span class="msg-author" data-inspect-member="${escapeHtml(m.agent)}">@${escapeHtml(m.agent)}</span>
                  ${targetsHtml}
                </div>
                <span class="msg-meta">${chTag}<span>#${seqStr}</span><span>${escapeHtml(timeStr)}</span></span>
              </div>
              <div class="msg-body${clampedCls}">${formatBodyHtml(textStr)}</div>
              ${expandBtn}
            </div>
          </div>
        </div>`;
      })
      .join('');

    if (qs('#f-follow')?.checked && wasAtBottom) {
      feed.scrollTop = feed.scrollHeight;
    }
  }

  // ==========================================================================
  // View: Members (Spacious Grouped Layout + Lazy Selects)
  // ==========================================================================

  function renderMembers(snap) {
    const showKilled = Boolean(qs('#show-killed')?.checked);
    const killedCount = snap.members.filter((m) => m.killed).length;
    const kcEl = qs('#killed-count');
    if (kcEl) kcEl.textContent = String(killedCount);

    const listEl = qs('#members-list');
    if (!listEl) return;
    // Preserve active <select> interaction if user is currently choosing a model
    if (document.activeElement && listEl.contains(document.activeElement) && document.activeElement.classList.contains('worker-model-select')) {
      return;
    }

    const search = (qs('#m-search')?.value || '').trim().toLowerCase();
    const rows = snap.members.filter((m) => {
      if (!showKilled && m.killed) return false;
      if (search) {
        const hay = `${m.name} ${m.role} ${m.model} ${m.activity || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const visibleRows = rows.slice(0, membersRenderLimit);
    const hiddenMoreMembers = Math.max(0, rows.length - visibleRows.length);
    const rawAvail = Array.isArray(snap.availableModels) ? snap.availableModels : [];
    const avail = pinDefaultFirst(rawAvail, (m) => isPickerModelDefault(m, snap));
    const membersSig = `${lang}|${activeConvId}|${snap.etag || ''}|${showKilled ? 1 : 0}|${search}|${membersRenderLimit}|${killConfirmTarget || ''}|${mergeConfirmTarget || ''}|${rows.length}`;
    if (membersSig === lastMembersSig) return;
    lastMembersSig = membersSig;

    // v1.3.6: Lazy-populate worker <select> options on focus/pointerdown so 256 workers x 100 models
    // renders <= 50 <option> nodes instead of 25,600+ DOM nodes.
    const availByKey = new Map();
    const availByModel = new Map();
    for (const mod of avail) {
      if (mod.key) availByKey.set(mod.key, mod);
      if (mod.model) availByModel.set(mod.model, mod);
    }

    const lastPostTextByAgent = new Map();
    for (let i = snap.messages.length - 1; i >= 0; i--) {
      const msg = snap.messages[i];
      if (!msg || msg.control || !msg.agent || lastPostTextByAgent.has(msg.agent)) continue;
      lastPostTextByAgent.set(msg.agent, String(msg.text || '').replace(/\s+/g, ' ').trim());
    }
    const planTasks = snap.plan?.tasks || {};

    const renderMemberCard = (m) => {
      const isCoord = m.role === 'coordinator';
      const totalTok = m.tokens?.total || 0;
      const wsMode = m.workspace?.mode || 'inherit';
      const curMod = availByKey.get(m.profileKey) || availByModel.get(m.model) || null;
      const curVal = curMod ? curMod.key : (m.profileKey || m.model || '');
      const curLabel = curMod ? (curMod.displayName || curMod.model) : (m.model || 'default');
      const selectHtml = isCoord
        ? `<span class="tag-chip">${escapeHtml(t('members.hostModel'))}</span>`
        : `<select class="select-sm worker-model-select" data-worker="${escapeHtml(m.name)}" data-prev-model="${escapeHtml(curVal)}" data-lazy-options="1" ${m.killed ? 'disabled' : ''}>
             <option value="${escapeHtml(curVal)}" selected>${escapeHtml(curLabel)}</option>
           </select>`;
      const isConfirmKill = killConfirmTarget === m.name;
      const isConfirmMerge = mergeConfirmTarget === m.name;
      const isManaged = Boolean(m.workspace?.managed && !m.killed);
      const isPaused = Boolean(m.paused || m.status === 'paused');
      const costVal = Number(m.tokens?.cost_usd) || 0;
      const stateCls = isPaused ? 'paused' : m.status === 'working' ? 'working' : m.status === 'stopped' ? 'stopped' : '';
      const taskDesc = planTasks[m.name] || '';
      const lastPreview = lastPostTextByAgent.get(m.name) || '';
      const previewLine = m.activity || lastPreview || taskDesc;
      const shortModel = isCoord ? t('members.hostModel') : (curLabel.length > 34 ? `${curLabel.slice(0, 33)}…` : curLabel);
      const seqBadge = m.lastPostSeq > 0 ? ` · #${m.lastPostSeq}` : '';

      return `<div class="member-row ${isCoord ? 'is-coord' : ''} ${m.killed ? 'killed' : ''}">
        <div class="member-main-line">
          <div class="member-left">
            ${avatarFor(m, 34, true)}
            <div class="member-info">
              <div class="member-title-line">
                <span class="member-name">@${escapeHtml(m.name)}</span>
                <span class="member-state-text ${stateCls}">${escapeHtml(roleLabel(m.role))} · ${escapeHtml(statusLabel(m.status, isPaused))}</span>
              </div>
              ${previewLine ? `<div class="member-preview">${escapeHtml(previewLine)}</div>` : ''}
            </div>
          </div>
          <div class="member-right-meta">
            <div class="member-meta-top">${escapeHtml(shortModel)}${escapeHtml(seqBadge)}</div>
            <div>${escapeHtml(totalTok.toLocaleString())} tok${costVal > 0 ? ` · $${escapeHtml(costVal.toFixed(4))}` : ''}</div>
          </div>
        </div>
        <div class="member-footer-line">
          <div class="member-chips">
            ${m.readonly ? `<span class="tag-chip">${escapeHtml(t('ws.readonly'))}</span>` : ''}
            ${m.reasoningEffort && m.reasoningEffort !== 'auto' ? `<span class="tag-chip">${escapeHtml(m.reasoningEffort)}</span>` : ''}
            ${wsMode !== 'inherit' ? `<span class="tag-chip accent">${escapeHtml(t(`ws.${wsMode}`))}</span>` : ''}
            ${m.workspace?.merged ? `<span class="tag-chip">${escapeHtml(t('ws.merged'))}</span>` : ''}
            <span class="muted-label">${escapeHtml(t('members.steps'))}: ${escapeHtml(m.steps || 0)} · ${escapeHtml(t('members.posts'))}: ${escapeHtml(m.posts || 0)}${m.unread > 0 ? ` · ${escapeHtml(t('members.unread'))}: ${escapeHtml(m.unread)}` : ''}</span>
          </div>
          <div class="member-actions">
            ${selectHtml}
            ${!isCoord && !m.killed ? `<button type="button" class="btn-ghost xs btn-pause-resume" data-worker="${escapeHtml(m.name)}" data-paused="${isPaused ? '1' : '0'}">${escapeHtml(isPaused ? t('members.resume') : t('members.pause'))}</button>` : ''}
            ${isManaged ? `<button type="button" class="btn-ghost xs btn-diff" data-worker="${escapeHtml(m.name)}">${escapeHtml(t('members.diff'))}</button>` : ''}
            ${isManaged ? `<button type="button" class="btn-ghost xs btn-merge ${isConfirmMerge ? 'confirming' : ''}" data-worker="${escapeHtml(m.name)}">${escapeHtml(isConfirmMerge ? t('members.mergeConfirm') : t('members.merge'))}</button>` : ''}
            ${!isCoord ? `<button type="button" class="btn-ghost xs btn-inspect" data-worker="${escapeHtml(m.name)}">${escapeHtml(t('members.inspect'))}</button>` : ''}
            ${!isCoord && !m.killed ? `<button type="button" class="btn-ghost xs btn-kill ${isConfirmKill ? 'confirming' : ''}" data-worker="${escapeHtml(m.name)}">${escapeHtml(isConfirmKill ? t('members.killConfirm') : t('members.kill'))}</button>` : ''}
          </div>
        </div>
        ${m.failure ? `<div class="att-item error">${escapeHtml(m.failure.code)}: ${escapeHtml(m.failure.message)}</div>` : ''}
      </div>`;
    };

    const gCoord = [];
    const gWorking = [];
    const gWaiting = [];
    const gPaused = [];
    const gKilled = [];
    for (const m of visibleRows) {
      if (m.killed) gKilled.push(m);
      else if (m.role === 'coordinator') gCoord.push(m);
      else if (m.paused || m.status === 'paused') gPaused.push(m);
      else if (m.status === 'working') gWorking.push(m);
      else gWaiting.push(m);
    }

    const parts = [];
    if (gCoord.length) parts.push(gCoord.map(renderMemberCard).join(''));
    if (gWorking.length) parts.push(`<div class="members-group-label">${escapeHtml(t('members.groupWorking'))} · ${gWorking.length}</div>` + gWorking.map(renderMemberCard).join(''));
    if (gPaused.length) parts.push(`<div class="members-group-label">${escapeHtml(t('members.groupPaused'))} · ${gPaused.length}</div>` + gPaused.map(renderMemberCard).join(''));
    if (gWaiting.length) parts.push(`<div class="members-group-label">${escapeHtml(t('members.groupWaiting'))} · ${gWaiting.length}</div>` + gWaiting.map(renderMemberCard).join(''));
    if (gKilled.length) parts.push(`<div class="members-group-label">${escapeHtml(t('members.groupKilled'))} · ${gKilled.length}</div>` + gKilled.map(renderMemberCard).join(''));

    const moreBarHtml = hiddenMoreMembers > 0
      ? `<div class="members-more-bar"><span class="muted-label">${escapeHtml(t('members.showing', { vis: visibleRows.length, total: rows.length }))}</span><button type="button" class="btn-ghost xs btn-load-more-members">${escapeHtml(t('members.loadMore'))}</button><button type="button" class="btn-ghost xs btn-show-all-members">${escapeHtml(t('members.showAll'))}</button></div>`
      : '';

    listEl.innerHTML = parts.length > 0
      ? parts.join('') + moreBarHtml
      : `<div class="muted-label" style="padding:32px;text-align:center;">${escapeHtml(t('members.empty'))}</div>`;
  }

  function hydrateWorkerModelSelect(sel) {
    if (!sel || sel.dataset.lazyOptions !== '1' || !currentSnap) return;
    const rawAvail = Array.isArray(currentSnap.availableModels) ? currentSnap.availableModels : [];
    const avail = pinDefaultFirst(rawAvail, (m) => isPickerModelDefault(m, currentSnap));
    const curVal = sel.value || sel.dataset.prevModel || '';
    const hasCur = avail.some((x) => x.key === curVal || x.model === curVal);
    sel.innerHTML = avail
      .map((mod) => `<option value="${escapeHtml(mod.key)}">${escapeHtml(mod.displayName || mod.model)}</option>`)
      .join('') + (!hasCur && curVal ? `<option value="${escapeHtml(curVal)}">${escapeHtml(curVal)}</option>` : '');
    sel.value = curVal;
    sel.dataset.prevModel = curVal;
    sel.dataset.lazyOptions = '0';
  }

  // ==========================================================================
  // View: Graph (Honeycomb Hive + Curved Mentions)
  // ==========================================================================

  function renderGraphLegend(svg) {
    const legendEl = qs('#graph-legend');
    if (!legendEl) return;
    if (graphMode === 'hive') {
      legendEl.innerHTML = `
        <span class="legend-item"><span class="legend-line green"></span>${escapeHtml(t('graph.legendDone'))}</span>
        <span class="legend-item"><span class="legend-line blue"></span>${escapeHtml(t('graph.legendActive'))}</span>`;
    } else {
      const allCount = Number(svg?.dataset?.allCount) || 0;
      legendEl.innerHTML = `
        <span class="legend-item"><span class="legend-line"></span>${escapeHtml(t('graph.legendMention'))}</span>
        <span class="legend-item"><span class="legend-line dashed"></span>${escapeHtml(t('graph.legendAll'))}</span>
        <span class="legend-item"><span class="legend-dot-ring"></span>${escapeHtml(t('graph.legendSilent'))}</span>
        ${allCount > 0 ? `<span class="legend-item"><span class="tag-chip">@all ${allCount}</span>${escapeHtml(t('graph.legendAllBadge', { n: allCount }))}</span>` : ''}`;
    }
  }

  function updateZoomReadout(k) {
    const pctEl = qs('#graph-zoom-pct');
    if (pctEl) pctEl.textContent = `${Math.round((Number(k) || 1) * 100)}%`;
  }

  function renderGraph(snap) {
    // Default hide historical killed nodes on active swarms; keep all visible on all-retired archived swarms so historical graphs don't collapse to 1 node.
    if (!autoHideInactiveApplied) {
      autoHideInactiveApplied = true;
      const liveWorkers = snap.members.filter((m) => !m.killed && m.role !== 'coordinator').length;
      const cb = qs('#g-hide-inactive');
      if (cb) {
        cb.checked = liveWorkers > 0;
      }
    }

    const maxIdx = Math.max(0, snap.messages.length - 1);
    const slider = qs('#replay-slider');
    if (slider) slider.max = String(maxIdx);
    const lbl = qs('#replay-label');
    const liveBtn = qs('#replay-live');
    const cap = qs('#replay-caption');

    if (replayIndex < 0) {
      if (slider) slider.value = String(maxIdx);
      if (lbl) lbl.textContent = t('graph.statsLive', { n: snap.messages.length });
      liveBtn?.classList.add('active');
      cap?.classList.add('hidden');
    } else {
      if (slider) slider.value = String(Math.min(replayIndex, maxIdx));
      const msg = snap.messages[replayIndex];
      if (lbl) lbl.textContent = t('graph.statsReplay', { cur: replayIndex + 1, total: snap.messages.length });
      liveBtn?.classList.remove('active');
      if (cap && msg) {
        cap.classList.remove('hidden');
        cap.textContent = `#${msg.seq} @${msg.agent}: ${msg.text}`;
      }
    }

    const hideInactive = Boolean(qs('#g-hide-inactive')?.checked);
    const expandAll = Boolean(qs('#g-expand-all')?.checked);

    const hiddenPill = qs('#graph-hidden-pill');
    const hiddenText = qs('#graph-hidden-text');
    const hiddenKilledCount = hideInactive ? snap.members.filter((m) => m.killed).length : 0;
    if (hiddenPill && hiddenText) {
      if (hiddenKilledCount > 0) {
        hiddenText.textContent = t('graph.hiddenNotice', { n: hiddenKilledCount });
        hiddenPill.classList.remove('hidden');
      } else {
        hiddenPill.classList.add('hidden');
      }
    }

    const graphSig = `${lang}|${activeConvId}|${snap.etag || ''}|${graphMode}|${hideInactive ? 1 : 0}|${expandAll ? 1 : 0}|${replayIndex}`;
    if (graphSig === lastGraphSig) return;
    lastGraphSig = graphSig;

    const svg = qs('#graph-svg');
    window.OpenSwarmGraph.render(svg, {
      convId: activeConvId,
      mode: graphMode,
      members: snap.members,
      channels: snap.channels,
      messages: snap.messages,
      plan: snap.plan,
      hideInactive,
      expandAll,
      replayIndex,
      onZoomChange: updateZoomReadout,
      onSelectMember: (name) => openInspector(name),
      labels: {
        coordinator: t('ov.coordinator'),
        otherWorkers: t('graph.otherWorkers'),
        noMembers: t('graph.noMembers'),
        edgesCapped: t('graph.edgesCapped'),
        membersUnit: t('switcher.workersUnit'),
      },
    });
    renderGraphLegend(svg);
  }

  // ==========================================================================
  // View: Raw
  // ==========================================================================

  function renderRaw(snap) {
    const pre = qs('#raw-pre');
    if (!pre) return;
    if (!snap.raw) {
      pre.textContent = t('common.loading');
      return;
    }
    const rawSig = `${activeConvId}|${rawFile}|${snap.head}|${snap.etag || ''}`;
    if (rawSig === lastRawSig) return;
    lastRawSig = rawSig;
    const content = snap.raw[rawFile] || '';
    pre.textContent = content || t('common.empty');
  }

  // ==========================================================================
  // Main Render Coordinator
  // ==========================================================================

  function renderAll(snap) {
    currentSnap = snap;
    renderModelPicker(snap);

    if (forceHubView || !snap.swarm) {
      qs('#app')?.classList.add('in-hub');
      qs('#app')?.classList.toggle('no-swarm', !snap.swarm);
      qs('#empty-state')?.classList.remove('hidden');
      qsa('.tab-panel').forEach((p) => p.classList.add('hidden'));
      if (!snap.swarm) {
        qs('#swarm-title').textContent = 'Open Swarm';
        qs('#swarm-meta').textContent = t('meta.empty', { id: snap.conversationId });
        qs('#count-feed').textContent = '0';
        qs('#count-members').textContent = '0';
        resetRenderSigs();
        clearSwarmPanels();
      }
      renderHub(snap);
      return;
    }

    qs('#app')?.classList.remove('in-hub', 'no-swarm');
    qs('#empty-state')?.classList.add('hidden');
    qsa('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${activeTab}`));

    const workers = snap.members.filter((m) => m.role !== 'coordinator' && !m.killed);
    const working = workers.filter((m) => m.status === 'working').length;
    qs('#swarm-title').textContent = snap.title || 'Open Swarm';
    qs('#swarm-meta').textContent = t('meta.summary', {
      working,
      waiting: workers.length - working,
      posts: snap.head || 0,
    });
    qs('#count-feed').textContent = String(snap.messages.length);
    qs('#count-members').textContent = String(workers.length);

    const stallPill = qs('#stall-pill');
    if (stallPill) {
      if (snap.stallState?.stalled) {
        stallPill.classList.remove('hidden');
        stallPill.title = snap.stallState.reason || t('status.stalled');
      } else {
        stallPill.classList.add('hidden');
        stallPill.title = '';
      }
    }

    if (activeTab === 'overview') renderOverview(snap);
    if (activeTab === 'feed') renderBoard(snap);
    if (activeTab === 'members') renderMembers(snap);
    if (activeTab === 'graph') renderGraph(snap);
    if (activeTab === 'raw') renderRaw(snap);
  }

  async function refreshSwarm(force = false) {
    if (!force && refreshInFlight) return;
    refreshInFlight = true;
    const reqSeq = ++refreshSeq;
    try {
      const omitRaw = activeTab === 'raw' ? '0' : '1';
      const url = `/api/swarm?conversationId=${encodeURIComponent(activeConvId)}&omitRaw=${omitRaw}${!force && lastEtag ? `&etag=${encodeURIComponent(lastEtag)}` : ''}`;
      const resp = await apiFetch(url);
      lastRefreshStatus = resp?.status || 0;
      const data = await resp.json().catch(() => null);
      if (reqSeq !== refreshSeq) return; // ignore stale out-of-order response
      if (!resp.ok || !data) {
        const errMsg = data?.error || resp.statusText || `HTTP ${resp.status}`;
        qs('#live-label').textContent = resp.status === 401 ? 'Unauthorized (401)' : `Error (${resp.status})`;
        qs('#live-pill').classList.add('offline');
        showApiError(
          resp.status === 401
            ? `鉴权失败 (401)：${errMsg}。请重新打开或刷新 Open Swarm 侧边栏以注入有效 Token。`
            : `看板请求失败 (${resp.status})：${errMsg}`,
        );
        if (!currentSnap) {
          qs('#empty-state')?.classList.add('hidden');
        }
        return;
      }
      clearApiError();
      qs('#live-label').textContent = 'Live';
      qs('#live-pill').classList.remove('offline');
      if (data.unchanged) return;
      lastEtag = data.etag || '';
      renderAll(data);
      if (inspectorTarget) refreshInspector();
    } catch (err) {
      if (reqSeq !== refreshSeq) return;
      lastRefreshStatus = 0;
      qs('#live-label').textContent = 'Offline';
      qs('#live-pill').classList.add('offline');
      showApiError(`无法连接 Open Swarm 后端：${err?.message || 'Network error'}`);
    } finally {
      if (reqSeq === refreshSeq) refreshInFlight = false;
    }
  }

  // ==========================================================================
  // 1v1 Worker Inspector Drawer (with Real-Time Worker Stream SSE)
  // ==========================================================================

  function stopWorkerStream({ preserveRetry = false } = {}) {
    if (workerStreamReconnectTimer) {
      clearTimeout(workerStreamReconnectTimer);
      workerStreamReconnectTimer = null;
    }
    if (!preserveRetry) {
      workerStreamRetryAttempt = 0;
    }
    if (workerStreamPollTimer) {
      clearInterval(workerStreamPollTimer);
      workerStreamPollTimer = null;
    }
    if (workerStreamReader) {
      const r = workerStreamReader;
      workerStreamReader = null;
      try { Promise.resolve(r.cancel?.()).catch(() => {}); } catch { /* ignore */ }
    }
    if (workerStreamAbort) {
      try { workerStreamAbort.abort(); } catch { /* ignore */ }
      workerStreamAbort = null;
    }
    workerStreamKey = '';
  }

  function closeInspector() {
    inspectorTarget = null;
    inspectorLastEntriesSig = '';
    stopWorkerStream();
    qs('#inspector-drawer')?.classList.add('hidden');
  }

  function ensureInspectorContainers(body) {
    let entriesEl = body.querySelector?.('.ins-entries');
    let streamEl = body.querySelector?.('.ins-stream');
    if (!entriesEl || !streamEl) {
      body.innerHTML = '<div class="ins-entries"></div><div class="ins-stream"></div>';
      entriesEl = body.querySelector?.('.ins-entries');
      streamEl = body.querySelector?.('.ins-stream');
    }
    return { entriesEl, streamEl };
  }

  function buildInspectorStreamHtml(stream, member) {
    const isWorking = Boolean(
      member &&
      !member.killed &&
      !member.paused &&
      member.status === 'working',
    );
    if (!isWorking || !stream || (!stream.content && !stream.reasoning)) return '';
    const tokCount = Number(stream.streamedTokens) || 0;
    const tokBadge = tokCount > 0 ? ` · ~${tokCount.toLocaleString()} tok` : '';
    const modelLabel = stream.model || member?.model || '';
    return `<div class="log-entry streaming"><div class="muted-label">${escapeHtml(t('inspector.streaming'))} (${escapeHtml(modelLabel)})${escapeHtml(tokBadge)}…</div>${stream.reasoning ? `<div class="log-reasoning">${escapeHtml(stream.reasoning)}</div>` : ''}<div class="msg-body">${formatBodyHtml(stream.content || '')}</div></div>`;
  }

  function renderInspectorStreamOnly(stream, memberLike) {
    if (!inspectorTarget) return;
    const body = qs('#ins-body');
    if (!body) return;
    const wasAtBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
    const { entriesEl, streamEl } = ensureInspectorContainers(body);
    if (!streamEl) return;
    const html = buildInspectorStreamHtml(stream, memberLike);
    if (streamEl.innerHTML !== html) {
      streamEl.innerHTML = html;
      if (html && entriesEl && entriesEl.dataset.empty === '1') {
        entriesEl.innerHTML = '';
        entriesEl.dataset.empty = '0';
      }
      if (wasAtBottom) {
        body.scrollTop = body.scrollHeight;
      }
    }
  }

  function startWorkerStreamFallbackPoll(name) {
    if (workerStreamPollTimer) return;
    workerStreamPollTimer = setInterval(() => {
      if (inspectorTarget !== name) {
        stopWorkerStream();
        return;
      }
      const m = currentSnap?.members?.find((x) => x.name === name);
      if (m && m.status === 'working' && !m.killed && !m.paused) {
        refreshInspector();
      }
    }, 400);
  }

  function scheduleWorkerStreamReconnect(name) {
    if (inspectorTarget !== name || workerStreamReconnectTimer) return;
    startWorkerStreamFallbackPoll(name);
    const delayMs = Math.min(30000, 1000 * (2 ** workerStreamRetryAttempt));
    workerStreamRetryAttempt = Math.min(workerStreamRetryAttempt + 1, 6);
    workerStreamReconnectTimer = setTimeout(() => {
      workerStreamReconnectTimer = null;
      if (inspectorTarget === name) {
        connectWorkerStream(name, { isRetry: true });
      }
    }, delayMs);
  }

  async function connectWorkerStream(name, { isRetry = false } = {}) {
    if (!name || inspectorTarget !== name) return;
    const key = `${activeConvId}::${name}`;
    if (workerStreamAbort && workerStreamKey === key) return;
    stopWorkerStream({ preserveRetry: isRetry });
    if (typeof AbortController !== 'function' || typeof TextDecoder !== 'function') {
      startWorkerStreamFallbackPoll(name);
      return;
    }
    workerStreamKey = key;
    const ac = new AbortController();
    workerStreamAbort = ac;
    const url = `/api/worker/stream?conversationId=${encodeURIComponent(activeConvId)}&name=${encodeURIComponent(name)}`;
    try {
      const resp = await apiFetch(url, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        signal: ac.signal,
      });
      if (!resp?.ok || !resp.body || typeof resp.body.getReader !== 'function') {
        if (workerStreamAbort === ac) workerStreamAbort = null;
        if (inspectorTarget === name) scheduleWorkerStreamReconnect(name);
        return;
      }
      workerStreamRetryAttempt = 0;
      if (workerStreamPollTimer) {
        clearInterval(workerStreamPollTimer);
        workerStreamPollTimer = null;
      }
      const reader = resp.body.getReader();
      workerStreamReader = reader;
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      while (!ac.signal.aborted && inspectorTarget === name) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split('\n\n');
        buf = frames.pop() || '';
        for (const frame of frames) {
          let eventName = 'message';
          const dataLines = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          try {
            const evData = JSON.parse(dataLines.join('\n'));
            if (inspectorTarget !== name) break;
            if (eventName === 'stream') {
              const subEl = qs('#ins-sub');
              if (subEl && (evData.model || evData.status)) {
                const effLabel = evData.reasoningEffort && evData.reasoningEffort !== 'auto' ? ` (${evData.reasoningEffort})` : '';
                subEl.textContent = `${evData.model || ''}${effLabel} · ${statusLabel(evData.status, evData.paused)}`;
              }
              renderInspectorStreamOnly(evData.stream, {
                status: evData.status,
                paused: evData.paused,
                killed: evData.status === 'killed',
                model: evData.model,
              });
            } else if (eventName === 'log_changed') {
              refreshInspector();
            }
          } catch {
            // ignore malformed frame
          }
        }
      }
      if (workerStreamReader === reader) workerStreamReader = null;
      if (!ac.signal.aborted && inspectorTarget === name) {
        if (workerStreamAbort === ac) workerStreamAbort = null;
        scheduleWorkerStreamReconnect(name);
      }
    } catch {
      if (workerStreamAbort === ac) workerStreamAbort = null;
      if (!ac.signal.aborted && inspectorTarget === name) {
        scheduleWorkerStreamReconnect(name);
      }
    }
  }

  function openInspector(name) {
    if (!name) return;
    const switched = inspectorTarget !== name;
    inspectorTarget = name;
    if (switched) inspectorLastEntriesSig = '';
    qs('#inspector-drawer')?.classList.remove('hidden');
    refreshInspector();
    connectWorkerStream(name);
  }

  async function refreshInspector() {
    const targetName = inspectorTarget;
    if (!targetName) return;
    try {
      const resp = await apiFetch(`/api/worker?conversationId=${encodeURIComponent(activeConvId)}&name=${encodeURIComponent(targetName)}&offset=-120&limit=120`);
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok || inspectorTarget !== targetName) return;
      const body = qs('#ins-body');
      if (!body) return;
      const wasAtBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
      const m = data.member;
      qs('#ins-avatar').innerHTML = avatarFor(m || { name: data.name, role: 'worker' }, 32, true);
      qs('#ins-title').textContent = `@${data.name}`;
      const effLabel = m?.reasoningEffort && m.reasoningEffort !== 'auto' ? ` (${m.reasoningEffort})` : '';
      qs('#ins-sub').textContent = m ? `${m.model || ''}${effLabel} · ${statusLabel(m.status, m.paused)}` : '';

      const metaEl = qs('#ins-meta');
      if (metaEl && m) {
        metaEl.classList.remove('hidden');
        const tok = Number(m.tokens?.total) || 0;
        const cost = Number(m.tokens?.cost_usd) || 0;
        const capTok = Number(m.max_tokens) > 0 ? `/${Number(m.max_tokens).toLocaleString()}` : '';
        metaEl.textContent = `${roleLabel(m.role)} · ${t('members.steps')}: ${m.steps || 0} · ${tok.toLocaleString()}${capTok} tok${cost > 0 ? ` · $${cost.toFixed(4)}` : ''}`;
      }

      const entries = data.entries || [];
      const lastEnt = entries[entries.length - 1];
      const entriesSig = `${activeConvId}|${targetName}|${lang}|${data.total || 0}|${entries.length}|${lastEnt?.ts || ''}|${lastEnt?.type || ''}|${lastEnt?.role || ''}`;
      const streamHtml = buildInspectorStreamHtml(data.stream, data.member);

      if (typeof body.querySelector === 'function') {
        const { entriesEl, streamEl } = ensureInspectorContainers(body);
        if (entriesEl && entriesSig !== inspectorLastEntriesSig) {
          inspectorLastEntriesSig = entriesSig;
          const entriesHtml = entries
            .map((e) => {
              if (e.type === 'tool') {
                return `<div class="log-entry tool"><strong>${escapeHtml(e.tool)}</strong> ${e.ok ? '✓' : `ERR: ${escapeHtml(e.error || '')}`}<div class="muted-label">${escapeHtml(typeof e.args === 'string' ? e.args : JSON.stringify(e.args))}</div></div>`;
              }
              if (e.type === 'error') {
                return `<div class="log-entry error"><strong>${escapeHtml(e.code || 'ERROR')}</strong>: ${escapeHtml(e.message)}</div>`;
              }
              if (e.type === 'system') {
                return `<div class="log-entry muted-label"><em>${escapeHtml(e.event)}</em></div>`;
              }
              if (e.role === 'tool') return '';
              const reasoning = e.reasoning_content
                ? `<details class="log-reasoning"><summary>${escapeHtml(t('inspector.reasoning'))}</summary>${escapeHtml(e.reasoning_content)}</details>`
                : '';
              const contentHtml = e.content
                ? formatBodyHtml(e.content)
                : (e.tool_calls ? `<span class="muted-label">[${e.tool_calls.length} tool call(s)]</span>` : '');
              return `<div class="log-entry"><div class="muted-label">${escapeHtml(e.role)}</div>${reasoning}<div class="msg-body">${contentHtml}</div></div>`;
            })
            .filter(Boolean)
            .join('');
          if (entriesHtml) {
            entriesEl.innerHTML = entriesHtml;
            entriesEl.dataset.empty = '0';
          } else if (!streamHtml) {
            entriesEl.innerHTML = `<div class="muted-label" style="text-align:center;padding:24px;">${escapeHtml(t('inspector.empty'))}</div>`;
            entriesEl.dataset.empty = '1';
          } else {
            entriesEl.innerHTML = '';
            entriesEl.dataset.empty = '0';
          }
        }
        if (streamEl && streamEl.innerHTML !== streamHtml) {
          streamEl.innerHTML = streamHtml;
        }
      } else {
        const entriesHtml = entries
          .map((e) => {
            if (e.type === 'tool') {
              return `<div class="log-entry tool"><strong>${escapeHtml(e.tool)}</strong> ${e.ok ? '✓' : `ERR: ${escapeHtml(e.error || '')}`}<div class="muted-label">${escapeHtml(typeof e.args === 'string' ? e.args : JSON.stringify(e.args))}</div></div>`;
            }
            if (e.type === 'error') {
              return `<div class="log-entry error"><strong>${escapeHtml(e.code || 'ERROR')}</strong>: ${escapeHtml(e.message)}</div>`;
            }
            if (e.type === 'system') {
              return `<div class="log-entry muted-label"><em>${escapeHtml(e.event)}</em></div>`;
            }
            if (e.role === 'tool') return '';
            const reasoning = e.reasoning_content
              ? `<details class="log-reasoning"><summary>${escapeHtml(t('inspector.reasoning'))}</summary>${escapeHtml(e.reasoning_content)}</details>`
              : '';
            const contentHtml = e.content
              ? formatBodyHtml(e.content)
              : (e.tool_calls ? `<span class="muted-label">[${e.tool_calls.length} tool call(s)]</span>` : '');
            return `<div class="log-entry"><div class="muted-label">${escapeHtml(e.role)}</div>${reasoning}<div class="msg-body">${contentHtml}</div></div>`;
          })
          .filter(Boolean)
          .join('');
        body.innerHTML = (entriesHtml + streamHtml) || `<div class="muted-label" style="text-align:center;padding:24px;">${escapeHtml(t('inspector.empty'))}</div>`;
      }
      if (wasAtBottom) {
        body.scrollTop = body.scrollHeight;
      }
    } catch {
      // ignore transient poll error
    }
  }

  // ==========================================================================
  // Settings Modal: Models & Providers
  // ==========================================================================

  function isCatalogItemDefault(item, data) {
    if (!data) return false;
    if (data.activeProvider) {
      return item.providerKey === data.activeProvider && item.model === data.defaultModel;
    }
    return item.model === data.defaultModel;
  }

  function renderModelsCatalog() {
    if (!lastModelsData) return;

    const providers = Array.isArray(lastModelsData.providers) ? lastModelsData.providers : [];
    const activeProv = providers.find((p) => p.key === lastModelsData.activeProvider) || providers[0];
    const sourceList = Array.isArray(lastModelsData.activeModels)
      ? lastModelsData.activeModels
      : (Array.isArray(lastModelsData.catalog) ? lastModelsData.catalog : []);

    qs('#models-active-provider-name').textContent = activeProv ? activeProv.name : (lastModelsData.activeProvider || t('settings.unconfigured'));
    qs('#models-active-provider-url').textContent = activeProv ? activeProv.baseUrl : '';
    qs('#models-count-badge').textContent = t('settings.modelsCount', { n: sourceList.length });

    const effortVal = lastModelsData.reasoningEffort || 'auto';
    const effortSel = qs('#reasoning-effort-select');
    if (effortSel && [...effortSel.options].some((o) => o.value === effortVal)) {
      effortSel.value = effortVal;
    } else if (effortSel) {
      effortSel.value = 'auto';
    }

    const activeErr = lastModelsData.activeProvider && lastModelsData.gatewayErrors?.[lastModelsData.activeProvider];
    const errBanner = qs('#models-error-banner');
    if (errBanner) {
      if (activeErr) {
        errBanner.textContent = `${t('settings.fetchFail')}${activeErr}`;
        errBanner.classList.remove('hidden');
      } else {
        errBanner.classList.add('hidden');
        errBanner.textContent = '';
      }
    }

    const filter = (qs('#models-search')?.value || '').trim().toLowerCase();
    const items = sourceList.filter((item) => {
      if (!filter) return true;
      return `${item.displayName || ''} ${item.model || ''} ${item.id || ''}`.toLowerCase().includes(filter);
    });

    if (items.length === 0) {
      qs('#models-catalog').innerHTML = `<div class="muted-label" style="padding:16px;text-align:center;">${escapeHtml(t(sourceList.length === 0 ? 'settings.noModels' : 'settings.noMatchModels'))}</div>`;
      return;
    }

    const ordered = pinDefaultFirst(items, (item) => isCatalogItemDefault(item, lastModelsData));
    qs('#models-catalog').innerHTML = ordered
      .map((item) => {
        const modelId = item.model || item.id;
        const provKey = item.providerKey || lastModelsData.activeProvider || '';
        const isDef = isCatalogItemDefault(item, lastModelsData);
        const testKey = `${provKey}::${modelId}`;
        const testState = modelTestResults[testKey];
        let testHtml = '';
        if (testState) {
          if (testState.pending) {
            testHtml = `<span class="model-test-status pending">${escapeHtml(t('settings.testing'))}</span>`;
          } else if (testState.ok) {
            testHtml = `<span class="model-test-status ok" title="${escapeHtml(testState.reply || 'OK')}">OK · ${escapeHtml(testState.durationMs)}ms</span>`;
          } else {
            testHtml = `<span class="model-test-status err" title="${escapeHtml(testState.error || 'Error')}">${escapeHtml(testState.error || 'Error')}</span>`;
          }
        }
        return `<div class="model-row ${isDef ? 'is-default' : ''}">
          <div class="model-row-info">
            <div class="model-row-title">
              <span>${escapeHtml(item.displayName || modelId)}</span>
              ${isDef ? `<span class="badge-pill badge-default">${escapeHtml(t('settings.currentDefault'))}</span>` : ''}
            </div>
            <div class="model-row-id">${escapeHtml(modelId)}</div>
          </div>
          <div class="model-row-actions">
            ${testHtml}
            ${!isDef ? `<button type="button" class="btn-ghost xs btn-use-default" data-model="${escapeHtml(modelId)}" data-prov="${escapeHtml(provKey)}">${escapeHtml(t('settings.setDefault'))}</button>` : ''}
            <button type="button" class="btn-ghost xs btn-test-model" data-model="${escapeHtml(modelId)}" data-prov="${escapeHtml(provKey)}" ${testState?.pending ? 'disabled' : ''}>${escapeHtml(t('settings.test'))}</button>
          </div>
        </div>`;
      })
      .join('');
  }

  function formatAuthTag(p) {
    if (p.authType === 'env' && p.envVar) return t('provider.authEnv', { v: p.envVar });
    if (p.authType === 'api_key') return t('provider.authKey');
    return t('provider.authNone');
  }

  function gatewaySvgIcon() {
    return '<svg width="18" height="18" aria-hidden="true"><use href="#osw-ic-gateway"/></svg>';
  }

  function applyDefaultModelState(res, fallbackModel, fallbackProv) {
    const nextProv = res?.activeProvider || fallbackProv || lastModelsData?.activeProvider || currentSnap?.activeProvider;
    const nextModel = res?.defaultModel || fallbackModel;
    const nextProfile = res?.defaultProfile || nextModel;
    if (lastModelsData) {
      lastModelsData.activeProvider = nextProv;
      lastModelsData.defaultModel = nextModel;
      lastModelsData.defaultProfile = nextProfile;
      if (Array.isArray(lastModelsData.activeModels)) {
        lastModelsData.activeModels = lastModelsData.activeModels.map((m) => ({
          ...m,
          isDefault: m.providerKey === nextProv && m.model === nextModel,
        }));
      }
    }
    if (currentSnap) {
      currentSnap.activeProvider = nextProv;
      currentSnap.defaultModel = nextModel;
      currentSnap.defaultProfile = nextProfile;
      lastPickerSig = '';
      renderModelPicker(currentSnap);
    }
    return nextModel;
  }

  function bindModalDismiss(modalSel, closeBtnSels, closeFn) {
    closeBtnSels.forEach((sel) => qs(sel)?.addEventListener('click', closeFn));
    qs(modalSel)?.addEventListener('click', (e) => {
      if (e.target === qs(modalSel)) closeFn();
    });
  }

  function renderProvidersList() {
    const listEl = qs('#providers-list');
    if (!listEl) return;
    const providers = Array.isArray(lastModelsData?.providers)
      ? lastModelsData.providers
      : (Array.isArray(currentSnap?.providers) ? currentSnap.providers : []);
    const activeKey = lastModelsData?.activeProvider || currentSnap?.activeProvider || '';

    if (providers.length === 0) {
      listEl.innerHTML = `<div class="muted-label" style="padding:16px;text-align:center;">${escapeHtml(t('settings.noProviders'))}</div>`;
      return;
    }

    listEl.innerHTML = providers
      .map((p) => {
        const isActive = p.key === activeKey;
        const st = providerStatuses[p.key];
        let statusCls = '';
        let statusText = providerStatusLoading ? t('provider.checking') : t('provider.unchecked');
        let statusTitle = '';
        if (st?.pending) {
          statusText = t('provider.checking');
        } else if (st) {
          if (st.ok) {
            statusCls = 'ok';
            statusText = t('provider.connected', { n: st.modelCount, ms: st.durationMs });
          } else {
            statusCls = 'err';
            statusText = t('provider.failed', { err: st.error || 'Error' });
            statusTitle = st.error || '';
          }
        }
        return `<div class="provider-row ${isActive ? 'is-active' : ''}" data-provider-key="${escapeHtml(p.key)}">
          <div class="provider-left">
            <div class="provider-icon">${gatewaySvgIcon()}</div>
            <div class="provider-meta">
              <div class="provider-name-line">
                <span class="provider-name">${escapeHtml(p.name)}</span>
                ${isActive ? `<span class="badge-pill badge-active">${escapeHtml(t('picker.current'))}</span>` : ''}
              </div>
              <div class="provider-sub-line">
                <span class="provider-url">${escapeHtml(p.baseUrl)}</span>
                <span class="auth-tag">${escapeHtml(formatAuthTag(p))}</span>
              </div>
            </div>
          </div>
          <div class="provider-right">
            <span class="prov-status ${statusCls}" data-prov-status="${escapeHtml(p.key)}" title="${escapeHtml(statusTitle)}">${escapeHtml(statusText)}</span>
            <button type="button" class="menu-dots-btn" data-prov-menu="${escapeHtml(p.key)}" aria-haspopup="menu" aria-expanded="false" aria-label="···">•••</button>
          </div>
        </div>`;
      })
      .join('');
  }

  async function loadProvidersStatus() {
    providerStatusLoading = true;
    renderProvidersList();
    try {
      const resp = await apiFetch('/api/providers/status');
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok && data.statuses) {
        providerStatuses = data.statuses;
      } else if (!resp.ok) {
        toast(`HTTP ${resp.status}: ${data?.error || resp.statusText}`);
      }
    } catch {
      // ignore
    } finally {
      providerStatusLoading = false;
      renderProvidersList();
    }
  }

  async function loadModelsModal(force = false) {
    const discoverBtn = qs('#btn-discover');
    if (discoverBtn) discoverBtn.disabled = true;
    try {
      const resp = await apiFetch(`/api/models?force=${force ? '1' : '0'}`);
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${resp.status} ${resp.statusText || 'Failed'}`);
      }
      lastModelsData = data;
      renderModelsCatalog();
      renderProvidersList();
    } catch (err) {
      toast(err.message || 'Load failed');
    } finally {
      if (discoverBtn) discoverBtn.disabled = false;
    }
  }

  function setSettingsTab(tab) {
    activeSettingsTab = tab === 'providers' ? 'providers' : 'models';
    qsa('[data-settings-tab]').forEach((btn) => {
      const isAct = btn.dataset.settingsTab === activeSettingsTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
    qs('#settings-panel-models')?.classList.toggle('hidden', activeSettingsTab !== 'models');
    qs('#settings-panel-providers')?.classList.toggle('hidden', activeSettingsTab !== 'providers');
    closeProviderContextMenu();
    if (activeSettingsTab === 'providers') {
      renderProvidersList();
      loadProvidersStatus();
    }
  }

  function openSettingsModal(tab = 'models', forceRefresh = true) {
    // Immediately seed modal state from currentSnap so it NEVER opens blank "— 0"
    if (currentSnap && (!lastModelsData || (lastModelsData.activeModels || []).length === 0)) {
      const avail = Array.isArray(currentSnap.availableModels) ? currentSnap.availableModels : [];
      lastModelsData = {
        schemaVersion: 2,
        activeProvider: currentSnap.activeProvider || '',
        defaultProfile: currentSnap.defaultProfile || currentSnap.defaultModel || '',
        defaultModel: currentSnap.defaultModel || '',
        reasoningEffort: currentSnap.reasoningEffort || 'auto',
        providers: Array.isArray(currentSnap.providers) ? currentSnap.providers : [],
        activeModels: avail,
        catalog: avail,
        gatewayErrors: {},
      };
    }
    qs('#models-modal')?.classList.remove('hidden');
    if (lastModelsData) {
      renderModelsCatalog();
      renderProvidersList();
    }
    setSettingsTab(tab);
    loadModelsModal(forceRefresh);
  }

  function closeSettingsModal() {
    closeProviderContextMenu();
    qs('#models-modal')?.classList.add('hidden');
  }

  function closeProviderContextMenu() {
    const menu = qs('#provider-context-menu');
    if (menu && !menu.classList.contains('hidden')) {
      menu.classList.add('hidden');
    }
    const deleteItem = menu?.querySelector('[data-ctx-action="delete"]');
    if (deleteItem) {
      deleteItem.textContent = t('common.delete');
      deleteProvConfirmKey = null;
    }
    qsa('[data-prov-menu]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    contextMenuTargetKey = null;
  }

  function openProviderContextMenu(btn, key) {
    const menu = qs('#provider-context-menu');
    const providers = Array.isArray(lastModelsData?.providers) ? lastModelsData.providers : [];
    const activeKey = lastModelsData?.activeProvider || currentSnap?.activeProvider || '';

    const setActiveItem = menu.querySelector('[data-ctx-action="setActive"]');
    const deleteItem = menu.querySelector('[data-ctx-action="delete"]');
    if (setActiveItem) setActiveItem.disabled = key === activeKey;
    if (deleteItem) deleteItem.disabled = providers.length <= 1;

    contextMenuTargetKey = key;
    qsa('[data-prov-menu]').forEach((b) => b.setAttribute('aria-expanded', String(b === btn)));

    menu.classList.remove('hidden');
    const rect = btn.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - menuRect.width - 8, rect.right - menuRect.width));
    const top = Math.min(window.innerHeight - menuRect.height - 8, rect.bottom + 6);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function syncEditorAuthUI() {
    const authType = qs('#pe-auth-type').value;
    const body = qs('#pe-auth-body');
    const envWrap = qs('#pe-env-wrap');
    const keyWrap = qs('#pe-apikey-wrap');

    if (authType === 'none') {
      body.classList.add('hidden');
      envWrap.classList.add('hidden');
      keyWrap.classList.add('hidden');
      return;
    }
    body.classList.remove('hidden');
    if (authType === 'env') {
      envWrap.classList.remove('hidden');
      keyWrap.classList.add('hidden');
    } else {
      envWrap.classList.add('hidden');
      keyWrap.classList.remove('hidden');
      const keepExisting = Boolean(editingProviderKey && editingHasApiKey && editingOrigAuthType === 'api_key');
      qs('#pe-api-key').placeholder = keepExisting ? t('pe.apiKeyKeep') : 'sk-...';
    }
  }

  function openProviderEditor(provider = null) {
    closeProviderContextMenu();
    const isEdit = Boolean(provider);
    editingProviderKey = isEdit ? provider.key : null;
    editingHasApiKey = Boolean(provider?.hasApiKey);
    editingOrigAuthType = provider?.authType || 'none';

    const activeKey = lastModelsData?.activeProvider || currentSnap?.activeProvider || '';
    qs('#pe-title').textContent = isEdit ? t('pe.editTitle') : t('pe.addTitle');
    qs('#pe-name').value = provider?.name || '';
    qs('#pe-baseurl').value = provider?.baseUrl || '';
    qs('#pe-auth-type').value = provider?.authType || 'none';
    qs('#pe-env-var').value = provider?.envVar || '';
    qs('#pe-api-key').value = '';
    qs('#pe-api-key').type = 'password';
    qs('#pe-set-active').checked = isEdit ? provider.key === activeKey : true;

    const errEl = qs('#pe-error');
    errEl.classList.add('hidden');
    errEl.textContent = '';

    syncEditorAuthUI();
    qs('#provider-editor-modal').classList.remove('hidden');
    setTimeout(() => qs('#pe-name').focus(), 20);
  }

  function closeProviderEditor() {
    qs('#provider-editor-modal')?.classList.add('hidden');
    const keyInput = qs('#pe-api-key');
    if (keyInput) {
      keyInput.value = '';
      keyInput.type = 'password';
    }
    editingProviderKey = null;
    editingHasApiKey = false;
    editingOrigAuthType = 'none';
  }

  // ==========================================================================
  // Event Listeners
  // ==========================================================================

  // Theme toggle (dark <-> light, persisted locally)
  qs('#btn-theme')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { window.localStorage?.setItem('open-swarm-theme', next); } catch { /* ignore */ }
    if (hostThemeObserver) {
      hostThemeObserver.disconnect();
      hostThemeObserver = null;
    }
    applyTheme(next);
    lastGraphSig = '';
    if (currentSnap && activeTab === 'graph') renderGraph(currentSnap);
    toast(t(next === 'dark' ? 'header.themeDark' : 'header.themeLight'));
  });

  // Delete Swarm Confirmation Modal events
  qs('#del-swarm-force')?.addEventListener('change', (e) => {
    const confirmBtn = qs('#del-swarm-confirm');
    if (confirmBtn && pendingDeleteSwarm && (Number(pendingDeleteSwarm.activeCount) || 0) > 0) {
      confirmBtn.disabled = !e.target.checked;
    }
  });
  bindModalDismiss('#delete-swarm-modal', ['#del-swarm-cancel', '#del-swarm-close'], closeDeleteSwarmModal);
  qs('#del-swarm-confirm')?.addEventListener('click', confirmDeleteSwarm);

  // Language toggle (pure zh <-> en)
  qs('#btn-lang')?.addEventListener('click', () => {
    lang = lang === 'zh' ? 'en' : 'zh';
    try { window.localStorage?.setItem('open-swarm-lang', lang); } catch { /* ignore */ }
    applyI18n();
  const hubEmblemEl = qs('#hub-emblem');
  if (hubEmblemEl && window.OpenSwarmAvatar?.avatarSvg) {
    hubEmblemEl.innerHTML = window.OpenSwarmAvatar.avatarSvg('coordinator', { role: 'coordinator', size: 38, badge: false });
  }
    resetRenderSigs();
    if (currentSnap) renderAll(currentSnap);
    if (lastModelsData) {
      renderModelsCatalog();
      renderProvidersList();
    }
    renderSwitcherList();
  });

  // Hub & Switcher
  qs('#btn-swarms-home')?.addEventListener('click', () => {
    if (forceHubView && currentSnap && currentSnap.swarm) {
      forceHubView = false;
      resetRenderSigs();
      renderAll(currentSnap);
    } else {
      enterHubView();
    }
  });
  qs('#btn-hub-return')?.addEventListener('click', () => {
    forceHubView = false;
    resetRenderSigs();
    if (currentSnap && currentSnap.swarm) renderAll(currentSnap);
  });

  qs('#btn-swarm-switcher')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = qs('#swarm-switcher-popover');
    if (!pop) return;
    const opening = pop.classList.contains('hidden');
    closeAllPopovers();
    if (opening) {
      pop.classList.remove('hidden');
      qs('#btn-swarm-switcher')?.setAttribute('aria-expanded', 'true');
      renderSwitcherList();
      fetchSwarmsList();
      qs('#switcher-search')?.focus();
    }
  });
  qs('#swarm-switcher-popover')?.addEventListener('click', (e) => e.stopPropagation());
  qs('#switcher-search')?.addEventListener('input', renderSwitcherList);
  qs('#switcher-new-btn')?.addEventListener('click', () => {
    closeAllPopovers();
    openAddWorkerModal(true);
  });
  qs('#switcher-list')?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('.btn-del-swarm');
    if (delBtn) {
      e.stopPropagation();
      handleDeleteSwarmClick(delBtn.dataset.delSwarm, delBtn);
      return;
    }
    const item = e.target.closest('[data-switch-conv]');
    if (!item) return;
    switchToSwarm(item.dataset.switchConv);
  });

  // Main Tabs — ZERO-FLICKER: instant panel swap from local snapshot, zero forced network refetch!
  qsa('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!currentSnap || !currentSnap.swarm) {
        qs('#app')?.classList.add('in-hub', 'no-swarm');
        qs('#empty-state')?.classList.remove('hidden');
        qsa('.tab-panel').forEach((p) => p.classList.add('hidden'));
        toast(t('hub.pickFirst'));
        return;
      }
      const nextTab = btn.dataset.tab;
      activeTab = nextTab;
      forceHubView = false;
      qsa('.tab').forEach((tb) => {
        const isAct = tb === btn;
        tb.classList.toggle('active', isAct);
        tb.setAttribute('aria-selected', String(isAct));
      });
      qs('#app')?.classList.remove('in-hub', 'no-swarm');
      qs('#empty-state')?.classList.add('hidden');
      qsa('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${activeTab}`));
      if (activeTab === 'overview') renderOverview(currentSnap);
      if (activeTab === 'feed') renderBoard(currentSnap);
      if (activeTab === 'members') renderMembers(currentSnap);
      if (activeTab === 'graph') renderGraph(currentSnap);
      if (activeTab === 'raw') {
        lastRawSig = '';
        renderRaw(currentSnap);
        if (!currentSnap.raw) refreshSwarm(true);
      }
    });
  });

  // Overview delegate clicks
  qs('#tab-overview')?.addEventListener('click', (e) => {
    const jump = e.target.closest('[data-jump-seq]');
    if (jump) {
      const seq = jump.dataset.jumpSeq;
      if (!/^\d+$/.test(String(seq || ''))) return;
      const feedTab = qs('.tab[data-tab="feed"]');
      if (feedTab) feedTab.click?.();
      setTimeout(() => {
        const target = qs(`#feed .msg[data-seq="${seq}"]`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.classList.add('flash');
          setTimeout(() => target.classList.remove('flash'), 1200);
        }
      }, 30);
      return;
    }
    const gotoTab = e.target.closest('[data-goto-tab]');
    if (gotoTab) {
      qs(`.tab[data-tab="${gotoTab.dataset.gotoTab}"]`)?.click?.();
      return;
    }
    const inspectBtn = e.target.closest('[data-inspect-member]');
    if (inspectBtn) openInspector(inspectBtn.dataset.inspectMember);
  });

  // Searchable Model Picker Popover
  qs('#model-picker-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = qs('#model-picker-popover');
    if (!pop) return;
    const opening = pop.classList.contains('hidden');
    closeAllPopovers();
    if (opening) {
      pop.classList.remove('hidden');
      qs('#model-picker-btn')?.setAttribute('aria-expanded', 'true');
      lastPickerSig = '';
      if (currentSnap) renderModelPicker(currentSnap);
      qs('#model-picker-search')?.focus();
    }
  });
  qs('#model-picker-popover')?.addEventListener('click', (e) => e.stopPropagation());
  qs('#model-picker-search')?.addEventListener('input', () => currentSnap && renderModelPicker(currentSnap));

  qs('#model-picker-list')?.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-pick-model]');
    if (!item || item.disabled) return;
    const spec = item.dataset.pickModel;
    const provKey = item.dataset.pickProv || currentSnap?.activeProvider || undefined;
    item.disabled = true;
    try {
      const res = await postControl({ action: 'setDefaultModel', model: spec, providerKey: provKey });
      const nextModel = applyDefaultModelState(res, spec, provKey);
      qs('#model-picker-popover')?.classList.add('hidden');
      qs('#model-picker-btn')?.setAttribute('aria-expanded', 'false');
      toast(t('toast.defaultModel', { m: nextModel }));
      lastEtag = '';
      refreshSwarm(true);
    } catch (err) {
      toast(err.message);
    } finally {
      item.disabled = false;
    }
  });

  document.addEventListener('click', (e) => {
    const mp = qs('#model-picker-popover');
    if (mp && !mp.classList.contains('hidden')) {
      mp.classList.add('hidden');
      qs('#model-picker-btn')?.setAttribute('aria-expanded', 'false');
    }
    const sp = qs('#swarm-switcher-popover');
    if (sp && !sp.classList.contains('hidden')) {
      sp.classList.add('hidden');
      qs('#btn-swarm-switcher')?.setAttribute('aria-expanded', 'false');
    }
    if (!e.target?.closest?.('#provider-context-menu') && !e.target?.closest?.('[data-prov-menu]')) {
      closeProviderContextMenu();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (qs('#delete-swarm-modal') && !qs('#delete-swarm-modal').classList.contains('hidden')) {
      closeDeleteSwarmModal();
      return;
    }
    if (!qs('#provider-editor-modal')?.classList.contains('hidden')) {
      closeProviderEditor();
      return;
    }
    if (!qs('#provider-context-menu')?.classList.contains('hidden')) {
      closeProviderContextMenu();
      return;
    }
    closeAllPopovers();
    if (!qs('#models-modal')?.classList.contains('hidden')) {
      closeSettingsModal();
      return;
    }
    if (qs('#diff-modal') && !qs('#diff-modal').classList.contains('hidden')) {
      qs('#diff-modal').classList.add('hidden');
      return;
    }
    if (qs('#add-worker-modal') && !qs('#add-worker-modal').classList.contains('hidden')) {
      qs('#add-worker-modal').classList.add('hidden');
      return;
    }
    if (!qs('#inspector-drawer')?.classList.contains('hidden')) {
      closeInspector();
    }
  });

  // Board filters & composer
  qs('#f-toggle')?.addEventListener('click', () => qs('#filters-panel')?.classList.toggle('hidden'));
  qs('#f-search')?.addEventListener('input', () => currentSnap && renderBoard(currentSnap));
  qs('#f-agent')?.addEventListener('change', () => currentSnap && renderBoard(currentSnap));
  qs('#f-mention')?.addEventListener('change', () => currentSnap && renderBoard(currentSnap));
  qs('#m-search')?.addEventListener('input', () => currentSnap && renderMembers(currentSnap));
  qs('#show-killed')?.addEventListener('change', () => currentSnap && renderMembers(currentSnap));
  qs('#g-hide-inactive')?.addEventListener('change', () => currentSnap && renderGraph(currentSnap));
  qs('#g-expand-all')?.addEventListener('change', () => currentSnap && renderGraph(currentSnap));

  qs('#channel-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.ch-tab');
    if (!btn) return;
    activeChannelFilter = btn.dataset.ch || '';
    if (currentSnap) renderBoard(currentSnap);
  });

  qs('#feed')?.addEventListener('click', (e) => {
    if (e.target.closest('.btn-load-earlier-msgs')) {
      boardRenderLimit += 200;
      lastFeedSig = '';
      if (currentSnap) renderBoard(currentSnap);
      return;
    }
    const expBtn = e.target.closest('[data-toggle-expand]');
    if (expBtn) {
      const seq = String(expBtn.dataset.toggleExpand);
      if (expandedMsgSeqs.has(seq)) expandedMsgSeqs.delete(seq);
      else expandedMsgSeqs.add(seq);
      lastFeedSig = '';
      if (currentSnap) renderBoard(currentSnap);
      return;
    }
    const inspectBtn = e.target.closest('[data-inspect-member]');
    if (inspectBtn) {
      openInspector(inspectBtn.dataset.inspectMember);
      return;
    }
    const btn = e.target.closest('[data-jump-seq]');
    if (!btn) return;
    const seq = btn.dataset.jumpSeq;
    if (!/^\d+$/.test(String(seq || ''))) return;
    const target = qs(`#feed .msg[data-seq="${seq}"]`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('flash');
      setTimeout(() => target.classList.remove('flash'), 1200);
    }
  });

  qs('#post-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = qs('#post-input');
    const text = input.value.trim();
    if (!text) return;
    try {
      await postControl({ action: 'postMessage', text, channel: activeChannelFilter || 'main' });
      input.value = '';
      refreshSwarm(true);
    } catch (err) {
      toast(err.message);
    }
  });

  // Lazy-populate worker model <select> options on first focus/pointerdown
  qs('#members-list')?.addEventListener('pointerdown', (e) => {
    const sel = e.target.closest?.('.worker-model-select');
    if (sel) hydrateWorkerModelSelect(sel);
  });
  qs('#members-list')?.addEventListener('focusin', (e) => {
    const sel = e.target.closest?.('.worker-model-select');
    if (sel) hydrateWorkerModelSelect(sel);
  });

  qs('#members-list')?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const sel = e.target.closest('.worker-model-select');
      if (sel && typeof sel.blur === 'function') sel.blur();
    }
  });

  qs('#members-list')?.addEventListener('change', async (e) => {
    const sel = e.target.closest('.worker-model-select');
    if (!sel) return;
    const prevModel = sel.dataset.prevModel || '';
    sel.disabled = true;
    try {
      await postControl({ action: 'switchWorkerModel', name: sel.dataset.worker, model: sel.value });
      sel.dataset.prevModel = sel.value;
      toast(t('toast.switched', { w: sel.dataset.worker, m: sel.value }));
      lastEtag = '';
      refreshSwarm(true);
    } catch (err) {
      if (prevModel) sel.value = prevModel;
      toast(err.message);
    } finally {
      sel.disabled = false;
      // R3 #7: release focus so polling refreshes resume immediately on Members tab
      if (typeof sel.blur === 'function') sel.blur();
    }
  });

  qs('#members-list')?.addEventListener('click', async (e) => {
    if (e.target.closest('.btn-load-more-members')) {
      membersRenderLimit += 50;
      lastMembersSig = '';
      if (currentSnap) renderMembers(currentSnap);
      return;
    }
    if (e.target.closest('.btn-show-all-members')) {
      membersRenderLimit = Math.max(membersRenderLimit, (currentSnap?.members?.length || 256) + 16);
      lastMembersSig = '';
      if (currentSnap) renderMembers(currentSnap);
      return;
    }
    const pauseBtn = e.target.closest('.btn-pause-resume');
    if (pauseBtn) {
      const workerName = pauseBtn.dataset.worker;
      const isPaused = pauseBtn.dataset.paused === '1';
      pauseBtn.disabled = true;
      try {
        await postControl({ action: isPaused ? 'resumeWorker' : 'pauseWorker', name: workerName });
        toast(t(isPaused ? 'toast.resumed' : 'toast.paused', { w: workerName }));
        lastEtag = '';
        refreshSwarm(true);
      } catch (err) {
        toast(err.message);
        pauseBtn.disabled = false;
      }
      return;
    }
    const diffBtn = e.target.closest('.btn-diff');
    if (diffBtn) {
      const workerName = diffBtn.dataset.worker;
      try {
        const res = await postControl({ action: 'diffWorker', name: workerName });
        const untrackedList = Array.isArray(res.untrackedFiles) ? res.untrackedFiles : [];
        const untrackedTag = untrackedList.length ? ` · ${untrackedList.length} untracked` : '';
        qs('#diff-title').textContent = `${t('diff.title')}: @${workerName}`;
        qs('#diff-sub').textContent = `${res.branch || ''} (${res.mode || ''}) · ${res.unmergedCommits || 0} commit(s)${res.dirty ? ' · dirty' : ''}${untrackedTag}`;
        qs('#diff-commits').textContent = Array.isArray(res.commits) && res.commits.length ? res.commits.join(' | ') : t('common.empty');
        const statParts = [];
        if (res.stat) statParts.push(res.stat);
        if (untrackedList.length) statParts.push(`Untracked:\n${untrackedList.map((f) => `?? ${f}`).join('\n')}`);
        qs('#diff-stat').textContent = statParts.join('\n\n') || t('common.empty');
        qs('#diff-patch').textContent = [res.diff, res.uncommittedDiff ? `\n--- uncommitted / untracked ---\n${res.uncommittedDiff}` : ''].filter(Boolean).join('\n') || t('common.empty');
        qs('#diff-modal').classList.remove('hidden');
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    const mergeBtn = e.target.closest('.btn-merge');
    if (mergeBtn) {
      const workerName = mergeBtn.dataset.worker;
      if (mergeConfirmTarget !== workerName) {
        mergeConfirmTarget = workerName;
        mergeBtn.classList.add('confirming');
        mergeBtn.textContent = t('members.mergeConfirm');
        clearTimeout(mergeConfirmTimer);
        mergeConfirmTimer = setTimeout(() => {
          mergeConfirmTarget = null;
          lastMembersSig = '';
          if (currentSnap) renderMembers(currentSnap);
        }, 4000);
        return;
      }
      mergeConfirmTarget = null;
      clearTimeout(mergeConfirmTimer);
      mergeBtn.disabled = true;
      try {
        const res = await postControl({ action: 'mergeWorker', name: workerName, strategy: 'merge', cleanup: true });
        if (res?.conflict) {
          toast(t('toast.mergeConflict', { files: (res.conflictedFiles || []).join(', ') || 'workspace' }));
          mergeBtn.disabled = false;
        } else if (res?.ok === false) {
          toast(t('toast.mergeFail', { err: res.error || 'Error' }));
          mergeBtn.disabled = false;
        } else if (res?.alreadyUpToDate) {
          toast(t('toast.mergeUpToDate', { w: workerName }));
        } else {
          toast(t('toast.merged', { w: workerName }));
        }
        lastEtag = '';
        refreshSwarm(true);
      } catch (err) {
        toast(err.message);
        mergeBtn.disabled = false;
      }
      return;
    }
    const ins = e.target.closest('.btn-inspect');
    if (ins) {
      openInspector(ins.dataset.worker);
      return;
    }
    const killBtn = e.target.closest('.btn-kill');
    if (killBtn) {
      const workerName = killBtn.dataset.worker;
      if (killConfirmTarget !== workerName) {
        killConfirmTarget = workerName;
        killBtn.classList.add('confirming');
        killBtn.textContent = t('members.killConfirm');
        clearTimeout(killConfirmTimer);
        killConfirmTimer = setTimeout(() => {
          killConfirmTarget = null;
          lastMembersSig = '';
          if (currentSnap) renderMembers(currentSnap);
        }, 4000);
        return;
      }
      killConfirmTarget = null;
      clearTimeout(killConfirmTimer);
      killBtn.disabled = true;
      try {
        await postControl({ action: 'killWorker', name: workerName });
        toast(t('toast.killed', { w: workerName }));
        lastEtag = '';
        refreshSwarm(true);
      } catch (err) {
        toast(err.message);
        killBtn.disabled = false;
      }
    }
  });

  qs('#ins-close')?.addEventListener('click', () => {
    closeInspector();
  });

  qs('#ins-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!inspectorTarget) return;
    const input = qs('#ins-input');
    const text = input.value.trim();
    if (!text) return;
    const prefixed = text.includes(`@${inspectorTarget}`) ? text : `@${inspectorTarget} ${text}`;
    const targetMem = currentSnap?.members?.find((m) => m.name === inspectorTarget);
    const chList = Array.isArray(targetMem?.channels) ? targetMem.channels.filter((c) => c && c !== '*') : [];
    const targetChannel = chList.length > 0 && !chList.includes('main') ? chList[0] : 'main';
    try {
      await postControl({ action: 'postMessage', text: prefixed, channel: targetChannel });
      input.value = '';
      lastEtag = '';
      refreshSwarm(true);
    } catch (err) {
      toast(err.message);
    }
  });

  qs('#recent-list')?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('.btn-del-swarm');
    if (delBtn) {
      e.stopPropagation();
      handleDeleteSwarmClick(delBtn.dataset.delSwarm, delBtn);
      return;
    }
    const row = e.target.closest('.recent-item');
    if (!row) return;
    switchToSwarm(row.dataset.conv);
  });

  // Graph & Replay
  qsa('[data-gview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      graphMode = btn.dataset.gview;
      qsa('[data-gview]').forEach((b) => b.classList.toggle('active', b === btn));
      if (currentSnap) renderGraph(currentSnap);
    });
  });

  qs('#graph-zoom-in')?.addEventListener('click', () => {
    window.OpenSwarmGraph?.zoomBy?.(qs('#graph-svg'), 1.25);
  });

  qs('#graph-zoom-out')?.addEventListener('click', () => {
    window.OpenSwarmGraph?.zoomBy?.(qs('#graph-svg'), 0.8);
  });

  qs('#graph-zoom-reset')?.addEventListener('click', () => {
    window.OpenSwarmGraph?.resetView?.(qs('#graph-svg'));
  });

  qs('#graph-show-all-btn')?.addEventListener('click', () => {
    const cb = qs('#g-hide-inactive');
    if (cb) cb.checked = false;
    lastGraphSig = '';
    if (currentSnap) renderGraph(currentSnap);
  });

  qs('#replay-slider')?.addEventListener('input', (e) => {
    clearInterval(replayTimer);
    replayTimer = null;
    if (qs('#replay-play')) qs('#replay-play').textContent = '▶';
    replayIndex = Number(e.target.value);
    if (currentSnap) renderGraph(currentSnap);
  });
  qs('#replay-live')?.addEventListener('click', () => {
    clearInterval(replayTimer);
    replayTimer = null;
    if (qs('#replay-play')) qs('#replay-play').textContent = '▶';
    replayIndex = -1;
    if (currentSnap) renderGraph(currentSnap);
  });
  qs('#replay-start')?.addEventListener('click', () => {
    if (!currentSnap || !currentSnap.messages.length) return;
    clearInterval(replayTimer);
    replayTimer = null;
    if (qs('#replay-play')) qs('#replay-play').textContent = '▶';
    replayIndex = 0;
    renderGraph(currentSnap);
  });
  qs('#replay-prev')?.addEventListener('click', () => {
    if (!currentSnap || !currentSnap.messages.length) return;
    if (replayIndex < 0) replayIndex = currentSnap.messages.length - 1;
    replayIndex = Math.max(0, replayIndex - 1);
    renderGraph(currentSnap);
  });
  qs('#replay-next')?.addEventListener('click', () => {
    if (!currentSnap || !currentSnap.messages.length) return;
    if (replayIndex < 0) return;
    replayIndex = Math.min(currentSnap.messages.length - 1, replayIndex + 1);
    renderGraph(currentSnap);
  });
  function getReplayIntervalMs() {
    return Math.max(100, Number(qs('#replay-speed')?.value) || 700);
  }

  function startReplayInterval() {
    clearInterval(replayTimer);
    replayTimer = setInterval(() => {
      if (!currentSnap || replayIndex >= currentSnap.messages.length - 1) {
        clearInterval(replayTimer);
        replayTimer = null;
        if (qs('#replay-play')) qs('#replay-play').textContent = '▶';
        return;
      }
      replayIndex++;
      renderGraph(currentSnap);
      if (replayIndex >= currentSnap.messages.length - 1) {
        clearInterval(replayTimer);
        replayTimer = null;
        if (qs('#replay-play')) qs('#replay-play').textContent = '▶';
      }
    }, getReplayIntervalMs());
  }

  qs('#replay-speed')?.addEventListener('change', (e) => {
    const sel = e.target;
    const label = sel?.options?.[sel.selectedIndex]?.textContent || `${getReplayIntervalMs()}ms`;
    if (replayTimer) {
      startReplayInterval();
    }
    toast(t('toast.replaySpeed', { s: label }));
  });

  qs('#replay-play')?.addEventListener('click', () => {
    if (replayTimer) {
      clearInterval(replayTimer);
      replayTimer = null;
      qs('#replay-play').textContent = '▶';
      return;
    }
    if (!currentSnap || !currentSnap.messages.length) return;
    if (replayIndex < 0 || replayIndex >= currentSnap.messages.length - 1) replayIndex = 0;
    qs('#replay-play').textContent = '⏸';
    renderGraph(currentSnap);
    startReplayInterval();
  });

  // Raw
  qsa('[data-raw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rawFile = btn.dataset.raw;
      lastRawSig = '';
      qsa('[data-raw]').forEach((b) => b.classList.toggle('active', b === btn));
      if (currentSnap) renderRaw(currentSnap);
      if (currentSnap && currentSnap.swarm && !currentSnap.raw) refreshSwarm(true);
    });
  });

  qs('#raw-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(qs('#raw-pre').textContent);
      toast(t('toast.copied'));
    } catch {
      toast(t('toast.copyFail'));
    }
  });

  // Settings Modal Events
  qs('#btn-models')?.addEventListener('click', () => openSettingsModal('models', true));
  bindModalDismiss('#models-modal', ['#models-close'], closeSettingsModal);

  qsa('[data-settings-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setSettingsTab(btn.dataset.settingsTab));
  });

  qs('#btn-discover')?.addEventListener('click', () => loadModelsModal(true));
  qs('#models-search')?.addEventListener('input', renderModelsCatalog);

  qs('#reasoning-effort-select')?.addEventListener('change', async (e) => {
    const effort = e.target.value;
    try {
      const res = await postControl({ action: 'setReasoningEffort', reasoningEffort: effort });
      const nextEffort = res?.reasoningEffort || effort;
      if (lastModelsData) lastModelsData.reasoningEffort = nextEffort;
      if (currentSnap) currentSnap.reasoningEffort = nextEffort;
      toast(`${t('settings.effort')}: ${nextEffort}`);
    } catch (err) {
      toast(err.message);
      renderModelsCatalog();
    }
  });

  qs('#models-catalog')?.addEventListener('click', async (e) => {
    const defBtn = e.target.closest('.btn-use-default');
    if (defBtn) {
      const modelId = defBtn.dataset.model;
      const provKey = defBtn.dataset.prov || lastModelsData?.activeProvider || undefined;
      try {
        const res = await postControl({ action: 'setDefaultModel', model: modelId, providerKey: provKey });
        const nextModel = applyDefaultModelState(res, modelId, provKey);
        renderModelsCatalog();
        toast(t('toast.defaultModel', { m: nextModel }));
        await loadModelsModal(false);
        await refreshSwarm(true);
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    const testBtn = e.target.closest('.btn-test-model');
    if (testBtn) {
      const modelId = testBtn.dataset.model;
      const provKey = testBtn.dataset.prov || lastModelsData?.activeProvider || '';
      const testKey = `${provKey}::${modelId}`;
      modelTestResults[testKey] = { pending: true };
      renderModelsCatalog();
      try {
        const res = await postControl({ action: 'testModel', model: modelId, providerKey: provKey || undefined });
        modelTestResults[testKey] = res;
        renderModelsCatalog();
        toast(res.ok ? `OK (${res.durationMs}ms): ${res.reply || 'OK'}` : `${res.error}`);
      } catch (err) {
        modelTestResults[testKey] = { ok: false, error: err.message };
        renderModelsCatalog();
        toast(err.message);
      }
    }
  });

  // Providers Tab & Context Menu
  qs('#btn-add-provider')?.addEventListener('click', () => openProviderEditor(null));
  qs('#settings-panel-providers')?.addEventListener('scroll', closeProviderContextMenu);

  qs('#providers-list')?.addEventListener('click', (e) => {
    const menuBtn = e.target.closest('[data-prov-menu]');
    if (!menuBtn) return;
    e.stopPropagation();
    const key = menuBtn.dataset.provMenu;
    if (contextMenuTargetKey === key && !qs('#provider-context-menu').classList.contains('hidden')) {
      closeProviderContextMenu();
      return;
    }
    openProviderContextMenu(menuBtn, key);
  });

  qs('#provider-context-menu')?.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-ctx-action]');
    if (!item || !contextMenuTargetKey) return;
    const action = item.dataset.ctxAction;
    const key = contextMenuTargetKey;
    const providers = Array.isArray(lastModelsData?.providers) ? lastModelsData.providers : [];
    const targetProv = providers.find((p) => p.key === key);

    if (action === 'delete') {
      if (providers.length <= 1) {
        closeProviderContextMenu();
        return;
      }
      if (deleteProvConfirmKey !== key) {
        deleteProvConfirmKey = key;
        item.textContent = t('provider.deleteConfirm');
        return;
      }
      closeProviderContextMenu();
      try {
        await postControl({ action: 'deleteProvider', key });
        delete providerStatuses[key];
        toast(`${t('common.delete')}: ${targetProv?.name || key}`);
        await loadModelsModal(true);
        loadProvidersStatus();
        await refreshSwarm(true);
      } catch (err) {
        toast(err.message);
      }
      return;
    }

    closeProviderContextMenu();

    if (action === 'setActive') {
      try {
        await postControl({ action: 'setActiveProvider', key });
        toast(`${t('provider.setActive')}: ${targetProv?.name || key}`);
        await loadModelsModal(true);
        await refreshSwarm(true);
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (action === 'edit') {
      if (targetProv) openProviderEditor(targetProv);
      return;
    }
    if (action === 'test') {
      providerStatuses[key] = { pending: true };
      renderProvidersList();
      try {
        const res = await postControl({ action: 'testProvider', key });
        providerStatuses[key] = res;
        renderProvidersList();
        toast(res.ok ? t('provider.connected', { n: res.modelCount, ms: res.durationMs }) : t('provider.failed', { err: res.error }));
      } catch (err) {
        providerStatuses[key] = { ok: false, error: err.message };
        renderProvidersList();
        toast(err.message);
      }
    }
  });

  // Provider Editor Events
  bindModalDismiss('#provider-editor-modal', ['#pe-close', '#pe-cancel'], closeProviderEditor);
  qs('#pe-auth-type')?.addEventListener('change', syncEditorAuthUI);
  qs('#pe-toggle-key')?.addEventListener('click', () => {
    const input = qs('#pe-api-key');
    input.type = input.type === 'password' ? 'text' : 'password';
  });

  qs('#provider-editor-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = qs('#pe-save');
    const errEl = qs('#pe-error');
    errEl.classList.add('hidden');
    errEl.textContent = '';

    const name = qs('#pe-name').value.trim();
    const baseUrl = qs('#pe-baseurl').value.trim();
    const authType = qs('#pe-auth-type').value;
    const setActive = qs('#pe-set-active').checked;

    if (!name) {
      errEl.textContent = lang === 'zh' ? '请输入提供商名称' : 'Provider name is required';
      errEl.classList.remove('hidden');
      qs('#pe-name').focus();
      return;
    }
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
      errEl.textContent = lang === 'zh' ? '基础 URL 必须以 http:// 或 https:// 开头' : 'Base URL must start with http:// or https://';
      errEl.classList.remove('hidden');
      qs('#pe-baseurl').focus();
      return;
    }

    const providerPayload = { name, baseUrl, authType, setActive };
    if (authType === 'env') {
      const envVar = qs('#pe-env-var').value.trim();
      if (!envVar || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar)) {
        errEl.textContent = lang === 'zh' ? '请输入有效的环境变量名（例如 OPENAI_API_KEY）' : 'Enter a valid env var name (e.g. OPENAI_API_KEY)';
        errEl.classList.remove('hidden');
        qs('#pe-env-var').focus();
        return;
      }
      providerPayload.envVar = envVar;
    } else if (authType === 'api_key') {
      const rawKey = qs('#pe-api-key').value.trim();
      const canKeepExisting = Boolean(editingProviderKey && editingHasApiKey && editingOrigAuthType === 'api_key');
      if (rawKey) {
        providerPayload.apiKey = rawKey;
      } else if (!canKeepExisting) {
        errEl.textContent = lang === 'zh' ? '请输入 API 密钥' : 'API key is required';
        errEl.classList.remove('hidden');
        qs('#pe-api-key').focus();
        return;
      }
    }

    saveBtn.disabled = true;
    saveBtn.textContent = t('common.saving');
    try {
      await postControl({
        action: 'upsertProvider',
        key: editingProviderKey || null,
        provider: providerPayload,
      });
      closeProviderEditor();
      toast(t('common.save'));
      await loadModelsModal(true);
      loadProvidersStatus();
      await refreshSwarm(true);
    } catch (err) {
      errEl.textContent = err.message || 'Save failed';
      errEl.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = t('common.save');
    }
  });

  // Add Worker / New Swarm modal
  let createModeForced = false;
  const openAddWorkerModal = (forceNew = false) => {
    createModeForced = Boolean(forceNew);
    const isNew = forceNew || !currentSnap || !currentSnap.swarm;
    qs('#aw-title').textContent = isNew ? t('aw.newTitle') : t('aw.addTitle');
    qs('#aw-swarm-fields').classList.toggle('hidden', !isNew);
    qs('#aw-error').classList.add('hidden');
    qs('#add-worker-modal').classList.remove('hidden');
    setTimeout(() => qs('#aw-name').focus(), 20);
  };
  const closeAddWorkerModal = () => qs('#add-worker-modal')?.classList.add('hidden');
  qs('#btn-add-worker')?.addEventListener('click', () => openAddWorkerModal(false));
  qs('#btn-empty-new-swarm')?.addEventListener('click', () => openAddWorkerModal(true));
  bindModalDismiss('#add-worker-modal', ['#aw-close', '#aw-cancel'], closeAddWorkerModal);
  bindModalDismiss('#diff-modal', ['#diff-close'], () => qs('#diff-modal')?.classList.add('hidden'));

  qs('#add-worker-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = qs('#aw-error');
    errEl.classList.add('hidden');
    const name = qs('#aw-name').value.trim();
    const brief = qs('#aw-brief').value.trim();
    const role = qs('#aw-role').value;
    const workspace = qs('#aw-workspace').value;
    const readonly = qs('#aw-readonly').checked;
    const channels = qs('#aw-channels').value.split(',').map((s) => s.trim()).filter((s) => s && s !== 'main');
    if (!name || !brief) {
      errEl.textContent = lang === 'zh' ? '请填写成员名称和任务简报' : 'Member name and brief are required';
      errEl.classList.remove('hidden');
      return;
    }
    const isNew = createModeForced || !currentSnap || !currentSnap.swarm;
    try {
      if (isNew) {
        const title = qs('#aw-swarm-title').value.trim();
        const wsRoot = qs('#aw-workspace-root').value.trim();
        await postControl({
          action: 'createSwarm',
          title: title || undefined,
          workspaceRoot: wsRoot || undefined,
          worker: { name, brief, role, workspace, readonly, channels: channels.length ? channels : undefined },
        });
      } else {
        await postControl({
          action: 'addWorker',
          name,
          brief,
          role,
          workspace,
          readonly,
          channels: channels.length ? channels : undefined,
        });
      }
      closeAddWorkerModal();
      forceHubView = false;
      qs('#aw-name').value = '';
      qs('#aw-brief').value = '';
      toast(t(isNew ? 'toast.swarmCreated' : 'toast.workerAdded', { w: name }));
      lastEtag = '';
      refreshSwarm(true);
    } catch (err) {
      errEl.textContent = err.message || 'Create failed';
      errEl.classList.remove('hidden');
    }
  });

  qs('#btn-new-channel')?.addEventListener('click', () => {
    qs('#channel-create-form')?.classList.toggle('hidden');
    qs('#ch-create-name')?.focus();
  });
  qs('#ch-create-cancel')?.addEventListener('click', () => {
    qs('#channel-create-form')?.classList.add('hidden');
  });
  qs('#channel-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ch = qs('#ch-create-name').value.trim();
    const topic = qs('#ch-create-topic').value.trim();
    if (!ch) return;
    try {
      await postControl({ action: 'channelOp', op: 'create', channel: ch, topic });
      qs('#ch-create-name').value = '';
      qs('#ch-create-topic').value = '';
      qs('#channel-create-form').classList.add('hidden');
      toast(t('toast.channelCreated', { c: ch }));
      lastEtag = '';
      refreshSwarm(true);
    } catch (err) {
      toast(err.message);
    }
  });

  // ==========================================================================
  // SSE Push with First-Packet Timeout & Polling Fallback
  // ==========================================================================

  function stopFallbackPoll() {
    if (sseFallbackPollTimer) {
      clearInterval(sseFallbackPollTimer);
      sseFallbackPollTimer = null;
    }
  }

  function stopEventStream({ keepFallbackPoll = false } = {}) {
    clearTimeout(sseFirstPacketTimer);
    sseFirstPacketTimer = null;
    clearTimeout(sseIdleTimer);
    sseIdleTimer = null;
    if (sseReader) {
      const r = sseReader;
      sseReader = null;
      try { Promise.resolve(r.cancel?.()).catch(() => {}); } catch { /* ignore */ }
    }
    if (sseAbortController) {
      try { sseAbortController.abort(); } catch { /* ignore */ }
      sseAbortController = null;
    }
    clearTimeout(sseRetryTimer);
    sseRetryTimer = null;
    if (!keepFallbackPoll) stopFallbackPoll();
  }

  function startFallbackPoll() {
    if (sseFallbackPollTimer) return;
    sseFallbackPollTimer = setInterval(() => refreshSwarm(false), 1200);
  }

  async function connectEventStream() {
    if (
      sseDisabled ||
      typeof AbortController !== 'function' ||
      typeof TextDecoder !== 'function'
    ) {
      startFallbackPoll();
      return;
    }
    // Always omitRaw=1 so tab switches never tear down/leak SSE sockets.
    const nextKey = activeConvId;
    if (sseAbortController && sseKey === nextKey) return;
    stopEventStream({ keepFallbackPoll: true });
    sseKey = nextKey;

    const ac = new AbortController();
    sseAbortController = ac;
    const firstPacketTimeoutMs = Math.max(50, Number(window.__OPEN_SWARM_SSE_TIMEOUT_MS__) || 5000);
    const idleTimeoutMs = Math.max(100, Number(window.__OPEN_SWARM_SSE_IDLE_MS__) || 35000);
    let gotFirstPacket = false;
    let timedOutReason = '';

    const resetIdleTimer = () => {
      clearTimeout(sseIdleTimer);
      sseIdleTimer = setTimeout(() => {
        if (sseAbortController !== ac) return;
        timedOutReason = 'idle';
        try { ac.abort(); } catch { /* ignore */ }
      }, idleTimeoutMs);
    };

    sseFirstPacketTimer = setTimeout(() => {
      if (gotFirstPacket || sseAbortController !== ac) return;
      timedOutReason = 'first_packet';
      sseFirstPacketTimeouts++;
      stopEventStream({ keepFallbackPoll: true });
      startFallbackPoll();
      if (sseFirstPacketTimeouts >= 3) {
        sseDisabled = true;
      } else {
        const retryOverride = Number(window.__OPEN_SWARM_SSE_RETRY_MS__);
        const wait = retryOverride > 0 ? retryOverride : sseRetryMs;
        sseRetryMs = Math.min(8000, Math.round(sseRetryMs * 1.8));
        clearTimeout(sseRetryTimer);
        sseRetryTimer = setTimeout(() => connectEventStream(), wait);
      }
    }, firstPacketTimeoutMs);

    const url = `/api/events?conversationId=${encodeURIComponent(activeConvId)}&omitRaw=1`;
    try {
      const resp = await apiFetch(url, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        signal: ac.signal,
      });
      if (!resp?.ok) {
        clearTimeout(sseFirstPacketTimer);
        sseFirstPacketTimer = null;
        if (resp?.status === 401) {
          stopFallbackPoll();
          qs('#live-label').textContent = 'Unauthorized (401)';
          qs('#live-pill').classList.add('offline');
          showApiError('鉴权失败 (401)：无法建立实时事件流。请刷新 Open Swarm 侧边栏。');
          return;
        }
        throw new Error(`HTTP ${resp?.status || 'error'}`);
      }
      if (!resp.body || typeof resp.body.getReader !== 'function') {
        clearTimeout(sseFirstPacketTimer);
        sseFirstPacketTimer = null;
        startFallbackPoll();
        return;
      }
      sseRetryMs = 1000;
      const reader = resp.body.getReader();
      sseReader = reader;
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      while (!ac.signal.aborted) {
        resetIdleTimer();
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split('\n\n');
        buf = frames.pop() || '';
        for (const frame of frames) {
          const dataLines = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          try {
            const payload = JSON.parse(dataLines.join('\n'));
            if (payload && payload.conversationId === activeConvId) {
              if (!gotFirstPacket) {
                gotFirstPacket = true;
                sseFirstPacketTimeouts = 0;
                clearTimeout(sseFirstPacketTimer);
                sseFirstPacketTimer = null;
                stopFallbackPoll();
              }
              clearApiError();
              qs('#live-label').textContent = 'Live';
              qs('#live-pill').classList.remove('offline');
              const sameConv = currentSnap?.conversationId === payload.conversationId;
              const prevHead = sameConv ? currentSnap?.head : null;
              const prevRaw = sameConv ? currentSnap?.raw : null;
              if (!payload.raw && prevRaw && payload.swarm) payload.raw = prevRaw;
              lastEtag = payload.etag || '';
              renderAll(payload);
              if (activeTab === 'raw' && payload.swarm && (!prevRaw || payload.head !== prevHead)) {
                refreshSwarm(true);
              }
              if (inspectorTarget) refreshInspector();
            }
          } catch {
            // ignore malformed frame
          }
        }
      }
      if (sseReader === reader) sseReader = null;
      clearTimeout(sseIdleTimer);
      sseIdleTimer = null;
      if (!ac.signal.aborted) throw new Error('SSE closed');
      if (timedOutReason === 'idle') throw new Error('SSE idle timeout');
    } catch {
      clearTimeout(sseFirstPacketTimer);
      sseFirstPacketTimer = null;
      clearTimeout(sseIdleTimer);
      sseIdleTimer = null;
      if (timedOutReason === 'first_packet') return;
      if (ac.signal.aborted && timedOutReason !== 'idle') return;
      if (sseAbortController === ac) sseAbortController = null;
      startFallbackPoll();
      const wait = sseRetryMs;
      sseRetryMs = Math.min(5000, Math.round(sseRetryMs * 1.8));
      sseRetryTimer = setTimeout(() => connectEventStream(), wait);
    }
  }

  refreshSwarm(true).then(() => {
    if (lastRefreshStatus === 401) return;
    if (!currentSnap) startFallbackPoll();
    connectEventStream();
  });
})();

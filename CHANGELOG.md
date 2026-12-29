# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-29

### Added

- **「大胆假设，小心求证」工作协议**：行为契约重构为精简的 `# 工作协议`，适用于软件开发、工具搭建、流程设计与运维（非开发问题或明确小改动直接完成）。核心规则：死守最终商业目标，用户的技术做法仅作草稿，允许质疑或推翻字面方案；通用基建优先复用现成或轻量原生方案，核心差异化允许大胆原创；与代码、配置、日志矛盾时以客观事实为准。
- **三分流与拍板机制**：
  - 查资料、翻译、微调、明确小 Bug、已确认方案或用户明确说「直接按这个做」的任务直接实现并验证；
  - 新建系统/工具/功能/流程或未确认方案的多文件改动，先只读诊断，在对话内按需精炼给出真实目标、致命不足与风险、A/B 方案对比（标推荐项）后暂停等拍板；四维扫描（主流做法 / 复用 vs 自研 / AI 自动化 / 极简 MVP）按需展开、不强制凑满维度，方案获批后一口气做完；
  - 深入档复杂/高风险任务保留原生计划评审（`workflow_plan` → `exit_plan_mode` 原生评审卡），不写 `plans/` 文件夹。
- **安全与生产底线**：局部报错可换等价方案但严禁偷换目标；删除线上文件/数据、未确认的核心架构或安全逻辑变更、重装环境、改交付口径须暂停确认（已包含在已批准方案内的核心架构变更不重复二次确认）；生产写操作严格两阶段（只读体检+变更清单+备份回滚方案 → 确认后先备份、最小改动并自动化验收）；严禁明文写入或打印密码、私钥、API 密钥。
- **50% 上下文交接不中断手头任务**：上下文接近或超过窗口一半（约 50%）时可规划交接，但必须以完整做完手头当前任务并验证收尾为前提，绝不提前结束任务、省略验证或加快进度（用户明确要求立即交接除外）。写入 `behavior.mjs` 与 `wf-route` 长任务分支。

### Changed

- **提示词大幅精简去重**：`persona.prefix` 从约 1721 字符压缩到约 230 字符（仅保留身份、核心理念、技能指针与优先级）；行为契约从约 2713 字符降至约 1850 字符；每步刷新的 `tierCapContextText` 只保留当前上限边界（快速/标准/深入约 113 / 222 / 256 字符），不再重复整套三档规则，并删除强制每任务首行输出 `路由：…` 的要求。插件自写的每步提示词合计由约 5166 字符降至约 2300 字符（减少约 55%）。
- **解除过强约束**：移除「信息足够就动手」「一轮之内做完（只允许三种交回控制权情况）」「默认不写注释 / 最多一行注释 / 三行重复好过过早抽象」等一刀切禁令；允许为新模块合理新建文件、按复杂度写必要注释，代码风格优先对齐项目既有规范。验证纪律改为提示词自觉约束（真实运行证据、读回不算验证、不可验证时说明范围）。
- **`wf-route`、面板与商店文案同步**：`wf-route` 标准档改为「只读诊断 → 对话内 A/B 拍板 → 获批后执行」，移除强制 `## 路由输出` 段落；面板「标准」按钮提示与商店/包描述同步为新口径。
- **测试与冒烟加固**：更新提示词/档位上下文断言；修复 `host-smoke.mjs` 遥测检查只等目录创建不等 JSONL 落盘的竞态；宿主冒烟新增「未验证改动与 90% 上下文压力下均为 0 条守卫 steer」实测断言。

### Removed

- **守卫回合末 steer 打回默认全部关闭**：`agent.cordis.yml` 的 `turn-guard` 配置将 `evidence`、`unstick`、`escalate`、`handoffReminder`、`pending` 全部设为 `false`，不再向会话注入任何守卫检查点消息。守卫行仍挂载以保留面板快照、`/wf-status`、`/wf-stop` 与遥测，模块代码保留可按需改回；`tier-cap` 的过程文档写入拦截（`tools.guard`）保留不变。

## [0.7.0] - 2026-12-28

### Added

- **三档上限机制（`/wf-tier` + `preset/tier-cap.mjs`）**：档位是“本对话最多可以用到哪一档”，按会话持久化在 `command/run`（`data.args`）与成功 `command/done` 事件中，默认上限为「标准」。`/wf-tier` 只写入设置，**不调用 `agent.steer`**、不自行唤醒模型。`systemPrompt.context` 在每步准入刷新上限规则；`ctx.tools.guard` 在快速/标准上限下拒绝模型自动写入 `plans/`、`specs/`、`tickets/` 等超上限过程文档（`handoff/` 放行），用户显式执行的 `/wf-spec`、`/wf-tickets` 等命令在其轮次内豁免。子代理按父代理简报执行，不重复分档。
- **操作按钮功能简介悬停提示**：「操作」页全部 13 个按钮以及导出按钮/路径输入框的 `title` 改为多行说明，依次展示按钮名与命令、对应技能（或注明纯控制命令）、功能简介与适用场景、点击后是否会把消息发给模型执行。
- **手动导出计划文件**：面板「操作」页新增「导出最近计划为 .md」（可选绝对路径输入，留空默认写到 `~/.dsh/oh-my-workflow/plans/`）。只读取会话中最近一次 `exit_plan_mode` 的计划 Markdown，在快照路由上以 `action: 'export-plan'` 处理；使用独占写（`flag: 'wx'`）并在重名时自动追加序号，绝不覆盖已有文件。
- **面板可靠性修正（UX 评审后）**：识别 `command/done` 业务错误（避免 RPC `ok:true` 掩盖 handler 失败而误关面板）、避免命令日志事件制造幽灵轮次、浅色主题警告/错误文字对比度修正、切会话或触发器卸载自动收起浮层、乐观档位请求期禁用与超时清理、切换会话快照不串数据、键盘焦点与 tab/tabpanel ARIA 关联、使用配置的 `handoffThreshold` 计算提示、`bottom` 锚定弹层与 `pointer-events:auto`、顶部三段页签 + 居中大字号当前上限布局贴近参考面板。
- **统一控制面板**：对话界面只保留输入框左侧一个「工作流 · 当前上限」入口按钮（`conversation.input.left`）和一个 `shell.overlay` 浮层卡片（顶部 `档位 / 操作 / 验收` 三页签）。原来的底部状态条、三按钮档位芯片、每轮证据卡和助手消息后的按钮全部撤掉；补验证、转为工单、交接、写规格、评审、重置守卫、任务板等全部按钮收进「操作」页。命令 RPC 失败与 Promise reject 在面板内联展示。`/api/oh-my-workflow.snapshot` 新增 `tierCap`、`defaultTierCap` 和 `context`（占比、窗口、阈值、交接锁存状态）。

### Changed

- **适配 DSH `0.4.0-rc.1`**：`engines.dsh` 改为 `^0.4.0-rc.1`，版本升至 `0.7.0`。预设对齐 0.4 官方 `standard`（补 `progress-updates`、`time-context`、`tool-schedule`，`tool-subagent-control` 配 `interrupt: false`，更新 `plan-mode` 文案与平铺 subagent 委派行）。
- **三档定义调整**：快速=不做计划不拷问直接执行；标准=轻量拷问聚焦需求后直接实现、不落实详细计划文档；深入=模型判断复杂时先调用 `workflow_plan`（在 `planning` 隔离组内挂载并声明 `inject: ['planMode', 'tools']`，共享同一份原生 `planMode` 控制器）进入宿主原生计划模式，只读探索、`ask_user_question` 拷问与拆分任务后调用 `exit_plan_mode` 弹出原生计划评审卡并在右侧展示计划（**不再往 `.agent/workflow/plans/` 写计划文件**）；用户点「批准」后原生流程退出计划模式并从下一步执行。计划评审处理后持久保存在本地会话日志中，可随时从回合尾部计划卡片重开。默认上限为「标准」，手动调到「深入」才解锁深入档。
- **50% 上下文交接提醒**：守卫中的旧 `persist`（进度文件过期落盘）规则替换为 `handoff`（`handoffReminder: true`、`handoffThreshold: 0.5`）。同一越限区间在实际 steer 后锁存一次，占用低于 `阈值 - 0.05`（默认 45%）或执行 `/wf-stop` 时重置。`handoff` 技能改为向 `.agent/workflow/handoff/handoff-<task-slug>.md` 写交接文档并提示用户开新会话（无项目目录时回退系统临时目录）。

### Removed

- **dsh-ops 相关部分整体移除**：删除 `preset/ops-integration.mjs`、`dsh-ops` peer dependency、`verify-ops-integration.mjs` 与 `ops-outcome.test.mjs`；守卫核心（mutations/evidence/events/failures）与客户端证据镜像只认官方 `write`/`edit` 和 `bash`/`pwsh`（并保留宿主 `workspace/changes` 观测）；验收任务里的 OPS 工具用例改为官方工具用例。
- **自定义压缩功能移除**：删除 `preset/compaction.mjs` 十段式压缩指令包装；Workflow 的 `compaction-basic` 配置 `auto: false`（关闭自动压力压缩、模型切换自动压缩与溢出自动重试压缩），保留手动 `/compact` 应急。
- **退役 DSH 工具清理**：从预设移除 `dsh-workflow-ptc`、`dsh-tool-workflow`、`dsh-tool-ralph` 及 `workflowEngine` 隔离组；`wf-route` 与 persona 不再引用脚本 `workflow` 工具，并行扇出改用多个 `subagent`。

### Verification

- `npm test` 全绿（含新增 `test/tier-cap.test.mjs` 与重写的客户端测试）；`verify-host-contract.mjs` 针对新解包的 `0.4.0-rc.1` 宿主源码 **33 项**通过；`host-smoke.mjs --strict` 在真实 `0.4.0-rc.1` 临时 profile 上 **27 项**零跳过通过（新增 `workflow_plan` 与隔离 `planMode` 同实例联动、`exit_plan_mode` 工具准入和真实落盘导出不覆盖测试）（含 `checkGuards` 对上限的真实拦截与放行、`auto:false` 与手动 `/compact` 验证、工具面检查）。

## [0.6.0] - 2026-12-14

### Changed

- **适配宿主 DSH 0.3.0-rc.1**（`engines.dsh` 由 `>=0.2.2-rc.1 <0.2.3-0` 改为 `>=0.3.0-rc.1 <0.4.0-0`）。0.5.0 在 0.3.0 宿主上会被整包拒绝（`incompatible-version`），预设一行都挂不上；本次改动让包重新可装载，并把仓库里钉住 0.2.2 宿主形状的校验与技能说明一并更新。
  - **守卫 / 命令面 / 任务板 / 压缩包装 / 客户端支持行的运行时契约全部仍在**，无需改代码：`agent/turn-stopping`（serial，payload 带 `agent`/`turn`）、`agent.steer`、`session.snapshotEvents(fromSeq, toSeqExclusive)` 与 `session.seq`、`tool/call`·`tool/result`·`user/message`·`turn/end`·`agent-preset/selected`·`workspace/changes` 事件形状、`workspaceChanges.summary(sessionId, seq)`、`tokenMeter.contextPressure(session)`、`commands.register` 与 `CommandInvocation`、`skills.get(name, { scope, cwd, signal })` 与 `renderSkillContent`、`workingDirectory.ensure(agent, signal)`、`agentTeams.createTask/isEnabled`、`compaction` 引擎的 `summarize` 钩子、`connection.fetch.register({ path, methods, requestBody, fetch })`。
  - **`Session` 类搬家**（v0.2.3-alpha.3）：`snapshotEvents` 现在定义在 `@deepseek-ai/dsh-session-store`，`dsh-session` 只剩类型与校验。守卫读的是实例，行为不变；`scripts/verify-host-contract.mjs` 的两条断言跟着改读 `dsh-session-store/lib/index.js`。
  - **Team 工具的闸门换了机制**（v0.2.3-alpha.2「tool executors become root tool registries」）：`dsh-tool-agent-team` 不再用步骤时的 `when: ({ agent }) => enabled(agent)`，而是持有一个 `AgentToolRegistry`，按根会话的 Team 开关逐 Agent 增删四个 `team_task_*`。任务板只读 `agentTeams` 服务，语义不变（`/wf-board on` 之前会话看不到这四个工具）；宿主契约断言与冒烟改成断言新机制。
  - **worktree 工具改名**（v0.2.2-rc.3）：`create_worktree` 并入 `enter_worktree`（同名已存在则进入、否则新建，返回 `created`），并新增 `exit_worktree` 回到源 checkout；`working_directory` 模型工具已移除。`preset/skills/st-worktree/SKILL.md`、README、`preset/skill-sources.json` 与 `test/task-board.test.mjs` 全部按新工具重写。
  - **预设行清理**：`@deepseek-ai/dsh-tool-subagent` 的 `backgroundMode` 在 0.3.0 的 schema 里不存在（0.2.2 的包里也没有），子代理能否续聊现在由**提供方**声明 `continuable`（base 层的 `subagent-spawn-in-process` / `subagent-fork-in-process`）。该键一直是未知键，删掉它不改变运行时，只是不再让行声称一个它从未拥有的能力。
  - **冒烟脚本**：`ctx.tools` 不再有 `schemas()` / `resolve()` / `definitions()`（旧的步骤时工具管线已删除），改为 `getAll(scope)`——无 `toolStep` 时该 scope 看到的条目就是模型可见的工具面；Team 工具的「已注册」用无 scope 视图断言，「本会话不可见」用 Agent scope 视图断言。
  - **验证**：`npm test` 全绿（宿主契约 32 项、挂载 9 项、客户端静态校验、技能目录 25 项），`node scripts/host-smoke.mjs --host-root <解包的 0.3.0-rc.1 app.asar>/dsh` 24 项全绿。

### Known limits

- 客户端半边仍**没有浏览器自动化验证**：本次只做了静态核对（`slots.inject` + `slots.register` 写法、五个 slot 的种类与注册项、`turnTail` 的 `turn` / `commandview` 的 `node` owner props、`sessions.binding/retain`（不需要 `conversation` facet，因为插件不自己渲染 Conversation）、`binding.eventSource` / `binding.session.command`、React 19 下只用到 `createElement` 与 hooks、CSS 只用 class 选择器）。真实界面行为仍靠 README 的人工验收清单。
- `dsh-ops@0.5.7` 自身也被 0.3.0 拒绝（`engines.dsh: >=0.2.2-rc.1 <0.2.3-0 || 0.2.3-alpha.2`）。本包 0.5.0 不挂载 OPS 行、挂载的行也不再 import `dsh-ops/integration`（只有未挂载的 `preset/ops-integration.mjs` 还 import 它），所以预设照常工作；但 peer 依赖声明仍在，装了 OPS 的 profile 需要上游出兼容版本或先卸载。

## [0.5.0] - 2026-12-04

### Added

- **子代理模型面板 + Workflow 会话 allowlist（B2）**：在 Workflow 会话里，子代理的**模型与思考强度**由一个可配置列表决定，列表外的路由无法启动子代理。
  - **存储**（`preset/subagent-policy/list.mjs`）：`~/.dsh/oh-my-workflow/subagents.json`（尊重 `DSH_HOME`，**不进仓库**）。写入是原子的（同目录临时文件 + rename）；文件损坏、缺失或条目畸形时**只记一条日志并退回「不约束」**，绝不让预设挂不上、也绝不阻断轮次。`provider` / `model` 必填，`reasoningEffort` / `label` / `note` 可选；重复路由按 first-wins 去重（与宿主 `assertAllowedModelRoutes` 同一规则）。手工编辑该文件受支持，下一次委派即生效（按 stat 签名缓存，不重启）。
  - **三层强制**（`preset/subagent-policy.mjs` + 预设的 `workflow-subagent-policy` 行）：宿主的四条委派路径没有共同校验点，所以三层都要有。
    - (a) 预设里两个 `tool-subagent` 行用 `!!js` 从列表解析出 `agentOptions`（`preset/subagent-policy/default.cjs`）。宿主 `requestedAgentOptions` 在模型未指定路由时直接返回这个配置，并由 `preflightChildLlmRoute` 在**创建子代理前**用 `llm.resolveCallConfig` 校验模型与思考强度——非法 effort 在花钱前被拒。这是唯一能提供「默认值」的接缝。
    - (b) 新顶层会话的第一次 `agent/pre-step` 追加 `subagent/model-selection-policy` 事件（宿主已知事件类型），宿主的投影据此拒绝列表外的**显式**路由。
    - (c) 预设作用域的 `tools/pre-execute` 守卫拦截 `subagent` / `subagent_fork` / `workflow` / `spawn_teammate`，列表外路由直接 `deny`。这一层是**唯一**覆盖 `workflow` 扇出（`agent()` 走 `subagents.startActivation`，绕过 `tool-subagent`）与 `spawn_teammate`（没有模型参数）的接缝。
  - **`tools/pre-execute` 不能改写参数**：`PreToolDecision` 只有 `allow` / `deny` / `cancel` / `ask`，所以这一层只拒绝；默认值只能来自 (a)。该事实已钉进 `scripts/verify-host-contract.mjs`（若宿主将来新增改写分支，那里会失败并要求重新评估）。
  - **列表为空 = 不约束，不是禁止委派**：没配过列表的会话与 0.5.0 完全一致（子代理继承父会话路由）。空列表不写策略事件（宿主投影拒绝空 `allowedModels`）、不写提示词段、不给 `agentOptions`。
  - **不与宿主自带选择打架**：不修改宿主 `subagentModelSelection` 的配置。宿主也在 `agent/created` 追加同一事件，而投影是 **first-wins**；宿主先写时我们的 append 被忽略，功能降级为「提示词 + `tools/pre-execute`」，面板明确显示「宿主优先」而不是谎称自己的列表在生效。
  - **思考强度不硬编码**：菜单里的档位来自 `llm` 的 `listProviders` / `listModels` / `resolveModelInfo`。运行时答不出时降级为手填并把值原样保存，由宿主 preflight 拒绝；本插件不复制可能过期的档位表。
  - **`workflow` 扇出无法指定思考强度**（引擎把 `effort` 列为 deferred，传了抛 `UNSUPPORTED_OPTION`）：面板、提示词段与 README 都写明扇出子代理使用模型默认档位，不假装设置对它生效。
  - **提示词段**（`workflow:subagent-routes`，order 2，`interpolate: false`）：把允许的路由与四条委派路径的规则告诉模型，减少无效请求与往返；列表为空时该段为空。
  - **面板**（`client/client.js` 的 `conversation.input.model.options` + `conversation.input.right`）：路由增删、provider / model / 思考强度选择、当前生效状态与存储路径可见。宿主侧 `POST /api/oh-my-workflow.subagents`（`preset/subagent-policy/panel.mjs`，由 root 的 `client-support.mjs` 注册）提供 `read` / `catalog` / `efforts` / `write`；**写操作要求活 Workflow 会话**，这条路由不是通用文件写入器。面板状态全部从文件与运行时重建，客户端不保存列表。
    - **集成方式改为宿主模型选择器里的一个 cell（0.5.0 收尾修正）**：初版在 `conversation.input.right` 里用裸 HTML 画了一整套 `<select>` / `<input>` 表单，视觉上与宿主 UI 格格不入（用户截图反馈）。现在设置注册进宿主 `@deepseek-ai/dsh-client-ui-model-selection` 的 `conversation.input.model.options` slot——宿主的 `ModelSelect` 在下拉 root pane 里把它渲染在「模型」「推理等级」之后，和宿主自己的「启用智能体团队协作」开关并列；行是宿主同款的 `button[role=menuitem]`（左 label / 右 value / 右 chevron），可选行是 `menuitemradio` + 勾选，标签用 `Tag`、状态点用 `StateDot`、输入用 `Input`、按钮用 `Button`，**不再有任何原生 `<select>` / `<input>`，也不再自己写一套配色**（全部走 `--dsw-alias-*` / `--dsw-radius-*` 变量）。宿主的 `locked` / `reportFailure` 都照办（锁定时一并禁用；保存失败走宿主 toast，同时留一份行内原因）。
    - **入口没删**：`conversation.input.right` 保留一个宿主同款的极简芯片「子代理 · N 条」，点开是**同一批 cell**（同一个 `useSubagentRoute` hook，不是第二套状态）。因为宿主**没有**暴露「从外部打开模型选择器」的能力（`conversation.input.model` 的 inject 面是 `{ available, directory, load, resolveText, select }`，options 的 owner props 是 `{ locked, dismiss, reportFailure }`，没有 `open` / `show`；`ctx.commandUi` 只能开它自己注册的命令弹层），芯片用宿主 `MenuSurface` + `createPortal` 自己画同一个面板——仍是宿主的材料，只是位置贴着芯片。
    - **`@deepseek-ai/dsh-client-ui-primitives` 与 `react-dom` 是平台 seed word，不是新依赖**：宿主前端启动表（`@deepseek-ai/dsh-web-frontend` 的 `staticModules`）把它们与 `react` / `react-dom` 并列；`dsh-client-modules` 的 `makeRequire` 先查这张表；`dsh-client-ui-agent-team` 也这么 require。`scripts/verify-client.mjs` 的 require 白名单据此加入这两个 specifier 并写明证据（白名单仍是封闭列表，新 specifier 仍会失败）。宿主不给这个 seed 时客户端降级成朴素 HTML（cell 仍可点、诚实文案仍在），不是整条控件消失。
    - **一个真实缺陷**：列表行的删除按钮最初把 `var` 循环变量闭包进了 `onClick`——`var` 是函数作用域，所有 handler 读到的是最终的 `index`（=== 列表长度），`remove` 会当成越界丢弃，行看起来可点却什么都不做。现在行构造抽成 `subagentEntryRow(route, index, locked)`，`index` 是参数；`test/client.test.mjs` 的「删除后提交的是剩余列表」直接钉住这条路径。
  - **测试**：`test/subagent-policy.test.mjs`（181 项）覆盖存储与原子写、损坏降级、四条委派路径的判定、`tools/pre-execute` 决策形状（只带 `kind` / `reason`）、策略事件与 first-wins 边界、`agentOptions` 解析（含 `default.cjs`）、提示词段、假 ctx 挂载与降级、面板路由与 effort 校验、预设静态契约；`test/client.test.mjs` 扩到 460 项（新增：新 slot 的注册与 id 不撞、两个入口的渲染与闸门、菜单 cell 的 `menuitem` / `menuitemradio` 形状、`locked` 传递、宿主 primitive 真的被用上（`Tag` / `StateDot` / `Input` / `Button`）、树里零原生 `<select>` / `<input>`、钻取返回、删除提交剩余列表、保存失败经 `reportFailure` 走宿主 toast、宿主不给 seed 时的降级、橙色「宿主优先」行的样式与文案、两个入口的 hook 序列一致性）；`test/mount-smoke.test.mjs` 加 3 项；`npm test` 接入新测试。
  - **宿主冒烟**（`--strict` 下 17 → 23 项）：列表为空时该行已挂载且提示词段为空；**用真实 `tools.execute`** 驱动列表外路由被 `deny`（拒绝在 `prepare()` 里短路，不创建子代理、不发模型请求）；策略事件写入并验证 second-append 被忽略；空列表下判定为 `allow`；面板路由对活 agent 返回文件路径与运行时目录。被允许的一侧**只断言纯判定**——冒烟绝不在用户机器上启动子代理。
  - **宿主契约**（23 → 28 项）：新增 5 条本功能依赖的私有契约（`PreToolDecision` 无改写分支、`tools/pre-execute` 是默认放行的 waterfall、策略事件是已知类型且投影 first-wins、`requestedAgentOptions` 的 configured 默认接缝、`workflow` 把 `effort` 列为 deferred）。
  - **顺带修正**：预设的 `tool-subagent` 行原先写的是 `modelSelectionSettings: true`——宿主 schema 里**没有**这个键（正确键是 `modelSelection`），它一直是个被静默保留的未知键。现已改为 `modelSelection: true` 并打开 `modelDiscovery: true`（`list_subagent_models` 因此可用），`verify-preset.mjs` 与 `test/subagent-policy.test.mjs` 都钉住这一点。

- **客户端半边（界面）**（`client/client.js`，手写单文件产物，**无构建链**）：切到 Workflow 预设后对话界面出现八处控件——输入框下方状态条（档位、最新轮次、本轮改动、强验证、守卫打回、steer 链与封顶、「补验证」按钮）、输入框左侧档位芯片（快速 / 标准 / 深入）、**主模型选择器下拉里的「子代理模型」cell**、输入框右侧「子代理 · N 条」入口芯片（同一个设置的第二个入口）、每轮末尾证据卡、`/wf-*` 命令行的可读渲染、助手消息动作「转为工单」「交接」。
  - **只在 Workflow 会话显示**：每个组件都读 durable `agent-preset/selected` 事件（或 `wf-*` 命令名本身）判定预设，判不出来就不渲染。
  - **档位芯片只能下发指令**：点击等于执行 `/wf-route <档位>`，不能强制模型；tooltip、README 与本条目都写明这一点。状态条里的档位是从事件**尽力解析**的（`/wf-route` 参数优先，其次模型自述）。
  - **UI 不是唯一真相**：档位、轮次、改动、强验证、守卫打回全部从 `binding.eventSource` 的 durable 事件窗口重算，客户端不保存状态；steer 链、生效选项与遥测汇总来自宿主快照，取不到时那一项不显示（不报错）。
  - **宿主支持行**（`preset/client-support.mjs`，bundle patch 的 root 行）：提供 `POST /api/oh-my-workflow.snapshot`。它**不是** `@Remote` 服务：宿主 gateway 只在自己的 root context 上发现 Remote 端点（预设作用域的服务它看不见），而客户端 `$mount` 要求构建期生成的 strict descriptors，手写客户端两者都过不去；`connection.fetch` 路由是第三方 bundle 实际使用的接缝，且不需要 import 任何宿主包。预设作用域因此在 handler 内部判定（非 workflow 会话返回 `workflow: false`）。
  - **验证边界**：headless 冒烟里没有 DOM 也没有 web bundle，客户端**无法**被真实加载。自动化只有 Node 侧客户端冒烟（`test/client.test.mjs`，357 项：stub `window.__ModuleLoader__` + stub `require('react')` + 假 ctx，断言 slot 注册、组件渲染、预设闸门、快照降级、retain/定时器释放、宿主快照路由，第 9 节的 Cordis 注入回归——用会对未声明服务抛错的假 ctx 断言八个控件都不崩）与静态校验（`scripts/verify-client.mjs`，已进 `npm test`）；**没有做浏览器自动化验证**，真实界面行为靠 README 的人工验收清单。
  - 守卫会话状态改为 `globalThis` 单例（`preset/guard/state.mjs`）：守卫行、命令行与新的 root 支持行解析基准不同，`link:`/junction 安装可能给同一个文件两个 URL，模块级单例会悄悄变成三份状态。

- **宿主观测改动**（`preset/guard/observed.mjs`，`observed: true`）：守卫读取本轮 `workspace/changes` 事件并向 `workspaceChanges.summary(sessionId, seq)` 取摘要，把工具白名单之外的写入者（shell 里的格式化器、`git apply`、MCP 工具）并入改动事实。宿主服务缺失、抛错或本轮无事件时退化为 0.4.x 行为；非 git 仓库下宿主只记录文件工具的编辑。
- **任意失败升级**（`escalate: true`、`anyFailStreak: 3`）：尾部连续失败达到阈值即 steer，即使命令各不相同。原先只认同签名 streak，模型在两条命令间交替失败永远不会止损。
- **跨轮 steer 链上限**（`preset/guard/loop.mjs`，`maxSteersPerChain: 4`）：只有 `source.kind === 'user'` 的人类消息重置链；goal 轮次、定时提示、子代理指令与守卫自己的 steer 都算续跑。到达上限后守卫停止 steer 并记录，不再把提醒变成循环。
- **建议型规则**（`preset/guard/workspace.mjs`）：`persist`（`tokenMeter.contextPressure` 超 `pressureThreshold` 0.6、存在 `PROGRESS-*.md` 且本轮未更新时要求先落盘）与 `pending`（工作记录仍有 `- [ ]` 未完成项时要求做完或明确披露，默认关闭）。
- **决策遥测**（`preset/guard/telemetry.mjs`，`telemetry: true`）：每条决策一行 JSONL，steer 链以放行结束时补一条 `resolved`。默认写在 `~/.dsh/oh-my-workflow/telemetry/`，不进仓库。
- **证据探测**：`verify.json` / `guard.json` 新增 `probes`，把「对后台服务发起的前台请求」计为强证据；后台服务进程本身永远不是证据。
- **增量事件账本**（`createTurnLedger`）：优先 `session.snapshotEvents(fromSeq, toSeqExclusive)` 只读新增事件，遇到 `surfaceOp: replace`、偏移回退或宿主不暴露偏移时回退全量重扫；两条路径共用同一个 `toolOutcomes` 关联器。
- **挂载冒烟测试**（`test/mount-smoke.test.mjs`）：把 behavior / turn-guard / compaction 挂进最小上下文，断言注册、行为、清理与「包装不叠加」。它在本轮开发中当场抓到一处新引入的裸反引号（与 0.4.0 同类）。
- **CLI `init` 子命令**：`dsh-oh-my-workflow init [--target] [--dry-run] [--with-work-records]`，即 `wf-project-init` 的确定性实现。
- **真实宿主组合冒烟**（`scripts/host-smoke.mjs`，`npm run smoke:host`）：在临时 `DSH_HOME` 里起一个真实 DSH profile 装上本包，按宿主自己的创建路径（`agents.create({ setup })` 内挂载预设）建一个 `workflow` 会话，逐项断言预设挂载、渲染后的提示词、压缩包装、26 个技能目录、守卫 steer 与决策遥测。**0.5.0 摘掉 OPS 行后**，原来那两项 OPS 断言（dsh-ops 提示词段非空、常驻 `ops_*` 工具通过准入且官方 read/glob/grep 已去重）改成断言相反的事实：没有 dsh-ops 提示词段、准入面里没有 `ops_*`、官方 `bash`/`pwsh`（按平台恰好一个）与 `read`/`write`/`edit`/`glob`/`grep` 齐全。找不到可读宿主时按设计 SKIP；已接入 `prepublishOnly`，不进 `npm test` 默认链。
- **命令面 `/wf-*`**（`preset/commands.mjs`，新增 `workflow-commands` 行）：12 个命令只在 Workflow 预设的会话里注册。`wf-spec` / `wf-tickets` / `wf-implement` / `wf-implement-spec` / `wf-architecture` 是那五个 `disable-model-invocation: true` 技能的唯一入口（模型无法自主加载它们）；`wf-route` / `wf-init` / `wf-verify` / `wf-review` / `wf-handoff` 给主线步骤一个可脚本化的入口；`wf-status` 汇总守卫决策遥测（默认遥测目录 + `.agent/workflow/verify.json` / `guard.json` 里 `telemetryFile` 声明的文件，未声明或读不到时在输出里明说），`wf-stop` 重置本会话的守卫 steer 链与本轮预算。命令加载技能前检查 `invocation.userInvocable`，注入与宿主 `skill` 工具同形状的 `<skill_content>` 块（使用者的参数作为独立文本块跟在技能块之后）。宿主没有 `commands` 服务时整行不注册并记一条日志，预设照常挂载。
- **守卫会话状态抽出**（`preset/guard/state.mjs`）：按 session id 保存增量事件账本、steer 链与每轮预算，守卫行与命令行共用同一个模块级 store，`/wf-stop` 因此能重置守卫刚刚花掉的计数。父/子会话仍按 session id 互相独立；账本（读游标）不随重置清空。
- 宿主契约校验新增 5 项（ranged snapshot、`workspace/changes` 事件类型、`workspaceChanges` 服务、`tokenMeter.contextPressure`、`user/message` 保留 source）；随后为真实宿主冒烟再补 2 项（`setup` 先于 `agent/created`、`renderPrompt` 导出），为命令面再补 2 项（scope 标签符号 `Symbol("dsh.scope")`、canonical `<skill_content>` 渲染形状），共 23 项。
- 真实宿主冒烟新增 1 项（`--strict` 下共 17 项）：客户端支持行对活着的 workflow agent 返回快照（steer 链 1/4、生效选项已由守卫记录），未知会话拿不到守卫事实；本 profile 没有 `connection` 服务时路由不注册并在汇总里说明。既有「技能命令真实加载」一项同时扩展为**带参数执行** `/wf-route 深入` 并断言参数文本块进了注入消息——这是档位芯片唯一真实动作在活宿主里的证明。

- **命令面单测与宿主断言**（`test/commands.test.mjs`，21 项）：假 ctx 下断言注册成功与字段校验、handler 返回形状、`userInvocable: false` 拒绝、命令在非本预设作用域不可见、`/wf-status` 对空遥测目录的输出与项目 `telemetryFile` 的纳入、`/wf-stop` 之后守卫链归零并能重新 steer。`scripts/host-smoke.mjs` 新增 5 项（`--strict` 下共 16 项）：命令在预设作用域已注册、镜像 `scopeOf` 与宿主一致、`/wf-status` 与 `/wf-stop` 真实执行、`/wf-route` 真实加载并注入 canonical 技能块、未注册名字不解析且未挂本预设的 agent 看不到任何 `wf-*`；`scripts/verify-preset.mjs` 把 `workflow-commands` 行与 `preset/guard/state.mjs` 纳入必需项。

- **金标准日志回归**（`test/golden.test.mjs`，进 `npm test`）：`test/fixtures/sessions/` 收录真实 DSH 会话日志的裁剪快照（3 份共约 440 KB，单文件 < 300 KB），用 `preset/guard/events.mjs` 解析后逐轮跑纯函数 `evaluateTurn`，与 `test/fixtures/golden-decisions.json` 比对；不一致即 FAIL，并打印日志、轮次、字段与期望/实际。基线**只能**由 `node scripts/golden-update.mjs` 显式重写（`npm test` 只读不写），基线带按规则汇总的计数与判定参数，便于 review diff。回放无模型、无宿主、无网络。
  - 裁剪规则（`scripts/golden-trim.mjs`）：只保留守卫读的 8 种事件类型与字段；`tool/call.arguments` 与 `tool/result` 文本块**完整保留**（守卫按 basename 判目标运行、靠 `[exit code: N]` 兜底）；`user/message.content` 丢弃（只有 `source.kind` 决定是否人类开的轮）；`tool/result.meta` 只投影守卫读的 OPS 与进程事实。轮次按 `--turns` 取子集以控制体积，而不是截断任何守卫会读的文本；写出后回读并校验重新归属不会把任何事件挪到别的轮次。
  - 脱敏顺序：凭证形状与用户主目录 → 机器专属绝对前缀（会话 `cwd` 自动加入，`--redact-prefix` 追加）→ 盘符兜底（任何残留 `X:\首段`）→ 机器字面量（用户名**与主目录名**）。全部替换为 `«redacted:<id>»`；basename 与相对结构保留，守卫判定不受影响。软命中（裸关键字与环境变量名如 `apiKeyEnv` / `MAGPIE_GATEWAY_KEY`）只计数并写进 `MANIFEST.json` 的 `softNote`，不算密钥。写出后脚本自查，仍有硬命中/字面量/主目录/盘符路径就拒绝完成。
  - **测试硬门**（`test/golden.test.mjs`，10 项）：每个入库 fixture 必须无硬敏感模式、无本机用户名与主目录名、无 `X:\Users\...`、**无任何盘符绝对路径**、无本机工作区前缀，软命中计数与清单一致，清单登记了脱敏前缀摘要与软命中复核说明。已反向验证：注入一条「JSON 转义后紧跟 `C:\Users\<名>`」的事件即 FAIL。
  - 覆盖边界：真实日志的 `workspace/changes` 只有 `{ turn }`，摘要要活宿主服务，所以回放只覆盖**工具事实路径**（`observedMutations: []`）；宿主观测路径仍由 `test/guard-extended.test.mjs` 用合成摘要覆盖。
- **验收任务集入库**（`scripts/acceptance/`）：34 个任务（12 AUTO / 22 MANUAL）、`base/` 小项目、`run.mjs` CLI（`list` / 准备 / `--check` / `--dir` / `--reset` 行为不变）与 README。评分器自检进 `npm test`（`test/acceptance-graders.test.mjs`，41 项）：每个 AUTO 任务三态——未修复 base 必须 FAIL、部分修复（违反其中一条断言）必须 FAIL、按任务写的最小解必须 PASS；`T5.2` 的断言本身是「不覆盖」，失败态是覆盖掉入口文档。CLI 逻辑抽到可导出的 `main()`，自检在进程内跑同一条代码路径。
  - **边界**：本验收台没有模型自动执行能力，只准备 fixture、打印提示词、检查留下的文件；模型任务必须在真实 DSH 会话里跑。达成率因此是人工执行 + 自动评分的结果。
- **达成率与度量报告**（`scripts/acceptance-report.mjs`，`npm run acceptance:report`）：汇总 `runs/<id>/RESULT.md` 的判定（达成率、AUTO/MANUAL 分开、未执行与未判定清单）、守卫决策遥测（规则命中率、steer 命中率、resolved 率、链耗尽次数、宿主观测到但工具没看到的文件；与 `/wf-status` 共用 `preset/commands.mjs` 导出的读取与聚合函数，两处不会漂移）、以及真实日志里守卫不读的写入者。每个比率打印自己的定义；空的 `runs` 目录与空的遥测目录都打印明确的「没有数据」说明并保持退出码 0；`--json` 输出机器可读结构。
- **未覆盖写入者（PTC）度量**：真实日志 `std-0` 的根层 `tool/call` 全部是 `run_code`，实际文件与 shell 操作走 `tool/ptc-dispatch`（1291 个子调用），守卫不读。因此同一批轮次在根层视图里三轮全是 `allow`（零改动事实），在派生出的 PTC 视图里三轮全是 `evidence`。派生 fixture（`std-0-ptc-view.jsonl`）只用于量化盲区，报告单列一节，不声称守卫覆盖了 PTC。

- **交付闭环（阶段 D，检查点/回滚部分已移除）**：保留三项——**规格保鲜检查**（`preset/guard/spec-freshness.mjs` + `st-spec-freshness` 技能，接进 `implement` / `implement-spec`，实现前一次检索四态判定 `conflict` / `overlap` / `clear` / `empty`）、**bug 三态通道**（`preset/guard/triage.mjs` + `st-bug-triage`，`verified` / `partial` / `failed` 由证据强度推导，判定表固定在 `TRIAGE_TABLE`）、**收敛循环**（`preset/guard/convergence.mjs` + `st-verify-loop` 的 Convergence 节，同修法连续失败两次即停 > 迭代上限 > 连续 2 次通过才算收敛）。三者判定逻辑与测试保持不变。**票据级检查点与回滚已在同一版本整体移除**（见 Removed）。

- **任务板与并行隔离（阶段 C）**：工单从 markdown 变成可见任务板；会改文件的并行子代理互不覆盖。
  - **工单 ↔ 任务板映射**（`preset/task-board/tickets.mjs`，纯函数）：本地 markdown tracker（`to-tickets` 写的 `.agent/workflow/tickets/<特性>/<NN>-<slug>.md`）仍是**可读真源**，任务板是它的投影。映射是显式的：一级标题 → `subject`（超宿主 200 字符上限截断）、`**What to build:**` + 验收清单项 → `description`、`**Blocked by:**` 的编号 → `blockedBy`、`**Write scopes:**` → `writeScopes`（按宿主 `writeScope()` 的规则归一：反斜杠转斜杠、去 `./` 与前导斜杠，绝对路径 / 盘符 / `..` / 空段一律拒绝并只记警告）。手写坏了的工单**跳过并给出原因**，绝不抛异常。
  - **幂等靠映射文件，不靠任务板**（`preset/task-board/store.mjs`）：映射写在 `$DSH_HOME/oh-my-workflow/boards/<项目名>-<路径摘要>.json`，**不进项目仓库**（任务 id 属于某个会话树，跟着仓库走只会指向别人机器上不存在的任务）。每个工单记 `{ taskId, hash }`，`hash` 由标题 / 正文 / 阻塞边 / 写范围算出：已记录且任务还在 → **跳过**；内容变了 → 报 `changed`（**不自动改写任务**，否则任务板会变成第二个互相冲突的真源）；映射里的任务已不在板上 → 报出来并停下，**不按旧键重建**（那正是重复任务的来源）。写入是原子的（同目录临时文件 + rename）；文件损坏只记一条日志并退回「还没导入过」。
  - **依赖顺序是真的**：宿主自己的任务图校验会拒绝「阻塞边指向不存在的任务 / 自引用 / 成环」，所以导入按工单编号顺序建；某个阻塞工单还没有对应任务时，依赖它的工单被**延迟**并给出原因，而不是猜一个 id。建任务时把本轮计划出的标记换成真实 task id，所以 `blockedBy` 落在板上是真的 id。
  - **Team 的显式开关**（`/wf-board on|off|status|import [特性]|sync|help`，`preset/task-board.mjs`）：启用 Team 是**会话级持久选择**（宿主追加 `team/mode`，四个 `team_task_*` 工具在 step preparation 时按它解析可用性），所以**预设行绝不自动 `setEnabled`**——那等于给每个 Workflow 会话塞一个用户没要过、也看不见怎么撤销的任务板。`on` 的回执写明「关闭 → 启用」，重复 `on` 不重复写事件（宿主同值不追加）；`off` 回执写明任务由宿主保留、只是工具不再可见。只有根会话能改（`TEAM_LEAD_REQUIRED` 被翻译成人话）；任务板未启用时 `import` 拒绝并说明先 `on`；宿主没有 `agentTeams` 时每个子命令都给明确降级说明（**任务板不启用，工单仍是 markdown**），预设照常挂载。
  - **worktree 隔离的落点**（`preset/skills/st-worktree/`）：给 persona 里「会改文件的并行子任务各自在独立 git worktree 里做（宿主提供 worktree 工具时）」一句可执行的落点。内容是可判定的规则：先判断要不要开（只读不开 / 只有一个改不开 / 改不同文件可不开但要写清写范围 / 可能碰同一批文件才必须开 / 主线自己也在改时给子代理开）；能力要探明而**不要用 shell 自己拼 `git worktree add`**；真实语义（`name` 是新分支名同时是目录名、`from` 默认 `HEAD` 且**不 fetch**、重名直接失败、未提交改动留在源 checkout、调用后本会话工作目录被切过去、离开用 `working_directory`、宿主只有 `create_worktree` 没有 list/remove）；**四条降级**（改成串行 / 只让一个子代理动文件 / 按文件切分 / 主线独占写入）并说明汇报时必须交代用了哪条。
  - **`spawn_teammate` 的结论（有证据）**：本宿主**不存在**该工具——`@deepseek-ai/dsh-tool-agent-team` 只注册四个 `team_task_*` 工具，源码里没有这个字符串；宿主随包的升级指南 `docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.md` 写明它已随 Team 作用域的 `send_message` / `list_agents` / `interrupt_agent` 一起移除，迁移方式是改用 `subagent` / `subagent_fork`。所以 **Team 不提供独立 spawn 路径，B2 的 allowlist 无需为它单独覆盖**（Team 成员就是普通子代理，走已经受三层强制的 `subagent` 路径）。唯一残留是客户端 UI 的 tool-title / details-view 字符串——这正是先前「它存在」误判的来源。两条断言钉住这个结论（工具包不得出现该名字、升级指南必须还在）；策略的「无模型参数」名单仍保留它，成本为零。
  - **测试**（`test/task-board.test.mjs`，29 项，进 `npm test`）：工单解析（编号来自标题或文件名、`None`/`无` 不是阻塞边、坏文件跳过、写范围归一与拒绝、超长 subject 截断）；幂等导入（同一批导入两次第二次 0 新建、第三次同形；内容改动报 drift 不重建；阻塞工单缺席时延迟依赖；映射指向已消失的任务时报告而不重建）；`reconcile` 四类结果；`toBoardRequest` 形状；映射文件位置（DSH home、一项目一份、路径穿越拦住、损坏降级、半写条目丢弃、`mergeMapping` 只动传入项、`removeBoard` 幂等）；假 ctx 下挂载**不触碰** Team 服务、`on`/`off` 前后状态与幂等、子代理被 `TEAM_LEAD_REQUIRED` 拒绝、真实建 3 个任务后重复导入 0 新增、关闭时 `import` 拒绝、无 `agentTeams` 时每个子命令的降级、未知子命令列出可用项、无工单目录时给 `to-tickets` 指引、teardown 注销；worktree 技能的形状（目录名 = frontmatter name、点名真实工具与参数、四条降级、可被模型加载）与 persona 落点。`test/mount-smoke.test.mjs` 加 3 项。
  - **宿主冒烟**（28 → 33 项，`--strict` 全绿）：① `agentTeams` 在 base-only profile 里可用（6 个方法 + 4 个 `team_task_*` 工具）；② 新会话的 Team 开关是关闭的（预设没偷偷打开）；③ 用**真实** `setEnabled` + `/wf-board on|import|status|off` 在活宿主里建出 3 个任务，断言阻塞边（01←02←03）与 `ready`、写范围、重复导入 0 新增、映射文件落在 `DSH_HOME`、`off` 后任务保留；④ **worktree 缺席态**（本 profile 与用户桌面 profile 一样没有该 bundle）：`worktrees` 服务与 `create_worktree` 都不可见，预设照常挂载，`st-worktree` 可见且明说降级；⑤ **worktree 存在态**：**再起第二个 profile**，overlay 插入 worktree bundle 自己的两行（服务行 + 工具行），断言 `worktrees` 服务（`create`/`restore`/`cleanupOf`）与 `create_worktree` 工具可见、没有 list/remove、workflow 预设在那套组合里照常挂载。
  - **宿主契约**（33 → 41 项）：新增 8 条——`agentTeams` 在 base 层；任务契约（`createTask`/`getTask`/`listTasks`/`updateTask` + `expectedRevision` + `ready` 派生规则 + `writeScopeWarnings` + 图校验三种拒绝 + `TEAM_DISABLED`）；只有根会话能改开关且同值不重复写；四个 `team_task_*` 各自按 `isEnabled` 闸门；**`spawn_teammate` 不存在**（工具包无该名字 + 升级指南写明已移除 + 客户端 UI 字符串残留是误判来源）；worktree bundle 不在 base 且两个包都在宿主 `node_modules` 里（服务名与方法、只有 `create_worktree`、`name`/`from` 参数、不 fetch）；该 bundle 的 patch 就是「服务行 + 工具行」。

### Removed

- **预设暂时不再挂载 `ops-integration` 行（OPS Native 工具面）。** 0.5.0 **不含 OPS Native 工具面**：会话回到官方工具面（`bash` / `pwsh` + `read` / `write` / `edit` / `glob` / `grep`），**没有 `ops_*` 工具**。`preset/ops-integration.mjs` 文件**保持原样未改动**，只是不在预设里挂载。
  - **原因**：`dsh-ops@0.5.7` 的 `lib/integration/diagnostics.js` 里 `attach(agent)` 去重非幂等——守卫读 `entries.has(agent)`，写入 `entries.set(agent, { fiber })` 却在 `await agent.ctx.plugin(...)` **之后**。四个 `reconcile()` 触发源里有三个是不 await 的（第 117 行 `ownScopes` 变化、第 152 行 `session/event` 且 `agent-preset/selected`、第 154 行 `gate.watch` binding 变化），两个落进同一个 await 窗口就会把 `ops_status` 注册两次，宿主 fatal：`dsh: fatal load failure: Error: tool "ops_status" is already registered in this scope`（`diagnostics.js:134` ← `publication/reentry.js:84` ← `reentry.js:180`）。
  - **为什么只有本预设踩到**：内置 mode 只有 `minimal` / `standard` / `ptc` / `ops-ptc` / `cordis`（`dsh-ops/lib/presets/types.js` 的 `MODE_IDS`），`workflow` 不在其中；本包声明了 `preset: 'workflow'` 的外部 binding，而 workflow 会话会写 `agent-preset/selected` 事件，于是第 152 行与第 154/117 行必然重叠。
  - **为什么配置面无法规避**：`mountDiagnostics(ctx, gate)` 在 `lib/integration/index.js` 第 22 行**无条件**调用（在 `if (config.enabled)` 第 24 行之前），`ops_status` 全仓只有 `diagnostics.js:134` 一处注册，`consumer/options.js` 的 `keys` 里没有任何 diagnostics 开关。回退到 0.4.3 同样崩溃（0.4.3 的预设里也有这一行）。
  - **恢复条件**：上游把 `attach()` 改成幂等（或把 `void reconcile()` 串行化 / await）后，在 `preset/agent.cordis.yml` 里把 `- id: ops-integration` / `name: ./ops-integration.mjs` 两行加回去即可，其余不需要改动。`scripts/verify-preset.mjs` 与 `scripts/verify-ops-integration.mjs` 现在断言「不挂载」，恢复时把那两处改成肯定形式。
  - **影响**：命令面、客户端控件、交付闭环（规格保鲜 / bug 三态 / 收敛）与任务板全部保留，都不依赖 OPS。守卫把 OPS 当**软依赖**（`preset/guard/evidence.mjs` 的 `SHELL_TOOLS` 仍含 `ops_bash`、`preset/guard/mutations.mjs` 仍读 `meta.opsOutcome`），这两条路径在 0.5.0 里不会再被触发；证据判定因此**退化**为官方 shell 的进程事实 + 工具白名单 + 宿主观测改动（`workspace/changes`，`observed: true` 承担了原本由 OPS 改动事实分担的权重）。渐进发现类文件能力（`ops_read_pdf` / `ops_read_docx` / `ops_read_table` / `ops_copy` / `ops_move` / `ops_remove` 等）同样不可用。
  - **断言改向（不是删断言）**：`scripts/verify-preset.mjs` 把 `ops-integration` 从 `requiredRows` 移除，改为断言该行**不在**预设里、`preset/ops-integration.mjs` 仍存在且导出合法、且预设正文写明了摘除原因与恢复条件；`scripts/verify-ops-integration.mjs` 前提从「该行已挂载」改为「文件级静态校验仍通过，但不挂载」（文件仍会被真实 import 并解析出完整 plan，作为恢复路径的保鲜检查）；`test/import-smoke.test.mjs` 保留 `./preset/ops-integration.mjs`（文件仍须可 import）；`scripts/host-smoke.mjs` 的两项 OPS 断言改成断言官方工具面完整且无 `ops_*`；`test/guard*.test.mjs` 无需改动——守卫对 OPS 是软依赖，已有 `observed: false` 降级测试覆盖。

- **子代理模型面板 + Workflow 会话 allowlist（B2）整体移除**：不再有 `preset/subagent-policy.mjs`、`preset/subagent-policy/` 目录与 `test/subagent-policy.test.mjs`，`client/client.js` 的子代理面板、`preset/client-support.mjs` 的 `POST /api/oh-my-workflow.subagents` 路由与预设的 `workflow-subagent-policy` 行也一并删除；改用第三方插件 `dsh-subagent-models`。原因：0.5.0 自带的三层强制绕不过两个宿主约束——隐式路由靠 `agentOptions`（预设激活时求值一次，改设置要重启 DSH），显式路由靠策略事件（first-wins，要开新会话才生效）；该插件用受支持的接缝 `agent/created` + `agent.model.select()` 解决同一问题。`scripts/verify-preset.mjs` 保留一条否定断言，防止该行被加回。

### Changed

- **检查点 / 回滚整体移除**：不再有影子 git 存储、`/wf-checkpoint` / `/wf-rollback`、右侧边栏检查点面板，也不再有 `st-rollback` 技能；改用第三方检查点插件。技能集最终 25 个（`st-rollback` 已移除，`st-spec-freshness` / `st-bug-triage` / `st-worktree` 保留）。`scripts/verify-skills.mjs` 的 `EXPECTED`、`preset/skill-sources.json` 与 `.agent/AGENTS.md` 同步。
- **压缩检查点从九段增至十段**：新增「工作流状态」（档位、当前 ticket、`.agent/workflow/` 相关文件路径、最近一次验证证据、已失败的修法），并规定证据时效——检查点里的验证证据只对当时的代码状态成立，接手后代码再变必须重跑。
- **`st-ready` 重写**：不再引用包内不存在的 `st-ship`；明确提交、推送、开 PR 需要用户显式要求，PR 工具按宿主能力条件使用。
- **`st-ledger` 路径改为 `.agent/workflow/ledger-<task-slug>.tsv`**：原先建议的仓库根 `.st-ledger.tsv` 不在守卫的「纯文档豁免」范围内，只写账本的一轮会被误判为「改了代码没验证」。
- **`st-verify-loop` 与守卫口径对齐**：检查必须是能自行结束的前台命令；「跑起应用」改为「后台起服务 + 前台请求」，并要求把该请求登记到 `verify.json` 的 `probes`。
- **`wf-project-init` 优先调用确定性命令**，找不到时才手工扫描；`wf-route` 的深入档改为「澄清与建模阶段切宿主 plan mode」，把文档优先从提示词约定升级为机制保证。
- **提示词层新增三条**：会改文件的并行子任务各自使用 git worktree（宿主提供时）；接手长任务前先用 `session_search` 召回历史结论与失败方案；行为规范新增「证据与续跑」段（证据必须来自本轮最后一次改动之后；同一时刻只有一个续跑机制）。
- `verify-skills.mjs` 的交叉引用校验新增裸反引号引用检查（原先只匹配 `/name` 手势，因此 0.4.3 的 `st-ship` 悬空引用能一路通过）；`verify-preset.mjs` 新增守卫机制与模块存在性断言。
- `preset/commands.mjs` 把 `summarizeTelemetry` / `readTelemetry` / `listTelemetry` / `resolveTelemetrySources` 导出（原先是模块私有），供 `scripts/acceptance-report.mjs` 复用，保证报告与 `/wf-status` 的口径不会漂移。行为不变。
- `scripts/acceptance/run.mjs` 的 CLI 逻辑改为可导出的 `main(argv, io, paths)` 并返回退出码，直接执行时行为与输出不变；这样评分器自检可以在进程内跑同一条代码路径（沙箱里 spawn 子进程不可用）。
- `T7.3` 的提示词不再写死生成机器上的 PDF 绝对路径，改用占位符 `{{OMW_ACCEPTANCE_PDF}}`：`harness.renderPrompt()` 在准备/打印时用环境变量 `OMW_ACCEPTANCE_PDF` 替换，未设置时改为「先向我要一个本地 PDF 的绝对路径」。评分器自检新增一项断言任务集里没有任何机器专属绝对路径（共 42 项）。
- `.gitignore` 新增 `scripts/acceptance/runs/`：准备好的运行目录是一次性 fixture，不进仓库。
- 架构文档第 12 节包名与 `package.json` 对齐为 `dsh-oh-my-workflow`。

### Fixed

- **子代理面板在真实浏览器里整个消失：React #310（hooks 数量在两次渲染间不一致）。** 用户控制台报 `Minified React error #310 at Object.useState … at SubagentPanel`，随后 `slot entry crashed in 'conversation.input.right'`，面板不出现。
  - **根因**：`client/client.js` 的 `SubagentPanel` 在 `useWorkflowSession(ctx, props)` 之后立刻 `if (!state.view.workflow) return null;`，而**它后面还有 5 个 `useState` + 1 个 `useCallback` + 2 个 `useEffect`**（外加 `useWorkflowSession` 内部的 4 个）。React 按**调用顺序**识别 hook：首次渲染判定「非 workflow」只跑了 4 个 hook 就返回 `null`，第二次判定「是 workflow」跑满 18 个 → `Rendered more hooks than during the previous render`（#310）。宿主的 `SlotErrorBoundary` 捕获后整条 slot 条目不渲染，所以症状是**控件消失**而不是渲染成空。
  - **修法**：把**所有 hook 移到任何条件 return 之前**，`return null` 留在最后一个 hook 之后。没有拆组件、没有条件调用 hook——两个组件的语义与渲染结果完全不变，只是把守卫挪到 hook 之后。两个 effect 的依赖里加上 `state.view.workflow`：hook 现在总会执行，因此「非 workflow 会话不向宿主发请求」这条既有性质改由 effect 内部判定来保持（`test/client.test.mjs` 原有的「被闸门挡住的会话不会向宿主发任何请求」继续通过）。
  - **同源审计（6 个组件逐一）**：`DockStatus` / `TierChip` / `TurnEvidenceCard` / `AssistantActions` 只在 `useWorkflowSession` 之后 return，**其后没有 hook**，无缺陷，未改动。**`SubagentPanel`（1424 行）有问题**：它在 `useWorkflowSession` 之后有连续 return，下面才是 hook，同一个 bug。**`CommandRow`（1092 行）是第三种形状**：`useSessionEvents` 被放在两个 `node` 守卫**之后**，所以「没有 node」的一次渲染调 0 个 hook、「有 node」调 6 个——同样是 #310。三处都已改为 hooks 先行。
  - **静态门**（`scripts/verify-client.mjs`）：新增一项**逐函数**检查——任何函数里，**最后一个 hook 调用之前的条件 `return` 一律失败**（覆盖「hook 之间」与「hook 之前」两种形状）。它用保持行号与缩进的注释/字符串掩码 + 函数边界扫描实现，不引入解析器、不执行产物。**反向验证过**：把 `SubagentPanel`、`CommandRow` 分别还原成原样，静态校验各自报 FAIL 并指名行号。
  - **回归测试**（`test/client.test.mjs` 第 11 节，320 → 412 项）：stub React 现在记录**每次渲染的 hook 调用序列**，断言「先渲染非 workflow、再渲染 workflow」两次的 hook **数量与顺序完全一致**，并对 7 个组件各跑正反两个方向；另断言 `SubagentPanel` 一次渲染真的调用了 6 个 `useState` 与 4 个 `useEffect`（防止未来把 hook 挪进组件体时静默丢一个）。**反向验证过**：还原 `SubagentPanel` 的守卫位置，该节报 3 项 FAIL，并直接打印 `9 → 18` 的 hook 数量差——就是 #310 的触发条件。
  - **边界（未验证）**：这次修复**没有做浏览器验证**。Node 侧能证明 hook 序列稳定、且不再抛错，但真实 React 与宿主 slot 宿主的组合只能由用户重启后确认面板出现。

- **六个界面控件在真实浏览器里全部崩溃（`cannot get property "sessions" without inject`）。** 切到 Workflow 会话后 `TierChip` / `SubagentPanel` / `DockStatus` / `TurnEvidenceCard` / `AssistantActions` / `CommandRow` 六处 slot 条目同时抛错，宿主日志为 `slot entry crashed in 'conversation.input.left'` 等。根因有两层：
  - **`client/client.js` 导出的 `inject` 只有 `['slots']`，漏了 `sessions`。** Cordis 的服务访问是 proxy getter：读一个不在**本插件** `inject` 里声明的服务名**不返回 `undefined`，而是直接抛** `cannot get property "<name>" without inject`。`sessionsOf(ctx)` 里 `if (ctx.sessions !== undefined …)` 这一行在 try/catch **之外**，异常从 React 渲染里逃逸，六个控件一起挂。
  - **加固：所有 `ctx.<service>` 直接读取改为不会抛错的路径。** 新增 `serviceOf(ctx, name)`（优先 `ctx.get(name)`——Cordis 文档里的免注入读取，未声明时返回 `undefined`；属性读取作为普通对象 ctx 的兜底，也包在 try/catch 里），`sessionsOf` 与 `registerEntry` 都改走它。`apply()` 在宿主同时缺 `slots` 与 `sessions` 时也不再抛错。
  - **服务名的核实依据**（不是猜）：宿主自己的客户端插件都在读同一个名字——`dsh-client-ui-chat` 的 `inject = [slots, sessions, uiWorkspace, uiSession, uiConversation, locale, configForms, connection, remote, remote.session, sidebarRight, fileDrag]`、`dsh-client-ui-session` 的 `[sessions, slots, remote, remoteAccess]`、`dsh-client-ui-model-selection` 的 `[commandUi, locale, sessions, slots, remote, remote.session]`，本机已装的第三方 `dsh-codex-effort-slider` 也是 `[slots, sessions, modelDirectories, remote, remote.session]`；提供者是 session controller，以 `ctx.reflect.provide('sessions', …)` 注册。**刻意不声明** `remote` / `remote.session`（本插件不走 RPC，面板用的是自己的 `connection.fetch` 路由）、`locale`（文案只有中文）、`theme`——多一个必需服务就多一种 fiber 停在 PENDING 并连带丢掉 slot 的可能。
  - **区分两种 `inject`**：`package.json` 的 `dsh.client.inject` 是**包依赖**（模块到达顺序），`client.js` 导出的 `inject` 是**客户端服务名**（决定 `ctx.<service>` 可读）。这次坏的是后者，前者没动。
  - **回归测试**（`test/client.test.mjs`，193 → 227 项）：新增第 9 节，用**忠实复刻 Cordis 的假 ctx**（proxy 对所有未声明属性抛 `cannot get property ... without inject`，`get()` 返回 `undefined`）断言 `exports.inject` 含 `slots` 与 `sessions`；六个组件在未声明 `sessions` 的 ctx 下**不崩溃**（前五个降级为 `null`，`CommandRow` 仍渲染——`wf-*` 命令名本身就是凭证）；同一批组件在正常 ctx 下仍渲染；`sessionsOf` / `serviceOf` 在任何 ctx 形状下都不抛错。**反向验证过**：把 `sessionsOf` 与 `inject` 还原成 0.5.0 的写法，该节报 14 项 FAIL（含逐组件的 `cannot get property "sessions" without inject`），说明断言不是空转。
  - **静态门**（`scripts/verify-client.mjs`）：新增两项——`exports.inject` 必须含 `slots` 与 `sessions`（缺一项即失败，并给出 Cordis 抛错的解释），产物里不许有未审计的裸 `ctx.<service>` 读取。同样反向验证过：把 `sessions` 从数组里去掉，静态校验立刻失败。
  - **文档**：README「界面」新增两种 `inject` 的对照表；人工验收清单第 2 步改为硬要求——**控制台不得出现任何 `cannot get property ... without inject` 或 `slot entry crashed in '...'`**，并把六处 slot 名逐一列出。
  - **边界（未验证）**：这次修复**没有做浏览器验证**。Node 侧能证明「未声明 `sessions` 时不再抛错」与「声明后取到的是服务本身」，但真实宿主里 Cordis 版本、fiber 生命周期与 slot 宿主实现的组合只能由用户重新挂载后看控制台确认。
- **fixture 脱敏漏检（阶段 E 验收抓到）**：第一版 `windows-user-home` 正则只允许**一个**路径分隔符，而 fixture 每行是 JSON——真实分隔符在文本块里是 `\\`、在 `tool/call.arguments` 里是 `\\\\`，因此所有反斜杠形式的 `C:\Users\<名>` 全部漏检，只抓到正斜杠形式；同时机器字面量只覆盖 `os.userInfo().username`，没有覆盖 Windows 主目录名（数字账号 id，如 `27483`）。另有「盘符前不得是单词字符」的断言把 `]\nD:\CodeFile\...` 这类紧跟 JSON 转义的路径一并排除。现在分隔符接受任意转义深度，起始断言同时接受 JSON 转义与非单词字符，字面量覆盖用户名与主目录名，并新增盘符兜底与工作区前缀脱敏。已修到 `grep -c 27483 test/fixtures/sessions/*.jsonl` 全为 0、fixture 里不存在任何真实绝对路径；决策未变（规则仍 `{"allow":4,"evidence":3}`，只有 `mutatedFiles` 的路径前缀变成占位符）。
- `trailingFailures` 早已算出却没有进入规则：同签名 streak 之外的连续失败（尤其交替失败）不会触发止损。
- 守卫每轮收尾全量重读会话日志；长会话下成本随历史线性增长。
- `st-ready` 引用不存在的 `st-ship`（0.4.3 起存在）。
- 交叉引用校验无法发现裸反引号形式的悬空技能引用。

## [0.4.3] - 2026-11-27

### Changed

- **README 重写**：新增「设计来源」一节，逐条声明 Karpathy 四原则、Claude Code 行为提示词（组织方式借鉴，正文原创）、Matt Pocock 技能包（MIT）、dsh-stack（MIT）、DSH standard 预设与 dsh-ops 各自的贡献边界；「What you get」清单改为「核心机制」（用户视角）与「实现说明」（关键取舍）两层；全文改为陈述句，补充五个 `disable-model-invocation` 技能的权限设计说明与压缩阈值等具体数值。仅文档变更，无代码改动。

## [0.4.2] - 2026-11-27

### Fixed

- **补齐包入口**（awesome-dsh-plugin 收录评审指出）：0.1.0–0.4.1 的 `package.json` 一直没有 `main` 字段，包里也没有任何可被 Node 解析的入口——安装成功后 `require.resolve('dsh-oh-my-workflow')` / `import 'dsh-oh-my-workflow'` 直接 `MODULE_NOT_FOUND`。新增 `index.mjs`（纯元数据导出：name/version/description/bundlePatch/peerDependencies，不挂载任何东西——本包是 bundle 行 + CLI，不是单个 Cordis 插件，本来就没有 `apply()` 可导），声明 `main` 与 `exports`，并列入 `files` 白名单。
- 防再犯：`verify-manifest.mjs` 新增 5b 断言——`main` 必须指向真实存在且在 `files` 白名单里的文件；`import-smoke.test.mjs` 把 `./index.mjs` 纳入真实加载清单。
- 说明：DSH 宿主不受此缺陷影响——bundle 组合走 `dsh.bundle.patch` → `cordis.patch.yml` → 包内文件路径，从不 import 包根；这是按「装上就该能解析」的收录标准补的完整性。

## [0.4.1] - 2026-11-27

### Fixed

- **修复 0.4.0 致命缺陷：`behavior.mjs` 模板字符串里的裸反引号**。第 74 行「落到 \`.agent/workflow/\`」两侧的反引号未转义，直接终止了模板字面量，模块加载即抛 `ReferenceError: workflow is not defined`，`workflow-behavior` 行报 `never started`，**整个 Workflow 预设无法挂载，新会话无法创建**。根因是上轮「文档禁令冲突」修复的编辑引入；verify-mount 的静态检查抓不到这类语法错误。
- 新增 `test/import-smoke.test.mjs` 并接入 `npm test` 与 `prepublishOnly`：**真实 import** preset 挂载的全部本地行模块（dsh-ops 依赖的两个降级为解析检查）。已做反向验证——把该 bug 重新注入时烟测确实失败。0.4.0 的教训：静态断言不能替代真实加载。

## [0.4.0] - 2026-11-27

### Added

- **行为规范段**（`preset/behavior.mjs`，新增 `workflow-behavior` 行）：把减少空转轮次的规则写成常驻提示词段，独立注册 `workflow:behavior`（order 1，`interpolate: false`）。内容覆盖：信息足够就动手、只按最可能的读法推进并说明取了哪种、一轮之内做完、不重新论证已定事实、只报告实际发生的事（失败第一句说）、结论先行、代码风格（默认不写注释、不过早抽象、不为不可能的情况兜底）、子代理简报纪律。约 2.3 KB，中文蒸馏，不引入第三方提示词原文。
  - 之所以独立成行而不是扩写 `persona.prefix`：persona 严格插值，正文里一个 `{{` 就会让会话首次渲染直接失败；独立段落可单独关闭且不影响身份槽。
- **结构化压缩**（`preset/compaction.mjs`，新增 `workflow-compaction` 行）：在 `compaction-basic` 之后包装宿主已挂载的引擎实例，只替换最后一条总结指令并剥离 `<analysis>` 草稿。相对宿主默认指令新增：`<analysis>` 草稿段、九段式检查点、**明确说明被裁剪工具结果**（`[... tool result middle pruned ...]`）的处置方式、单独的「所有用户消息」段、安全约束原文保留。仅替换最后一条 user 消息，前面消息按引用保留，KV 缓存前缀不失效。
- 计划模式引导改写「Make the plan decision-complete」一段：改为 Claude 结构——先给 **Context**（为什么做、预期产出）、只给推荐方案（要权衡就给推荐+主要代价，不做方案罗列）、跨多文件重复同一模式时描述一次并给代表性路径、明确 API/边界/失败模式、复用已有工具需带路径、必含 **Verification** 验证段。该段是宿主 `plan:policy`（order 500，条件渲染）的部署侧内容，仅计划模式激活时注入，不影响普通轮次。
- 校验加固：`verify-preset.mjs` 新增行为段与压缩段的装配断言（含「不得 import 宿主压缩包」）；`verify-host-contract.mjs` 新增「引擎行必须在补丁行之前」与 `compaction` service 名检查；`routing.test.mjs` 从 10 项增至 15 项。

### Changed

- **标准档加入轻量澄清**：路由表标准档行为改为「轻量澄清（grilling 一轮：缺口问题一次问完，给推荐答案）→ 简短计划 → 实现 → 验证 → 自查」，并明确「只问答案会改变做法的问题；目标真正明确就跳过，不为问而问」。快速档维持不追问。
- **深入档改为文档优先、执行解耦**：澄清/建模/追问完成后不直接实现——规格/计划/ADR 落盘到 `.agent/workflow/`，汇报文档位置后**停在执行前**；是否执行、何时执行、按什么顺序（implement / implement-spec / code-review）由用户决定。用户明说「澄清完直接做」时例外连续推进。persona 与反模式同步。
- `turn-guard` 的 steer 文案改为指向提示词中已有的规则（「把结果放进同一段汇报」「然后正常收尾」），从「新要求」变成「提醒」，减少守卫与提示词互相矛盾的情况。

### Notes

- **计划模式与既有机制的衔接**：`plan:policy`（order 500）仅在计划模式激活时条件渲染，晚于 behavior（order 1）。为此 behavior 的边界段显式让位——计划模式期间只探索不实现；深入档的「澄清/建模/写规格经用户确认」明确属于「下一步必须由用户决定」，不受「信息足够就动手」约束；汇报段对「不创建过程文档」的禁令改为按分档规则执行（快速档不建、标准/深入档落 `.agent/workflow/`）。守卫与计划模式无交互：计划模式轮次是纯探索、零改动，evidence 规则读的是「改动后必须有验证」，纯探索轮不会触发打回。
- 压缩补丁的失败策略是**完全回退**：取不到 `ctx.get('compaction')`、引擎没有 `summarize` 钩子、或补丁抛错时，只记一条日志，宿主原有压缩行为不变。压缩永远不该因为本行存在而变差。引擎的 `regionDependencies` 以 `(input, owner, abort) => this.summarize(...)` 动态读取实例属性，因此包装实例对所有压缩路径（自动压力、溢出恢复、`/compact`）一致生效。
- 未采用「子类化 `BasicCompactionEngine`」方案：该包位于 DSH 应用归档（`app.asar`）内，profile 侧 `require.resolve` 无法解析，导入失败会让整个 `compaction` 组失去引擎——比不压缩严重得多。

### Fixed

- **长任务进度文件互相覆盖**：`st-context-reset` 原文写「create PROGRESS.md at the repo root」且第 5 步是整篇重写指令，而 `wf-project-init`/persona 说 `.agent/workflow/PROGRESS.md`、`st-plan-loop` 说「PLAN.md, or the PROGRESS.md」——三个技能给出的路径互相矛盾，导致后一个长任务直接覆盖前一个未完成任务的状态。现在统一为：每个长任务一个 `PROGRESS-<task-slug>.md`（放 `.agent/workflow/`），**Goal 仍描述当前任务才续写，描述别的任务永不覆盖、永不追加**；`st-plan-loop`/`st-verify-loop`/`st-unstick`/`wf-route`/`wf-project-init`/persona 六处引用同步该口径。

## [0.3.0] - 2026-11-25

### Added

- 复杂/深入档与长任务的**多 agent 协作**纪律：persona、`wf-route`、`wf-engineering` 明确要求把工作拆成可独立推进的子任务，用 `subagent`（全新上下文，可并行）/`subagent_fork`（继承上下文）委派，宽搜索/批量阅读/独立评审/批量扇出分别交给子代理或 `workflow`；主线只保留目标、决策与集成，子代理只回传结论与证据，控制上下文膨胀。
- `wf-route` 深入档流程加入“拆分并行委派”，并新增“复杂/长任务全自己扛”的反模式。

## [0.2.0] - 2026-11-25

### Changed

- `turn-guard` 规则 A（改完必须验证）默认改为 **balanced** 判定：本轮在**首个改动之后**只要出现过一次成功验证就算通过，之后的收尾小改动不再反复触发打回。仍可通过 `evidenceScope: strict` 恢复旧的“验证必须在最后一次改动之后”语义。
- 官方 `bash`/`pwsh` 的成功结果现在会被识别：这类工具只在非零退出时输出 `[exit code: N]`，因此“非 error 且无标记”视为 exit 0（`assumed-ok`）。OPS `ops_bash` 仍只认显式 `opsShell` 进程事实。可用 `assumeOfficialShellSuccess: false` 关闭。
- 扩大“强验证”命令识别：`bun`/`deno test|check|lint`、`uv|poetry|pdm|pipenv run pytest|mypy|ruff|tox|nox`、`npm|pnpm|yarn|bun run <test|check|verify|build|lint|type|spec|e2e…>`，以及 `dotnet|go|gradle|flutter|deno|bun run` 目标程序。

## [0.1.0] - 2026-11-23

### Added

- Agent preset `workflow` (display name `Workflow`) with three-tier routing
  (quick / standard / deep) and a project-entry discipline.
- OPS native integration through the public `dsh-ops/integration` entry.
- `turn-guard` turn-boundary guard: requires real verification evidence and
  stops a repeated same-idea fix after two failed attempts.
- 22 bundled skills covering requirement questioning, spec writing, ticket
  breakdown, implementation, review, verification and handoff.
- `uninstall-guard` lifecycle guard and the `dsh-oh-my-workflow` CLI
  (`status`, `doctor --fix`, `uninstall`).
- `scripts/verify-manifest.mjs` manifest consistency check, wired into
  `npm test` and `prepublishOnly`.

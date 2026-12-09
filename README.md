# dsh-oh-my-workflow

> 一个 DeepSeek Harness 代理预设：把软件交付的纪律——任务分级、方法技能、真实验证——组装进每次会话。

`dsh-oh-my-workflow` 将 AI 编程助手约束为一条可验收的交付流水线。任务先分级，再选方法，最后以真实验证收尾。

## 设计来源

本插件在以下已有工作的基础上组合而成：

- **Karpathy 的 AI 编程四原则**（先想清楚、保持简单、只做必要修改、以可验证目标驱动执行）——整体设计基线。
- **Claude Code 的行为系统提示词**——行为规范段参考其组织方式；正文为本项目中文撰写。
- **Matt Pocock 工程技能包**（MIT）——12 个工程方法技能，覆盖澄清、建模、写规格、拆工单、实现与评审。
- **dsh-stack**（MIT，源自 aicodeking/deepseek-stack）——7 个栈式循环技能，覆盖计划/评审/验证循环、止损与长任务接力。
- **DSH 宿主 standard 预设**——预设正文逐行镜像它作为组合基座，本插件在其上插入五个本地行。
- **dsh-ops**——文件、Shell 与渐进发现工具面，作为 peer dependency 通过公开的 `dsh-ops/integration` 入口接入。**当前暂不挂载这一行**，原因见 [CHANGELOG](CHANGELOG.md)。

各来源的具体署名与许可见 [NOTICE.md](NOTICE.md)。

## 核心机制

**三档路由。** 每个任务在开始时判定档位，并在首次回复中声明理由：

- *快速档*：目标明确、改动小、风险低。读取必要代码后直接修改并验证，不创建任何过程文档。
- *标准档*：多文件改动或可见行为变化。先做一轮轻量澄清——只问答案会改变做法的问题，目标清楚则跳过——然后给出 3–6 步计划再实现。
- *深入档*：需求含糊、高风险或涉及结构变化。澄清与建模之后，将规格、计划、决策写入 `.agent/workflow/`，停在实现之前；何时执行、按什么顺序执行，由使用者决定。使用者要求连续推进时除外。

**行为规范段。** 一段约 2.5 KB 的常驻提示词，约束每轮的推进方式：信息足够就动手，不再论证已确定的事实；一轮之内做完整个任务，不提前交回控制权；只报告实际观察到的事情，失败写在第一句。这是本插件减少空转轮次、节约 token 的主要来源。

**轮次守卫。** 轮次结束前的串行钩子读取本轮日志，按优先级检查：本轮修改了文件却没有任何成功的验证命令；同一修法连续失败两次；任意调用连续失败三次（即使命令各不相同，说明在换命令而不是换前提）。违反时向会话回灌一条短消息，促使本轮继续。守卫自身抛错时只记录日志，不阻断回合。验证判定默认为 balanced 语义（首轮改动后的一次成功验证即算数），官方 shell 的无标记成功结果按 exit 0 采信；两条都有配置项可以关闭或收紧。

守卫的三项结构性机制：

- **改动事实以宿主观测为准。** 除已知工具名外，守卫读取宿主的 `workspace/changes` 事件与 `workspaceChanges` 摘要，因此 shell 里的格式化器、`git apply`、MCP 工具造成的改动不再隐形。宿主没有该服务时退化为工具白名单；非 git 仓库下宿主只记录文件工具的编辑。
- **steer 链有跨轮上限。** 只有人类消息会重置计数；goal 轮次、定时提示与守卫自己的 steer 都算续跑，到达上限后守卫停止提醒并记录，避免把「提醒」变成「循环」。
- **决策可度量。** 每条决策写一行 JSONL（规则、决策、链长度、改动与证据摘要、宿主观测与工具事实的差异），steer 链以放行结束时补一条 `resolved`。默认写在 `~/.dsh/oh-my-workflow/telemetry/`，不进仓库。

另有两条建议型规则：上下文压力超过阈值且长任务进度文件过期时要求先落盘（`persist`）；工作记录仍有未完成项时要求做完或明确披露（`pending`，默认关闭，需项目侧 opt-in）。

**结构化压缩。** 上下文接近窗口阈值时（默认 80% 与"窗口减 65,536 token 预留"取小，宿主默认值），宿主压缩引擎触发总结。本插件在引擎实例之上替换总结指令：要求先在 `<analysis>` 草稿中梳理对话，再产出十段式检查点（在原九段之后新增「工作流状态」：档位、当前 ticket、`PROGRESS-<task-slug>.md` 等文件路径、最近一次验证证据、已失败的修法）；明确指示被裁剪的工具结果标记如何处置，不得臆测缺失内容；单独保留"所有用户消息"段，防止纠正性指令在压缩中丢失；并规定证据时效——检查点里的验证证据只对当时的代码状态成立，接手后代码再变必须重跑。落盘前剥离草稿。阈值、保留策略、溢出恢复仍由宿主负责；补丁失败时回退到宿主默认行为。

**多 agent 协作。** 复杂任务不由单线程承担。存在两个以上边界清晰的独立子任务，或需要宽搜索、批量阅读、独立评审时，用 `subagent`（全新上下文，可并行）或 `subagent_fork`（继承当前上下文）委派，大批量扇出用 `workflow`。主线只保留目标、决策与集成；子代理只回传结论与证据。子代理简报按"交代给刚进门的同事"的标准写：说明目标与背景、已查明的事实、期望的产出形式。

## 安装

```sh
dsh plugin --profile web add dsh-oh-my-workflow
dsh plugin --profile web add github:KianWu/dsh-oh-my-workflow   # 从源码安装
```

安装后重启 DSH，新会话的预设列表中选择 **Workflow**（预设 id：`workflow`）。要求 DeepSeek Harness `>=0.2.2-rc.1 <0.2.3-0`，dsh-ops `>=0.5.5 <0.6`（peer dependency，安装时自动解析；当前不挂载 OPS 行，但守卫仍以软依赖方式读取它）。

**0.5.0 不含 OPS Native 工具面。** 会话跑在官方工具面上（`bash`/`pwsh` + `read`/`write`/`edit`/`glob`/`grep`），没有 `ops_*` 工具。原因与恢复条件见 [CHANGELOG](CHANGELOG.md)。

## 实现说明

预设正文逐行镜像宿主的 standard 预设，在其上插入五个本地行。关键取舍记录在此，细节见 [CHANGELOG](CHANGELOG.md)：

**行为规范段的独立注册。** persona 的 prefix 是严格插值的模板，正文里出现任何 `{{` 都会导致会话首次渲染失败。行为规范段因此注册为独立段落（order 1，`interpolate: false`），与身份槽解耦，也可单独禁用。它在渲染顺序上先于 plan:policy（order 500）与工具段落（order 1000+），并显式声明对前者的让位关系。

**压缩引擎的包装式接入。** `@deepseek-ai/dsh-compaction-basic` 位于 DSH 应用归档（`app.asar`）内，无法从 profile 侧解析；直接导入一旦失败，整个压缩组将失去引擎，比不压缩更糟。本插件因此在宿主引擎行之后挂载，通过 `ctx.get('compaction')` 取已挂载的实例，仅包装其 `summarize` 钩子。取不到引擎或补丁失败时记录一条日志，宿主行为不变。

**与宿主 goal 模式的分工。** `create_goal` 建立的持久目标由宿主在轮次间自动续跑。两者互补而非重叠：goal 适合"按规格执行"阶段，自动续跑推动模型完成整份规格；深入档的澄清与建模阶段应避免建立 goal，因其停顿点需要使用者控制。轮内止损由守卫的 unstick 规则承担，轮间上报由 goal 的 `blocked` 状态承担。跨会话的接力由长任务技能的 `PROGRESS-<task-slug>.md` 承担（每个任务一个文件，不互相覆盖）。

**卸载安全。** 卸载或停用时，生命周期守卫仅在默认预设指针指向 `workflow` 时将其复位到 standard，避免悬空指针导致新会话失败。不触碰其他预设的选择。

**子代理模型路由由 `dsh-subagent-models` 插件提供。** 本包不再自带实现；要限制子代理模型，请安装并配置那个插件。原因见 [CHANGELOG](CHANGELOG.md)。

## 技能清单

25 个技能全部随包内置，挂载时从本包目录加载。来源与许可见 [NOTICE.md](NOTICE.md)。

| 分组 | 技能 |
| --- | --- |
| 入口与工程基线（本项目原创） | `wf-route`, `wf-project-init`, `wf-engineering` |
| 工程方法（Matt Pocock 技能包，MIT） | `grilling`, `grill-with-docs`, `domain-modeling`, `codebase-design`, `to-spec`, `to-tickets`, `implement`, `implement-spec`, `code-review`, `improve-codebase-architecture`, `wayfinder`, `handoff` |
| 栈式循环（dsh-stack，MIT） | `st-plan-loop`, `st-review-loop`, `st-verify-loop`, `st-unstick`, `st-ledger`, `st-context-reset`, `st-ready` |
| 交付闭环（本项目原创） | `st-spec-freshness`, `st-bug-triage` |
| 并行隔离（本项目原创） | `st-worktree` |

其中五个技能（`to-spec`、`to-tickets`、`implement`、`implement-spec`、`improve-codebase-architecture`）设为 `disable-model-invocation: true`：模型不能自主加载它们，写规格、拆工单、按规格实现必须由使用者发起。这是深入档"文档优先、执行解耦"的权限层保障。

## 命令

Workflow 会话里可用 15 个 `/wf-*` 命令。它们只在本预设的会话中注册，其他预设看不到。

| 命令 | 作用 |
| --- | --- |
| `/wf-spec` | 加载 `to-spec`：把当前对话综合成规格 |
| `/wf-tickets` | 加载 `to-tickets`：把计划或规格拆成工单 |
| `/wf-implement` | 加载 `implement`：按规格或工单实现并验证 |
| `/wf-implement-spec` | 加载 `implement-spec`：实现已发布的规格与工单 |
| `/wf-architecture` | 加载 `improve-codebase-architecture`：扫描深模块机会并产出报告 |
| `/wf-route` | 加载 `wf-route`：判定档位与长任务分支 |
| `/wf-init` | 加载 `wf-project-init`：初始化或补充项目入口文档 |
| `/wf-verify` | 加载 `st-verify-loop`：改—跑真检查—修根因—再跑 |
| `/wf-review` | 加载 `code-review`：从 Standards 与 Spec 两轴评审 diff。需要「作者视角 + 新上下文、最多四轮」的评审循环时用 `st-review-loop` 技能（本命令只做单次两轴评审） |
| `/wf-handoff` | 加载 `handoff`：把当前对话压缩成交接文档 |
| `/wf-status` | 汇总守卫决策遥测：各规则决策数、steer 数、`resolved` 数、链耗尽次数、宿主观测到但工具没看到的文件数 |
| `/wf-stop` | 重置本会话的守卫 steer 链与本轮预算 |
| `/wf-board` | 任务板：`status`（默认）显示 Team 开关与工单对账；`on` / `off` 由你显式开关 Team；`import [特性]` 幂等导入工单；`sync` 只对账 |

前五个命令是那五个 `disable-model-invocation: true` 技能的唯一入口：模型无法自主加载它们，命令由使用者发起。命令加载技能前会检查 `invocation.userInvocable`，被拒绝时返回错误而不是静默注入；注入的是与宿主 `skill` 工具同形状的 `<skill_content>` 块，使用者写在命令后面的参数作为独立文本块跟在技能块之后。

`/wf-status` 读取 `~/.dsh/oh-my-workflow/telemetry/*.jsonl`（尊重 `DSH_HOME`），并把 `.agent/workflow/verify.json` / `guard.json` 里 `telemetryFile` 声明的文件一并纳入；没有声明或读不到时会在输出里明说「未包含项目自定义 telemetryFile」，不会静默漏掉。空目录时直接说明「还没有守卫遥测」并给出扫描目录，不会报错。`/wf-stop` 只清零当前会话的链与预算：守卫不会被关闭，其他会话与遥测文件不受影响，正在进行的轮次也不会被取消。

## 交付闭环

三件事，目标都是「一次错误改动不要毁掉整轮」与「规格不要腐烂」：规格保鲜检查、bug 三态通道、收敛循环，各有对应技能。

> 检查点 / 回滚请使用独立的第三方检查点插件，本包不内置。

### 规格保鲜检查

实现前**一次**检索，产出可验证的判定，不是感觉。检索根固定：`.agent/workflow/{specs,tickets,decisions,plans}` 与 `docs/{specs,adr}`。token 只取请求里真实出现的标识符（路径、文件名、`snake_case` / `kebab-case` / `camelCase`），不取普通英文词。

| 判定 | 条件 | 义务 |
| --- | --- | --- |
| `conflict` | 命中 `status: superseded` / `rejected` / `deprecated` / `abandoned` / `withdrawn` 的文档 | **停下来问用户**：改那份文档，还是照旧实现 |
| `overlap` | 有命中但无过期状态，或工单已 `done` | 继续，以既有文档为准并说明跟的是哪一份 |
| `clear` | 有文档但无命中 | 继续，写出带文档计数的「无冲突声明」 |
| `empty` | 根本没有可检索的文档 | 继续，但只能说「没有可对照的文档」——**不能说「无冲突」** |

`st-spec-freshness` 已接进 `implement` 与 `implement-spec`，产出必须带文件与行号。

### bug 三态通道

`verified` / `partial` / `failed`，由本轮事实推导，复用守卫的证据强度（只有前台退出码 0 才算证据）。

| 状态 | 条件 | 报告内容 |
| --- | --- | --- |
| `verified` | 强检查在改动之后跑过、覆盖每个被改文件、且无遗留失败 | 命令 + 退出码 + 覆盖的文件 |
| `partial` | 有成功命令但强度不足，或只覆盖部分文件，或根本没有改动 | 哪条命令、覆盖了什么、哪些文件没被覆盖 |
| `failed` | 没有任何成功命令，或轮次结束时仍有失败 | 最后一条失败输出 + 下一步确切命令 |

判定顺序固定：没有成功命令 → `failed`；只有弱检查 → `partial`；强检查但未覆盖全部 → `partial`；结束时仍有遗留失败 → `failed`（即使前面有通过的强检查）；**没有改动** → `partial`（解释不算修复）。技能 `st-bug-triage` 与 `preset/guard/triage.mjs` 共用同一张表。

### 收敛循环

`st-verify-loop` 的停止条件从散文变成算术，四条按序判定：

1. 没跑过任何真实检查 → 未收敛；
2. **同一个修法连续失败两次**（同命令 + 同错误）→ 立刻停，转 `st-unstick`，不等迭代上限；
3. 迭代上限（默认 5 次）→ 停止编辑，交回用户；
4. **连续 2 次通过**才算收敛——一次通过只证明最后一次修法，不证明稳定。

任何一次失败都清零连续通过计数。判定实现在 `preset/guard/convergence.mjs`。

## 界面

装上本包并切到 **Workflow** 预设后，对话界面会多出五处控件（状态条、档位芯片、证据卡、命令行、助手动作）；非 Workflow 会话一律不出现（判不出预设时也不出现）。

| 位置 | 内容 | 数据来源 |
| --- | --- | --- |
| 输入框下方状态条（`conversation.composer.dock`） | 当前档位、最新轮次、本轮改动数、是否有成功的强验证、本轮被守卫打回次数、steer 链长度与是否封顶、「补验证」按钮 | 会话 durable 事件 + 宿主快照 |
| 输入框左侧档位芯片（`conversation.input.left`） | 快速 / 标准 / 深入 三个按钮 | 只下发指令，见下 |
| 每轮末尾证据卡（`conversation.chat.turnTail`，`id: oh-my-workflow.turn-evidence`） | 本轮改了什么、最后一次强验证命令与退出码、是否被守卫打回 | 会话 durable 事件 |
| `/wf-*` 命令行（`conversation.chat.commandview`） | 命令名、参数、完成/失败/执行中、结果文本 | 命令节点（durable 事件折叠而来） |
| 助手消息动作（`conversation.chat.assistant-actions`） | 「转为工单」→ `/wf-tickets`、「交接」→ `/wf-handoff` | 会话绑定 |

**档位芯片只能下发指令，不能强制模型。** 点一下等于执行 `/wf-route 快速`（或标准 / 深入）：宿主把 `wf-route` 技能连同参数注入会话，由模型自己判断要不要按这一档做。按钮的 tooltip 与本节都写明这一点；状态条里的档位是从会话事件**尽力解析**的（优先 `/wf-route` 的参数，其次模型自己在回复里写的「标准档」之类），模型可能自行改档而不声明。

**UI 不是唯一真相。** 状态条的每一项都能从会话日志重算：档位、轮次、改动、强验证、守卫打回都读 `binding.eventSource` 的 durable 事件窗口；刷新、换窗口、恢复会话看到的都一样，客户端不保存任何状态。只有三样不在日志里——守卫的 steer 链（`/wf-stop` 能不留痕迹地清零）、生效选项、遥测汇总——由宿主侧 `preset/client-support.mjs` 提供的 `POST /api/oh-my-workflow.snapshot` 给出。**取不到时那一项直接不显示**（不显示「steer 链」这一格），绝不报错；宿主没有 `connection` 服务时整条路由不注册，界面照常工作。

客户端产物是手写单文件 `client/client.js`（`window.__ModuleLoader__.load` 包装，无构建链）；`package.json` 用 `dsh.client`（`platform: 'web'` + 包依赖 `inject`）与 `exports["./client"]` 声明它。

### 人工验收清单

客户端没有自动化界面验证，下面这些需要在真实界面里确认。

1. 装上本包（`dsh plugin add` 或 link 安装）后**重启 DSH**，新建会话并选择 **Workflow** 预设。
2. 打开浏览器控制台，确认没有报错。
3. 输入框下方应出现状态条：档位、轮次、改动、强验证、守卫打回；有守卫 steer 过时还应出现「steer 链 n/4」，封顶时带「（已封顶）」。
4. 输入框左侧应出现「快速 / 标准 / 深入」三个按钮；把鼠标停上去应看到「只下发 /wf-route 指令，不能强制模型按该档位执行」。
5. 点「深入」：会话里应出现一条 `/wf-route 深入` 命令行（我们自己的渲染，带「完成」与结果文本），模型随后按 `wf-route` 技能处理；**不会**有任何强制切换。
6. 让模型改一个文件并结束本轮：状态条应显示「改动 N 处」，若没有成功验证则显示「强验证：无」，并可能多出「守卫打回 ×1」；本轮末尾应出现证据卡。
7. 点状态条上的「补验证」：应执行 `/wf-verify`（会话里出现该命令行），模型补一次真实验证。
8. 在一条助手消息下方点「转为工单」/「交接」：应分别执行 `/wf-tickets` / `/wf-handoff`。
9. 切到 **Standard**（或任何别的预设）会话：以上五处控件**都不应出现**。
10. 断开宿主（或用一个没有 `connection` 服务的 profile）：状态条应少掉「steer 链」那一格，其余照常，界面不报错。
如果第 2–10 步有任何一项不成立，先看浏览器控制台：出现 `[dsh-oh-my-workflow] 注册 … 失败` 说明对应 slot 在当前宿主版本里没被声明。

## 任务板与并行隔离

工单从 markdown 变成可见任务板；会改文件的并行子代理互不覆盖。

### 工单 ↔ 任务板映射

本地 markdown tracker（`to-tickets` 写的 `.agent/workflow/tickets/<特性>/<NN>-<slug>.md`）仍是**可读真源**。任务板是它的投影，字段对应关系是显式的：

| markdown 工单 | 任务板任务 |
| --- | --- |
| 一级标题 `# 01: <标题>` | `subject`（超过宿主 200 字符上限截断） |
| `**What to build:**` + 验收清单项 | `description` |
| `**Blocked by:** 01, 02` | `blockedBy`（换成真实 task id） |
| `**Write scopes:** \`src/api/\`` | `writeScopes`（工作区相对路径前缀） |

**幂等靠映射文件，不靠任务板。** 映射写在 `$DSH_HOME/oh-my-workflow/boards/<项目名>-<路径摘要>.json`，**不进项目仓库**——任务 id 属于某个会话树，跟着仓库走只会指向别人机器上不存在的任务。每个工单在映射里记一条 `{ taskId, hash }`，`hash` 由标题、正文、阻塞边与写范围算出：

- 已记录且任务还在 → **跳过**，不会重复创建；
- 内容变了 → 报 `changed`（markdown 已改动），**不自动改写任务**：改写等于让任务板变成第二个互相冲突的真源；
- 映射里的任务已不在板上（被删或来自别的会话）→ 报出来并停下，不按旧键重建（那正是重复任务的来源）。

**依赖顺序是真的。** 宿主自己的任务图校验会拒绝「阻塞边指向不存在的任务 / 自引用 / 成环」，所以导入按工单编号顺序建，编号小的先建；某个阻塞工单还没有对应任务时，依赖它的工单被**延迟**并给出原因，而不是猜一个 id。

### Team 的显式开关

启用 Team 是**会话级持久选择**（宿主追加 `team/mode` 事件，四个 `team_task_*` 工具在 step preparation 时按它解析可用性）。所以**预设行绝不自动调用 `setEnabled`**——那等于给每个 Workflow 会话塞一个用户没要过、也看不见怎么撤销的任务板。开关只由用户发起：

| 命令 | 作用 |
| --- | --- |
| `/wf-board` / `/wf-board status` | 显示 Team 开关状态、任务板统计（含 `ready` 就绪数、写作用域重叠告警）与工单对账 |
| `/wf-board on` | 启用（回执写明「关闭 → 启用」）；已经是启用状态时不重复写事件 |
| `/wf-board off` | 关闭（回执写明任务由宿主保留，只是工具不再可见） |
| `/wf-board import [特性]` | 把工单建成任务（幂等；任务板未启用时拒绝并说明先 `on`） |
| `/wf-board sync` | 只对账：未导入 / markdown 已改动 / 映射里多出来的 |

只有根会话能改这个开关（宿主的 `TEAM_LEAD_REQUIRED`），子代理不能替根会话做选择——命令会把这条拒绝翻译成人话。宿主没有 `agentTeams` 服务时（例如只装了 base 之外的精简组合），每个子命令都给出明确降级说明：**任务板不启用，工单仍是 markdown**，预设照常挂载。

### worktree 隔离的落点

persona 里「会改文件的并行子任务各自在独立 git worktree 里做（宿主提供 worktree 工具时）」这句话，落点是 `st-worktree` 技能。它给出的是可执行规则，不是口号：

- **先判断要不要开**：只读普查不开；只有一个子代理改文件不开；多个子代理改**不同**文件可以不开（但要写清写范围）；可能碰同一批文件才必须开；主线自己也在改时给子代理开。
- **能力要探明**：工具面里有没有 `create_worktree`。没有就走降级，**不要用 shell 自己拼 `git worktree add`**（绕过宿主沙箱策略与工作目录发布）。
- **真实语义**：`name` 是新分支名同时是目录名（小写连字符，省略则生成唯一名）；`from`（宿主内部 `baseRef`）默认 `HEAD` 且**不 fetch**；**重名直接失败**；**未提交的改动留在源 checkout**；调用后**本会话工作目录被切过去**；离开用 `working_directory` 的 `cd`，checkout 与分支保留；宿主**只有** `create_worktree`，没有 list / remove。
- **降级四条**：改成串行、只让一个子代理动文件、按文件切分写范围、主线独占写入。汇报时必须说明用了哪一条与原因。

worktree bundle 是独立 bundle（`@deepseek-ai/dsh-experimental-worktree` 提供 `worktrees` 服务，`@deepseek-ai/dsh-experimental-tool-worktree` 提供 `create_worktree`），**不在 `dsh-base`、也不在默认桌面 profile 里**——所以「没有该能力」是默认现实，预设必须照常挂载。

## CLI

```sh
dsh-oh-my-workflow status                     # 查看各 profile 的安装状态与默认预设指针
dsh-oh-my-workflow doctor [--fix] [--dry-run] # 检测并修复悬空指针与残留配置
dsh-oh-my-workflow uninstall [--dry-run] [--yes]
dsh-oh-my-workflow init [--target <项目根>] [--dry-run] [--with-work-records]
                                             # 生成 .agent/AGENTS.md 初稿（已存在则不覆盖）
```

`init` 是 `wf-project-init` 技能的确定性实现：只写扫描到的事实，未知标「待确认」，绝不覆盖已有文件。技能会优先调用它，找不到命令时才手工扫描。

## 验收与度量

验收任务集（`scripts/acceptance/`）：`run.mjs list` 列出任务，`run.mjs T1.1` 准备干净目录并打印提示词，`--check` 跑文件级断言，`--reset` 清理；任务分 AUTO（文件级断言）与 MANUAL（需看会话记录）。

达成率报告（汇总 `runs/<id>/RESULT.md` 判定与守卫决策遥测；空目录会打印「没有数据」，退出码仍为 0）：

```sh
node scripts/acceptance-report.mjs            # 文本报告
node scripts/acceptance-report.mjs --json     # 机器可读
node scripts/acceptance-report.mjs --runs <dir> --telemetry <dir|文件>
```

> **这个台子没有模型自动执行能力。** 达成率是人工执行 + 自动评分的结果，不是 CI 能自己跑出来的数字。

## 开发

```sh
npm test                    # 运行全部测试
npm run verify:client       # 客户端产物静态校验
npm run verify:mount        # 校验预设挂载（需要可读的 DSH 安装，找不到时 SKIP）
npm run smoke:host          # 在真实 DSH profile 里验证挂载（需要宿主，找不到时 SKIP）
npm run golden:update       # 重写金标准决策基线
npm run acceptance          # 验收任务集 CLI
npm run acceptance:report   # 达成率与守卫度量报告
```

## 许可

MIT（见 [LICENSE](LICENSE)）。内置技能的第三方署名与许可见 [NOTICE.md](NOTICE.md)。

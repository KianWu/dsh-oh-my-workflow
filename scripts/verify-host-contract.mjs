#!/usr/bin/env node
/**
 * Host-contract check for the turn guard and lifecycle guard.
 *
 * These are private host contracts, not public APIs. When one changes, the
 * guard does not throw — it silently stops matching, which is worse. Each
 * assertion below names the exact source fragment the implementation relies on.
 *
 *   node scripts/verify-host-contract.mjs
 *   DSH_ROOT=<extracted app.asar>/dsh node scripts/verify-host-contract.mjs
 *
 * No readable DSH checkout prints SKIP and exits 0 (CI without DSH is normal).
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CANDIDATES = [
  process.env.DSH_ROOT,
  join(ROOT, '..', '.tmp', 'dsh-asar-0.4.0-rc.1', 'dsh'),
  'E:/Profession/DeepSeekHarness/resources/app.asar.unpacked/dsh',
].filter(candidate => typeof candidate === 'string' && candidate !== '')

const isDsh04 = candidate => {
  try {
    const pkg = JSON.parse(readFileSync(join(candidate, 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' && pkg.version.startsWith('0.4.')
  } catch { return false }
}
if (process.env.DSH_ROOT && existsSync(join(process.env.DSH_ROOT, 'package.json')) && !isDsh04(process.env.DSH_ROOT)) {
  console.error(`DSH_ROOT 指向的不是 DSH 0.4.x：${process.env.DSH_ROOT}；拒绝用不兼容的宿主校验当前版本`)
  process.exit(1)
}
const hostRoot = CANDIDATES.find(candidate => existsSync(join(candidate, 'node_modules', '@deepseek-ai')) && isDsh04(candidate))
if (hostRoot === undefined) {
  console.log('SKIP 没找到可读的 DSH 安装；设置 DSH_ROOT=<app.asar 解包后的 dsh 目录> 后重跑')
  process.exit(0)
}

const PKG = join(hostRoot, 'node_modules', '@deepseek-ai')
let passed = 0
const failures = []
const check = (label, fn) => {
  try {
    const detail = fn()
    passed += 1
    console.log(`  ok  ${label}${detail ? `  ${detail}` : ''}`)
  } catch (error) {
    failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
    console.log(`  FAIL ${label} — ${error instanceof Error ? error.message : String(error)}`)
  }
}
const source = (pkg, file) => {
  const path = join(PKG, pkg, file)
  if (!existsSync(path)) throw new Error(`读不到 ${pkg}/${file}（宿主包结构变了）`)
  return readFileSync(path, 'utf8')
}
const must = (haystack, needle, what) => {
  if (!haystack.includes(needle)) throw new Error(`没有找到 ${what}：\`${needle}\``)
}

const preset = readFileSync(join(ROOT, 'preset', 'agent.cordis.yml'), 'utf8')
const listOf = key => {
  const match = preset.match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`))
  if (match === null) throw new Error(`preset/agent.cordis.yml 里没有 ${key}`)
  return match[1].split(',').map(item => item.trim()).filter(Boolean)
}

check('agent/turn-stopping is dispatched serially at turn close', () => {
  const text = source('dsh-agent-loop', 'lib/index.js')
  must(text, '"agent/turn-stopping"', '事件名')
  must(text, 'dispatch.serial("agent/turn-stopping"', 'serial dispatch')
  return 'dsh-agent-loop/lib/index.js'
})

check('the hook payload injects `agent`', () => {
  const text = source('dsh-agent', 'lib/types/dispatch.js')
  must(text, '...payload, agent', 'agent 注入表达式')
  return 'dsh-agent/lib/types/dispatch.js'
})

check('agent.steer exists and wakes next-step', () => {
  const text = source('dsh-agent-loop', 'lib/index.js')
  must(text, 'steer(input)', 'steer 方法')
  const at = text.indexOf('steer(input)')
  const body = text.slice(at, at + 260)
  if (!/send\(input,\s*"next-step",\s*true\)/.test(body)) {
    throw new Error('steer 的实现不再是 send(input, "next-step", true)，唤醒语义可能变了')
  }
  return 'steer -> next-step, wake=true'
})

check('session.snapshotEvents exists', () => {
  // 0.3.0 moved the `Session` class out of `dsh-session` into
  // `@deepseek-ai/dsh-session-store`, which is what `ctx.sessions` and
  // `agent.session` now hand out. The guard reads the instance, not the
  // package, so the assertion follows the class to its new home.
  const text = source('dsh-session-store', 'lib/index.js')
  must(text, 'snapshotEvents(', '方法定义')
  return 'dsh-session-store/lib/index.js'
})

check('official mutation tools are registered by dsh-tool-fs', () => {
  const text = source('dsh-tool-fs', 'lib/index.js')
  const registered = new Set()
  for (const match of text.matchAll(/^\s+name: "([a-z_]+)",$/gm)) registered.add(match[1])
  const official = listOf('mutationTools').filter(name => !name.startsWith('ops_'))
  const unknown = official.filter(name => !registered.has(name))
  if (unknown.length > 0) throw new Error(`${unknown.join(', ')} 不在 dsh-tool-fs 的注册工具里（现有：${[...registered].join(', ')}）`)
  return official.join(', ')
})

check('shell check tools are registered by the host', () => {
  const registered = new Set()
  for (const pkg of ['dsh-tool-bash', 'dsh-tool-pwsh']) {
    const text = source(pkg, 'lib/index.js')
    for (const match of text.matchAll(/^\s+name: "(bash|pwsh)",$/gm)) registered.add(match[1])
  }
  const declared = listOf('checkTools').filter(name => !name.startsWith('ops_'))
  const unknown = declared.filter(name => !registered.has(name))
  if (unknown.length > 0) throw new Error(`${unknown.join(', ')} 不在宿主的 shell 工具里（现有：${[...registered].join(', ')}）`)
  return declared.join(', ')
})

check('preset declares only official mutation and shell tools', () => {
  const mut = listOf('mutationTools')
  const chk = listOf('checkTools')
  if (mut.some(name => name.startsWith('ops_')) || chk.some(name => name.startsWith('ops_'))) {
    throw new Error('preset 仍声明了 ops_* 工具')
  }
  return `${mut.join(', ')} | ${chk.join(', ')}`
})

check('every {{variable}} used by the preset is registered', () => {
  const loopText = source('dsh-agent-loop', 'lib/index.js')
  const registered = new Set()
  for (const match of loopText.matchAll(/systemPrompt\.variable\("([^"]+)"/g)) registered.add(match[1])
  if (registered.size === 0) throw new Error('抓不到任何 prompt variable，抓取方式可能已失效')
  const live = preset.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')
  const used = [...live.matchAll(/\{\{([^}]*)\}\}/g)].map(match => match[1].trim())
  const unknown = used.filter(name => !registered.has(name))
  if (unknown.length > 0) throw new Error(`预设引用了未注册变量：${unknown.join(', ')}（宿主只有：${[...registered].join(', ')}）`)
  return used.length === 0 ? '未使用模板变量' : [...new Set(used)].join(', ')
})

check('cordis effect runs disposers at fiber dispose', () => {
  const text = source('cordis', 'lib/index.js')
  must(text, 'effect(execute, label = "anonymous")', 'effect 方法')
  must(text, 'runDisposable(disposable)', 'dispose 执行入口')
  return '@deepseek-ai/cordis/lib/index.js'
})

check('plugin-manager selectBundle does not clear selectedDefault', () => {
  const text = source('dsh-plugin-manager', 'lib/index.js')
  const at = text.indexOf('async selectBundle(')
  if (at === -1) throw new Error('找不到 selectBundle，宿主插件管理器结构变了')
  const body = text.slice(at, at + 2000)
  if (body.includes('selectedDefault')) throw new Error('selectBundle 现在会写 selectedDefault —— lifecycle 说明需要更新')
  return 'selectBundle 只改 dsh.profile.bundles'
})

check('compaction group disables auto compaction and keeps manual /compact', () => {
  const group = preset.slice(preset.indexOf('- id: compaction\n'))
  const groupBody = group.slice(0, group.indexOf('# ──', 10) > 0 ? group.indexOf('# ──', 10) : group.length)
  if (!groupBody.includes('auto: false')) throw new Error('compaction-basic 未配置 auto: false')
  if (!groupBody.includes("@deepseek-ai/dsh-command-compact")) throw new Error('缺少手动 command-compact')
  if (groupBody.includes('./compaction.mjs')) throw new Error('仍挂载已删除的 ./compaction.mjs')
  if (existsSync(join(ROOT, 'preset', 'compaction.mjs'))) throw new Error('preset/compaction.mjs 文件仍存在')
  const basic = source('dsh-compaction-basic', 'lib/index.js')
  must(basic, '"auto"', 'compaction-basic 的 auto 配置键')
  return 'compaction-basic auto:false + command-compact，无自定义包装'
})

check('commands log raw input as command/run.data.args', () => {
  const text = source('dsh-commands', 'lib/index.js')
  must(text, 'command/run', 'command/run 事件')
  must(text, 'args: parsed.rawInput', 'command/run 的 args 字段')
  return 'command/run carries args'
})

check('systemPrompt.context supports per-session dynamic context refresh', () => {
  const text = source('dsh-system-prompt', 'lib/index.js')
  must(text, 'context(context)', 'systemPrompt.context 方法')
  must(text, 'refreshContext(', 'systemPrompt.refreshContext 方法')
  return 'context(context) + refreshContext()'
})

check('tools.guard registers synchronous monotonic denials checked per agent chain', () => {
  const text = source('dsh-tools', 'lib/index.js')
  must(text, 'guard(guard)', 'tools.guard 方法')
  must(text, 'checkGuards(exec)', 'tools.checkGuards 方法')
  return 'tools.guard + checkGuards(exec.agent chain)'
})

// ---- contracts the guard gained after 0.4.3 ----
// Each of these is read optionally: a host that drops one must degrade to the
// tool-list behaviour, never break a turn. The checks exist so that a silent
// rename is caught here instead of showing up as "the guard stopped working".

check('the session log exposes a ranged snapshot for incremental reads', () => {
  const text = source('dsh-session-store', 'lib/index.js')
  must(text, 'snapshotEvents(fromSeq', '带 fromSeq 的 snapshotEvents 签名')
  return 'snapshotEvents(fromSeq, toSeqExclusive)'
})

check('`workspace/changes` is a known session event type', () => {
  const text = source('dsh-session', 'lib/types/known-event-types.js')
  must(text, "'workspace/changes'", 'workspace/changes 事件类型')
  return 'dsh-session/lib/types/known-event-types.js'
})

check('the workspace-changes service answers summary(sessionId, seq)', () => {
  const text = source('dsh-workspace-changes', 'lib/index.js')
  must(text, 'summary(seq)', 'summary 方法')
  must(text, 'ctx.provide("workspaceChanges"', 'workspaceChanges 的 service 名')
  return 'ctx.get("workspaceChanges").summary(sessionId, seq)'
})

check('the token meter answers contextPressure(session)', () => {
  const text = source('dsh-token-meter', 'lib/index.js')
  must(text, 'contextPressure(', 'contextPressure 方法')
  return 'ctx.get("tokenMeter").contextPressure(session)'
})

check('`user/message` carries the message source the chain reset reads', () => {
  const text = source('dsh-agent-loop', 'lib/index.js')
  must(text, '"user/message"', 'user/message 追加点')
  must(text, 'this.session.append("user/message", message', 'inbox 消息按原样落日志（保留 source）')
  return 'append("user/message", message)'
})

check('turn boundaries are logged, so turn-less events can be attributed', () => {
  // `attributeTurns` inherits the last declared turn for events that carry no
  // `data.turn` (`user/message`). That is only sound if the host logs the
  // boundaries; without them a human message could be attributed to the
  // previous turn and the chain would never reset.
  const text = source('dsh-session', 'lib/types/known-event-types.js')
  must(text, "'turn/start'", 'turn/start 事件类型')
  must(text, "'turn/end'", 'turn/end 事件类型')
  return 'turn/start + turn/end'
})

// ---- contracts the real-host smoke relies on ----
// `scripts/host-smoke.mjs` creates its agent through the host's own creation
// path (mounting the preset inside `setup`) and renders the prompt with the
// host's own renderer. Both are private contracts: if the host renames or
// reorders them the smoke fails with an opaque error — or, worse, silently
// loses every `ops_*` tool — so pin the exact fragments here.

check('agent creation runs `setup` before `agent/created` is announced', () => {
  const text = source('dsh-agent-loop', 'lib/index.js')
  must(text, 'setup?.(agent.ctx, agent)', 'initializeAgent 调用 setup 回调')
  if (!/\bsetup,\s*\n\s*signal,/.test(text)) throw new Error('startAgent 不再把 request.setup 透传给 initializeAgent')
  const at = text.indexOf('setup?.(agent.ctx, agent)')
  const body = text.slice(Math.max(0, at - 6000), at + 4000)
  const rel = text.indexOf('setup?.(agent.ctx, agent)') - Math.max(0, at - 6000)
  const setupAt = body.indexOf('setup?.(agent.ctx, agent)')
  const enterAt = body.indexOf('agents.enter(agent)', rel - 2000 > 0 ? 0 : 0)
  const enterIndex = body.indexOf('.agents.enter(agent)')
  const announceIndex = body.indexOf('.agents.announce(agent')
  if (setupAt === -1 || enterIndex === -1 || announceIndex === -1) {
    throw new Error('找不到 setup / agents.enter / agents.announce 序列')
  }
  if (!(setupAt < enterIndex && enterIndex < announceIndex)) {
    throw new Error(`setup 不再先于 agents.enter / agents.announce：${setupAt}, ${enterIndex}, ${announceIndex}`)
  }
  void enterAt
  return 'setup -> agents.enter -> agents.announce（0.4 startAgent 透传）'
})

check('the system-prompt package exports `renderPrompt`', () => {
  const text = source('dsh-system-prompt', 'lib/index.js')
  must(text, 'function renderPrompt(assembly)', 'renderPrompt 定义')
  const exported = text.slice(text.lastIndexOf('export {'))
  if (!/\brenderPrompt\b/.test(exported)) {
    throw new Error('renderPrompt 不在导出列表里，冒烟脚本的 import 会失败')
  }
  return '@deepseek-ai/dsh-system-prompt/lib/index.js'
})

// ---- contracts `preset/commands.mjs` mirrors ----
// The command row cannot import the host packages (they live inside app.asar),
// so it re-implements two of their shapes. A silent change on the host side
// would not throw — the commands would simply stop finding preset-layer skills
// or inject a differently shaped block — so pin the exact fragments.

check('the scope tag is the symbol `preset/commands.mjs` reads', () => {
  const text = source('dsh-scope', 'lib/index.js')
  must(text, 'Symbol("dsh.scope")', 'scope 标签符号')
  must(text, 'function scopeOf(ctx)', 'scopeOf 定义')
  if (!/function scopeOf\(ctx\) \{\s*return ctx\[kScope\];/.test(text)) {
    throw new Error('scopeOf 不再是「读 ctx 上的 scope 标签」—— commands.mjs 的镜像读取会失效')
  }
  return 'Symbol("dsh.scope")'
})

check('the canonical skill rendering keeps the shape the command row mirrors', () => {
  const text = source('dsh-skill', 'lib/index.js')
  must(text, 'function renderSkillContent(skill)', 'renderSkillContent 定义')
  for (const fragment of ['<skill_content name="${escapeAttr(skill.name)}">', '<skill_resources>', '<skill_instructions>', '</skill_content>']) {
    must(text, fragment, `canonical 渲染片段 ${fragment}`)
  }
  return 'dsh-skill/lib/index.js'
})

// ---- contracts the guard's host-observed changes rely on ----
// `turn-guard` with `observed: true` reads the host's own `workspace/changes`
// summaries so writers outside the tool list still count as mutations. Pin the
// service shape and where it is mounted; a silent host change here would make
// the guard miss changes rather than throw.

check('the workspaceChanges service still exposes summary and diff', () => {
  const text = source('dsh-workspace-changes', 'lib/index.js')
  must(text, 'ctx.provide("workspaceChanges"', 'workspaceChanges 的 provide 调用')
  must(text, 'summary: (sessionId, seq) =>', 'summary(sessionId, seq) 的形状（守卫 observed 路径读它）')
  must(text, 'diff: (sessionId, seq, index, signal) =>', 'diff(sessionId, seq, index, signal) 的形状')
  return 'summary + diff'
})

check('the recorder is mounted by the web bundle, not by the base layer', () => {
  const base = source('dsh-base', 'cordis.patch.yml')
  const web = source('dsh-web-app', 'cordis.patch.yml')
  if (base.includes('@deepseek-ai/dsh-workspace-changes')) {
    throw new Error('base 层开始自带 workspace-changes：冒烟的 overlay 插入行与文档里的「base 没有它」结论都要重写')
  }
  must(web, '@deepseek-ai/dsh-workspace-changes', 'web bundle 里的 workspace-changes 行')
  return 'base 没有，web-app 有（冒烟必须自己插入 overlay 行）'
})

// ---- C: the task board and parallel isolation -------------------------------

check('agentTeams ships in the base layer', () => {
  // Stage C's availability fact: the board needs no web bundle, which is why
  // the smoke's base-only profile can exercise it for real.
  const base = source('dsh-base', 'cordis.patch.yml')
  must(base, '@deepseek-ai/dsh-agent-team', 'base 里的 agent-team 行')
  must(base, '@deepseek-ai/dsh-tool-agent-team', 'base 里的 tool-agent-team 行')
  const team = source('dsh-agent-team', 'lib/index.js')
  must(team, 'super(ctx, "agentTeams")', 'agentTeams 服务名')
  return 'base 声明 agent-team + tool-agent-team，服务名 agentTeams'
})

check('the Team task contract is the one the mapping targets', () => {
  const team = source('dsh-agent-team', 'lib/index.js')
  // createTask / updateTask / listTasks / getTask, and the compare-and-set rule.
  for (const method of ['async createTask(', 'getTask(caller', 'listTasks(caller', 'async updateTask(']) {
    must(team, method, `agentTeams.${method.trim()}`)
  }
  must(team, 'expectedRevision', 'updateTask 的 compare-and-set 字段')
  // `ready` is the dependency-ready signal, and `writeScopeWarnings` the overlap
  // warning — the two derived fields the board reports.
  must(team, 'ready: task.status === "pending" && taskReady(state, task)', 'ready 的派生规则')
  must(team, 'writeScopeWarnings: [...warnings]', 'writeScopeWarnings 字段')
  // A task graph with a missing / self / cyclic blocker is rejected by the host,
  // which is why the mapping defers a dependent instead of guessing an id.
  for (const reason of ['cannot block itself', 'is missing or deleted', 'task dependency cycle']) {
    must(team, reason, `任务图校验（${reason}）`)
  }
  // And the board refuses to work while the session has not enabled Team — the
  // reason `/wf-board import` must require `on` first.
  must(team, 'TEAM_DISABLED', 'TEAM_DISABLED 错误码')
  must(team, 'enable Agent Teams for this Session before using the task board', '未启用时的拒绝文案')
  return 'createTask/getTask/listTasks/updateTask + ready/writeScopeWarnings + 图校验 + TEAM_DISABLED'
})

check('only the root Session may change the Team selection', () => {
  const team = source('dsh-agent-team', 'lib/index.js')
  must(team, 'change Team mode from the root Session', '根会话限制文案')
  must(team, 'TEAM_LEAD_REQUIRED', 'TEAM_LEAD_REQUIRED 错误码')
  // A repeated identical selection must not append a duplicate event: that is
  // what makes `/wf-board on` twice safe.
  must(team, 'if (this.isEnabled(root) !== enabled) root.session.append("team/mode", { enabled })',
    '同值不重复写 team/mode')
  return 'root-only + 同值不重复写（/wf-board on 幂等）'
})

check('the Team tools are added per Agent by the session selection', () => {
  const tool = source('dsh-tool-agent-team', 'lib/index.js')
  // 0.3.0 replaced step-time tool conditions (`when: ({ agent }) => …`) with
  // tools a provider adds for each Agent: the row keeps an AgentToolRegistry and
  // replaces one Agent's set whenever the root Session's Team mode changes. The
  // guarantee the task board depends on is unchanged — a session that has not
  // run `/wf-board on` never sees the four tools — only the mechanism moved.
  must(tool, 'new AgentToolRegistry()', '按 Agent 增删工具的注册表')
  must(tool, 'tools.set(agent, enabled(agent) ? TEAM_TOOL_NAMES : [])', '按 isEnabled 替换该 Agent 的工具集')
  for (const name of ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']) {
    must(tool, `name: "${name}"`, `工具 ${name}`)
  }
  return '4 个 team_task_* 工具由 AgentToolRegistry 按 isEnabled 逐 Agent 增删'
})

check('spawn_teammate does not exist in this host', () => {
  // Stage C's fourth deliverable. It is a **conclusion with evidence**, not an
  // assumption: the host removed it when Team switched to ordinary subagent
  // tools, so no Team spawn path needs separate coverage (Team members are
  // ordinary subagents). The client bundles still carry the string
  // (tool-title and details-view tables), which is exactly what an earlier
  // "it exists" reading was based on.
  const tool = source('dsh-tool-agent-team', 'lib/index.js')
  if (tool.includes('spawn_teammate')) {
    throw new Error('tool-agent-team 里出现了 spawn_teammate：Team 的 spawn 路径需要重新评估')
  }
  must(tool, 'create teammates with a subagent tool', 'tool-agent-team 对旧配置键的拒绝文案')
  // The upgrade guide is the documented reason, and it is shipped with the host.
  const guide = source('dsh', 'docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.md')
  must(guide, '`spawn_teammate` and the Team-scoped `send_message`, `list_agents`, and `interrupt_agent` are removed',
    '移除 spawn_teammate 的升级说明')
  must(guide, 'Replace `spawn_teammate({ name, description, prompt, context })` with `subagent({ description, prompt })`',
    '迁移方式：改用 subagent')
  // The only remaining hits are client UI strings; that is the evidence for
  // "the name survives in the UI, not as a tool".
  const clientTool = source('dsh-client-ui-tool', 'lib/client.js')
  must(clientTool, 'spawn_teammate', '客户端 UI 仍保留该名字（这就是误判来源）')
  return 'tool-agent-team 无该工具；宿主升级指南写明已移除；只有客户端 UI 字符串残留'
})

check('the worktree bundle is separate from the base layer and from the desktop profile', () => {
  const base = source('dsh-base', 'cordis.patch.yml')
  if (base.includes('dsh-experimental-worktree') || base.includes('dsh-experimental-tool-worktree')) {
    throw new Error('base 层开始自带 worktree：冒烟的「缺席」断言与文档里的默认现实都要重写')
  }
  // Both packages exist in the host's node_modules, so the "present" state is
  // reachable by an overlay — which is exactly how the smoke covers it.
  const service = source('dsh-experimental-worktree', 'lib/index.js')
  must(service, 'super(ctx, "worktrees")', 'worktrees 服务名')
  for (const method of ['async create(agent', 'async restore(agent', 'async enter(agent', 'async exit(agent', 'cleanupOf(']) {
    must(service, method, `worktrees.${method.trim()}`)
  }
  const tool = source('dsh-experimental-tool-worktree', 'lib/index.js')
  // 0.3.0 merged `create_worktree` into `enter_worktree` and added
  // `exit_worktree`, which is what `st-worktree` now has to describe.
  must(tool, 'name: "enter_worktree"', 'enter_worktree 工具名')
  must(tool, 'name: "exit_worktree"', 'exit_worktree 工具名')
  if (tool.includes('name: "create_worktree"')) {
    throw new Error('create_worktree 又回来了：st-worktree 的「进入/离开」两段说明要按新工具名重写')
  }
  if (tool.includes('list_worktrees') || tool.includes('remove_worktree')) {
    throw new Error('宿主新增了 worktree 的 list/remove 工具：st-worktree 的收尾说明必须改写')
  }
  // The two parameters `st-worktree` names, and the no-fetch rule. Matched by
  // shape rather than by exact indentation, so a reformat does not fail this.
  if (!/\bname: \{\s*type: "string"/u.test(tool)) throw new Error('enter_worktree 没有 name 参数')
  if (!/\bfrom: \{\s*type: "string"/u.test(tool)) throw new Error('enter_worktree 没有 from 参数（baseRef）')
  must(tool, 'Defaults to HEAD; no fetch is performed', '不 fetch 的语义')
  return 'base 没有；两个包都在宿主 node_modules 里；只有 enter_worktree / exit_worktree（无 list/remove）'
})

check('the worktree bundle patches itself in as a service row plus a tool row', () => {
  // The smoke's second profile reproduces this row set by hand; if the bundle
  // changes its composition the overlay there would silently test nothing.
  const patch = source('dsh-experimental-tool-worktree', 'cordis.patch.yml')
  must(patch, "- id: worktree", 'worktree 服务行')
  must(patch, "name: '@deepseek-ai/dsh-experimental-worktree'", '服务包名')
  must(patch, "- id: tool-worktree", 'tool-worktree 行')
  must(patch, "name: '@deepseek-ai/dsh-experimental-tool-worktree'", '工具包名')
  return 'overlay 需要插入的就是这两行（服务在前，工具在后）'
})

if (failures.length === 0) {
  console.log(`\n✅ 宿主契约校验通过（${passed} 项）：守卫依赖的事件、steer、事件日志与生命周期缺口仍在`)
  process.exit(0)
}
console.error(`\n❌ 宿主契约校验失败（${failures.length} 项）\n`)
for (const message of failures) console.error(`  - ${message}\n`)
process.exit(1)

#!/usr/bin/env node
/**
 * Static composition check: the bundle patch and the preset body agree with
 * each other and with package.json. These failures never make a loud error at
 * install time — they show up as "the preset is not in the roster" or "the
 * skills catalog is empty", so they must be caught here.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const patchPath = join(ROOT, 'cordis.patch.yml')
const presetPath = join(ROOT, 'preset', 'agent.cordis.yml')
const presetDir = join(ROOT, 'preset')

const failures = []
const fail = (message, hint) => failures.push(hint ? `${message}\n    → ${hint}` : message)
const read = (path, label) => {
  if (!existsSync(path)) {
    fail(`${label} 不存在：${path.slice(ROOT.length + 1)}`)
    return ''
  }
  return readFileSync(path, 'utf8')
}

const patch = read(patchPath, 'cordis.patch.yml')
const preset = read(presetPath, 'preset/agent.cordis.yml')

// ---- 1. include path and loader anchors ----
const includeMatch = patch.match(/path:\s*"([^"]*agent\.cordis\.yml)"/)
if (!includeMatch) {
  fail('cordis.patch.yml 里没有找到指向 agent.cordis.yml 的 include 路径')
} else {
  const declared = includeMatch[1]
  const expected = `./node_modules/${pkg.name}/preset/agent.cordis.yml`
  if (declared !== expected) {
    fail(`include 路径与实际不符：声明 ${declared}，应为 ${expected}`, '包名或 preset/ 目录改名后必须同步')
  }
  const suffix = declared.replace(/^\.\/node_modules\/(?:@[^/]+\/)?[^/]+\//, '')
  if (!existsSync(join(ROOT, suffix))) fail(`include 路径的仓库内部分不存在：${suffix}`)
}

const guardRow = /^\s+- id:\s*workflow-uninstall-guard\s*$/m.test(patch)
if (!guardRow) {
  fail('cordis.patch.yml 缺少卸载守卫行（- id: workflow-uninstall-guard）', '停用/卸载后默认指针会悬空')
} else {
  const guardName = patch.match(/- id:\s*workflow-uninstall-guard\s*\n\s+name:\s*"([^"]+)"/)
  if (!guardName || guardName[1] !== './preset/uninstall-guard.mjs') {
    fail(`卸载守卫的模块路径应为 ./preset/uninstall-guard.mjs，实际 ${guardName?.[1] ?? '缺失'}`)
  } else if (!existsSync(join(ROOT, 'preset', 'uninstall-guard.mjs'))) {
    fail('preset/uninstall-guard.mjs 不存在')
  }
  const presetRowId = patch.match(/^\s+- id:\s*preset-([a-z0-9-]+)\s*$/m)
  const guardPresetId = patch.match(/^\s+presetId:\s*([a-z0-9-]+)\s*$/m)
  if (presetRowId !== null && guardPresetId !== null && presetRowId[1] !== guardPresetId[1]) {
    fail(`卸载守卫的 presetId（${guardPresetId[1]}）与预设声明行 id（${presetRowId[1]}）不一致`)
  }
  if (!/^\s+fallbackId:\s*standard\s*$/m.test(patch)) fail('卸载守卫的 fallbackId 应为 standard')
}

// ---- 2. preset metadata ----
const metadata = [
  ['id: workflow', /^\s+id:\s*workflow\s*$/m],
  ['name: Workflow', /^\s+name:\s*Workflow\s*$/m],
  ['order: 7', /^\s+order:\s*7\s*$/m],
]
for (const [label, pattern] of metadata) {
  if (!pattern.test(patch)) fail(`cordis.patch.yml 缺少或改动了 ${label}`, '这些值决定用户看到的预设名册')
}

// ---- 3. required preset rows ----
// dsh-ops and the retired workflow/ralph tools are asserted ABSENT in section 4.
const requiredRows = [
  ['persona', '常驻人格'],
  ['agent-instructions', '项目规则注入'],
  ['workflow-behavior', '行为规范段落'],
  ['workflow-tier-cap', '档位上限模块'],
  ['turn-guard', '轮次守卫'],
  ['workflow-commands', '命令面 /wf-*'],
  ['workflow-task-board', '任务板与工单映射'],
  ['skill-filesystem', '技能根'],
  ['tool-skill', '技能目录工具'],
  ['tool-fs', '文件工具'],
  ['tool-bash', 'shell（unix）'],
  ['tool-pwsh', 'shell（windows）'],
]
for (const [id, label] of requiredRows) {
  if (!new RegExp(`^- id:\\s*${id}\\s*$`, 'm').test(preset)) {
    fail(`preset/agent.cordis.yml 缺少 ${label} 行（- id: ${id}）`)
  }
}

// ---- 4. removed integrations: dsh-ops and retired workflow/ralph tools ----
for (const [needle, label] of [
  ['ops-integration', 'OPS integration 行'],
  ['dsh-ops', 'dsh-ops 包名'],
  ['ops_', 'ops_* 工具名'],
  ['@deepseek-ai/dsh-workflow-ptc', '退役 workflow-ptc 包'],
  ['@deepseek-ai/dsh-tool-workflow', '退役 tool-workflow 包'],
  ['@deepseek-ai/dsh-tool-ralph', '退役 tool-ralph 包'],
  ['workflowEngine', '退役 workflowEngine 隔离'],
]) {
  if (preset.split('\n').filter(line => !/^\s*#/.test(line)).join('\n').includes(needle)) fail(`预设仍包含${label}：${needle}`, 'DSH 0.4 与无 OPS 工具面不允许重新引入它')
}
for (const removedFile of ['ops-integration.mjs', 'compaction.mjs']) {
  if (existsSync(join(presetDir, removedFile))) fail(`已移除的文件仍然存在：preset/${removedFile}`)
}

// ---- 5. skills root and catalog cap ----
if (!/fileURLToPath\(new URL\('\.\/skills',\s*ctx\.baseUrl\)\)/.test(preset)) {
  fail('技能根不是从 ctx.baseUrl 推导的', "应形如 fileURLToPath(new URL('./skills', ctx.baseUrl))")
}
if (!/customSkillDirs:/.test(preset)) fail('技能根必须使用 customSkillDirs（追加而非替换）')
if (!existsSync(join(presetDir, 'skills'))) fail('preset/skills/ 目录不存在，挂载时会直接抛错')

const capMatch = preset.match(/catalogDescriptionMaxLength:\s*(\d+)/)
if (!capMatch) {
  fail('tool-skill 没有配置 catalogDescriptionMaxLength')
} else if (existsSync(join(presetDir, 'skills'))) {
  const cap = Number(capMatch[1])
  let longest = { length: 0, name: '' }
  for (const entry of readdirSync(join(presetDir, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = join(presetDir, 'skills', entry.name, 'SKILL.md')
    if (!existsSync(file)) continue
    const head = readFileSync(file, 'utf8').slice(0, 4000)
    const match = head.match(/^description:\s*(.+)$/m)
    if (!match) continue
    const value = match[1].trim().replace(/^["'](.*)["']$/, '$1')
    if (value.length > longest.length) longest = { length: value.length, name: entry.name }
  }
  if (longest.length > cap) fail(`catalogDescriptionMaxLength=${cap} 会截断 ${longest.name}（${longest.length} 字符）`)
}

// ---- 6. behavioural contract row ----
// The section is worthless if it interpolates (a literal `{{` would kill the
// first render) or if it is ordered after the tool sections (rules about how to
// work must read before rules about which tool to call).
const behavior = read(join(presetDir, 'behavior.mjs'), 'preset/behavior.mjs')
if (!/name: \.\/behavior\.mjs/.test(preset)) fail('preset/agent.cordis.yml 没有挂载 ./behavior.mjs')
if (!/interpolate:\s*false/.test(behavior)) {
  fail('behavior.mjs 的 systemPrompt.section 必须设置 interpolate: false', '正文含 `{{` 时会话会在首次渲染时直接失败')
}
const behaviorOrder = behavior.match(/BEHAVIOR_ORDER\s*=\s*(-?\d+)/)
if (!behaviorOrder) {
  fail('behavior.mjs 没有声明 BEHAVIOR_ORDER')
} else if (Number(behaviorOrder[1]) >= 1000) {
  fail(`BEHAVIOR_ORDER=${behaviorOrder[1]} 排在了 tool:* 段落（1000+）之后`, '工作方式的规则应先于工具规则被读到')
}
if (!/ctx\.systemPrompt\.section\(/.test(behavior)) fail('behavior.mjs 没有注册 systemPrompt 段落')

// ---- 7. compaction backend: host engine with auto:false and manual /compact ----
if (!/id: compaction-basic\s*\n\s+name: '@deepseek-ai\/dsh-compaction-basic'\s*\n\s+config:\s*\n\s+auto: false/.test(preset)) {
  fail('compaction-basic 没有显式配置 auto: false', 'Workflow 关闭自动压缩但保留手动 /compact')
}
if (!/id: command-compact\s*\n\s+name: '@deepseek-ai\/dsh-command-compact'/.test(preset)) {
  fail('compaction 组里缺少 command-compact 行，手动 /compact 不可用')
}
const tierCapSource = read(join(presetDir, 'tier-cap.mjs'), 'preset/tier-cap.mjs')
for (const needle of ['systemPrompt.context', 'tools.guard', 'interpolate: false', "name: 'workflow:tier-cap'"]) {
  if (!tierCapSource.includes(needle)) fail(`tier-cap.mjs 缺少 ${needle}`)
}

// workflow-plan-bridge must live inside the `planning` group after `plan-mode`
// so it shares the isolated `planMode` instance used by `exit_plan_mode`.
const planAt = preset.indexOf("name: '@deepseek-ai/dsh-plan-mode'")
const bridgeRowAt = preset.indexOf('- id: workflow-plan-bridge')
const compactionAt = preset.indexOf('- id: compaction\n')
if (bridgeRowAt < 0 || !/^\s+- id: workflow-plan-bridge\s*$/m.test(preset) || !preset.includes("name: ./plan-bridge.mjs")) {
  fail('planning 组里缺少 workflow-plan-bridge（./plan-bridge.mjs）行')
} else if (!(planAt > 0 && bridgeRowAt > planAt && bridgeRowAt < compactionAt)) {
  fail('workflow-plan-bridge 必须排在 planning 组的 plan-mode 之后、compaction 组之前', '否则会拿到宿主根 planMode 而不是预设隔离实例')
}
const planBridgeSource = read(join(presetDir, 'plan-bridge.mjs'), 'preset/plan-bridge.mjs')
for (const key of ['workflow_plan', 'planMode.set', 'tierCapOf']) {
  if (!planBridgeSource.includes(key)) fail(`plan-bridge.mjs 缺少 ${key}`)
}
const supportSource = read(join(presetDir, 'client-support.mjs'), 'client-support.mjs')
for (const key of ['exportLatestPlan', "action === 'export-plan'", "flag: 'wx'"]) {
  if (!supportSource.includes(key)) fail(`client-support.mjs 缺少导出能力：${key}`)
}

// ---- 7b. guard modules and the mechanisms shipped with the preset ----
// These are the 0.5.0 mechanisms. They are all optional at runtime (a missing
// host service degrades to the old behaviour), so a silent removal would only
// show up as "the guard got weaker" — which is exactly what this pins.
const guardConfig = preset.slice(preset.indexOf('- id: turn-guard'))
for (const [key, label] of [
  ['observed: true', '宿主观测改动（workspace/changes）'],
  ['telemetry: true', '决策遥测'],
  ['unstick:', '同类失败止损开关'],
  ['escalate:', '任意失败升级开关'],
  ['maxSteersPerChain:', '跨轮 steer 上限'],
  ['handoffThreshold:', '交接提醒上下文阈值'],
  ['handoffReminder:', '交接提醒开关'],
]) {
  const pattern = new RegExp(`^\\s+${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm')
  if (!pattern.test(guardConfig)) {
    fail(`turn-guard 行缺少 ${label}（${key}）`, '关掉或改名之前请同步文档、README 与测试')
  }
}
for (const file of ['observed.mjs', 'loop.mjs', 'state.mjs', 'telemetry.mjs', 'workspace.mjs']) {
  if (!existsSync(join(presetDir, 'guard', file))) fail(`preset/guard/${file} 不存在`)
}
const guardSource = read(join(presetDir, 'turn-guard.mjs'), 'preset/turn-guard.mjs')
if (!/from '\.\/guard\/observed\.mjs'/.test(guardSource)) fail('turn-guard.mjs 没有接入宿主观测改动')
// The ledger moved into the shared session state so `/wf-stop` can reset the
// same counters the guard spends; pin both halves of that seam.
const stateSource = read(join(presetDir, 'guard', 'state.mjs'), 'preset/guard/state.mjs')
if (!/createTurnLedger/.test(stateSource)) fail('preset/guard/state.mjs 没有使用增量事件账本')
if (!/from '\.\/guard\/state\.mjs'/.test(guardSource)) fail('turn-guard.mjs 没有接入共享会话状态（/wf-stop 无法重置守卫链）')
if (!/evaluateAdvisories/.test(guardSource)) fail('turn-guard.mjs 没有接入建议型规则（handoff / pending）')

// ---- 7c. command surface ----
const commandsSource = read(join(presetDir, 'commands.mjs'), 'preset/commands.mjs')
if (!/name: \.\/commands\.mjs/.test(preset)) fail('preset/agent.cordis.yml 没有挂载 ./commands.mjs')
for (const [needle, label] of [
  ['userInvocable', 'userInvocable 校验'],
  ['<skill_content name=', '宿主 canonical 技能渲染形状'],
  ['dsh.scope', '镜像的 scopeOf 读取'],
  ['./guard/state.mjs', '守卫状态接缝'],
]) {
  if (!commandsSource.includes(needle)) fail(`preset/commands.mjs 缺少 ${label}（${needle}）`, '命令面依赖的契约被删掉后，宿主侧不会有任何报错')
}

// ---- 7d. delivery loop: spec freshness, bug triage, convergence (D) ----
// The bug-triage / spec-freshness / convergence helpers ship with the pack and
// are referenced by the loop skills. Pin the guard modules and the skills. The
// checkpoint / rollback half of stage D was removed in favour of a third-party
// checkpoint plugin, so nothing here references it any more.
for (const file of ['triage.mjs', 'spec-freshness.mjs', 'convergence.mjs']) {
  if (!existsSync(join(presetDir, 'guard', file))) fail(`preset/guard/${file} 不存在`)
}
for (const [file, needle, label] of [
  ['triage.mjs', 'classifyBugOutcome', 'bug 三态判定'],
  ['spec-freshness.mjs', 'checkSpecFreshness', '规格保鲜检索'],
  ['convergence.mjs', 'classifyConvergence', '收敛判据'],
]) {
  if (!read(join(presetDir, 'guard', file), `preset/guard/${file}`).includes(needle)) {
    fail(`preset/guard/${file} 缺少 ${label}（${needle}）`)
  }
}
// The two loop skills that remain must ship, and st-rollback must stay gone.
for (const skill of ['st-spec-freshness', 'st-bug-triage']) {
  if (!existsSync(join(presetDir, 'skills', skill, 'SKILL.md'))) fail(`preset/skills/${skill}/SKILL.md 不存在`)
}
if (existsSync(join(presetDir, 'skills', 'st-rollback'))) {
  fail('preset/skills/st-rollback 又出现了', '回滚已交给第三方检查点插件；本包不应再有 st-rollback 技能')
}
const clientSupport = read(join(ROOT, 'preset', 'client-support.mjs'), 'preset/client-support.mjs')

// ---- preset resolution order (0.5.0 real failure) ----
// `header.agentPreset` is the preset the session was CREATED with; switching
// preset only appends an `agent-preset/selected` event, and the host never
// rewrites the header. Header-first therefore disagreed with the client
// (`presetOf(events)` in `client/client.js`, which reads events only), so the
// UI controls read the header while every other control read the events. The
// host-side copy must scan events first and use the header only as a fallback,
// so the order is pinned statically here.
for (const [label, source] of [
  ['preset/client-support.mjs', clientSupport],
]) {
  // Only the function body counts: the doc comment above it legitimately
  // mentions both sources, and matching that would make this check vacuous.
  const start = source.indexOf('export function presetOfSession')
  const body = start < 0 ? '' : source.slice(start, source.indexOf('\n}', start))
  if (body === '') {
    fail(`${label} 里没有 export function presetOfSession`, '预设判定必须只有一份实现，才能被静态钉住')
    continue
  }
  const eventAt = body.indexOf('agent-preset/selected')
  const headerAt = body.indexOf('header?.agentPreset')
  if (eventAt < 0 || headerAt < 0) {
    fail(
      `${label} 的 presetOfSession 缺少事件或 header 来源（event=${eventAt} header=${headerAt}）`,
      '预设判定必须同时读 durable 事件与 header：事件是当前值，header 是创建时的初始值',
    )
    continue
  }
  if (headerAt < eventAt) {
    fail(
      `${label} 又变成 header 优先了`,
      'header.agentPreset 是创建时的初始预设，预设切换只写 agent-preset/selected 事件；'
        + 'header 优先会让已切到 workflow 的会话被拒（UI 与宿主判定不一致的根因）',
    )
  }
}
const verifyLoop = read(join(presetDir, 'skills', 'st-verify-loop', 'SKILL.md'), 'st-verify-loop')
if (!/Convergence|收敛/.test(verifyLoop)) {
  fail('st-verify-loop 没有收敛判据', '「跑到绿为止」必须给出可判定的停止条件')
}
const implementSkill = read(join(presetDir, 'skills', 'implement', 'SKILL.md'), 'implement')
if (!/st-spec-freshness/.test(implementSkill)) {
  fail('implement 技能没有接入规格保鲜检查', '实现前必须检索既有规格/工单/ADR')
}
const implementSpecSkill = read(join(presetDir, 'skills', 'implement-spec', 'SKILL.md'), 'implement-spec')
if (!/st-spec-freshness/.test(implementSpecSkill)) {
  fail('implement-spec 技能没有接入规格保鲜检查')
}

// ---- 7e. subagent routing is NOT ours (removed in 0.5.0) ----
// The user's decision (2026-12-08): subagent model routing moved to the
// third-party `dsh-subagent-models` plugin, which uses the supported
// `agent/created` seam. This pack must not carry a second, competing
// implementation, so the absence is asserted — a silent re-add would give a
// Workflow session two policies fighting over the same child route.
if (/subagent-policy/.test(preset)) {
  fail('preset/agent.cordis.yml 又挂载了 ./subagent-policy.mjs', '子代理路由已移交 dsh-subagent-models，本包不再自带实现')
}
for (const [rowId, label] of [['tool-subagent', '官方委派工具 subagent'], ['tool-subagent-fork', '官方委派工具 subagent_fork']]) {
  const at = preset.indexOf(`- id: ${rowId}\n`)
  if (at < 0) {
    fail(`preset/agent.cordis.yml 缺少 ${rowId} 行`, '这是官方 standard 预设自带的委派工具，不能删')
    continue
  }
  const block = preset.slice(at, at + 2400)
  const nextRow = block.indexOf('\n    - id: ')
  const scoped = nextRow > 0 ? block.slice(0, nextRow) : block
  if (/agentOptions: !!js/.test(scoped)) {
    fail(`${rowId} 行又出现了 agentOptions !!js 表达式`, '那套默认路由已随子代理路由功能一起移除')
  }
}
if (/modelSelectionSettings/.test(preset)) {
  fail('preset/agent.cordis.yml 仍有 modelSelectionSettings 键', '宿主 schema 不认识这个键（正确的键是 modelSelection），保留它会误导读者')
}
if (!/modelSelection: true/.test(preset)) {
  fail('tool-subagent 行不再有 modelSelection: true', '这是官方 standard 预设自带的配置，不能丢')
}
if (!/modelDiscovery: true/.test(preset)) {
  fail('tool-subagent 行不再有 modelDiscovery: true', '这是官方 standard 预设自带的配置（list_subagent_models 靠它）')
}

// ---- 8. package manifest bits that make the preset disappear if wrong ----
if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch 应为 ./cordis.patch.yml')
if (!pkg.files?.includes('preset')) fail('files 白名单里没有 preset')
if (!pkg.files?.includes('cordis.patch.yml')) fail('files 白名单里没有 cordis.patch.yml')
if (pkg.peerDependencies?.['dsh-ops'] !== undefined) fail('package.json 仍声明 dsh-ops peer dependency')
if (typeof pkg.engines?.dsh !== 'string' || !pkg.engines.dsh.includes('0.4.0-rc.1')) fail('engines.dsh 未声明支持 0.4.0-rc.1')

if (failures.length === 0) {
  console.log('✅ 装配校验通过：补丁、预设本体、无 OPS/退役工具、自动压缩关闭、技能根与 manifest 一致')
  process.exit(0)
}
console.error(`\n❌ 装配校验失败（${failures.length} 项）\n`)
for (const message of failures) console.error(`  - ${message}\n`)
process.exit(1)

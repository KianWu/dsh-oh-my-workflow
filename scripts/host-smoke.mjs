#!/usr/bin/env node
/**
 * Real-host composition smoke.
 *
 * Everything else in this repository is verified against fixtures, a fake
 * context, or the host's source text. This script is the one check that boots
 * an actual DeepSeek Harness profile with this bundle installed and asks the
 * live host whether our rows started.
 *
 * It needs no model and no credentials: it composes the profile, creates a real
 * Agent on the `workflow` preset, assembles the system prompt, lists the skill
 * catalog and the admitted tool surface, and drives one synthetic turn through
 * the turn guard. 0.4.0 and 0.4.1 both shipped a preset that could not mount;
 * this is the check that would have caught them before a user did.
 *
 *   node scripts/host-smoke.mjs [--host-root <DSH 0.4 解包后的 dsh 目录>] [--keep] [--strict]
 *
 * Boots a temporary DSH 0.4 profile with this bundle, mounts a real Agent on
 * the `workflow` preset, and checks preset mount, prompt + tier-cap context,
 * skills, /wf-* and /compact commands, official-only tool surface (no ops_*,
 * no retired workflow/ralph), tier-ceiling tool guard, guard steer and
 * telemetry, client snapshot, Team task board and worktree composition.
 * `--strict` turns any skip into a failure.
 */
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : fallback
}

const hostRoot = option('--host-root', process.env.DSH_ROOT ?? join(ROOT, '..', '.tmp', 'dsh-asar-0.4.0-rc.1', 'dsh'))
const keep = argv.includes('--keep')
const strict = argv.includes('--strict')

const hostModule = (...segments) => pathToFileURL(join(hostRoot, 'node_modules', '@deepseek-ai', ...segments)).href

if (!existsSync(join(hostRoot, 'node_modules', '@deepseek-ai'))) {
  console.log('SKIP 没找到可读的 DSH 安装；设置 DSH_ROOT=<app.asar 解包后的 dsh 目录> 后重跑')
  process.exit(0)
}

const hostVersion = (() => {
  try { return JSON.parse(readFileSync(join(hostRoot, 'package.json'), 'utf8')).version } catch { return null }
})()
if (typeof hostVersion !== 'string' || !hostVersion.startsWith('0.4.')) {
  console.error(`hostRoot 指向的不是 DSH 0.4.x（实际 ${hostVersion}）：${hostRoot}`)
  process.exit(1)
}

let passed = 0
const failures = []
const skipped = []
const SKIPPED = Symbol('omw.host-smoke.skipped')
/**
 * Record a check this machine cannot verify. It still counts as ok by default —
 * and the summary names it — but `--strict` turns any skip into a failure.
 * @param reason - what could not be verified, and why.
 * @returns a sentinel `check` recognises.
 */
const skip = reason => {
  skipped.push(reason)
  return { [SKIPPED]: reason }
}
const check = async (label, fn) => {
  try {
    const detail = await fn()
    if (detail !== null && typeof detail === 'object' && SKIPPED in detail) {
      const reason = detail[SKIPPED]
      if (strict) {
        failures.push(`${label}: 严格模式下不允许跳过（${reason}）`)
        console.log(`  FAIL ${label} — 严格模式下不允许跳过（${reason}）`)
      } else {
        passed += 1
        console.log(`  ok  ${label}  跳过：${reason}`)
      }
      return
    }
    passed += 1
    console.log(`  ok  ${label}${detail ? `  ${detail}` : ''}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failures.push(`${label}: ${message}`)
    console.log(`  FAIL ${label} — ${message}`)
  }
}
const must = (condition, message) => {
  if (!condition) throw new Error(message)
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const home = mkdtempSync(join(tmpdir(), 'omw-host-smoke-'))
const profileName = 'omw-smoke'
const profileDir = join(home, 'profiles', profileName)
const projectDir = join(home, 'project')
mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
mkdirSync(projectDir, { recursive: true })
writeFileSync(join(projectDir, 'package.json'), JSON.stringify({ name: 'smoke-project', private: true }, null, 2))

writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
  name: `dsh-profile-${profileName}`,
  private: true,
  dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-oh-my-workflow'] } },
}, null, 2)}\n`)

// The bundle must resolve from the profile's own node_modules: that is the
// path the preset's `cordis:include` steps through.
symlinkSync(ROOT, join(profileDir, 'node_modules', 'dsh-oh-my-workflow'), 'junction')
// The preset now mounts only official host tools: no dsh-ops peer is needed.

// The preset registry row lives in the web bundle; a headless-shaped profile
// needs it explicitly before any preset can be declared or mounted.
//
// `workspace-changes` is the same kind of row: the web bundle's
// `cordis.patch.yml` mounts it (`- id: workspace-changes`), the base layer does
// not, so a base-only profile has no `workspaceChanges` service at all. Without
// it there is nothing for the guard host-observed path to read, so the overlay
// inserts it here — the same row the real deployment mounts, at the same plane.
const patchPath = join(profileDir, 'smoke.patch.yml')
writeFileSync(patchPath, [
  '- insert:',
  '    - id: agent-preset-registry',
  "      name: '@deepseek-ai/dsh-agent-preset-registry'",
  '      config:',
  '        default: workflow',
  '',
  '    - id: workspace-changes',
  "      name: '@deepseek-ai/dsh-workspace-changes'",
  '',
].join('\n'))

process.env.DSH_HOME = home

const { runProfile } = await import(hostModule('dsh', 'lib', 'profile-boot.js'))
const { scopeOf } = await import(hostModule('dsh-scope', 'lib', 'index.js'))
const { renderPrompt } = await import(hostModule('dsh-system-prompt', 'lib', 'index.js'))
const appBoot = await import(hostModule('dsh-app-boot', 'lib', 'index.js'))
// The row's own mirrored `scopeOf`: this is the code under test, so the smoke
// imports it from the package rather than re-deriving the host's answer.
const { scopeOf: mirroredScopeOf } = await import(pathToFileURL(join(ROOT, 'preset', 'commands.mjs')).href)
// The client-support row's snapshot builder, imported the same way: the row
// itself is mounted by the bundle, and this is its data path.
const { buildSnapshot, exportLatestPlan, SNAPSHOT_PATH } = await import(pathToFileURL(join(ROOT, 'preset', 'client-support.mjs')).href)
const environment = typeof appBoot.loadLayeredEnv === 'function' ? appBoot.loadLayeredEnv('dsh') : undefined

let shutdown = null
try {
  const booted = await runProfile({ environment, profile: profileName, patchFiles: [patchPath], args: [] })
  shutdown = booted.shutdown
  const ctx = booted.ctx

  const presets = ctx.get('agentPresets')
  must(presets !== undefined, '宿主没有 agentPresets 服务（agent-preset-registry 行没起来）')

  await check('the profile composed this bundle as a layer', () => {
    const started = ctx.get('profileContext')?.startedBundles ?? []
    must(started.includes('dsh-oh-my-workflow'), `startedBundles 里没有本包：${started.join(', ')}`)
    return started.join(', ')
  })

  await check('the workflow preset is declared and not broken', async () => {
    const list = await presets.list()
    const workflow = list.find(entry => entry.id === 'workflow')
    must(workflow !== undefined, `预设名册里没有 workflow：${list.map(entry => entry.id).join(', ')}`)
    must(workflow.broken === undefined, `预设激活失败：${JSON.stringify(workflow.broken)}`)
    return `${workflow.name ?? 'workflow'}（共 ${list.length} 个预设）`
  })

  // The host's own creation path runs `setup` before `agents.enter` and
  // `agents.announce` (`agent/created`), so preset-scoped rows and observers
  // attach before the agent starts running.
  let selection = { provider: 'deepseek', model: 'deepseek-chat' }
  try {
    const current = ctx.get('agentDefaultModel')?.currentSelection?.()
    if (current?.provider !== undefined && current?.model !== undefined) selection = current
  } catch {
    // No default-model service in this profile: the synthetic selection below
    // only has to resolve the `{{model}}` prompt variable.
  }
  const created = await ctx.get('agents').create({
    sessionId: randomUUID(),
    agentOptions: { provider: selection.provider, model: selection.model },
    meta: { cwd: projectDir, agentPreset: 'workflow' },
    setup: async agentCtx => {
      await presets.mount(agentCtx, 'workflow')
    },
  })
  const agent = created.agent
  const scope = scopeOf(agent.ctx)
  must(scope !== undefined, 'agent.ctx 没有作用域标签（dsh-scope 未生效）')
  must(presets.composedPreset(agent.ctx) === 'workflow', `composedPreset=${String(presets.composedPreset(agent.ctx))}`)
  // Preset rows register into the preset's own layer. Reading a service from
  // the agent context sees the host layer only, so every preset-scoped read
  // goes through the registry's accessor for that mount.
  const presetService = name => presets.serviceFor(agent, name) ?? agent.ctx.get(name)

  await check('the session records the workflow preset', () => {
    must(agent.session?.header?.agentPreset === 'workflow', `header.agentPreset=${String(agent.session?.header?.agentPreset)}`)
    return 'header.agentPreset=workflow'
  })

  // The effects are the proof that the rows started. Module-name introspection
  // through the registry is not reliable across host versions; a mounted row
  // that never ran shows up as a missing effect instead.
  await check('the behaviour contract renders into the assembled prompt', async () => {
    // `assemble` returns raw sections plus the resolved variables; `renderPrompt`
    // is what the model sees, and it throws on an unknown or valueless
    // `{{variable}}` — a stricter check than scanning for a leftover `{{`.
    const assembly = await agent.ctx.get('systemPrompt').assemble({ scope, agent, modelSelection: selection })
    const sections = assembly.sections ?? []
    let text
    try {
      text = renderPrompt(assembly)
    } catch (error) {
      throw new Error(`提示词渲染失败：${String(error?.message ?? error)}`)
    }
    must(text.includes('大胆假设，小心求证'), `工作协议段没有进入渲染后的提示词；段名：${sections.map(section => section.name).join(', ')}`)
    must(text.includes('执行底线与安全红线'), '工作协议缺少「执行底线与安全红线」')
    must(text.includes('Workflow 预设'), 'persona 前缀没有渲染')
    return `${text.length} 字符，${sections.length} 段`
  })

  await check('no dsh-ops prompt sections and own workflow sections render', async () => {
    const assembly = await agent.ctx.get('systemPrompt').assemble({ scope, session: agent.session, agent, modelSelection: selection })
    const sections = assembly.sections ?? []
    const opsSections = sections.filter(section => String(section.name).includes('dsh-ops'))
    must(opsSections.length === 0, `出现了 dsh-ops 提示词段：${opsSections.map(s => s.name).join(', ')}`)
    must(sections.length > 0, '提示词里一段都没有')
    return `无 dsh-ops 段（共 ${sections.length} 段）`
  })

  await check('preset compaction engine disables auto compaction and keeps manual compact', () => {
    const engine = presetService('compaction')
    must(engine !== undefined, '预设作用域里没有 compaction 服务')
    must(engine.config?.auto === false, `compaction-basic 的 auto 应为 false，实际 ${String(engine.config?.auto)}`)
    must(typeof engine.compactNow === 'function', 'compaction 引擎缺少手动 compactNow')
    const names = ctx.get('commands').list(agent).map(descriptor => descriptor.name)
    must(names.includes('compact'), '命令列表里没有 /compact（手动兜底丢失）')
    return 'auto:false；compactNow 与 /compact 均可用'
  })

  await check('the skill catalog exposes every bundled skill', async () => {
    const expected = readdirSync(join(ROOT, 'preset', 'skills'), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
    const skills = await agent.ctx.get('skills').list({ scope, cwd: projectDir })
    const names = new Set(skills.map(skill => skill.name))
    const missing = expected.filter(name => !names.has(name))
    must(missing.length === 0, `技能目录缺少本包技能：${missing.join(', ')}（共 ${skills.length} 个）`)
    return `${expected.length} 个本包技能（目录共 ${skills.length} 个）`
  })

  await check('the /wf-* commands are registered in the preset scope', () => {
    const commands = ctx.get('commands')
    must(commands !== undefined && typeof commands.list === 'function', '宿主没有 commands 服务（dsh-base 的 commands 行没起来）')
    // `list(agent)` merges the global layer with the agent's own scope chain, so
    // a command registered from a preset row shows up only for agents on that
    // preset. The names come from the row itself, not from a hard-coded list,
    // so this also fails if a command is renamed without a decision.
    const registered = new Set(commands.list(agent).map(descriptor => descriptor.name))
    const expected = ['wf-spec', 'wf-tickets', 'wf-implement', 'wf-implement-spec', 'wf-architecture',
      'wf-route', 'wf-tier', 'wf-init', 'wf-verify', 'wf-review', 'wf-handoff', 'wf-status', 'wf-stop']
    const missing = expected.filter(name => !registered.has(name))
    must(missing.length === 0, `预设作用域里缺少命令：${missing.join(', ')}（共 ${registered.size} 个命令）`)
    return `${expected.length} 个 /wf-* 命令`
  })

  // Inverted with the row removal (see the note above the prompt-section check).
  // What still has to hold is the OFFICIAL surface the preset mirrors from
  // `standard`: both shells, the file tools and the search tools. That is what
  // the guard now leans on for verification facts, so an accidentally dropped
  // `tool-fs-search` row would quietly weaken evidence and must fail here.
  await check('the official tool surface is complete and no ops_* tool is admitted', async () => {
    const tools = agent.ctx.get('tools')
    // 0.3.0 replaced the step-time tool pipeline (`schemas()` / `resolve()` /
    // `definitions()`) with root tool registries plus per-Agent additions, so
    // the entries one scope sees ARE what a step without its own declarations
    // sends the model. There is no second "admitted" list to compare against.
    const admitted = new Set(tools.getAll(scope).map(definition => definition.name))
    // `tool-bash` / `tool-pwsh` are platform-gated rows: on Windows the bash row
    // is disabled and vice versa. Require exactly one shell, the way the preset
    // declares it, instead of both.
    const shells = ['bash', 'pwsh'].filter(name => admitted.has(name))
    must(shells.length === 1, `官方 shell 应恰好注册一个（按平台），实际：${shells.join(', ') || '无'}（共 ${admitted.size} 个工具）`)
    const official = ['read', 'write', 'edit', 'glob', 'grep']
    const missing = official.filter(name => !admitted.has(name))
    must(missing.length === 0, `准入面缺少官方文件工具：${missing.join(', ')}（共 ${admitted.size} 个）`)
    must(admitted.has('skill'), '准入面缺少 skill 工具')
    const ops = [...admitted].filter(name => name.startsWith('ops_'))
    must(ops.length === 0, `准入面里出现了 ops_* 工具：${ops.join(', ')}`)
    for (const retired of ['workflow', 'ralph']) must(!admitted.has(retired), `准入面里出现了已退役工具 ${retired}`)
    for (const delegate of ['subagent', 'subagent_fork']) must(admitted.has(delegate), `准入面缺少委派工具 ${delegate}`)
    return `${admitted.size} 个准入工具（官方 shell=${shells[0]}，read/write/edit/glob/grep 齐全，无 ops_*/workflow/ralph，subagent 可用）`
  })

  await check('a synthetic unproven turn produces zero guard steers under the preset defaults', async () => {
    const steers = []
    agent.steer = message => { steers.push(message) }
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: 'smoke-1',
      name: 'write',
      arguments: JSON.stringify({ file_path: 'src/a.ts', content: 'x' }),
    })
    agent.session.append('tool/result', {
      turn: 1,
      step: 1,
      message: { role: 'tool', toolCallId: 'smoke-1', content: [] },
    }, { surfaceOp: 'append' })
    await agent.ctx.serial('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal })
    const meter = ctx.get('tokenMeter')
    const originalPressure = meter?.contextPressure
    try {
      if (meter && typeof originalPressure === 'function') {
        meter.contextPressure = () => ({ pressureTokens: 900, contextWindow: 1000 })
      }
      agent.session.append('turn/start', { turn: 2 })
      agent.session.append('tool/call', {
        turn: 2,
        step: 1,
        callId: 'smoke-pressure',
        name: 'bash',
        arguments: JSON.stringify({ command: 'node fail.js' }),
      })
      await agent.ctx.serial('agent/turn-stopping', { agent, turn: 2, signal: new AbortController().signal })
    } finally {
      if (meter && typeof originalPressure === 'function') meter.contextPressure = originalPressure
    }
    must(steers.length === 0, `守卫打回已全部默认关闭，未验证/高上下文压力下期望 0 条 steer，实际 ${steers.length}`)
    return '未验证改动与 90% 上下文压力下均为 0 条守卫 steer'
  })

  await check('the guard still recorded its (non-steering) decision telemetry inside the temp home', async () => {
    const dir = join(home, 'oh-my-workflow', 'telemetry')
    // The directory is created by mkdir just before appendFile resolves, so
    // poll for the JSONL files themselves rather than the directory alone.
    const jsonlFiles = () => (existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.jsonl')) : [])
    let files = jsonlFiles()
    for (let attempt = 0; attempt < 40 && files.length === 0; attempt += 1) {
      await sleep(25)
      files = jsonlFiles()
    }
    must(existsSync(dir), `没有遥测目录：${dir}`)
    must(files.length > 0, '遥测目录里没有 JSONL')
    const lines = readFileSync(join(dir, files[0]), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const decision = lines.find(record => record.type === 'decision')
    must(decision !== undefined, '遥测里没有 decision 记录')
    must(decision.rule === 'allow', `预设关闭全部 steer 规则后 decision.rule 应为 allow，实际 ${decision.rule}`)
    return `${lines.length} 行`
  })

  await check('the client-support row answers a snapshot for a live workflow agent', async () => {
    // The client half cannot be loaded here (no DOM, no web bundle), but the
    // facts it shows from the host are ordinary host reads, and this is the one
    // place they are proven against a real agent: the guard's chain and the
    // options it recorded on the synthetic turn above.
    const snapshot = await buildSnapshot(ctx, agent.session.id, { telemetry: false })
    must(snapshot.workflow === true, `快照没有认出 workflow 会话：${JSON.stringify(snapshot).slice(0, 160)}`)
    must(snapshot.preset === 'workflow', `snapshot.preset=${String(snapshot.preset)}`)
    must(snapshot.chain !== null, '快照里没有 steer 链（守卫状态不可见）')
    must(snapshot.chain.steers === 0, `steer 链应为 0（未发生打回），实际 ${snapshot.chain.steers}`)
    must(snapshot.options !== null, '快照里没有生效选项（守卫没有记录）')
    must(snapshot.options.maxSteersPerChain === 4, `maxSteersPerChain=${String(snapshot.options.maxSteersPerChain)}`)
    for (const key of ['evidence', 'unstick', 'escalate', 'handoffReminder', 'pending']) {
      must(snapshot.options[key] === false, `生效选项里 ${key} 应为 false，实际 ${String(snapshot.options[key])}`)
    }
    must(['quick', 'standard', 'deep'].includes(snapshot.tierCap), `snapshot.tierCap=${String(snapshot.tierCap)}`)
    must(snapshot.context !== null && typeof snapshot.context === 'object' && 'ratio' in snapshot.context, '快照缺少 context.ratio 字段')
    must(snapshot.context.handoffThreshold === 0.5, `handoffThreshold=${String(snapshot.context.handoffThreshold)}`)

    const unknown = await buildSnapshot(ctx, 'no-such-session', { telemetry: false })
    must(unknown.workflow === false && unknown.chain === null, '未知会话不该拿到守卫事实')

    const connection = ctx.get('connection')
    const routable = typeof connection?.fetch?.register === 'function'
    return `chain=${snapshot.chain.steers}/${snapshot.chain.limit}，options 已记录；${routable ? `路由 ${SNAPSHOT_PATH} 可注册` : '本 profile 没有 connection 服务，路由不注册（界面少一行）'}`
  })

  await check('optional host services are visible or absent without breaking the guard', () => {
    const observed = agent.ctx.get('workspaceChanges') !== undefined
    const meter = agent.ctx.get('tokenMeter') !== undefined
    return `workspaceChanges=${observed} tokenMeter=${meter}（缺省时守卫退化为工具白名单）`
  })

  // ---- host-observed changes (workspaceChanges), against a real service ----
  // The guard observed path reads the host own `workspace/changes` summaries,
  // which only exist when the `workspace-changes` row is mounted. The overlay
  // above mounts the same row the web bundle mounts, so a live session can fall
  // back to host-observed changes instead of the tool whitelist alone.

  await check('the overlay mounts the real workspaceChanges service', async () => {
    const service = ctx.get('workspaceChanges')
    must(service !== undefined, 'overlay 插入 workspace-changes 后 ctx.get("workspaceChanges") 仍然为空')
    must(typeof service.summary === 'function', 'workspaceChanges 没有 summary 方法')
    must(typeof service.diff === 'function', 'workspaceChanges 没有 diff 方法')
    return 'summary + diff 都在（与 dsh-web-app 挂载的是同一行）'
  })

  await check('the delivery-loop helper skills are visible and st-rollback stays gone', async () => {
    const skills = await agent.ctx.get('skills').list({ scope, cwd: projectDir })
    const names = new Set(skills.map(skill => skill.name))
    for (const expected of ['st-spec-freshness', 'st-bug-triage']) {
      must(names.has(expected), `技能目录里没有 ${expected}`)
    }
    must(!names.has('st-rollback'), 'st-rollback 技能又出现了（回滚已交给第三方检查点插件，不应再有该技能）')
    return '2 个交付闭环 helper 技能可见；st-rollback 已移除'
  })

  // ---- the command surface, executed for real ----
  // Registration alone proves nothing about the handlers: the scope mirror, the
  // skill lookup and the injection path only exist at execution time, and a
  // fake context cannot prove the host's own `commands.execute` accepts them.

  await check('the mirrored scopeOf finds the host scope tag on a live agent context', () => {
    // In this host an Agent is its own scope key (`createScope(loopCtx, this)`),
    // which is why the host's own skill lookups pass `scope: agent`. So the
    // assertion is: the mirror READ the tag (an unscoped context yields
    // `undefined`, it does not fall back to the agent) and it agrees with the
    // host's `scopeOf`. The preset layer being reachable through that key is
    // proven by the next check: `wf-route` is a preset-bundled skill.
    const mirrored = mirroredScopeOf(agent.ctx)
    const host = scopeOf(agent.ctx)
    must(mirrored !== undefined, 'preset/commands.mjs 的 scopeOf(agent.ctx) 返回 undefined —— 镜像没有读到宿主 scope 标签')
    must(mirrored === host, `镜像 scopeOf 与宿主 scopeOf 不一致：${String(mirrored)} vs ${String(host)}`)
    must(mirrored === agent, '本宿主里 agent 就是自己的 scope key；这条断言用来钉住这一事实，宿主改了要同步 commands.mjs 的兜底')
    return '镜像读到宿主 scope 标签，且与宿主 scopeOf 一致'
  })

  await check('/wf-status and /wf-stop execute in the live host', async () => {
    const commands = ctx.get('commands')
    const signal = new AbortController().signal

    const status = await commands.execute(agent, '/wf-status', [], signal)
    must(status !== undefined, '/wf-status 没有被宿主解析到')
    must(status.result.kind === 'success', `/wf-status 返回 ${status.result.kind}：${status.result.text ?? ''}`)
    const text = status.result.text ?? ''
    must(
      text.includes('守卫遥测汇总') || text.includes('还没有守卫遥测'),
      `/wf-status 的输出没有说明遥测状态：${text.slice(0, 120)}`,
    )

    const stop = await commands.execute(agent, '/wf-stop', [], signal)
    must(stop !== undefined, '/wf-stop 没有被宿主解析到')
    must(stop.result.kind === 'success', `/wf-stop 返回 ${stop.result.kind}：${stop.result.text ?? ''}`)
    return `status: ${text.split('\n')[0]}`
  })

  await check('a skill command really loads the skill and injects the canonical block', async () => {
    const injected = []
    // The same technique the guard check uses: record the injection instead of
    // waking the loop, which would need a model.
    agent.steer = message => { injected.push(message) }

    const executed = await ctx.get('commands').execute(agent, '/wf-route', [], new AbortController().signal)
    must(executed !== undefined, '/wf-route 没有被宿主解析到')
    must(executed.result.kind === 'success', `/wf-route 返回 ${executed.result.kind}：${executed.result.text ?? ''}`)
    must(injected.length === 1, `期望 1 条注入消息，实际 ${injected.length}`)

    const message = injected[0]
    const text = message.content.map(block => block.text).join('\n')
    must(text.includes('<skill_content name="wf-route">'), `注入的不是 canonical 技能块：${text.slice(0, 120)}`)
    must(text.includes('<skill_instructions>'), '注入的技能块缺少 <skill_instructions>')
    must(message.source?.kind === 'workflow-command', `source.kind=${String(message.source?.kind)}`)
    must(message.source?.command === 'wf-route', `source.command=${String(message.source?.command)}`)

    // `/wf-route` with an argument still loads the routing skill as a user command.
    injected.length = 0
    const withArgs = await ctx.get('commands').execute(agent, '/wf-route 深入', [], new AbortController().signal)
    must(withArgs !== undefined, '/wf-route 深入 没有被宿主解析到')
    must(withArgs.result.kind === 'success', `/wf-route 深入 返回 ${withArgs.result.kind}：${withArgs.result.text ?? ''}`)
    must(injected.length === 1, `带参数执行期望 1 条注入消息，实际 ${injected.length}`)
    const argsText = injected[0].content.map(block => block.text).join('\n')
    must(argsText.includes('用户通过 /wf-route 传入的参数'), '带参数的注入没有携带参数文本块')
    must(argsText.includes('深入'), '带参数的注入没有带上档位本身')
    return `${text.length} 字符，source=${message.source.kind}/${message.source.command}；带参数执行也注入成功`
  })

  await check('/wf-tier persists cap without waking model, refreshes context and enforces tool guard', async () => {
    const commands = ctx.get('commands')
    const signal = new AbortController().signal
    const steers = []
    agent.steer = message => { steers.push(message) }

    const invalid = await commands.execute(agent, '/wf-tier 不存在的档位', [], signal)
    must(invalid !== undefined && invalid.result.kind === 'error', '/wf-tier 非法参数应返回 error')

    const deepRun = await commands.execute(agent, '/wf-tier 深入', [], signal)
    must(deepRun !== undefined && deepRun.result.kind === 'success', `/wf-tier 深入 失败：${deepRun?.result?.text ?? ''}`)
    must(steers.length === 0, `/wf-tier 不应 steer 唤醒模型，实际 ${steers.length} 次`)
    const loggedRun = agent.session.snapshotEvents().some(event =>
      event.type === 'command/run' && event.data?.name === 'wf-tier' && String(event.data?.args).trim() === '深入')
    must(loggedRun, 'command/run 事件没有记录 data.args = 深入')

    const deepAssembly = await agent.ctx.get('systemPrompt').assemble({ scope, session: agent.session, agent, modelSelection: selection })
    const deepCtx = (deepAssembly.contexts ?? []).find(item => item.name === 'workflow:tier-cap')
    must(deepCtx !== undefined && deepCtx.text.includes('本对话档位上限：深入'), '动态上下文没有反映深入上限')

    const tools = agent.ctx.get('tools')
    const execFor = (filePath, id) => ({
      callId: id,
      rootCallId: id,
      token: Symbol('omw-smoke-guard'),
      name: 'write',
      arguments: { file_path: filePath, content: 'x' },
      agent,
      signal: new AbortController().signal,
    })
    const planPath = join(projectDir, '.agent', 'workflow', 'plans', 'probe.md')
    const deepPlanDenial = tools.checkGuards(execFor(planPath, 'smoke-deep'))
    must(deepPlanDenial !== undefined && String(deepPlanDenial.reason).includes('原生评审'), '深入上限也不应自动写 plans/ 文件夹')
    must(tools.checkGuards(execFor(join(projectDir, 'src', 'index.ts'), 'smoke-src')) === undefined, '非原生计划模式下源码文件写入不应被档位守卫拦截')

    const stdRun = await commands.execute(agent, '/wf-tier 标准', [], signal)
    must(stdRun?.result?.kind === 'success', '/wf-tier 标准 失败')
    const denial = tools.checkGuards(execFor(planPath, 'smoke-std'))
    must(denial !== undefined && String(denial.reason).includes('plans/'), `标准上限未拦截 plans 写入：${JSON.stringify(denial)}`)
    must(tools.checkGuards(execFor(join(projectDir, '.agent', 'workflow', 'handoff', 'ok.md'), 'smoke-handoff')) === undefined, '交接文档不应被守卫拦截')
    return '上限写入日志且不唤醒模型；上下文与 checkGuards 随上限实时变化'
  })

  await check('workflow_plan bridge shares isolated planMode instance and offers exit_plan_mode', async () => {
    const commands = ctx.get('commands')
    const sig = new AbortController().signal
    const up = await commands.execute(agent, '/wf-tier 深入', [], sig)
    must(up?.result?.kind === 'success', '桥接测试前置 /wf-tier 深入 失败')
    const tools = agent.ctx.get('tools')
    const before = tools.getAll(scope).map(d => d.name)
    must(before.includes('workflow_plan'), '工具面缺少 workflow_plan（plan-bridge 行未挂载）')
    const planTool = tools.get('workflow_plan', scope)
    must(planTool !== undefined && typeof planTool.execute === 'function', '取不到 workflow_plan 工具定义')

    const outcome = await planTool.execute({}, { agent })
    must(outcome !== undefined && outcome.active === true, `workflow_plan 未激活计划模式：${JSON.stringify(outcome)}`)
    const pm = presets.serviceFor(agent, 'planMode') ?? agent.ctx.get('planMode')
    must(pm !== undefined && typeof pm.get === 'function', 'presetService 取不到 planMode')
    const st = pm.get(agent)
    must(st.active === true || st.pending === true, `预设隔离 planMode 实例状态未变化（实例不一致？）：${JSON.stringify(st)}`)
    const after = tools.getAll(scope).map(d => d.name)
    must(after.includes('exit_plan_mode'), '进入计划模式后工具面仍没有 exit_plan_mode')

    // Clean up queued/active selection so subsequent checks run in normal mode.
    pm.set(agent, false)
    await commands.execute(agent, '/wf-tier 标准', [], sig)
    return `status=${outcome.status}；planMode 隔离实例同步生效，exit_plan_mode 已进入工具面`
  })

  await check('manual export writes a local .md from a real logged exit_plan_mode call without overwrite', async () => {
    agent.session.append('tool/call', {
      turn: 1,
      step: 9,
      callId: 'smoke-exit-plan-1',
      name: 'exit_plan_mode',
      arguments: JSON.stringify({ plan: '# 冒烟评审计划\n\n1. 第一步\n2. 第二步' }),
    })
    const exportDir = join(home, 'exported-plans')
    const r1 = await exportLatestPlan(ctx, agent.session.id, exportDir)
    must(r1.ok === true && existsSync(r1.value.path), `导出失败：${JSON.stringify(r1)}`)
    must(r1.value.path.startsWith(exportDir), `导出不落在指定目录：${r1.value.path}`)
    must(readFileSync(r1.value.path, 'utf8').startsWith('# 冒烟评审计划'), '导出文件内容不是计划 Markdown')
    const r2 = await exportLatestPlan(ctx, agent.session.id, exportDir)
    must(r2.ok === true && r2.value.path !== r1.value.path && existsSync(r1.value.path), '第二次导出覆盖或冲突了第一次的文件')
    return `已导出 2 份互不覆盖的 .md（${r1.value.title}）`
  })

  await check('the commands stay inside the preset scope', async () => {
    const commands = ctx.get('commands')
    const unknown = await commands.execute(agent, '/wf-nope', [], new AbortController().signal)
    must(unknown === undefined, `/wf-nope 不该被解析（返回 ${JSON.stringify(unknown)}）`)

    // A second agent that mounts no preset must see none of them. `agents.create`
    // is used directly, so nothing applies the profile's default preset here.
    const other = await ctx.get('agents').create({
      sessionId: randomUUID(),
      agentOptions: { provider: selection.provider, model: selection.model },
      meta: { cwd: projectDir },
      setup: async () => {},
    })
    const leaked = commands.list(other.agent).map(descriptor => descriptor.name).filter(name => name.startsWith('wf-'))
    must(leaked.length === 0, `未挂 workflow 预设的 agent 也看到了：${leaked.join(', ')}`)
    return '未注册名字不解析；无预设 agent 看不到任何 wf-*'
  })

  // ---- C: the task board and parallel isolation, against the live host ----
  // Stage C has two independent claims, and each needs its own state:
  //
  //   1. the ticket ↔ board mapping really builds tasks on the host's own
  //      `agentTeams` service and stays idempotent when run twice — this
  //      profile has Team (it is in the base layer), so it is the real path;
  //   2. parallel isolation has **two** states. This profile has no worktree
  //      bundle (neither does the user's desktop profile — that is the default
  //      reality), so "absent" is what a real user meets and must be asserted
  //      here. The "present" state needs the experimental bundle mounted, which
  //      is a second composition, booted further down.

  await check('agentTeams is available in this base-only profile', () => {
    // The plan's availability fact, checked rather than assumed: `dsh-base`
    // declares `@deepseek-ai/dsh-agent-team`, so a headless base-only profile
    // has the service without the web bundle.
    const teams = ctx.get('agentTeams')
    must(teams !== undefined, 'base profile 里没有 agentTeams（Team 不在 base 层了？）')
    for (const method of ['isEnabled', 'setEnabled', 'createTask', 'getTask', 'listTasks', 'updateTask']) {
      must(typeof teams[method] === 'function', `agentTeams 缺少 ${method}（宿主契约变了）`)
    }
    // And the four task tools ship with it.
    // They live in the row's AgentToolRegistry; its unscoped view lists every
    // registered tool even while no Agent has been given any of them.
    const names = new Set(ctx.get('tools').getAll(undefined).map(definition => definition.name))
    const missing = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'].filter(name => !names.has(name))
    must(missing.length === 0, `工具面缺少 Team 任务工具：${missing.join(', ')}`)
    return '服务 6 个方法 + 4 个 team_task_* 工具都在'
  })

  await check('the preset does not enable Team by itself', () => {
    // The hard constraint: `setEnabled` is a session-level durable choice and
    // must stay the user's. A fresh workflow session must read as disabled.
    const teams = ctx.get('agentTeams')
    must(teams.isEnabled(agent) === false, '新会话的 Team 开关不是关闭状态 —— 预设偷偷打开了 Team')
    // 0.3.0 adds the tools per Agent instead of gating them per step: the row
    // must be registered (otherwise there is nothing to test) while this
    // Agent's own view must not list any of them.
    const registered = new Set(ctx.get('tools').getAll(undefined).map(definition => definition.name))
    must(registered.has('team_task_create'), 'team_task_create 没有注册（那就无法验证可见性）')
    const visible = new Set(agent.ctx.get('tools').getAll(scope).map(definition => definition.name))
    const leaked = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'].filter(name => visible.has(name))
    must(leaked.length === 0, `未启用 Team 的会话竟然能看到：${leaked.join(', ')}`)
    return '新会话 isEnabled=false；/wf-board on 之前工具面里没有 team_task_*'
  })

  // A ticket set on disk, in the shape `to-tickets` writes.
  const boardProject = join(home, 'board-project')
  const ticketsDir = join(boardProject, '.agent', 'workflow', 'tickets', 'retry')
  mkdirSync(ticketsDir, { recursive: true })
  writeFileSync(join(ticketsDir, '01-budget.md'), [
    '# 01: Add the retry budget',
    '',
    '**What to build:** the client retries a failed request twice before surfacing it.',
    '',
    '**Blocked by:** None (can start immediately)',
    '',
    '**Write scopes:** `src/api/`',
    '',
    '- [ ] a 5xx response is retried twice',
    '',
  ].join('\n'))
  writeFileSync(join(ticketsDir, '02-surface.md'), [
    '# 02: Surface the retry count',
    '',
    '**What to build:** the UI shows how many retries happened.',
    '',
    '**Blocked by:** 01',
    '',
    '**Write scopes:** `src/ui/`',
    '',
    '- [ ] the count is visible in the error banner',
    '',
  ].join('\n'))
  writeFileSync(join(ticketsDir, '03-docs.md'), [
    '# 03: Document the retry policy',
    '',
    '**What to build:** the docs describe the budget.',
    '',
    '**Blocked by:** 01, 02',
    '',
    '- [ ] the policy is documented',
    '',
  ].join('\n'))

  await check('/wf-board builds real Team tasks from the markdown tickets, once', async () => {
    const boardAgent = (await ctx.get('agents').create({
      sessionId: randomUUID(),
      agentOptions: { provider: selection.provider, model: selection.model },
      meta: { cwd: boardProject, agentPreset: 'workflow' },
      setup: async agentCtx => {
        await presets.mount(agentCtx, 'workflow')
      },
    })).agent
    const commands = ctx.get('commands')
    const signal = new AbortController().signal
    const teams = ctx.get('agentTeams')

    // Turning the board on is the user's action, and the receipt must name both
    // states. This is the real `setEnabled`, on a real root session.
    const on = await commands.execute(boardAgent, '/wf-board on', [], signal)
    must(on !== undefined, '/wf-board 没有被宿主解析到')
    must(on.result.kind === 'success', `/wf-board on 返回 ${on.result.kind}：${on.result.text ?? ''}`)
    must(String(on.result.text).includes('已启用'), `/wf-board on 的回执没有说明已启用：${on.result.text}`)
    must(teams.isEnabled(boardAgent) === true, '回执说启用了，但 isEnabled 仍是 false')

    // A second `on` must not write a duplicate selection event.
    const again = await commands.execute(boardAgent, '/wf-board on', [], signal)
    must(again.result.kind === 'success', `/wf-board on（第二次）返回 ${again.result.kind}`)
    must(String(again.result.text).includes('已经是启用状态'), `重复 on 没有报告幂等：${again.result.text}`)

    const imported = await commands.execute(boardAgent, '/wf-board import', [], signal)
    must(imported !== undefined, '/wf-board import 没有被宿主解析到')
    must(imported.result.kind === 'success', `/wf-board import 返回 ${imported.result.kind}：${imported.result.text ?? ''}`)
    must(String(imported.result.text).includes('新建 3 个任务'), `导入没有建出 3 个任务：${imported.result.text}`)

    const tasks = await teams.listTasks(boardAgent)
    must(tasks.length === 3, `任务板上有 ${tasks.length} 个任务，期望 3 个`)
    // The blocking edges became real task ids — that is what makes the DAG
    // usable by the host's own readiness calculation.
    const bySubject = new Map(tasks.map(task => [task.subject, task]))
    const first = bySubject.get('Add the retry budget')
    const second = bySubject.get('Surface the retry count')
    const third = bySubject.get('Document the retry policy')
    must(first !== undefined && second !== undefined && third !== undefined,
      `任务标题与工单标题不一致：${tasks.map(task => task.subject).join(' | ')}`)
    must(first.blockedBy.length === 0, `01 不该有阻塞边：${JSON.stringify(first.blockedBy)}`)
    must(JSON.stringify(second.blockedBy) === JSON.stringify([first.id]), `02 的阻塞边不是 01：${JSON.stringify(second.blockedBy)}`)
    must(third.blockedBy.length === 2 && third.blockedBy.includes(first.id) && third.blockedBy.includes(second.id),
      `03 的阻塞边不是 01+02：${JSON.stringify(third.blockedBy)}`)
    must(first.ready === true && second.ready === false, 'ready 没有反映依赖（01 应就绪，02 不应）')
    must(JSON.stringify(first.writeScopes) === JSON.stringify(['src/api']), `写范围不对：${JSON.stringify(first.writeScopes)}`)

    // Idempotence: the same import again must create nothing.
    const second_import = await commands.execute(boardAgent, '/wf-board import', [], signal)
    must(second_import.result.kind === 'success', `/wf-board import（第二次）返回 ${second_import.result.kind}：${second_import.result.text ?? ''}`)
    must(String(second_import.result.text).includes('没有需要新建的任务'),
      `重复导入没有报告幂等：${second_import.result.text}`)
    const after = await teams.listTasks(boardAgent)
    must(after.length === 3, `重复导入产生了重复任务：${after.length} 个`)

    // The mapping really landed outside the project. The path comes from the
    // row's own resolver, so the assertion cannot drift from the code.
    const boardStore = await import(pathToFileURL(join(ROOT, 'preset', 'task-board', 'store.mjs')).href)
    const boardFile = boardStore.resolveBoardFile({ projectRoot: boardProject })
    must(existsSync(boardFile), `映射文件没有写在 DSH home 下：${boardFile}`)
    must(boardFile.startsWith(home), `映射文件不在临时 DSH home 下：${boardFile}`)
    must(!boardFile.startsWith(boardProject), '映射文件写进了项目仓库')

    // `/wf-board status` reconciles the live board against the files.
    const status = await commands.execute(boardAgent, '/wf-board status', [], signal)
    must(status.result.kind === 'success', `/wf-board status 返回 ${status.result.kind}`)
    must(String(status.result.text).includes('已对上：3 个'), `对账没有认出 3 个已导入：${status.result.text}`)

    // Turning it off keeps the tasks (the host's semantics) and says so.
    const off = await commands.execute(boardAgent, '/wf-board off', [], signal)
    must(off.result.kind === 'success', `/wf-board off 返回 ${off.result.kind}：${off.result.text ?? ''}`)
    must(teams.isEnabled(boardAgent) === false, '/wf-board off 之后 isEnabled 仍是 true')
    must(String(off.result.text).includes('宿主保留'), `关闭回执没有说明任务保留：${off.result.text}`)
    return `3 个任务（阻塞边 01←02←03、写范围 src/api）、重复导入 0 新增、映射在 DSH home、on→off 可撤销`
  })

  await check('worktree is absent here, and the preset still mounts and says so', async () => {
    // This is the DEFAULT reality: the worktree bundle is not in `dsh-base` and
    // not in the user's desktop profile. So the capability really is missing,
    // and the preset must mount anyway (already proven above) while the skill
    // pack states the degradation instead of pretending.
    const worktrees = ctx.get('worktrees')
    must(worktrees === undefined, '本 profile 竟然有 worktrees 服务（overlay 没插它，说明 base 现在自带）')

    const names = new Set(agent.ctx.get('tools').getAll(scope).map(definition => definition.name))
    must(!names.has('enter_worktree') && !names.has('exit_worktree'),
      '工具面里有 worktree 工具，但服务不存在（状态不一致）')

    // The landing point for the persona line must still be there: the skill
    // tells the model what to do without the tool.
    const skills = await agent.ctx.get('skills').list({ scope, cwd: projectDir })
    const worktreeSkill = skills.find(skill => skill.name === 'st-worktree')
    must(worktreeSkill !== undefined, '技能目录里没有 st-worktree（persona 的 worktree 表述没有落点）')
    must(worktreeSkill.invocation?.modelInvocable === true, 'st-worktree 不能被模型自主加载，那句 persona 就落不了地')

    const text = await agent.ctx.get('skills').get('st-worktree', { scope, cwd: projectDir, signal: new AbortController().signal })
    must(text !== undefined && text !== null, '读不到 st-worktree 的正文')
    const body = String(text.content ?? '')
    must(body.includes('没有该能力时怎么降级'), '技能里没有降级章节')
    must(body.includes('改成串行'), '技能没有给出串行降级')
    must(body.includes('enter_worktree'), '技能没有点名真实工具（没有能力时也要说清缺什么）')
    return 'worktrees 缺席、enter_worktree / exit_worktree 不可见；预设照常挂载，st-worktree 明说降级路径'
  })

  await check('with the worktree bundle mounted, worktrees and enter/exit_worktree appear', async () => {
    // The OTHER state. The bundle is not in `dsh-base`, so it has to be composed
    // in: a second profile with the same base + this bundle + the worktree
    // rows. Both packages exist in the host's node_modules (checked below), and
    // the row set is exactly what the bundle's own `cordis.patch.yml` inserts —
    // the service row, then the tool row that depends on it.
    const worktreePkg = join(hostRoot, 'node_modules', '@deepseek-ai', 'dsh-experimental-worktree', 'package.json')
    const worktreeToolPkg = join(hostRoot, 'node_modules', '@deepseek-ai', 'dsh-experimental-tool-worktree', 'package.json')
    if (!existsSync(worktreePkg) || !existsSync(worktreeToolPkg)) {
      return skip('worktree 两态覆盖（本机宿主 node_modules 里没有 worktree bundle）')
    }

    const wtName = 'omw-smoke-worktree'
    const wtDir = join(home, 'profiles', wtName)
    mkdirSync(join(wtDir, 'node_modules'), { recursive: true })
    writeFileSync(join(wtDir, 'package.json'), `${JSON.stringify({
      name: `dsh-profile-${wtName}`,
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-oh-my-workflow'] } },
    }, null, 2)}\n`)
    symlinkSync(ROOT, join(wtDir, 'node_modules', 'dsh-oh-my-workflow'), 'junction')
    const wtPatch = join(wtDir, 'smoke.patch.yml')
    writeFileSync(wtPatch, [
      '- insert:',
      '    - id: agent-preset-registry',
      "      name: '@deepseek-ai/dsh-agent-preset-registry'",
      '      config:',
      '        default: workflow',
      '',
      '    - id: worktree',
      "      name: '@deepseek-ai/dsh-experimental-worktree'",
      '',
      '    - id: tool-worktree',
      "      name: '@deepseek-ai/dsh-experimental-tool-worktree'",
      '',
    ].join('\n'))

    let wtBooted = null
    try {
      wtBooted = await runProfile({ environment, profile: wtName, patchFiles: [wtPatch], args: [] })
      const wtCtx = wtBooted.ctx
      const service = wtCtx.get('worktrees')
      must(service !== undefined, 'overlay 插了 worktree 行，但 ctx.get("worktrees") 仍为空')
      for (const method of ['create', 'restore', 'cleanupOf']) {
        must(typeof service[method] === 'function', `worktrees 服务缺少 ${method}（宿主契约变了）`)
      }

      // The tool is the only surface the model gets: no list, no remove.
      const names = new Set(wtCtx.get('tools').getAll(undefined).map(definition => definition.name))
      must(names.has('enter_worktree') && names.has('exit_worktree'),
        `工具面里没有 enter_worktree / exit_worktree（共 ${names.size} 个）`)
      must(!names.has('list_worktrees') && !names.has('remove_worktree'),
        '宿主多了 worktree 的 list/remove 工具 —— st-worktree 的收尾说明要改')

      // And the preset still mounts on this composition: adding a capability
      // must not cost the preset.
      const presets2 = wtCtx.get('agentPresets')
      must(presets2 !== undefined, '第二个 profile 里没有 agentPresets')
      const list = await presets2.list()
      const workflow = list.find(entry => entry.id === 'workflow')
      must(workflow !== undefined && workflow.broken === undefined,
        `worktree profile 里 workflow 预设坏了：${JSON.stringify(workflow?.broken)}`)

      // The skill that tells the model how to use it is still there, and it is
      // the one that names the real parameter set.
      const wtAgent = (await wtCtx.get('agents').create({
        sessionId: randomUUID(),
        agentOptions: { provider: selection.provider, model: selection.model },
        meta: { cwd: projectDir, agentPreset: 'workflow' },
        setup: async agentCtx => {
          await presets2.mount(agentCtx, 'workflow')
        },
      })).agent
      const skills = await wtAgent.ctx.get('skills').list({ scope: scopeOf(wtAgent.ctx), cwd: projectDir })
      must(skills.some(skill => skill.name === 'st-worktree'), 'worktree profile 的技能目录里没有 st-worktree')
      return 'worktrees 服务（create/restore/enter/exit/cleanupOf）+ enter_worktree / exit_worktree 可见；workflow 预设照常挂载'
    } finally {
      try {
        await wtBooted?.shutdown?.shutdown?.(0)
      } catch {
        // A second-profile shutdown failure must not mask the assertions.
      }
    }
  })

} catch (error) {  const message = error instanceof Error ? error.stack ?? error.message : String(error)
  failures.push(`启动或断言阶段失败：${message}`)
  console.log(`  FAIL 启动或断言阶段失败 — ${error instanceof Error ? error.message : String(error)}`)
} finally {
  try {
    await shutdown?.shutdown?.(0)
  } catch {
    // A shutdown failure must not mask the assertions above.
  }
  if (!keep) rmSync(home, { recursive: true, force: true })
  else console.log(`\n保留临时 home：${home}`)
}

if (failures.length === 0) {
  console.log(`\n✅ 真实宿主冒烟通过（${passed} 项）：0.4 预设挂载、提示词与动态档位上下文、compaction auto:false 与 /compact、技能目录、命令面（含 /wf-tier 不唤醒模型与作用域隔离）、官方工具面（无 ops_*/workflow/ralph、subagent 可用）、档位计划文档守卫、守卫 steer 与遥测、客户端快照、任务板与 worktree 两态均在活宿主成立`)
  if (skipped.length > 0) {
    console.log(`⚠ 本次有 ${skipped.length} 项未验证：${skipped.join('、')}（要当成失败请加 --strict）`)
  }
  process.exit(0)
}
console.error(`\n❌ 真实宿主冒烟失败（${failures.length} 项）\n`)
for (const failure of failures) console.error(`  - ${failure}\n`)
process.exit(1)

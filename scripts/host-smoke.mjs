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
 *   node scripts/host-smoke.mjs [--host-root <解包后的 dsh 目录>] [--ops-dir <dsh-ops 安装目录>] [--keep] [--strict]
 *
 * Without a readable host the script prints SKIP and exits 0, exactly like
 * verify-mount and verify-host-contract.
 *
 * 0.5.0 does NOT mount the OPS integration row (see below), so the two OPS
 * checks that used to depend on dsh-ops are now independent of it: the prompt
 * section and tool-surface assertions are inverted to prove the official
 * surface instead. A machine without dsh-ops therefore skips nothing here.
 * `--strict` (used by `prepublishOnly`) still turns any remaining skip into a
 * failure, so a release gate never accepts "skipped" as "passed".
 *
 * ── 为什么 OPS 行被摘除（0.5.0 的决定），以及本脚本现在断言什么 ────────────
 *
 * dsh-ops@0.5.7 `lib/integration/diagnostics.js` 的 `attach(agent)` 去重
 * **非幂等**：守卫读 `entries.has(agent)`，写入 `entries.set(agent, …)` 却在
 * `await agent.ctx.plugin(...)` **之后**。四个 `reconcile()` 触发源里有三个是
 * 不 await 的（`ownScopes` 变化、`session/event` + `agent-preset/selected`、
 * `gate.watch` 绑定变化），两个落进同一个 await 窗口就会把 `ops_status` 注册
 * 两次，宿主 fatal：`tool "ops_status" is already registered in this scope`。
 *
 * 只有装了这一行的预设会踩到：内置 mode 是 minimal / standard / ptc /
 * ops-ptc / cordis，`workflow` 不在其中，所以我们声明了 `preset: 'workflow'`
 * 的外部 binding，加上 workflow 会话会写 `agent-preset/selected`，必然重叠。
 * 配置面也无法规避：`mountDiagnostics()` 在 `if (config.enabled)` 之前无条件
 * 调用，`ops_status` 全仓只有一处注册，`consumer/options.js` 没有 diagnostics
 * 开关。因此 0.5.0 摘掉这一行（文件保留），并让本脚本断言**相反的事实**：
 * 没有 dsh-ops 提示词段、准入面里没有 `ops_*`、官方 shell 与 read/write/
 * edit/glob/grep 齐全。
 *
 * 恢复条件：上游把 `attach()` 改成幂等（或把 `void reconcile()` 串行化）后，
 * 把该行加回 `preset/agent.cordis.yml`，并把下面两项检查改回肯定形式。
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
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : fallback
}

const hostRoot = option('--host-root', process.env.DSH_ROOT ?? join(ROOT, '..', '.tmp', 'dsh-asar', 'dsh'))
const opsDir = option(
  '--ops-dir',
  process.env.DSH_OPS_DIR ?? join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-ops'),
)
const keep = argv.includes('--keep')
const strict = argv.includes('--strict')

const hostModule = (...segments) => pathToFileURL(join(hostRoot, 'node_modules', '@deepseek-ai', ...segments)).href

if (!existsSync(join(hostRoot, 'node_modules', '@deepseek-ai'))) {
  console.log('SKIP 没找到可读的 DSH 安装；设置 DSH_ROOT=<app.asar 解包后的 dsh 目录> 后重跑')
  process.exit(0)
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
// dsh-ops is a peer dependency that already exists in the user's desktop
// profile. Linking it into a temp directory is refused by the sandbox, so the
// smoke points the bundle's documented fallback at that install instead: the
// rows resolve their peer through the profile's own resolver, which is exactly
// the path a `link:` development install takes.
//
// 0.5.0 no longer mounts the `ops-integration` row, but `turn-guard.mjs` still
// imports `dsh-ops/integration` at load time (the guard keeps OPS as a soft
// dependency: `SHELL_TOOLS` lists `ops_bash`, `mutations.mjs` reads
// `meta.opsOutcome`). So the peer still has to be resolvable for the preset to
// mount, and the OPS checks below no longer depend on it being present.
const opsAvailable = existsSync(join(opsDir, 'package.json'))
if (opsAvailable) process.env.DSH_PROFILE_DIR = dirname(opsDir)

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
const { buildSnapshot, SNAPSHOT_PATH } = await import(pathToFileURL(join(ROOT, 'preset', 'client-support.mjs')).href)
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

  // The host's own creation path mounts the preset inside `setup`, i.e. before
  // `agent/created` is announced. Mounting afterwards (the obvious reading of
  // `agentLoop.create`) leaves every `agent/created` observer — dsh-ops'
  // Native publication among them — permanently unattached, which is exactly
  // how an earlier revision of this script lost every `ops_*` tool.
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
    must(text.includes('信息足够就动手'), `行为规范段没有进入渲染后的提示词；段名：${sections.map(section => section.name).join(', ')}`)
    must(text.includes('证据与续跑'), '行为规范段缺少 0.5.0 的「证据与续跑」')
    must(text.includes('Workflow 工作流预设'), 'persona 前缀没有渲染')
    return `${text.length} 字符，${sections.length} 段`
  })

  // 0.5.0 does NOT mount `preset/ops-integration.mjs`: dsh-ops@0.5.7
  // `lib/integration/diagnostics.js` de-duplicates `attach(agent)` with
  // `entries.has(agent)` but writes `entries.set(...)` only after
  // `await agent.ctx.plugin(...)`, so two of the four fire-and-forget
  // `reconcile()` triggers land in that window and register `ops_status` twice —
  // the host dies with `tool "ops_status" is already registered in this scope`.
  // A workflow session always hits it, and `mountDiagnostics` runs before
  // `config.enabled`, so there is no config escape. The two OPS assertions that
  // used to live here ("the OPS prompt sections are non-empty", "resident OPS
  // tools are admitted and official read/glob/grep are deduplicated") are now
  // inverted rather than deleted: the absence is the contract, and re-adding the
  // row without fixing upstream must fail this gate.
  //
  // Restore condition: make `attach()` idempotent upstream, re-mount the row,
  // and turn these two checks back into their positive form.
  await check('the OPS integration row is NOT mounted, so its prompt sections are absent', async () => {
    const assembly = await agent.ctx.get('systemPrompt').assemble({ scope, agent, modelSelection: selection })
    const sections = assembly.sections ?? []
    const names = ['dsh-ops:tool-bash:workflow', 'dsh-ops:repository-tooling:preset-workflow']
    const present = names.filter(name => sections.some(section => section.name === name))
    must(present.length === 0, `OPS 提示词段竟然还在（该行已被摘除）：${present.join(', ')}`)
    // The row is gone but the preset must still render its own guidance: a
    // silently empty prompt is the other way this could regress.
    must(sections.length > 0, '提示词里一段都没有（预设没挂上）')
    return `无 dsh-ops 段（共 ${sections.length} 段，来自预设自身）`
  })

  await check('the compaction wrapper is installed on the host engine', () => {
    const engine = presetService('compaction')
    must(engine !== undefined, '预设作用域里没有 compaction 服务')
    must(engine[Symbol.for('dsh-oh-my-workflow.compaction.patched')] === true, '宿主引擎没有被本包的指令包装')
    return 'summarize 已包装'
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
      'wf-route', 'wf-init', 'wf-verify', 'wf-review', 'wf-handoff', 'wf-status', 'wf-stop']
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
    const registered = new Set(tools.schemas(scope).map(schema => schema.name))
    // `tool-bash` / `tool-pwsh` are platform-gated rows: on Windows the bash row
    // is disabled and vice versa. Require exactly one shell, the way the preset
    // declares it, instead of both.
    const shells = ['bash', 'pwsh'].filter(name => registered.has(name))
    must(shells.length === 1, `官方 shell 应恰好注册一个（按平台），实际：${shells.join(', ') || '无'}（共 ${registered.size} 个工具）`)
    const official = ['read', 'write', 'edit', 'glob', 'grep']
    const missing = official.filter(name => !registered.has(name))
    must(missing.length === 0, `注册面缺少官方文件工具：${missing.join(', ')}（共 ${registered.size} 个）`)
    must(registered.has('skill'), '注册面缺少 skill 工具')

    // Admission is what the model actually sees.
    const toolSet = await tools.resolve({
      agent,
      modelSelection: selection,
      signal: new AbortController().signal,
    })
    try {
      const admitted = new Set(tools.definitions(agent, toolSet).map(definition => definition.name))
      const missingAdmitted = [...shells, ...official].filter(name => !admitted.has(name))
      must(missingAdmitted.length === 0, `准入面缺少官方工具：${missingAdmitted.join(', ')}`)
      const ops = [...admitted].filter(name => name.startsWith('ops_'))
      must(ops.length === 0, `准入面里出现了 ops_* 工具（该行已被摘除）：${ops.join(', ')}`)
      return `${admitted.size} 个准入工具（官方 shell=${shells[0]}，read/write/edit/glob/grep 齐全，无 ops_*）`
    } finally {
      toolSet.dispose()
    }
  })

  await check('a synthetic unproven turn produces exactly one guard steer', async () => {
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
    must(steers.length === 1, `期望 1 条 steer，实际 ${steers.length}`)
    const text = steers[0].content.map(block => block.text).join('\n')
    must(text.includes('没有成功的验证命令'), `steer 文案不是证据规则：${text.slice(0, 60)}`)
    must(steers[0].source?.kind === 'workflow-turn-guard', 'steer 的 source.kind 不对')
    return text.slice(0, 32)
  })

  await check('the guard wrote its decision to telemetry inside the temp home', async () => {
    const dir = join(home, 'oh-my-workflow', 'telemetry')
    for (let attempt = 0; attempt < 40 && !existsSync(dir); attempt += 1) await sleep(25)
    must(existsSync(dir), `没有遥测目录：${dir}`)
    const files = readdirSync(dir).filter(name => name.endsWith('.jsonl'))
    must(files.length > 0, '遥测目录里没有 JSONL')
    const lines = readFileSync(join(dir, files[0]), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const decision = lines.find(record => record.type === 'decision')
    must(decision !== undefined, '遥测里没有 decision 记录')
    must(decision.rule === 'evidence', `decision.rule=${decision.rule}`)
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
    must(snapshot.chain.steers === 1, `steer 链应为 1（上面那一轮打回过一次），实际 ${snapshot.chain.steers}`)
    must(snapshot.options !== null, '快照里没有生效选项（守卫没有记录）')
    must(snapshot.options.maxSteersPerChain === 4, `maxSteersPerChain=${String(snapshot.options.maxSteersPerChain)}`)
    must(snapshot.options.evidence === true, '生效选项里 evidence 应为 true')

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

    // The tier chip's only real action: `/wf-route <档位>` with an argument.
    // The host parses name + rawInput out of the line, so this is the live
    // proof that clicking the chip reaches the model as a request, not a switch.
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
    const names = new Set(ctx.get('tools').schemas(scope).map(schema => schema.name))
    const missing = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'].filter(name => !names.has(name))
    must(missing.length === 0, `工具面缺少 Team 任务工具：${missing.join(', ')}`)
    return '服务 6 个方法 + 4 个 team_task_* 工具都在'
  })

  await check('the preset does not enable Team by itself', () => {
    // The hard constraint: `setEnabled` is a session-level durable choice and
    // must stay the user's. A fresh workflow session must read as disabled.
    const teams = ctx.get('agentTeams')
    must(teams.isEnabled(agent) === false, '新会话的 Team 开关不是关闭状态 —— 预设偷偷打开了 Team')
    // The task tools resolve their availability at step preparation, so a
    // disabled session must not admit them either.
    const names = new Set(ctx.get('tools').schemas(scope).map(schema => schema.name))
    must(names.has('team_task_create'), 'team_task_create 没有注册（那就无法验证可见性）')
    return '新会话 isEnabled=false；/wf-board on 之前不打开'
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

    const tools = agent.ctx.get('tools')
    const names = new Set(tools.schemas(scope).map(schema => schema.name))
    must(!names.has('create_worktree'), '工具面里有 create_worktree，但服务不存在（状态不一致）')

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
    must(body.includes('create_worktree'), '技能没有点名真实工具（没有能力时也要说清缺什么）')
    return 'worktrees 缺席、create_worktree 不可见；预设照常挂载，st-worktree 明说降级路径'
  })

  await check('with the worktree bundle mounted, worktrees and create_worktree appear', async () => {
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
      const names = new Set(wtCtx.get('tools').schemas(undefined).map(schema => schema.name))
      must(names.has('create_worktree'), `工具面里没有 create_worktree（共 ${names.size} 个）`)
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
      return 'worktrees 服务（create/restore/cleanupOf）+ create_worktree 工具可见；workflow 预设照常挂载'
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
  console.log(`\n✅ 真实宿主冒烟通过（${passed} 项）：预设挂载（0.5.0 不挂 OPS 行）、提示词渲染、压缩包装、技能目录、命令面（含真实执行与作用域隔离）、官方工具面（bash/pwsh + read/write/edit/glob/grep 齐全，无 ops_*）、守卫 steer 与遥测、客户端支持行快照、宿主观测改动（真实 workspaceChanges 服务可用）、任务板（agentTeams 在 base 层、预设不自动开 Team、/wf-board 真实建任务且幂等、映射写在 DSH home）、并行隔离两态（worktree 缺席时预设照常挂载并明说降级；overlay 装上后 worktrees 服务与 create_worktree 可见）都在活宿主里成立`)
  if (skipped.length > 0) {
    console.log(`⚠ 本次有 ${skipped.length} 项未验证：${skipped.join('、')}（要当成失败请加 --strict）`)
  }
  process.exit(0)
}
console.error(`\n❌ 真实宿主冒烟失败（${failures.length} 项）\n`)
for (const failure of failures) console.error(`  - ${failure}\n`)
process.exit(1)

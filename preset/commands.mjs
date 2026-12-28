/**
 * workflow-commands — the `/wf-*` command surface.
 *
 * Two jobs, both of which the model cannot do for itself:
 *
 *  1. **User-invoked skills.** Five bundled skills ship with
 *     `disable-model-invocation: true`, so the model can never load them on its
 *     own — writing a spec, splitting tickets and implementing from them are
 *     deliberately the user's decision. A command is the only entry that works
 *     for those, and it also gives the other five workflow entry points a
 *     scriptable, discoverable form.
 *  2. **Guard operations.** `/wf-status` reads the decision telemetry the guard
 *     writes — the default telemetry directory plus whatever
 *     `.agent/workflow/verify.json` / `guard.json` declares as `telemetryFile` —
 *     and `/wf-stop` resets the guard's steer chain and per-turn budget for the
 *     current session.
 *
 * Host contracts this row depends on (all optional — a host without them must
 * still mount the preset):
 *
 *  - `ctx.get('commands').register({ name, description, handler, input?,
 *    recordInput? })` returns a disposer. Registration is **scope-layered**:
 *    the layer is chosen by `scopeOf(ctx)`, so registering from a preset row
 *    makes the command visible to agents on that preset and to nobody else.
 *  - `agent.steer({ id, role: 'user', content, source })` injects one user
 *    message and wakes the loop. A command never reaches the model by itself.
 *  - `agent.ctx.get('skills').get(name, { scope, cwd, signal })` loads one
 *    skill; `invocation.userInvocable` must be `true` before a human-facing
 *    entry may load it.
 *
 * Two host shapes are **mirrored** here rather than imported, because the
 * originals live inside the DSH application archive and cannot be resolved from
 * a profile:
 *
 *  - `scopeOf(ctx)` — reads the `Symbol('dsh.scope')` tag `@deepseek-ai/dsh-scope`
 *    writes with `createScope`;
 *  - the canonical `<skill_content>` rendering — the same block the host's
 *    `skill` tool and its user-invocation injection produce.
 *
 * Both mirrors are pinned by `scripts/verify-host-contract.mjs`.
 *
 * @module dsh-oh-my-workflow/commands
 */
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { guardState } from './guard/state.mjs'
import { loadProjectVerificationConfig } from './guard/evidence.mjs'
import { resolveTelemetryFile } from './guard/telemetry.mjs'
import { parseTierCap, TIER_LABELS, ALLOWED_LABELS } from './tier-cap.mjs'

/** Cordis plugin name. */
export const name = 'workflow-commands'

/** `source.kind` of every message this row steers into a session. */
const SOURCE_KIND = 'workflow-command'

/** Description of the context tag `createScope()` writes (see `scopeOf`). */
const SCOPE_SYMBOL = 'dsh.scope'

/**
 * The skill behind each command.
 *
 * The first five are the `disable-model-invocation` skills: the model cannot
 * load them, so these commands are the only way in. The rest are entry points
 * the workflow's own mainline names (route → implement → review → verify →
 * hand off), plus project entry.
 */
export const SKILL_COMMANDS = Object.freeze([
  { command: 'wf-spec', skill: 'to-spec', hint: '要写进规格的内容（可留空）' },
  { command: 'wf-tickets', skill: 'to-tickets', hint: '要拆成工单的计划或规格（可留空）' },
  { command: 'wf-implement', skill: 'implement', hint: '要实现的规格或工单（可留空）' },
  { command: 'wf-implement-spec', skill: 'implement-spec', hint: '要实现的已发布规格/工单（可留空）' },
  { command: 'wf-architecture', skill: 'improve-codebase-architecture', hint: '要重点扫描的目录或模块（可留空）' },
  { command: 'wf-route', skill: 'wf-route', hint: '要判定档位的任务描述（可留空）' },
  { command: 'wf-init', skill: 'wf-project-init', hint: '项目根目录（可留空）' },
  { command: 'wf-verify', skill: 'st-verify-loop', hint: '要验证的改动或命令（可留空）' },
  { command: 'wf-review', skill: 'code-review', hint: '评审范围，例如分支或提交区间（可留空）' },
  { command: 'wf-handoff', skill: 'handoff', hint: '交接对象或重点（可留空）' },
])

/** Every command name this row registers, in registration order. */
export const COMMAND_NAMES = Object.freeze([
  ...SKILL_COMMANDS.map(entry => entry.command),
  'wf-tier',
  'wf-status',
  'wf-stop',
])

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const messageOf = error => String((error && error.message) || error)

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return ''
}

// ---- mirrored host shapes ---------------------------------------------------

/**
 * Mirror of `scopeOf(ctx)` from `@deepseek-ai/dsh-scope`.
 *
 * The host tags a scoped context with `Symbol('dsh.scope')` as an own property
 * and lets descendants inherit it, so the tag is found by walking the prototype
 * chain. The symbol is not registered globally, which is why it is matched by
 * description instead of by identity.
 *
 * @param ctx - any context-like value.
 * @returns the scope key, or `undefined` for an unscoped context.
 */
export function scopeOf(ctx) {
  if (ctx === null || (typeof ctx !== 'object' && typeof ctx !== 'function')) return undefined
  try {
    for (let cursor = ctx; cursor !== null && cursor !== undefined; cursor = Object.getPrototypeOf(cursor)) {
      for (const symbol of Object.getOwnPropertySymbols(cursor)) {
        if (symbol.description === SCOPE_SYMBOL) return cursor[symbol]
      }
    }
  } catch {
    // A context that refuses reflection is treated as unscoped.
    return undefined
  }
  return undefined
}

function escapeAttr(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
}

function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function renderResourceHint(skill) {
  const base = skill.resourceBase
  const managed = [
    `Resources for this skill are managed by provider "${escapeText(skill.provider)}".`,
    'Load referenced resources only as needed.',
  ]
  if (!isRecord(base)) return managed
  if (base.kind === 'directory') {
    return [
      `Base directory for this skill: ${escapeText(base.path)}`,
      'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.',
    ]
  }
  if (base.kind === 'url') {
    return [
      `Base URL for this skill: ${escapeText(base.url)}`,
      'Resolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.',
    ]
  }
  if (base.kind === 'opaque') {
    return [`Resources for this skill: ${escapeText(base.description)}`, 'Load referenced resources only as needed.']
  }
  return managed
}

/**
 * Mirror of the host's canonical skill rendering (`renderSkillContent` in
 * `@deepseek-ai/dsh-skill`), which the `skill` tool result and the host's own
 * user-invocation injection share verbatim. Rendering the same block keeps one
 * shape in the transcript no matter which entry loaded the skill.
 *
 * @param skill - `{ name, provider, content, resourceBase? }`.
 * @returns the `<skill_content>` block.
 */
export function renderSkillContent(skill) {
  return [
    `<skill_content name="${escapeAttr(skill.name)}">`,
    '<skill_resources>',
    ...renderResourceHint(skill),
    '</skill_resources>',
    '',
    '<skill_instructions>',
    skill.content,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n')
}

// ---- shared handler pieces --------------------------------------------------

/**
 * The working directory a skill lookup must use.
 *
 * The host's own skill lookups ask `workingDirectory.ensure(agent, signal)`;
 * the session header is the fallback for a host that does not expose it.
 */
async function resolveCwd(ctx, agent, signal) {
  const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
  if (service !== undefined && typeof service.ensure === 'function') {
    try {
      const cwd = await service.ensure(agent, signal)
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch {
      // Fall through: the header below is enough to find project skills.
    }
  }
  const session = agent?.session
  return firstString(
    session?.header?.cwd,
    session?.header?.workingDirectory,
    session?.header?.workspaceDir,
    session?.cwd,
    agent?.cwd,
  )
}

/** One handler per skill-backed command. */
function skillHandler(ctx, entry) {
  return async invocation => {
    const command = entry.command
    const agent = invocation?.agent
    if (agent === null || typeof agent !== 'object') {
      return { kind: 'error', text: `/${command}：命令没有收到会话 agent` }
    }
    if (typeof agent.steer !== 'function') {
      return { kind: 'error', text: `/${command}：当前 agent 不支持 steer，无法把技能注入会话` }
    }
    const skills = typeof agent.ctx?.get === 'function' ? agent.ctx.get('skills') : undefined
    if (skills === undefined || typeof skills.get !== 'function') {
      return { kind: 'error', text: `/${command}：宿主没有 skills 服务` }
    }

    // `scope` selects the viewing layers. In this host an Agent is its own scope
    // key (`createScope(loopCtx, this)`), which is why the host's own lookups
    // pass the agent; the mirrored read is preferred and the agent is the
    // fallback for a context whose tag cannot be found. The smoke asserts the
    // mirror agrees with the host's `scopeOf` on a live agent.
    const scope = scopeOf(agent.ctx) ?? agent
    const cwd = await resolveCwd(ctx, agent, invocation.signal)

    let skill
    try {
      skill = await skills.get(entry.skill, { scope, cwd, signal: invocation.signal })
    } catch (error) {
      return { kind: 'error', text: `/${command}：读取技能 ${entry.skill} 失败：${messageOf(error)}` }
    }
    if (skill === undefined || skill === null) {
      return { kind: 'error', text: `/${command}：技能 ${entry.skill} 不存在，或在当前作用域不可见` }
    }
    // A human-facing entry may only load a skill that allows it.
    if (skill.invocation?.userInvocable !== true) {
      return { kind: 'error', text: `/${command}：技能 ${entry.skill} 声明为不可由用户调用（user-invocable: false）` }
    }

    // The skill block first, the user's own text outside it: the host keeps
    // user-supplied text outside the wrapper for the same reason.
    const content = [{ type: 'text', text: renderSkillContent(skill) }]
    const args = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : ''
    if (args !== '') {
      content.push({ type: 'text', text: `用户通过 /${command} 传入的参数：\n${args}` })
    }

    const id = typeof invocation.commandId === 'string' && invocation.commandId !== ''
      ? `${SOURCE_KIND}-${invocation.commandId}`
      : `${SOURCE_KIND}-${randomUUID()}`
    try {
      agent.steer({
        id,
        role: 'user',
        content,
        source: { kind: SOURCE_KIND, command },
      })
    } catch (error) {
      return { kind: 'error', text: `/${command}：注入技能 ${entry.skill} 失败：${messageOf(error)}` }
    }
    return {
      kind: 'success',
      text: `已加载技能 ${skill.name} 并注入会话${args === '' ? '' : `（参数 ${args.length} 字）`}`,
    }
  }
}

// ---- /wf-status -------------------------------------------------------------

/** Aggregate guard telemetry files into one status report. */
export function summarizeTelemetry(records) {
  const summary = {
    decisions: 0,
    rules: new Map(),
    steers: 0,
    chainCaps: 0,
    resolved: 0,
    unseenFiles: new Set(),
    unseenRecords: 0,
    sessions: new Set(),
    sessionDecisions: new Map(),
  }
  for (const record of records) {
    if (!isRecord(record)) continue
    if (typeof record.sessionId === 'string' && record.sessionId !== '') {
      summary.sessions.add(record.sessionId)
    }
    if (record.type === 'resolved') {
      summary.resolved += 1
      continue
    }
    if (record.type !== 'decision') continue
    summary.decisions += 1
    const rule = typeof record.rule === 'string' && record.rule !== '' ? record.rule : 'unknown'
    summary.rules.set(rule, (summary.rules.get(rule) ?? 0) + 1)
    if (record.decision === 'steer') summary.steers += 1
    if (record.decision === 'chain-cap') summary.chainCaps += 1
    if (typeof record.sessionId === 'string' && record.sessionId !== '') {
      summary.sessionDecisions.set(record.sessionId, (summary.sessionDecisions.get(record.sessionId) ?? 0) + 1)
    }
    const unseen = isRecord(record.observed) && Array.isArray(record.observed.unseenByTools)
      ? record.observed.unseenByTools
      : []
    const files = unseen.filter(file => typeof file === 'string' && file !== '' && !file.startsWith('…+'))
    if (files.length > 0) summary.unseenRecords += 1
    for (const file of files) summary.unseenFiles.add(file)
  }
  return summary
}

/** Read the given telemetry files; unreadable files and lines are skipped. */
export async function readTelemetry(paths) {
  const records = []
  const files = []
  let lines = 0
  let badLines = 0
  for (const file of paths) {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    files.push(file)
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      lines += 1
      try {
        records.push(JSON.parse(line))
      } catch {
        badLines += 1
      }
    }
  }
  return { files, records, lines, badLines }
}

/** Every `*.jsonl` in the default telemetry directory; a missing directory is empty. */
export async function listTelemetry(dir) {
  try {
    return (await readdir(dir)).filter(entry => entry.endsWith('.jsonl')).sort().map(entry => join(dir, entry))
  } catch {
    return []
  }
}

/**
 * The telemetry sources `/wf-status` scans, plus a line that says what the
 * project's own configuration contributed.
 *
 * A project may point the guard at another file through
 * `.agent/workflow/verify.json` / `guard.json` (`telemetryFile`); the guard
 * reads it with `loadProjectVerificationConfig`, and so does this command, so a
 * relocated stream is never silently missing from the report.
 */
export async function resolveTelemetrySources(cwd) {
  const dir = dirname(resolveTelemetryFile('', cwd))
  const paths = await listTelemetry(dir)
  const project = await loadProjectVerificationConfig(cwd)

  let note
  if (project.telemetryFile === undefined) {
    note = project.source === null
      ? '项目自定义 telemetryFile：未包含（.agent/workflow/verify.json 与 guard.json 都不存在或无法解析），本次统计只含默认遥测目录'
      : `项目自定义 telemetryFile：未包含（.agent/workflow/${project.source} 没有声明 telemetryFile），本次统计只含默认遥测目录`
  } else {
    const configured = resolveTelemetryFile(project.telemetryFile, cwd)
    if (!paths.includes(configured)) paths.push(configured)
    note = `项目自定义 telemetryFile：${configured}（声明于 .agent/workflow/${project.source}）`
  }
  return { dir, paths, note, configured: project.telemetryFile === undefined ? null : resolveTelemetryFile(project.telemetryFile, cwd) }
}

function statusHandler(ctx) {
  return async invocation => {
    const agent = invocation?.agent
    const cwd = await resolveCwd(ctx, agent, invocation.signal)
    // `resolveTelemetryFile('', cwd)` is the guard's own default path, so the
    // DSH home and the per-project digest stay in one place.
    const { dir, paths, note, configured } = await resolveTelemetrySources(cwd)
    const { files, records, lines, badLines } = await readTelemetry(paths)
    const unreadable = configured !== null && !files.includes(configured)
      ? `（声明的文件读取失败，未纳入统计）`
      : ''

    if (records.length === 0) {
      return {
        kind: 'success',
        text: [
          '/wf-status：还没有守卫遥测。',
          `扫描目录：${dir}`,
          files.length === 0
            ? '没有读到任何 *.jsonl 文件。守卫开启 telemetry 后，每条决策会写一行。'
            : `读到了 ${files.length} 个文件，但没有可解析的记录。`,
          `${note}${unreadable}`,
        ].join('\n'),
      }
    }

    const summary = summarizeTelemetry(records)
    const rules = [...summary.rules.entries()].sort((left, right) => right[1] - left[1])
    const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : ''
    const own = sessionId === '' ? 0 : summary.sessionDecisions.get(sessionId) ?? 0

    return {
      kind: 'success',
      text: [
        '/wf-status：守卫遥测汇总',
        `目录：${dir}（${files.length} 个文件，${lines} 行${badLines > 0 ? `，${badLines} 行无法解析` : ''}）`,
        `${note}${unreadable}`,
        `决策：${summary.decisions} 条（${summary.sessions.size} 个会话）`,
        `规则：${rules.length === 0 ? '（无）' : rules.map(([rule, count]) => `${rule} ${count}`).join(' · ')}`,
        `steer：${summary.steers} 条`,
        `链耗尽（chain-cap）：${summary.chainCaps} 次`,
        `已解决（resolved）：${summary.resolved} 次`,
        `宿主观测到但工具没看到的文件：${summary.unseenFiles.size} 个（出现在 ${summary.unseenRecords} 条决策里）`,
        sessionId === '' ? '本会话：未知（命令没有收到会话 id）' : `本会话（${sessionId}）：${own} 条决策`,
      ].join('\n'),
    }
  }
}

// ---- /wf-stop ---------------------------------------------------------------

/**
 * Reset the guard's chain and per-turn budget for this session.
 *
 * What it does: zeroes the cross-turn steer chain, clears the per-turn budget
 * and its de-duplication, and lets the cap notice be reported again.
 * What it does not do: it does not switch the guard off, does not touch another
 * session (a parent and its subagents stay independent), does not cancel a
 * running turn, and does not rewrite telemetry.
 */
function stopHandler() {
  return async invocation => {
    const id = invocation?.agent?.session?.id
    if (typeof id !== 'string' || id === '') {
      return { kind: 'error', text: '/wf-stop：命令没有收到会话 id，无法定位守卫状态' }
    }
    const before = guardState.reset(id)
    if (!before.existed) {
      return { kind: 'success', text: `/wf-stop：本会话（${id}）没有可重置的守卫状态（守卫未启用，或还没跑过轮次）。` }
    }
    return {
      kind: 'success',
      text: [
        `/wf-stop：已重置本会话的守卫状态（${id}）。`,
        `清零的 steer 链：${before.steers} 条${before.capped ? '（此前已耗尽）' : ''}${before.lastRule === null ? '' : `，最后一条规则 ${before.lastRule}`}；本轮预算记录：${before.turnBudget} 个。`,
        '守卫从零开始计数，未被关闭；其他会话与遥测文件不受影响。',
      ].join('\n'),
    }
  }
}

// ---- /wf-tier ---------------------------------------------------------------

/**
 * Set the durable per-session tier ceiling. Deliberately does NOT steer the
 * agent: adjusting the ceiling in the panel must not start a model turn by
 * itself. `command/run` (`args`) + `command/done` persist the choice.
 */
function tierCapHandler() {
  return async invocation => {
    const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput : ''
    const cap = parseTierCap(raw)
    if (cap === null) {
      return {
        kind: 'error',
        text: '/wf-tier 用法：/wf-tier 快速|标准|深入（或 quick|standard|deep）。档位表示本对话最多用到的档位上限。',
      }
    }
    return {
      kind: 'success',
      text: `已设置本对话档位上限：${TIER_LABELS[cap]}（最多可用：${ALLOWED_LABELS[cap]}）。从后续模型步骤与新任务生效，本次不自动唤醒模型。`,
    }
  }
}

// ---- registration -----------------------------------------------------------

/** The definitions this row registers, in order. */
export function commandDefinitions(ctx) {
  const definitions = SKILL_COMMANDS.map(entry => ({
    name: entry.command,
    description: `Workflow：加载技能 ${entry.skill} 并注入当前会话（用户手动入口）`,
    input: { hint: entry.hint },
    handler: skillHandler(ctx, entry),
  }))
  definitions.push({
    name: 'wf-tier',
    description: 'Workflow：设置本对话档位上限（快速 / 标准 / 深入，最多用到该档）',
    input: { hint: '快速 | 标准 | 深入' },
    handler: tierCapHandler(),
  })
  definitions.push({
    name: 'wf-status',
    description: 'Workflow：汇总守卫决策遥测（规则、steer、链耗尽、宿主观测差异）',
    recordInput: false,
    handler: statusHandler(ctx),
  })
  definitions.push({
    name: 'wf-stop',
    description: 'Workflow：重置本会话的守卫 steer 链与本轮预算',
    recordInput: false,
    handler: stopHandler(),
  })
  return definitions
}

/**
 * Register the `/wf-*` commands into this row's scope.
 *
 * @param ctx - the preset-scope context that owns this composition.
 * @param config - optional `{ enabled?: boolean }`.
 */
export function apply(ctx, config = {}) {
  const options = isRecord(config) ? config : {}
  if (options.enabled === false) return

  const commands = typeof ctx.get === 'function' ? ctx.get('commands') : undefined
  if (commands === undefined || typeof commands.register !== 'function') {
    // A host without a command registry must still mount the preset: the row
    // simply contributes nothing.
    try {
      ctx.logger?.info?.(`${name}: 宿主没有 commands 服务，/wf-* 命令未注册`)
    } catch {
      // A logger that throws is not a reason to fail a mount either.
    }
    return
  }

  let warned = false
  const warnOnce = message => {
    if (warned) return
    warned = true
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // Same rule: never fail a mount because of the logger.
    }
  }

  ctx.effect(() => {
    const disposers = []
    for (const definition of commandDefinitions(ctx)) {
      try {
        disposers.push(commands.register(definition))
      } catch (error) {
        warnOnce(`${name}: 注册 /${definition.name} 失败：${messageOf(error)}`)
      }
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose?.()
        } catch {
          // Teardown must not throw; the fiber is already going away.
        }
      }
    }
  }, 'workflow-commands.register()')
}

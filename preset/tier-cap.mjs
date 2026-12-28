/**
 * workflow-tier-cap — per-session maximum workflow tier.
 *
 * Source of truth: durable `/wf-tier` command lifecycle events (`command/run`
 * carries `data.args` when `recordInput` is left on, paired with a successful
 * `command/done`). No custom session event type is appended.
 *
 * Three mechanisms keep the ceiling effective:
 *   1. `systemPrompt.context` refreshes the ceiling text on each admitted step;
 *   2. `ctx.tools.guard` monotonically denies plan-document writes above the cap;
 *   3. explicit user workflow slash commands (`/wf-spec`, `/wf-tickets`, …) are
 *      exempt for their own turn.
 */

import { relative, resolve, isAbsolute } from 'node:path'

export const name = 'workflow-tier-cap'

export const TIER_CAPS = Object.freeze(['quick', 'standard', 'deep'])
export const TIER_LABELS = Object.freeze({
  quick: '快速',
  standard: '标准',
  deep: '深入',
})
export const DEFAULT_TIER_CAP = 'standard'

export const ALLOWED_LABELS = Object.freeze({
  quick: '快速（仅快速）',
  standard: '快速、标准',
  deep: '快速、标准、深入',
})

/** Commands a user can explicitly invoke to author spec/ticket documents. */
export const EXPLICIT_DOC_COMMANDS = Object.freeze([
  'wf-spec',
  'wf-tickets',
  'wf-implement-spec',
])

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Parse Chinese labels or English ids of a tier ceiling; null when invalid. */
export function parseTierCap(value) {
  if (typeof value !== 'string') return null
  let text = value.trim().toLowerCase()
  if (text.endsWith('档')) text = text.slice(0, -1).trim()
  if (text === 'quick' || text === '快速') return 'quick'
  if (text === 'standard' || text === '标准') return 'standard'
  if (text === 'deep' || text === '深入') return 'deep'
  return null
}

function eventsOf(source) {
  if (Array.isArray(source)) return source
  if (!isRecord(source)) return []
  try {
    if (typeof source.snapshotEvents === 'function') {
      const events = source.snapshotEvents()
      if (Array.isArray(events)) return events
    }
  } catch {
    // Fall through to `events` property.
  }
  return Array.isArray(source.events) ? source.events : []
}

const capCache = typeof WeakMap === 'function' ? new WeakMap() : null

/**
 * Latest valid `/wf-tier` ceiling in the durable log.
 * @param source - a Session object or an array of durable events.
 * @param defaultCap - fallback when no valid `/wf-tier` has succeeded.
 */
export function tierCapOf(source, defaultCap = DEFAULT_TIER_CAP) {
  const fallback = parseTierCap(defaultCap) ?? DEFAULT_TIER_CAP
  const events = eventsOf(source)
  if (capCache !== null && isRecord(source) && events.length > 0) {
    const last = events[events.length - 1]
    const stamp = `${events.length}:${last?.seq ?? ''}:${events[0]?.seq ?? ''}`
    const cached = capCache.get(source)
    if (cached !== undefined && cached.stamp === stamp) return cached.cap
    const cap = computeTierCap(events, fallback)
    capCache.set(source, { stamp, cap })
    return cap
  }
  return computeTierCap(events, fallback)
}

function computeTierCap(events, fallback) {
  const doneKind = new Map()
  for (const event of events) {
    if (event?.type !== 'command/done') continue
    const id = event.data?.commandId
    if (typeof id === 'string') doneKind.set(id, event.data?.kind)
  }

  let cap = fallback
  for (const event of events) {
    if (event?.type !== 'command/run' || event.data?.name !== 'wf-tier') continue
    const id = typeof event.data.commandId === 'string' ? event.data.commandId : null
    if (id !== null && doneKind.has(id) && doneKind.get(id) !== 'success') continue
    const raw = event.data.args !== undefined ? event.data.args : event.data.rawInput
    const parsed = parseTierCap(raw)
    if (parsed !== null) cap = parsed
  }
  return cap
}

/** Resolve the preset a session runs (last `agent-preset/selected`, then header). */
function presetOfSession(session, events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type !== 'agent-preset/selected') continue
    const value = events[index]?.data?.agentPreset
    if (typeof value === 'string' && value !== '') return value
  }
  const headerPreset = session?.header?.agentPreset
  return typeof headerPreset === 'string' && headerPreset !== '' ? headerPreset : null
}

function isChildSession(session) {
  const depth = session?.header?.delegationDepth
  if (typeof depth === 'number' && Number.isFinite(depth) && depth > 0) return true
  return typeof session?.header?.parentSession === 'string' && session.header.parentSession !== ''
}

/** Model-facing runtime context text for one ceiling. */
export function tierCapContextText(cap) {
  const resolved = TIER_CAPS.includes(cap) ? cap : DEFAULT_TIER_CAP
  const label = TIER_LABELS[resolved]
  const lines = [
    `本对话档位上限（用户在面板设置）：${label}（${resolved}）。可选实际档位只有：${ALLOWED_LABELS[resolved]}。`,
    '上限表示“最多可以用到哪一档”，不是要求每个任务都用满上限：',
    '- 快速档：不做任何计划、不拷问澄清、不主动进入 plan mode、不建任何过程文档，直接读取必要代码修改并验证。',
    '- 标准档：先用 grilling / ask_user_question 轻量拷问聚焦需求（只问会改变做法的问题并给推荐答案；目标已明确可简短确认后直接做），然后直接实现并验证；不写详细计划文档（不写 .agent/workflow/plans/、specs/、tickets/）。',
    '- 深入档：判断本任务适合深入时，第一步先单独调用 workflow_plan 工具开启宿主原生计划模式（不要先改文件，也不要同一批紧接着调 exit_plan_mode）；随后在原生只读计划模式下探索并用 ask_user_question 拷问澄清关键选择、对复杂任务做子任务拆分，最后调用 exit_plan_mode 提交以 # 标题开头的完整 Markdown 计划（目标与验收标准、任务拆分与依赖、实施步骤、验证方案）。宿主会弹出原生计划评审卡并在右侧边栏展示计划，不另写 .agent/workflow/plans/ 文件夹。用户点「批准」后原生流程退出计划模式、模型从下一步开始实现（批准即确认）；点「继续完善」则按反馈修订后重提。',
  ]
  if (resolved === 'quick') {
    lines.push('当前上限为快速：只能按快速档执行，禁止主动拷问流程、禁止调用 workflow_plan 和任何计划/过程文档。')
  } else if (resolved === 'standard') {
    lines.push('当前上限为标准：简单任务直接走快速档，需要澄清的任务走标准档；禁止自动调用 workflow_plan 进入深入档计划评审或写计划文档。')
  } else {
    lines.push('当前上限为深入：请按任务复杂度自行判断，简单任务仍走快速档、需要轻量澄清走标准档，不要为小任务调用 workflow_plan；只有真正复杂或高风险的任务才走深入档并调用 workflow_plan。')
  }
  lines.push('处理新的用户任务时用一行 `路由：快速档|标准档|深入档（理由）` 声明你本次实际选择的档位，随后按所选档位规则推进。')
  return lines.join('\n')
}

function pathsFromArguments(args) {
  if (!isRecord(args)) return []
  const found = []
  for (const key of ['file_path', 'filePath', 'path', 'file']) {
    if (typeof args[key] === 'string' && args[key].trim() !== '') found.push(args[key])
  }
  if (Array.isArray(args.paths)) {
    for (const item of args.paths) if (typeof item === 'string' && item.trim() !== '') found.push(item)
  }
  if (Array.isArray(args.edits)) {
    for (const edit of args.edits) {
      if (isRecord(edit)) {
        const p = edit.file_path ?? edit.path
        if (typeof p === 'string' && p.trim() !== '') found.push(p)
      }
    }
  }
  return [...new Set(found)]
}

function projectRelativePath(rawPath, cwd) {
  const normalizedCwd = typeof cwd === 'string' && cwd.trim() !== '' ? cwd : ''
  if (normalizedCwd !== '') {
    const abs = resolve(normalizedCwd, rawPath)
    const rel = relative(resolve(normalizedCwd), abs).replaceAll('\\', '/')
    if (rel !== '' && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) return rel.toLowerCase()
  }
  return String(rawPath).replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase()
}

/** Project-relative path the tier ceiling forbids, or null. */
export function protectedPathForCap(cap, rawPath, cwd) {
  if (!TIER_CAPS.includes(cap)) return null
  const rel = projectRelativePath(rawPath, cwd)
  if (!rel.startsWith('.agent/workflow/')) return null
  // Handoff notes must remain writable at every ceiling, including the 50% nudge.
  if (rel.startsWith('.agent/workflow/handoff/')) return null
  // Deep plans go through native exit_plan_mode review, never a plans/ folder dump.
  if (rel.startsWith('.agent/workflow/plans/')) return rel
  if (cap === 'quick') return rel
  if (cap === 'standard') {
    return rel.startsWith('.agent/workflow/specs/') || rel.startsWith('.agent/workflow/tickets/') ? rel : null
  }
  return null
}

/** True when the current turn was opened by an explicit user workflow command. */
export function isExplicitDocCommandTurn(session, events = eventsOf(session)) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'user/message') continue
    const kind = event.data?.source?.kind
    if (kind !== 'user' && kind !== 'workflow-command') continue
    if (kind !== 'workflow-command') return false
    const command = event.data?.source?.command
    return typeof command === 'string' && EXPLICIT_DOC_COMMANDS.includes(command)
  }
  return false
}

function sessionCwd(session, fallback) {
  const headerCwd = session?.header?.cwd
  if (typeof headerCwd === 'string' && headerCwd !== '') return headerCwd
  if (typeof session?.cwd === 'string' && session.cwd !== '') return session.cwd
  return typeof fallback === 'string' ? fallback : ''
}

/**
 * Pure tool-guard decision. Returns a denial reason string or `undefined`.
 * @param execution - host ToolExecution (`agent`, `name`, `arguments`).
 * @param options - `{ defaultTierCap }`.
 */
export function tierCapGuardReason(execution, options = {}) {
  if (execution?.name !== 'write' && execution?.name !== 'edit') return undefined
  const agent = execution.agent
  const session = agent?.session
  if (session === undefined || session === null || isChildSession(session)) return undefined

  const events = eventsOf(session)
  const preset = presetOfSession(session, events)
  if (preset !== null && preset !== 'workflow') return undefined
  if (isExplicitDocCommandTurn(session, events)) return undefined

  const defaultCap = options.defaultTierCap ?? DEFAULT_TIER_CAP
  const cap = tierCapOf(events, defaultCap)

  const cwd = sessionCwd(session)
  for (const candidate of pathsFromArguments(execution.arguments)) {
    const blocked = protectedPathForCap(cap, candidate, cwd)
    if (blocked === null) continue
    if (blocked.startsWith('.agent/workflow/plans/')) {
      return `Workflow 深入档计划改走宿主原生评审（workflow_plan → exit_plan_mode），不再自动写入 plans/ 文件夹（${blocked}）。` +
        '请使用 workflow_plan 进入原生计划模式后用 exit_plan_mode 提交计划评审；用户也可手动执行 /wf-spec 等显式命令写规格。'
    }
    const label = TIER_LABELS[cap]
    return `当前 Workflow 档位上限为「${label}」，不允许自动写入计划/过程文档（${blocked}）。` +
      '请按当前上限直接推进；用户也可手动执行 /wf-spec、/wf-tickets 等显式命令。'
  }
  return undefined
}

/** Mount the per-session prompt context and monotonic tool guard. */
export function apply(ctx, config = {}) {
  const options = isRecord(config) ? config : {}
  if (options.enabled === false) return

  const defaultTierCap = options.defaultTierCap === undefined
    ? DEFAULT_TIER_CAP
    : parseTierCap(options.defaultTierCap)
  if (defaultTierCap === null) {
    throw new TypeError(`${name}: defaultTierCap must be quick, standard or deep`)
  }

  ctx.effect(() => {
    const disposers = []
    const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
    if (systemPrompt !== undefined && typeof systemPrompt.context === 'function') {
      disposers.push(systemPrompt.context({
        name: 'workflow:tier-cap',
        order: 25,
        interpolate: false,
        text: context => {
          const session = context?.session
          if (session !== undefined && session !== null && isChildSession(session)) {
            return '你是子代理：按父代理给你的任务简报直接执行并回传证据，不要重新分档，不要向用户提问或另写计划流程。'
          }
          if (session !== undefined && session !== null) {
            const events = eventsOf(session)
            const preset = presetOfSession(session, events)
            if (preset !== null && preset !== 'workflow') return ''
          }
          return tierCapContextText(tierCapOf(session ?? [], defaultTierCap))
        },
      }))
    } else {
      ctx.logger?.warn?.(`${name}: 宿主没有 systemPrompt.context，档位上限仅由工具守卫执行`)
    }

    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
    if (tools !== undefined && typeof tools.guard === 'function') {
      disposers.push(tools.guard(execution => tierCapGuardReason(execution, { defaultTierCap })))
    } else {
      ctx.logger?.warn?.(`${name}: 宿主没有 tools.guard，计划文档写入约束退化为提示词规则`)
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose?.()
        } catch {
          // Teardown must never fail plugin disposal.
        }
      }
    }
  }, 'workflow-tier-cap.mount()')
}

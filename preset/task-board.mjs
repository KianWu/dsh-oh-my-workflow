/**
 * workflow-task-board — tickets become a visible task board, on the user's say-so.
 *
 * Stage C has two halves and this row owns the first: the **markdown ticket ↔
 * Team task board** mapping, plus the only switch that may turn Agent Teams on.
 *
 * ── Why a command and not a preset row ───────────────────────────────────────
 *
 * `agentTeams.setEnabled(agent, enabled)` is a **session-level, durable**
 * choice: it appends a `team/mode` event to the root session and the host then
 * resolves the four `team_task_*` tools at step preparation. Turning that on
 * from a preset row would mean every Workflow session silently gains a task
 * board the user never asked for, with no way to see or undo the change. So this
 * row **never** calls `setEnabled` at mount. The user does it, through
 * `/wf-board on`, and gets a receipt that names the state before and after.
 * `/wf-board off` undoes it (the host keeps tasks; only the tools go away).
 *
 * ── Why the mapping is a file and not the board itself ───────────────────────
 *
 * A Team board belongs to one root session tree; its task ids (`task-1`, …) are
 * meaningless in another session. The markdown ticket is the readable source of
 * truth and stays that way. The mapping file
 * (`$DSH_HOME/oh-my-workflow/boards/<project>-<digest>.json`) records which
 * ticket became which task, and its `hash` is the reconciliation key: a ticket
 * edited after import shows up as **changed** and is never silently rewritten,
 * because the board must not become a second, conflicting source of truth.
 *
 * Import is idempotent: a ticket already in the mapping is skipped, never
 * created twice. A blocker is only wired once its task id exists, because the
 * host's own graph check rejects a `blockedBy` id that is missing or cyclic.
 *
 * ── Degradation ──────────────────────────────────────────────────────────────
 *
 * `agentTeams` is absent on a host without the Team bundle. Every command then
 * answers with a stated reason instead of throwing, and the row still mounts:
 * "任务板不启用，工单仍是 markdown" is a real answer, not a failure.
 *
 * @module dsh-oh-my-workflow/task-board
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  describePlan,
  hashTicket,
  parseTickets,
  planImport,
  reconcile,
} from './task-board/tickets.mjs'
import {
  createBoardCache,
  mergeMapping,
  readBoard,
  removeBoard,
  writeBoard,
} from './task-board/store.mjs'

/** Cordis plugin name. */
export const name = 'workflow-task-board'

/** `source.kind` of every message this row steers into a session. */
const SOURCE_KIND = 'workflow-command'

/** Project-relative directory the local markdown tracker writes. */
export const TICKETS_DIR = join('.agent', 'workflow', 'tickets')

/** Sub-commands `/wf-board` accepts. */
export const BOARD_ACTIONS = Object.freeze(['status', 'on', 'off', 'import', 'sync', 'help'])

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const messageOf = error => String((error && error.message) || error)

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/** A stable identity for a thrown host error, without depending on its class. */
function codeOf(error) {
  const code = isRecord(error) ? error.code : undefined
  return typeof code === 'string' ? code : ''
}

// ---- reading the project -----------------------------------------------------

/**
 * Read the ticket files of one project.
 *
 * Only `<NN>-<slug>.md` files directly inside a feature directory are tickets;
 * anything else in the tree is ignored rather than guessed at.
 *
 * @param cwd - the project root.
 * @param feature - optional feature slug (the directory name).
 * @returns `{ files, featureDirs, reason? }` — never throws.
 */
export function readTicketFiles(cwd, feature = '') {
  const root = join(String(cwd ?? ''), TICKETS_DIR)
  const wanted = firstString(feature)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    return {
      files: [],
      featureDirs: [],
      reason: `没有找到工单目录 ${root}（${messageOf(error)}）；先用 /wf-tickets 或 to-tickets 把工单写成 markdown`,
    }
  }
  const featureDirs = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  const targets = wanted === '' ? featureDirs : featureDirs.filter(entry => entry === wanted)
  if (wanted !== '' && targets.length === 0) {
    return {
      files: [],
      featureDirs,
      reason: `工单目录 ${root} 下没有 ${wanted}/；现有：${featureDirs.join('、') || '（空）'}`,
    }
  }
  const files = []
  for (const group of targets) {
    let listing
    try {
      listing = readdirSync(join(root, group), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of listing) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const path = join(root, group, entry.name)
      let text
      try {
        text = readFileSync(path, 'utf8')
      } catch (error) {
        files.push({ path, feature: group, text: '', unreadable: messageOf(error) })
        continue
      }
      files.push({ path, feature: group, text })
    }
  }
  return { files, featureDirs }
}

/** Read the project's current board mapping. */
export function readProjectBoard(cwd, options = {}) {
  const cache = createBoardCache({ projectRoot: String(cwd ?? ''), file: options.file })
  return cache.read(true)
}

// ---- the mapping plan for one project ---------------------------------------

/**
 * Build the import plan for a project, without touching the board.
 *
 * @param options - `{ cwd, feature, existingTasks, board }`.
 * @returns `{ plan, tickets, skipped, board, reason? }`.
 */
export function buildImportPlan(options = {}) {
  const cwd = String(options.cwd ?? '')
  const read = readTicketFiles(cwd, options.feature)
  if (read.reason !== undefined && read.files.length === 0) {
    return { plan: null, tickets: [], skipped: [], board: null, reason: read.reason }
  }
  const parsed = parseTickets(read.files)
  const board = isRecord(options.board) ? options.board : readProjectBoard(cwd, options)
  const plan = planImport({
    tickets: parsed.tickets,
    existingTasks: options.existingTasks ?? [],
    mapping: board.tickets ?? {},
  })
  return { plan, tickets: parsed.tickets, skipped: parsed.skipped, board }
}

// ---- the host half ----------------------------------------------------------

/** Resolve the Team service, or a stated reason why there is none. */
function teamService(ctx) {
  const teams = typeof ctx.get === 'function' ? ctx.get('agentTeams') : undefined
  if (teams === undefined || teams === null) {
    return {
      teams: null,
      reason: '本宿主没有 agentTeams 服务（Team 包不在这次组合里）；任务板不启用，工单仍是 markdown',
    }
  }
  if (typeof teams.createTask !== 'function' || typeof teams.isEnabled !== 'function') {
    return {
      teams: null,
      reason: '本宿主的 agentTeams 服务缺少 createTask / isEnabled（契约变了）；任务板不启用，工单仍是 markdown',
    }
  }
  return { teams, reason: null }
}

/** `isEnabled` with a stated fallback instead of a throw. */
function enabledState(teams, agent) {
  try {
    return { enabled: teams.isEnabled(agent) === true, reason: null }
  } catch (error) {
    return { enabled: false, reason: `读不到 Team 开关状态：${messageOf(error)}` }
  }
}

/** Resolve the agent's working directory the same way the command row does. */
async function resolveCwd(ctx, agent, signal) {
  const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
  if (service !== undefined && typeof service.ensure === 'function') {
    try {
      const cwd = await service.ensure(agent, signal)
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch {
      // Fall through to the session header below.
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

/**
 * Create the planned tasks on the live board.
 *
 * Each `createTask` is awaited in dependency order, so a later ticket's blockers
 * already exist. A failure stops the run and reports what was created so far —
 * the mapping written for the successes keeps a retry from duplicating them.
 *
 * @param teams - the live `agentTeams` service.
 * @param agent - the calling agent (must be a live Team member).
 * @param plan - a `planImport` result.
 * @returns `{ created, failed }`.
 */
export async function createTasks(teams, agent, plan) {
  const created = []
  const failed = []
  const idByKey = new Map()
  for (const entry of plan.creates ?? []) {
    const request = {
      subject: entry.request.subject,
      description: entry.request.description,
      writeScopes: entry.request.writeScopes,
    }
    // Blockers were planned as task ids; the ones this same run is creating are
    // known only now, so translate them here.
    const blockedBy = []
    for (const blocker of entry.request.blockedBy) {
      const resolved = idByKey.get(blocker) ?? blocker
      blockedBy.push(resolved)
    }
    if (blockedBy.length > 0) request.blockedBy = blockedBy
    try {
      const view = await teams.createTask(agent, request)
      const taskId = isRecord(view) && typeof view.id === 'string' ? view.id : ''
      if (taskId === '') {
        failed.push({ key: entry.key, reason: 'createTask 没有返回任务 id' })
        continue
      }
      idByKey.set(`planned:${entry.key}`, taskId)
      created.push({
        key: entry.key,
        taskId,
        hash: hashTicket(entry.ticket),
        revision: isRecord(view) && Number.isSafeInteger(view.revision) ? view.revision : 1,
        subject: entry.request.subject,
      })
    } catch (error) {
      const code = codeOf(error)
      failed.push({
        key: entry.key,
        reason: code === 'TEAM_TASK_PERSISTENCE_UNCONFIRMED'
          ? `任务可能已建但落盘未确认（${messageOf(error)}）；先 /wf-board status 读一遍再重试`
          : `${code === '' ? '' : `${code}：`}${messageOf(error)}`,
      })
      // A failed create leaves later blockers unresolved, so stop instead of
      // producing a cascade of "missing blocker" errors.
      break
    }
  }
  return { created, failed }
}

// ---- the command ------------------------------------------------------------

/** Render the status report. */
async function statusReport(ctx, agent, cwd, signal) {
  const { teams, reason } = teamService(ctx)
  const lines = []
  if (teams === null) {
    lines.push('/wf-board：任务板不启用。', reason)
    lines.push('工单仍是 markdown 真源；把它们导入任务板需要宿主带 Team 包。')
    const read = readTicketFiles(cwd, '')
    lines.push(read.reason !== undefined && read.files.length === 0
      ? read.reason
      : `工单目录里有 ${read.featureDirs.length} 个特性、${read.files.length} 个工单文件。`)
    return { kind: 'success', text: lines.join('\n') }
  }

  const state = enabledState(teams, agent)
  lines.push(`/wf-board：Team 任务板${state.enabled ? '已启用' : '未启用'}。`)
  if (state.reason !== null) lines.push(state.reason)

  let tasks = []
  if (state.enabled) {
    try {
      tasks = await teams.listTasks(agent)
    } catch (error) {
      lines.push(`读任务板失败：${messageOf(error)}`)
    }
    const counts = { pending: 0, in_progress: 0, completed: 0 }
    for (const task of Array.isArray(tasks) ? tasks : []) {
      if (isRecord(task) && typeof task.status === 'string' && task.status in counts) counts[task.status] += 1
    }
    lines.push(`任务：${tasks.length} 个（待办 ${counts.pending} · 进行中 ${counts.in_progress} · 完成 ${counts.completed}）`)
    const ready = (Array.isArray(tasks) ? tasks : []).filter(task => isRecord(task) && task.ready === true)
    lines.push(`依赖已就绪：${ready.length} 个${ready.length === 0 ? '' : `（${ready.map(task => task.id).join('、')}）`}`)
    const warned = (Array.isArray(tasks) ? tasks : []).filter(task => isRecord(task) && Array.isArray(task.writeScopeWarnings) && task.writeScopeWarnings.length > 0)
    if (warned.length > 0) {
      lines.push(`写作用域重叠告警：${warned.map(task => `${task.id}（${task.writeScopeWarnings.join('、')}）`).join('；')}（告警不是锁）`)
    }
  } else {
    lines.push('任务板未启用时 team_task_* 工具不可见；/wf-board on 打开（会话级持久选择，/wf-board off 可撤销）。')
  }

  // The mapping half is meaningful in both states: it is what a later import
  // reconciles against.
  const board = readProjectBoard(cwd)
  const read = readTicketFiles(cwd, '')
  if (read.reason !== undefined && read.files.length === 0) {
    lines.push(read.reason)
    return { kind: 'success', text: lines.join('\n') }
  }
  const parsed = parseTickets(read.files)
  const reconciled = reconcile({ tickets: parsed.tickets, mapping: board.tickets ?? {}, existingTasks: tasks })
  lines.push(`工单：${parsed.tickets.length} 个（${read.featureDirs.join('、') || '无特性目录'}）`)
  lines.push(`映射文件：${board.file}${board.missing ? '（还没有导入过）' : ''}${board.corrupt ? `（无法解析：${board.reason ?? ''}）` : ''}`)
  lines.push(`已对上：${reconciled.present.length} 个 · 未导入：${reconciled.missing.length} 个 · markdown 已改动：${reconciled.changed.length} 个 · 映射里多出来的：${reconciled.orphaned.length} 个`)
  for (const entry of reconciled.changed.slice(0, 8)) lines.push(`  ! ${entry.key}：${entry.title}（任务 ${entry.taskId}）`)
  if (reconciled.missing.length > 0) lines.push('未导入的工单用 /wf-board import 建到任务板上（重复执行不会产生重复任务）。')
  if (parsed.skipped.length > 0) {
    lines.push(`无法解析的工单文件 ${parsed.skipped.length} 个：`)
    for (const entry of parsed.skipped.slice(0, 5)) lines.push(`  ? ${entry.path}：${entry.reason}`)
  }
  return { kind: 'success', text: lines.join('\n') }
}

/** Turn the board on or off, with a receipt that names both states. */
async function toggle(ctx, agent, enabled) {
  const { teams, reason } = teamService(ctx)
  if (teams === null) return { kind: 'error', text: `/wf-board：${reason}` }
  if (typeof teams.setEnabled !== 'function') {
    return { kind: 'error', text: '/wf-board：本宿主的 agentTeams 没有 setEnabled（契约变了），无法切换' }
  }
  const before = enabledState(teams, agent)
  if (before.reason !== null) return { kind: 'error', text: `/wf-board：${before.reason}` }
  if (before.enabled === enabled) {
    return {
      kind: 'success',
      text: enabled
        ? '/wf-board：Team 任务板已经是启用状态，没有重复写入。'
        : '/wf-board：Team 任务板本来就是关闭状态；工单仍是 markdown。',
    }
  }
  try {
    await teams.setEnabled(agent, enabled)
  } catch (error) {
    const code = codeOf(error)
    if (code === 'TEAM_LEAD_REQUIRED') {
      return {
        kind: 'error',
        text: '/wf-board：Team 开关只能由根会话修改；子代理不能替根会话做这个选择。',
      }
    }
    return {
      kind: 'error',
      text: `/wf-board：切换 Team 失败（${code === '' ? '' : `${code}：`}${messageOf(error)}）。`
        + '宿主的语义是「选择先生效、持久化可能失败」，重试同一个值不会重复写事件；先用 /wf-board status 确认当前状态。',
    }
  }
  const after = enabledState(teams, agent)
  const lines = [enabled
    ? '/wf-board：Team 任务板已启用（会话级持久选择）。'
    : '/wf-board：Team 任务板已关闭；工单仍是 markdown 真源。']
  lines.push(`状态：${before.enabled ? '启用' : '关闭'} → ${after.enabled ? '启用' : '关闭'}。`)
  if (after.enabled !== enabled) {
    lines.push('⚠ 宿主返回成功但状态没有变，请再 /wf-board status 确认一次。')
  }
  if (enabled) {
    lines.push('现在 team_task_create / list / get / update 对本会话可见；用 /wf-board import 把工单建成任务。')
    lines.push('任务板不是唯一真相：markdown 工单仍是可读真源，映射记录在 $DSH_HOME 下，不进仓库。')
  } else {
    lines.push('已有任务由宿主保留（重新打开即可见），只是工具不再可见。')
  }
  return { kind: 'success', text: lines.join('\n') }
}

/** Import (or re-import) the project's tickets onto the board. */
async function importTickets(ctx, agent, cwd, feature, signal) {
  const { teams, reason } = teamService(ctx)
  if (teams === null) return { kind: 'error', text: `/wf-board：${reason}` }
  const state = enabledState(teams, agent)
  if (!state.enabled) {
    return {
      kind: 'error',
      text: [
        '/wf-board：任务板还没有启用，无法导入工单。',
        state.reason ?? '先 /wf-board on 打开（会话级持久选择，可撤销），再 /wf-board import。',
        '工单本身不受影响：它们仍是 .agent/workflow/tickets/ 下的 markdown 文件。',
      ].join('\n'),
    }
  }

  let tasks = []
  try {
    tasks = await teams.listTasks(agent)
  } catch (error) {
    return { kind: 'error', text: `/wf-board：读任务板失败，未导入任何东西：${messageOf(error)}` }
  }
  const board = readProjectBoard(cwd)
  const built = buildImportPlan({ cwd, feature, existingTasks: tasks, board })
  if (built.plan === null) return { kind: 'error', text: `/wf-board：${built.reason}` }

  const plan = built.plan
  if (plan.creates.length === 0) {
    return {
      kind: 'success',
      text: [
        '/wf-board：没有需要新建的任务。',
        describePlan(plan),
        `映射文件：${board.file}`,
      ].join('\n'),
    }
  }

  const { created, failed } = await createTasks(teams, agent, plan)
  const mapping = mergeMapping(board.tickets ?? {}, created)
  const written = writeBoard(board.file, { projectRoot: cwd, tickets: mapping })

  const lines = [`/wf-board：新建 ${created.length} 个任务${failed.length === 0 ? '' : `，${failed.length} 个失败`}。`]
  for (const entry of created) lines.push(`  + ${entry.key} → ${entry.taskId}：${entry.subject}`)
  for (const entry of failed) lines.push(`  ✗ ${entry.key}：${entry.reason}`)
  lines.push(`跳过已导入：${plan.skips.length} 个 · 依赖未就绪而延迟：${plan.deferred.length} 个`)
  for (const entry of plan.deferred) lines.push(`  … ${entry.key}：${entry.reason}`)
  if (plan.changed.length > 0) {
    lines.push(`markdown 已改动但未自动改写：${plan.changed.length} 个（任务板与文件不一致，需要你决定是否重导入）`)
  }
  lines.push(`映射已写入：${written.file}（不在项目仓库里）`)
  lines.push('markdown 工单仍是可读真源；重复执行 import 不会产生重复任务。')
  return { kind: failed.length === 0 ? 'success' : 'error', text: lines.join('\n') }
}

/** The handler factory. */
function boardHandler(ctx) {
  return async invocation => {
    const agent = invocation?.agent
    if (agent === null || typeof agent !== 'object') {
      return { kind: 'error', text: '/wf-board：命令没有收到会话 agent' }
    }
    const raw = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : ''
    const parts = raw === '' ? [] : raw.split(/\s+/u)
    const action = parts[0] === undefined ? 'status' : parts[0].toLowerCase()
    if (!BOARD_ACTIONS.includes(action)) {
      return {
        kind: 'error',
        text: `/wf-board：不认识的子命令 ${action}；可用：${BOARD_ACTIONS.join(' / ')}`,
      }
    }
    const cwd = await resolveCwd(ctx, agent, invocation.signal)
    if (action === 'help') {
      return {
        kind: 'success',
        text: [
          '/wf-board 用法：',
          '  /wf-board            显示 Team 开关、任务板与工单映射的状态',
          '  /wf-board status     同上',
          '  /wf-board on         启用 Team 任务板（会话级持久选择）',
          '  /wf-board off        关闭 Team 任务板（任务保留，工具不可见）',
          '  /wf-board import [特性]  把 .agent/workflow/tickets/ 下的工单建成任务（幂等）',
          '  /wf-board sync       只对账：列出未导入 / markdown 已改动 / 映射里多出来的工单',
          '  /wf-board help       这段说明',
          '预设不会自动打开 Team；这个选择只能由你在这里做。',
        ].join('\n'),
      }
    }
    if (action === 'on') return toggle(ctx, agent, true)
    if (action === 'off') return toggle(ctx, agent, false)
    if (action === 'sync') {
      const report = await statusReport(ctx, agent, cwd, invocation.signal)
      return report
    }
    if (action === 'import') return importTickets(ctx, agent, cwd, parts[1] ?? '', invocation.signal)
    return statusReport(ctx, agent, cwd, invocation.signal)
  }
}

// ---- registration -----------------------------------------------------------

/** The command definition this row registers. */
export function commandDefinition(ctx) {
  return {
    name: 'wf-board',
    description: 'Workflow：任务板开关（Team）与 markdown 工单到任务板的映射（幂等导入、对账）',
    input: { hint: 'status | on | off | import [特性] | sync | help' },
    recordInput: false,
    handler: boardHandler(ctx),
  }
}

/**
 * Register `/wf-board` into this row's scope.
 *
 * @param ctx - the preset-scope context that owns this composition.
 * @param config - optional `{ enabled?: boolean, boardFile?: string }`.
 */
export function apply(ctx, config = {}) {
  const options = isRecord(config) ? config : {}
  if (options.enabled === false) return

  const commands = typeof ctx.get === 'function' ? ctx.get('commands') : undefined
  if (commands === undefined || typeof commands.register !== 'function') {
    // A host without a command registry must still mount the preset: the board
    // is an entry point, not a capability the preset depends on.
    try {
      ctx.logger?.info?.(`${name}: 宿主没有 commands 服务，/wf-board 未注册（任务板与工单仍是 markdown）`)
    } catch {
      // A logger that throws is not a reason to fail a mount.
    }
    return
  }

  ctx.effect(() => {
    let dispose
    try {
      dispose = commands.register(commandDefinition(ctx))
    } catch (error) {
      try {
        ctx.logger?.warn?.(`${name}: 注册 /wf-board 失败：${messageOf(error)}`)
      } catch {
        // Same rule: never fail a mount because of the logger.
      }
      return () => {}
    }
    return () => {
      try {
        dispose?.()
      } catch {
        // Teardown must not throw; the fiber is already going away.
      }
    }
  }, 'workflow-task-board.register()')
}

export { readBoard, writeBoard, removeBoard }

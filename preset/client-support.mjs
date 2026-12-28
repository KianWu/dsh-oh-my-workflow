/**
 * workflow-client-support — the host half of the workflow UI.
 *
 * The client half (`client/client.js`) draws the workflow status bar, the tier
 * chip, the per-turn evidence card and the `/wf-*` command rows. Almost
 * everything it shows is derived from the session's own durable events, so it
 * needs nothing from the host. Three facts are NOT in the event log, and this
 * row is where they come from:
 *
 *  - the guard's **steer chain** (how many steers were spent since the last
 *    human message, and whether the chain cap has been reached) — that counter
 *    lives in `./guard/state.mjs`, and `/wf-stop` can reset it without leaving
 *    an event behind;
 *  - the guard's **effective options** (the caps and rule switches actually in
 *    force for this session), recorded by `turn-guard.mjs` on the session's
 *    first turn close;
 *  - the **decision telemetry** summary on disk.
 *
 * Subagent model routing is **not** served here: 0.5.0 moved it to the
 * third-party `dsh-subagent-models` plugin, which uses the supported
 * `agent/created` seam (`agent.model.select(...)` after the child is
 * constructed and before its first step). See the note in `README.md`.
 *
 * ── Why a connection route and not an `@Remote` service ─────────────────────
 *
 * The obvious shape would be a preset-scoped service with an `@Remote` method.
 * Two host facts rule it out, both read from the host sources in this
 * workspace:
 *
 *  1. `dsh-api-gateway` discovers Remote endpoints by walking
 *     `this.ctx.reflect.props` and calling `this.ctx.get(serviceKey)` **on the
 *     gateway's own root context**, and a direct `@Remote` method resolves its
 *     receiver on that same root context (`resolveReceiverContext` returns
 *     `this.ctx` for `invocation.kind === 'direct'`). A service provided by a
 *     preset row lives in the agent's scope, which a root context cannot see,
 *     so a preset-scoped endpoint is never claimed.
 *  2. Calling one from a hand-written client half is not possible either: the
 *     client mounts Remote namespaces through `ctx.remote.$mount(contribution)`
 *     and `validateContribution` runs `requireStrictInputs` on every
 *     descriptor, so only build-time generated (strict) descriptors mount.
 *
 * A `connection.fetch` route is the seam third-party bundles actually use
 * (see `dsh-context`), it needs no host import, and it is registered once per
 * profile. Preset scoping is therefore enforced **inside the handler**: a
 * session that is not on the `workflow` preset gets `workflow: false` and no
 * guard facts, and the client renders nothing for it anyway.
 *
 * Everything here degrades: no `connection` service, no live agent, an
 * unreadable telemetry file — each one costs the client one line of UI, never
 * an error.
 *
 * @module dsh-oh-my-workflow/client-support
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import { guardState } from './guard/state.mjs'
import {
  readTelemetry,
  resolveTelemetrySources,
  summarizeTelemetry,
} from './commands.mjs'
import { resolveDshHome } from './lifecycle.mjs'

/** Cordis plugin name. */
export const name = 'workflow-client-support'

/** The preset this bundle owns; every fact below is scoped to it. */
export const WORKFLOW_PRESET = 'workflow'

/** Absolute path the host registers (the `/api` prefix owns every API route). */
export const SNAPSHOT_PATH = '/api/oh-my-workflow.snapshot'

/** Document-relative form the browser posts to (see the host's route notes). */
export const SNAPSHOT_ROUTE = SNAPSHOT_PATH.slice(1)

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const messageOf = error => String((error && error.message) || error)

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return ''
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/** The live session behind an id, from either host service that can answer. */
export function resolveSession(ctx, sessionId) {
  if (typeof ctx?.get !== 'function') return null
  const agents = ctx.get('agents')
  if (agents !== undefined && typeof agents.get === 'function') {
    try {
      const agent = agents.get(sessionId)
      if (agent !== undefined && agent !== null && agent.session !== undefined) return agent.session
    } catch {
      // An unknown id is not an error here; the next source may still answer.
    }
  }
  const sessions = ctx.get('sessions')
  if (sessions !== undefined && typeof sessions.get === 'function') {
    try {
      const session = sessions.get(sessionId)
      if (session !== undefined && session !== null) return session
    } catch {
      // Same: fall through to "no live session".
    }
  }
  return null
}

/**
 * Which preset a session runs: the durable event first, the header last.
 *
 * `session.header.agentPreset` is the preset the session was **created** with.
 * A preset switch only appends an `agent-preset/selected` event — the host's
 * `dsh-session` code validates that `agentPreset` is a string and never
 * guarantees it follows the switch — so header-first reported the initial
 * preset for a session the user had switched to `workflow`. That is the 0.5.0
 * UI failure: the client (`presetOf(events)` in `client/client.js`)
 * read the events and rendered its controls, while this host side read the
 * header (`ops-ptc`) and refused with 「该会话的预设是 ops-ptc，不是 workflow」.
 *
 * The header is therefore the fallback, used only when the log has no
 * `agent-preset/selected` at all (a session that never switched, or one whose
 * events are unavailable).
 *
 * @param session - a host session or agent session.
 * @returns the preset id, or `null` when neither source declares one.
 */
export function presetOfSession(session) {
  let events
  try {
    events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : session?.events
  } catch {
    // An unreadable log is not a verdict: fall through to the header.
    events = undefined
  }
  if (Array.isArray(events)) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type !== 'agent-preset/selected') continue
      const preset = event?.data?.agentPreset
      if (typeof preset === 'string' && preset !== '') return preset
    }
  }
  const header = session?.header
  if (typeof header?.agentPreset === 'string' && header.agentPreset !== '') return header.agentPreset
  return null
}

function normalizeTierCap(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === 'quick' || text === '快速' || text === '快速档') return 'quick'
  if (text === 'standard' || text === '标准' || text === '标准档') return 'standard'
  if (text === 'deep' || text === '深入' || text === '深入档') return 'deep'
  return null
}

/**
 * The tier CAP the user chose via `/wf-tier` (default `'standard'`).
 *
 * Only successful (or still in-flight) `wf-tier` runs count: a run paired with
 * a `command/done` whose `kind !== 'success'` is ignored. Unlike the model's own
 * per-task judgement this is a durable user choice, so it is read from the
 * session event log rather than in-memory state.
 *
 * @param session - a host session or agent session.
 * @param defaultCap - cap when no valid setting exists.
 * @returns `'quick' | 'standard' | 'deep'`.
 */
export function tierCapOfSession(session, defaultCap = 'standard') {
  const fallback = normalizeTierCap(defaultCap) ?? 'standard'
  let events
  try {
    events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : session?.events
  } catch {
    return fallback
  }
  if (!Array.isArray(events)) return fallback
  const rawEvents = events.map(entry => (entry?.type === 'event' && isRecord(entry.event) ? entry.event : entry))
  const failedIds = new Set()
  for (const event of rawEvents) {
    if (event?.type !== 'command/done') continue
    const id = event.data?.commandId
    if (id !== undefined && event.data?.kind !== 'success') failedIds.add(id)
  }
  let found = null
  for (const event of rawEvents) {
    if (event?.type !== 'command/run' || event.data?.name !== 'wf-tier') continue
    const cap = normalizeTierCap(event.data.args ?? event.data.rawInput)
    if (cap === null) continue
    const id = event.data.commandId
    if (id !== undefined && failedIds.has(id)) continue
    found = cap
  }
  return found ?? fallback
}

/** Context-window usage and handoff flags from `tokenMeter` plus guard state. */
function contextOfSnapshot(ctx, session, record) {
  const handoffThreshold = record?.options?.handoffThreshold ?? 0.5
  const handoffNotified = record?.handoffNotified === true
  let pressure = {}
  try {
    const meter = typeof ctx?.get === 'function' ? ctx.get('tokenMeter') : undefined
    if (meter !== undefined && meter !== null && typeof meter.contextPressure === 'function') {
      pressure = meter.contextPressure(session) || {}
    }
  } catch {
    pressure = {}
  }
  const pressureTokens = typeof pressure.pressureTokens === 'number' && Number.isFinite(pressure.pressureTokens)
    ? pressure.pressureTokens
    : null
  const contextWindow = typeof pressure.contextWindow === 'number' && Number.isFinite(pressure.contextWindow)
    ? pressure.contextWindow
    : null
  const ratio = pressureTokens !== null && contextWindow !== null && contextWindow > 0
    ? pressureTokens / contextWindow
    : null
  return {
    ratio,
    pressureTokens: ratio === null ? null : pressureTokens,
    contextWindow: ratio === null ? null : contextWindow,
    handoffThreshold,
    handoffNotified,
  }
}

/** The project directory a session works in, for telemetry lookup. */
function cwdOfSession(session) {
  return firstString(
    session?.header?.cwd,
    session?.header?.workingDirectory,
    session?.header?.workspaceDir,
    session?.cwd,
  )
}

/** Aggregate the guard's decision telemetry into a JSON-safe summary. */
export async function telemetrySummary(cwd, deps = {}) {
  const sources = deps.resolveTelemetrySources ?? resolveTelemetrySources
  const read = deps.readTelemetry ?? readTelemetry
  const summarize = deps.summarizeTelemetry ?? summarizeTelemetry
  try {
    const { paths } = await sources(cwd)
    const { records } = await read(paths)
    const summary = summarize(records)
    return {
      decisions: summary.decisions,
      steers: summary.steers,
      chainCaps: summary.chainCaps,
      resolved: summary.resolved,
      unseenRecords: summary.unseenRecords,
      unseenFiles: summary.unseenFiles.size,
      sessions: summary.sessions.size,
      rules: Object.fromEntries([...summary.rules].sort((a, b) => a[0].localeCompare(b[0]))),
    }
  } catch {
    // Telemetry is a measurement, not a requirement: an unreadable stream
    // costs the client one line, never the status bar.
    return null
  }
}

/**
 * The snapshot one session's UI may read.
 *
 * @param ctx - host context (only `get` is used).
 * @param sessionId - session identity from the request body.
 * @param deps - test seams: `{ guardState, telemetry, now }`.
 * @returns a JSON-safe value; `workflow: false` for any other preset.
 */
export async function buildSnapshot(ctx, sessionId, deps = {}) {
  const state = deps.guardState ?? guardState
  const now = deps.now ?? (() => new Date().toISOString())
  const base = {
    sessionId,
    preset: null,
    workflow: false,
    reason: 'no-live-session',
    chain: null,
    options: null,
    telemetry: null,
    tierCap: null,
    defaultTierCap: 'standard',
    context: null,
    generatedAt: now(),
  }

  const session = resolveSession(ctx, sessionId)
  if (session === null) return base

  const preset = presetOfSession(session)
  if (preset !== WORKFLOW_PRESET) {
    return { ...base, preset, reason: 'not-workflow-preset' }
  }

  const record = typeof state.peek === 'function' ? state.peek(sessionId) : undefined
  const options = record?.options ?? null
  const chain = record === undefined || record === null
    ? null
    : {
      steers: record.chain.steers,
      capped: record.chain.capped === true,
      lastRule: record.chain.lastRule ?? null,
      lastTurn: record.chain.lastTurn ?? null,
      limit: options?.maxSteersPerChain ?? null,
    }

  const telemetry = deps.telemetry === false
    ? null
    : await telemetrySummary(cwdOfSession(session), deps)

  return {
    ...base,
    preset,
    workflow: true,
    reason: null,
    chain,
    options,
    telemetry,
    tierCap: tierCapOfSession(session),
    defaultTierCap: 'standard',
    context: contextOfSnapshot(ctx, session, record),
  }
}

/** Latest `exit_plan_mode` plan Markdown from durable session events, or null. */
export function latestSubmittedPlan(session) {
  let events = []
  try {
    events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : session?.events
  } catch {
    return null
  }
  if (!Array.isArray(events)) return null
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    const isCall = event?.type === 'tool/call'
    const isPtc = event?.type === 'tool/ptc-dispatch' || event?.type === 'tool/ptc-dispatch-start'
    if ((!isCall && !isPtc) || event.data?.name !== 'exit_plan_mode') continue
    let args = event.data.arguments
    if (isCall && typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        continue
      }
    }
    if (!isRecord(args) || typeof args.plan !== 'string' || args.plan.trim() === '') continue
    const markdown = args.plan
    const title = (/^#\s+([^\r\n]+)/.exec(markdown.trim()) ?? [null, 'plan'])[1].trim()
    return { markdown, title: title || 'plan', seq: event.seq }
  }
  return null
}

function exportSlug(title) {
  const cleaned = String(title)
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 50)
  return cleaned || 'plan'
}

/**
 * Manual export of the latest submitted plan to a local `.md` file. Never runs
 * automatically, never writes into the project repo unless the user explicitly
 * types an absolute project path, and NEVER overwrites an existing file (`wx`).
 */
export async function exportLatestPlan(ctx, sessionId, requestedPath, deps = {}) {
  const session = (deps.resolveSession ?? resolveSession)(ctx, sessionId)
  if (session === null || presetOfSession(session) !== WORKFLOW_PRESET) {
    return { ok: false, status: 403, code: 'workflow/not-workflow-preset', message: '该会话不在 Workflow 预设上，不能从这里导出计划' }
  }
  const plan = latestSubmittedPlan(session)
  if (plan === null) {
    return { ok: false, status: 404, code: 'workflow/no-plan', message: '本会话还没有通过 exit_plan_mode 提交过计划。先在深入档完成一次原生计划评审后再导出。' }
  }

  const custom = typeof requestedPath === 'string' ? requestedPath.trim() : ''
  if (custom !== '' && !isAbsolute(custom)) {
    return { ok: false, status: 400, code: 'workflow/invalid-export-path', message: '导出路径需填写绝对路径（.md 文件路径或目录），或留空使用默认本地目录' }
  }

  const isFileTarget = custom !== '' && custom.toLowerCase().endsWith('.md')
  const dir = custom === ''
    ? join(deps.home ?? resolveDshHome(), 'oh-my-workflow', 'plans')
    : (isFileTarget ? dirname(custom) : custom)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  const baseName = isFileTarget ? '' : `plan-${exportSlug(plan.title)}-${stamp}`

  try {
    await mkdir(dir, { recursive: true })
  } catch (error) {
    return { ok: false, status: 500, code: 'workflow/export-mkdir-failed', message: `无法创建导出目录：${messageOf(error)}` }
  }

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${attempt + 1}`
    const candidate = isFileTarget
      ? (attempt === 0 ? custom : custom.replace(/\.md$/i, `${suffix}.md`))
      : join(dir, `${baseName}${suffix}.md`)
    try {
      await writeFile(candidate, plan.markdown, { encoding: 'utf8', flag: 'wx' })
      return {
        ok: true,
        status: 200,
        value: { path: candidate, title: plan.title, bytes: Buffer.byteLength(plan.markdown, 'utf8') },
      }
    } catch (error) {
      if (error && error.code === 'EEXIST') continue
      return { ok: false, status: 500, code: 'workflow/export-write-failed', message: `写入导出文件失败：${messageOf(error)}` }
    }
  }
  return { ok: false, status: 500, code: 'workflow/export-collision', message: '同名导出文件过多，请换一个导出路径后重试' }
}

/** Answer one snapshot request. Never throws; failures are JSON. */
async function handleSnapshot(ctx, request, deps = {}) {
  let body = null
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ ok: false, error: { code: 'workflow/bad-request', message: 'body is not JSON' } }, 400)
  }
  const sessionId = isRecord(body) && typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  if (sessionId === '') {
    return jsonResponse({ ok: false, error: { code: 'workflow/bad-request', message: 'sessionId is required' } }, 400)
  }
  if (body.action === 'export-plan') {
    try {
      const outcome = await exportLatestPlan(ctx, sessionId, body.path, deps)
      if (!outcome.ok) {
        return jsonResponse({ ok: false, error: { code: outcome.code, message: outcome.message } }, outcome.status)
      }
      return jsonResponse({ ok: true, value: outcome.value })
    } catch (error) {
      return jsonResponse({ ok: false, error: { code: 'workflow/internal', message: messageOf(error) } }, 500)
    }
  }
  try {
    const value = await buildSnapshot(ctx, sessionId, {
      ...deps,
      telemetry: isRecord(body) ? body.telemetry !== false : true,
    })
    return jsonResponse({ ok: true, value })
  } catch (error) {
    return jsonResponse({ ok: false, error: { code: 'workflow/internal', message: messageOf(error) } }, 500)
  }
}

/** The `connection` service, or `null` on a host that has none yet. */
function readConnection(scope) {
  try {
    const connection = typeof scope?.get === 'function' ? scope.get('connection') : undefined
    return connection === undefined ? null : connection
  } catch {
    return null
  }
}

/**
 * Register the snapshot route on one context that owns `connection`.
 *
 * @returns a disposer, or `undefined` when this host cannot serve the route.
 */
function registerRoute(scope, deps = {}) {
  const connection = readConnection(scope)
  const register = connection?.fetch?.register
  if (typeof register !== 'function') {
    warnOnce(scope, '宿主没有 connection.fetch.register；界面拿不到宿主快照，其余功能不受影响')
    return undefined
  }
  const disposers = []
  const add = (options, label) => {
    try {
      const dispose = register.call(connection.fetch, options)
      disposers.push(dispose)
      return true
    } catch (error) {
      warnOnce(scope, `注册 ${label} 失败：${messageOf(error)}`)
      return false
    }
  }
  add({
    path: SNAPSHOT_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleSnapshot(scope, request, deps),
  }, SNAPSHOT_PATH)
  if (disposers.length === 0) return undefined
  return () => {
    for (const dispose of disposers) {
      try {
        void dispose?.()
      } catch {
        // Unregistering must not fail a profile shutdown.
      }
    }
  }
}

let warned = false
function warnOnce(ctx, message) {
  if (warned) return
  warned = true
  try {
    ctx?.logger?.warn?.(`${name}: ${message}`)
  } catch {
    // A logger that throws is not a reason to fail a row either.
  }
}

/**
 * Mount the route.
 *
 * `connection` is read without declaring it as an injection: a headless or
 * minimal profile has no connection service at all, and a row that waits for
 * one forever would park a fiber for nothing. When the service is absent the
 * row asks for it lazily instead, and a host that never provides it simply
 * never serves the snapshot — which the client already degrades for.
 */
export function apply(ctx) {
  const connection = readConnection(ctx)
  if (connection !== null) {
    if (typeof ctx.effect === 'function') ctx.effect(() => registerRoute(ctx), `${name}: snapshot route`)
    else registerRoute(ctx)
    return
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], scope => registerRoute(scope))
    return
  }
  warnOnce(ctx, '宿主没有 connection 服务；界面拿不到宿主快照，其余功能不受影响')
}

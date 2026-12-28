/**
 * workflow-turn-guard — the host-facing half of the workflow discipline.
 *
 * It listens on `agent/turn-stopping`, the serial hook that runs before an
 * otherwise finished turn closes, reads this turn's durable events, and when a
 * rule is violated it steers one short message back into the session. The
 * steering wakes the loop for one more step.
 *
 * Rules, in priority order:
 *  - `unstick`   — the same failing call repeated (`failStreak` times);
 *  - `escalate`  — any failures repeated (`anyFailStreak` times), even when the
 *                  commands differ: the model is cycling, not converging;
 *  - `evidence`  — files changed and no successful verification proves them;
 *  - `handoff`   — context usage reached `handoffThreshold` (advisory, once
 *                  per crossing; re-arms below `handoffThreshold - 0.05`);
 *  - `pending`   — a work record still lists unfinished items (advisory, off
 *                  unless the project opts in).
 *
 * Deliberate limits:
 *  - at most `maxSteersPerTurn` steers per turn, and the second is worded more
 *    explicitly; a repeated hook with no new activity never spends a second;
 *  - at most `maxSteersPerChain` steers between two human messages, so a goal
 *    driver or a scheduled prompt cannot turn the guard into a loop;
 *  - pure documentation edits are exempt from the behavioral evidence rule;
 *  - failures are compared by tool + command/target, so two different errors
 *    do not count as "the same fix twice";
 *  - host-observed workspace changes (`workspace/changes`) widen the mutation
 *    facts beyond the known tool list, so a formatter or `git apply` is no
 *    longer invisible;
 *  - every decision is derived from the session log, so resumed sessions behave
 *    the same way;
 *  - an exception inside the guard is logged once and never fails the turn.
 */
import { isAbsolute, join } from 'node:path'

import {
  freshUserTurn,
  snapshotSessionEvents,
  toolOutcomes,
  turnEventsAttributed,
} from './guard/events.mjs'
import {
  MUTATION_TOOLS,
  mutationFact,
  onlyDocumentation,
} from './guard/mutations.mjs'
import {
  SHELL_TOOLS,
  createProjectConfigCache,
  verificationFact,
} from './guard/evidence.mjs'
import { failureSummary } from './guard/failures.mjs'
import {
  observedMutationFacts,
  observedSummary,
  unobservedByTools,
} from './guard/observed.mjs'
import {
  advanceChain,
  recordChainSteer,
  wordingTier,
} from './guard/loop.mjs'
import {
  DEFAULT_HANDOFF_THRESHOLD,
  pressureRatio,
  progressFiles,
  readPending,
} from './guard/workspace.mjs'
import { guardState } from './guard/state.mjs'
import { compactList, createTelemetry, resolveTelemetryFile } from './guard/telemetry.mjs'

export const name = 'workflow-turn-guard'

const SOURCE_KIND = 'workflow-turn-guard'

const DEFAULT_DOCUMENTATION_SUFFIXES = ['.md', '.mdx', '.txt', '.rst', '.adoc']

const DEFAULTS = Object.freeze({
  enabled: true,
  evidence: true,
  unstick: true,
  escalate: true,
  observed: true,
  handoffReminder: true,
  pending: false,
  telemetry: false,
  failStreak: 2,
  anyFailStreak: 3,
  maxSteersPerTurn: 2,
  maxSteersPerChain: 4,
  handoffThreshold: DEFAULT_HANDOFF_THRESHOLD,
  assumeOfficialShellSuccess: true,
  evidenceScope: 'balanced',
  includeSubagents: true,
  mutationTools: MUTATION_TOOLS,
  checkTools: SHELL_TOOLS,
  documentationSuffixes: DEFAULT_DOCUMENTATION_SUFFIXES,
  verifyCommands: [],
  telemetryFile: '',
  pendingFiles: [],
})

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function booleanOption(config, key) {
  const value = config[key]
  if (value === undefined) return DEFAULTS[key]
  if (typeof value !== 'boolean') throw new TypeError(`${name}: ${key} must be a boolean`)
  return value
}

function positiveInteger(config, key) {
  const value = config[key]
  if (value === undefined) return DEFAULTS[key]
  if (!Number.isInteger(value) || value < 1) throw new TypeError(`${name}: ${key} must be a positive integer`)
  return value
}

function ratioOption(config, key) {
  const value = config[key]
  if (value === undefined) return DEFAULTS[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new TypeError(`${name}: ${key} must be a number in (0, 1]`)
  }
  return value
}

function stringOption(config, key) {
  const value = config[key]
  if (value === undefined) return DEFAULTS[key]
  if (typeof value !== 'string') throw new TypeError(`${name}: ${key} must be a string`)
  return value
}

function enumOption(config, key, allowed, fallback) {
  const value = config[key]
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new TypeError(`${name}: ${key} must be one of ${allowed.join(', ')}`)
  }
  return value
}

function stringList(config, key, fallback) {
  const value = config[key]
  if (value === undefined) return [...fallback]
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new TypeError(`${name}: ${key} must be an array of strings`)
  }
  return [...value]
}

/** Accept either a flat row config or `{ guard: {...} }` from the docs. */
export function normalizeOptions(raw = {}) {
  const config = isRecord(raw) ? (isRecord(raw.guard) ? { ...raw, ...raw.guard } : raw) : {}
  const mutationTools = stringList(config, 'mutationTools', MUTATION_TOOLS)
  const checkTools = stringList(config, 'checkTools', SHELL_TOOLS)
  const documentationSuffixes = stringList(config, 'documentationSuffixes', DEFAULT_DOCUMENTATION_SUFFIXES)
  if (mutationTools.length === 0) throw new TypeError(`${name}: mutationTools must not be empty`)
  if (checkTools.length === 0) throw new TypeError(`${name}: checkTools must not be empty`)
  if (documentationSuffixes.length === 0) throw new TypeError(`${name}: documentationSuffixes must not be empty`)
  return {
    enabled: booleanOption(config, 'enabled'),
    evidence: booleanOption(config, 'evidence'),
    unstick: booleanOption(config, 'unstick'),
    escalate: booleanOption(config, 'escalate'),
    observed: booleanOption(config, 'observed'),
    handoffReminder: booleanOption(config, 'handoffReminder'),
    pending: booleanOption(config, 'pending'),
    telemetry: booleanOption(config, 'telemetry'),
    failStreak: positiveInteger(config, 'failStreak'),
    anyFailStreak: positiveInteger(config, 'anyFailStreak'),
    maxSteersPerTurn: positiveInteger(config, 'maxSteersPerTurn'),
    maxSteersPerChain: positiveInteger(config, 'maxSteersPerChain'),
    handoffThreshold: ratioOption(config, 'handoffThreshold'),
    includeSubagents: booleanOption(config, 'includeSubagents'),
    evidenceScope: enumOption(config, 'evidenceScope', ['balanced', 'strict'], DEFAULTS.evidenceScope),
    assumeOfficialShellSuccess: booleanOption(config, 'assumeOfficialShellSuccess'),
    mutationTools,
    checkTools,
    documentationSuffixes,
    verifyCommands: stringList(config, 'verifyCommands', []),
    telemetryFile: stringOption(config, 'telemetryFile'),
    pendingFiles: stringList(config, 'pendingFiles', []),
  }
}

/**
 * The option fields the client-support row reports as "what is in force".
 *
 * A projection, not the whole option object: the UI shows the caps and the
 * rule switches, and nothing else crosses the wire. Kept here so the guard row
 * and the reporting row cannot drift.
 *
 * @param options - normalized guard options.
 * @returns a JSON-safe subset.
 */
export function guardOptionsSnapshot(options) {
  const source = isRecord(options) ? options : {}
  return {
    enabled: source.enabled === true,
    evidence: source.evidence === true,
    unstick: source.unstick === true,
    escalate: source.escalate === true,
    observed: source.observed === true,
    handoffReminder: source.handoffReminder === true,
    pending: source.pending === true,
    telemetry: source.telemetry === true,
    failStreak: Number.isInteger(source.failStreak) ? source.failStreak : null,
    anyFailStreak: Number.isInteger(source.anyFailStreak) ? source.anyFailStreak : null,
    maxSteersPerTurn: Number.isInteger(source.maxSteersPerTurn) ? source.maxSteersPerTurn : null,
    maxSteersPerChain: Number.isInteger(source.maxSteersPerChain) ? source.maxSteersPerChain : null,
    handoffThreshold: typeof source.handoffThreshold === 'number' ? source.handoffThreshold : null,
    evidenceScope: typeof source.evidenceScope === 'string' ? source.evidenceScope : null,
  }
}

/**
 * Pure turn analysis. Returns a rule (`allow` | `unstick` | `escalate` |
 * `evidence`) plus the facts behind it, so the host adapter stays thin and
 * tests need no host.
 *
 * @param outcomes - tool outcomes for the turn, in call order.
 * @param options - normalized guard options plus `{ verification,
 *   observedMutations }`; `observedMutations` are mutation facts produced by
 *   `observedMutationFacts()` from the host's own change summary.
 */
export function evaluateTurn(outcomes, options = {}) {
  const threshold = options.failStreak ?? DEFAULTS.failStreak
  const anyThreshold = options.anyFailStreak ?? DEFAULTS.anyFailStreak
  const documentationSuffixes = options.documentationSuffixes ?? DEFAULT_DOCUMENTATION_SUFFIXES
  const verification = isRecord(options.verification) ? options.verification : { commands: [] }
  const list = Array.isArray(outcomes) ? outcomes : []

  const mutations = []
  for (let index = 0; index < list.length; index += 1) {
    const fact = mutationFact(list[index])
    if (fact !== null && fact.changed) mutations.push({ ...fact, index })
  }

  const toolPaths = [...new Set(mutations.flatMap(fact => fact.paths))]
  const observed = (Array.isArray(options.observedMutations) ? options.observedMutations : [])
    .filter(fact => isRecord(fact) && fact.changed === true && Array.isArray(fact.paths))
  const observedPaths = [...new Set(observed.flatMap(fact => fact.paths))]

  const allMutatedFiles = [...new Set([...toolPaths, ...observedPaths])]

  const verifications = []
  for (let index = 0; index < list.length; index += 1) {
    const fact = verificationFact(list[index], verification, allMutatedFiles)
    if (fact !== null && fact.completed) verifications.push({ ...fact, index })
  }

  const lastMutation = mutations.length === 0 ? -1 : mutations[mutations.length - 1].index
  const firstMutation = mutations.length === 0 ? -1 : mutations[0].index
  const strong = verifications.filter(fact => fact.strong)
  const lastStrong = strong.length === 0 ? -1 : strong[strong.length - 1].index

  const evidenceScope = options.evidenceScope === 'strict' ? 'strict' : 'balanced'
  // balanced: one strong verification after the *first* change of the turn is
  // enough; later small edits do not force another run. strict: the check must
  // come after the *last* change. When the host observed changes that no known
  // tool reported (a formatter, `git apply`, an MCP writer), the turn still
  // owes one successful verification.
  const observedOnly = mutations.length === 0 && observedPaths.length > 0
  const missingUnderScope = mutations.length > 0
    ? (evidenceScope === 'strict' ? lastStrong < lastMutation : !(lastStrong > firstMutation))
    : observedOnly && strong.length === 0
  const toolUnproven = mutations.filter(fact => fact.index > lastStrong)
  const unprovenFiles = missingUnderScope
    ? [...new Set([...toolUnproven.flatMap(fact => fact.paths), ...observedPaths])]
    : []
  const docOnly = unprovenFiles.length > 0 && onlyDocumentation(unprovenFiles, documentationSuffixes)
  const evidenceMissing = missingUnderScope && !docOnly
  const failures = failureSummary(list, threshold)

  let rule = 'allow'
  if (options.unstick !== false && failures.reached) rule = 'unstick'
  else if (options.escalate !== false && failures.trailingFailures >= anyThreshold) rule = 'escalate'
  else if (options.evidence !== false && evidenceMissing) rule = 'evidence'

  return {
    rule,
    mutationCount: mutations.length,
    observedFileCount: observedPaths.length,
    observedFiles: observedPaths,
    unobservedFiles: unobservedByTools({ files: observedPaths }, toolPaths),
    lastMutation,
    firstMutation,
    lastStrong,
    evidenceScope,
    evidenceMissing,
    documentationOnly: docOnly,
    mutatedFiles: allMutatedFiles,
    unprovenFiles,
    failureStreak: failures.streak,
    trailingFailures: failures.trailingFailures,
    failureSignature: failures.signature,
    verifications: strong.map(fact => ({
      command: fact.command ?? null,
      exitCode: fact.exitCode ?? null,
      reason: fact.reason,
    })),
  }
}

/**
 * Advisory rules. They never override a hard rule; the adapter only reads them
 * when `evaluateTurn` returned `allow`.
 *
 * @param input - `{ handoffReminder, handoffThreshold, pressure,
 *   handoffAlreadyNotified, pending }`.
 * @returns `Array<{ rule: 'handoff' | 'pending', ... }>`, possibly empty.
 */
export function evaluateAdvisories(input = {}) {
  const advisories = []

  if (input.handoffReminder !== false && input.handoffAlreadyNotified !== true) {
    const ratio = pressureRatio(input.pressure)
    const threshold = typeof input.handoffThreshold === 'number' && Number.isFinite(input.handoffThreshold)
      ? input.handoffThreshold
      : DEFAULT_HANDOFF_THRESHOLD
    if (ratio !== null && ratio >= threshold) {
      advisories.push({ rule: 'handoff', ratio, threshold })
    }
  }

  const pending = input.pending
  if (isRecord(pending) && Number.isInteger(pending.count) && pending.count > 0) {
    advisories.push({ rule: 'pending', count: pending.count, files: Array.isArray(pending.files) ? pending.files : [] })
  }

  return advisories
}

function tierSuffix(tier) {
  if (tier >= 3) return '这是连续多轮提醒：不要再靠换变体推进，把当前状态、已排除的前提和证据交回用户。'
  if (tier === 2) return '这是同一轮第二次提醒。'
  return ''
}

function evidenceText(files, tier = 1) {
  const where = files.length === 0
    ? '本轮修改了文件'
    : `本轮修改了 ${files.slice(0, 3).map(file => `\`${file}\``).join('、')}`
  const base = [
    `workflow 检查点 — ${where}，但之后没有成功的验证命令。`,
    '运行能证明改动的最小命令（测试、构建、类型检查或目标程序本身），把结果放进同一段汇报。',
    '如果当前环境确实无法验证，用一行说明未验证的范围和原因，然后正常收尾。',
  ]
  const suffix = tierSuffix(tier)
  if (suffix !== '') base.push(suffix)
  return base.join('')
}

function unstickText(streak, tier = 1) {
  const base = [
    `workflow 检查点 — 最后 ${streak} 次同类调用连续失败。`,
    '不要尝试同一修法的第三个变体。先指出这些尝试共同的前提，直接验证它，再换路径（st-unstick）。',
  ]
  const suffix = tierSuffix(tier)
  if (suffix !== '') base.push(suffix)
  return base.join('')
}

function escalateText(trailing, tier = 1) {
  const base = [
    `workflow 检查点 — 最后 ${trailing} 次调用连续失败（不全是同一类）。`,
    '这说明你在换命令而不是换前提：先停下，用一次只读诊断确认共同前提（st-unstick），或者把尝试、证据和卡点交回用户。',
  ]
  const suffix = tierSuffix(tier)
  if (suffix !== '') base.push(suffix)
  return base.join('')
}

function handoffText(advisory, tier = 1) {
  const percent = Math.round(advisory.ratio * 100)
  const threshold = Math.round(advisory.threshold * 100)
  const base = [
    `workflow 检查点 — 上下文已用约 ${percent}%（达到 ${threshold}% 阈值）。`,
    '请先收尾当前子任务，加载 `handoff` 技能，把目标、已完成、未完成、关键决策、验证证据和下一步写入交接文档（`.agent/workflow/handoff/` 目录下），把文档路径告诉用户并建议在新会话继续；不要继续无边界扩大上下文。',
  ]
  const suffix = tierSuffix(tier)
  if (suffix !== '') base.push(suffix)
  return base.join('')
}

function pendingText(advisory, tier = 1) {
  const file = advisory.files[0]
  const base = [
    `workflow 检查点 — 工作记录里还有 ${advisory.count} 项未完成${file === undefined ? '' : `（\`${file}\`）`}。`,
    '要么做完，要么在最终回复开头列出未完成项与原因；不要让清单和汇报互相矛盾。',
  ]
  const suffix = tierSuffix(tier)
  if (suffix !== '') base.push(suffix)
  return base.join('')
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return ''
}

export function apply(ctx, rawConfig = {}) {
  const options = normalizeOptions(rawConfig)

  if (!options.enabled) return

  const projectConfigs = createProjectConfigCache()

  // Per-session state (ledger, steer chain, per-turn budget) lives in
  // `./guard/state.mjs`, keyed by session id and shared with the `/wf-*`
  // command row so `/wf-stop` can reset exactly what this row spends. A parent
  // and its children stay independent because every key is a session id.
  const sessionState = id => guardState.session(id)

  const telemetries = new Map()
  const MAX_SESSIONS = 16
  const telemetryFor = (cwd, configuredFile) => {
    const file = resolveTelemetryFile(configuredFile, cwd)
    let writer = telemetries.get(file)
    if (writer === undefined) {
      writer = createTelemetry({ file, logger: ctx.logger })
      telemetries.set(file, writer)
      if (telemetries.size > MAX_SESSIONS) telemetries.delete(telemetries.keys().next().value)
    }
    return writer
  }

  let warned = false
  const warnOnce = message => {
    if (warned) return
    warned = true
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // The logger is optional; the guard exists to avoid noise, not make it.
    }
  }

  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    try {
      if (typeof agent?.steer !== 'function') return
      const session = agent.session
      if (session === undefined || session === null) return
      const depth = Number.isInteger(session.header?.delegationDepth) ? session.header.delegationDepth : 0
      if (!options.includeSubagents && depth > 0) return

      const state = sessionState(session.id)
      // Report what is actually in force for this session, so the client
      // support row never has to guess the caps it displays.
      state.options = guardOptionsSnapshot(options)

      // Hysteresis: once notified, stay latched until usage drops below
      // `handoffThreshold - 0.05` so hovering around 50% cannot nag repeatedly.
      let pressure
      if (options.handoffReminder && typeof ctx.get === 'function') {
        try {
          pressure = ctx.get('tokenMeter')?.contextPressure?.(session)
        } catch {
          pressure = undefined
        }
      }
      const ratio = pressureRatio(pressure)
      if (ratio !== null && ratio < options.handoffThreshold - 0.05) {
        state.handoffNotified = false
        state.handoffNotifiedTurn = null
      }

      // Incremental read when the host exposes a log offset; otherwise the
      // whole log, which is the behaviour this guard has always had.
      let events
      let incremental = false
      try {
        incremental = state.ledger.advance(session)
      } catch {
        incremental = false
      }
      if (incremental && state.ledger.hasTurn(turn)) {
        events = state.ledger.eventsForTurn(turn)
      } else {
        events = turnEventsAttributed(snapshotSessionEvents(session), turn)
      }
      state.ledger.prune(turn)
      if (events.length === 0) return

      const fresh = freshUserTurn(events, turn)
      if (fresh) state.capNoted = false
      // The chain is about to reset on a human message; the resolution record
      // must still see the steers that were spent before this turn.
      const steersBefore = state.chain.steers
      const lastRuleBefore = state.chain.lastRule
      const chain = advanceChain(state.chain, {
        turn,
        freshUserTurn: fresh,
        maxSteersPerChain: options.maxSteersPerChain,
      })
      state.chain = chain.state

      const cwd = firstString(
        session.header?.cwd,
        session.header?.workingDirectory,
        session.header?.workspaceDir,
        session.cwd,
        agent.cwd,
      )
      const project = await projectConfigs.get(cwd)
      const verification = {
        commands: [...options.verifyCommands, ...(project.commands ?? [])],
        probes: project.probes ?? [],
        documentationSuffixes: project.documentationSuffixes?.length > 0
          ? project.documentationSuffixes
          : options.documentationSuffixes,
        assumeOfficialShellSuccess: options.assumeOfficialShellSuccess,
      }

      const outcomes = incremental && state.ledger.hasTurn(turn)
        ? state.ledger.outcomesForTurn(turn)
        : toolOutcomes(events)

      // Host-observed changes: authoritative, tool-independent, and optional.
      let observed = null
      if (options.observed) {
        const service = typeof ctx.get === 'function' ? ctx.get('workspaceChanges') : undefined
        if (service !== undefined && typeof service.summary === 'function') {
          observed = observedSummary(events, turn, seq => service.summary(session.id, seq))
        }
      }

      const analysis = evaluateTurn(outcomes, {
        ...options,
        verification,
        observedMutations: observedMutationFacts(observed),
      })

      const telemetryEnabled = project.telemetry ?? options.telemetry
      const telemetry = telemetryEnabled ? telemetryFor(cwd, project.telemetryFile ?? options.telemetryFile) : null

      let advisory = null
      if (analysis.rule === 'allow') {
        const handoffEnabled = options.handoffReminder
        const pendingEnabled = project.pending ?? options.pending
        if (handoffEnabled || pendingEnabled) {
          const files = pendingEnabled ? await progressFiles(cwd) : []
          const configured = project.pendingFiles?.length > 0
            ? project.pendingFiles
              .map(file => (isAbsolute(file) ? file : (cwd === '' ? null : join(cwd, file))))
              .filter(file => file !== null)
            : files
          const pending = pendingEnabled ? await readPending(configured) : null
          const advisories = evaluateAdvisories({
            handoffReminder: options.handoffReminder,
            pressure,
            handoffThreshold: options.handoffThreshold,
            handoffAlreadyNotified: state.handoffNotified,
            pending,
          })
          advisory = advisories[0] ?? null
        }
      }

      const rule = analysis.rule === 'allow' ? (advisory?.rule ?? 'allow') : analysis.rule
      const turnKey = `${session.id}:${turn}`

      const record = decision => {
        if (telemetry === null) return
        telemetry.record({
          type: 'decision',
          sessionId: session.id,
          turn,
          cwd,
          rule,
          decision,
          freshUserTurn: fresh,
          chain: chain.chain,
          chainCapped: chain.capped,
          mutationCount: analysis.mutationCount,
          mutatedFiles: compactList(analysis.mutatedFiles),
          unprovenFiles: compactList(analysis.unprovenFiles),
          observed: observed === null ? null : {
            files: compactList(observed.files),
            total: observed.total,
            added: observed.added,
            deleted: observed.deleted,
            unseenByTools: compactList(analysis.unobservedFiles),
          },
          verifications: analysis.verifications.slice(-3),
          failureStreak: analysis.failureStreak,
          trailingFailures: analysis.trailingFailures,
          evidenceScope: analysis.evidenceScope,
          incremental,
        })
      }

      if (rule === 'allow') {
        // A chain that ends in a clean turn is the measurement that matters:
        // did the steers actually change the outcome?
        if (telemetry !== null && steersBefore > 0) {
          telemetry.record({
            type: 'resolved',
            sessionId: session.id,
            turn,
            chain: steersBefore,
            lastRule: lastRuleBefore,
            resolvedBy: fresh ? 'human-message' : 'continuation',
          })
        }
        record('allow')
        return
      }

      if (!chain.allowed) {
        if (state.capNoted !== true) {
          state.capNoted = true
          try {
            ctx.logger?.info?.(`${name}: steer chain capped for session ${session.id}; the guard stops nudging until the user returns`)
          } catch {
            // A logger that throws must not decide a turn.
          }
        }
        record('chain-cap')
        return
      }

      const attempt = guardState.claim(session.id, `${turnKey}:${rule}`, turnKey, events.length, options.maxSteersPerTurn)
      if (attempt === 0) {
        record('budget')
        return
      }

      const tier = wordingTier({ attempt, chain: chain.chain })
      const text = rule === 'unstick'
        ? unstickText(analysis.failureStreak, tier)
        : rule === 'escalate'
          ? escalateText(analysis.trailingFailures, tier)
          : rule === 'evidence'
            ? evidenceText(analysis.unprovenFiles, tier)
            : rule === 'handoff'
              ? handoffText(advisory, tier)
              : pendingText(advisory, tier)

      agent.steer({
        id: `${SOURCE_KIND}-${session.id}-${turn}-${rule}-${attempt}`,
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: SOURCE_KIND },
      })
      // Latch only when the steer was actually handed to the session. Chain
      // caps, per-turn budgets or dedup skips above leave it unset.
      if (rule === 'handoff') {
        state.handoffNotified = true
        state.handoffNotifiedTurn = turn
      }
      state.chain = recordChainSteer(state.chain, rule)
      record('steer')
    } catch (error) {
      warnOnce(`${name}: turn check failed, leaving the turn to close: ${String((error && error.message) || error)}`)
    }
  })
}

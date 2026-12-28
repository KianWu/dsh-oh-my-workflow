/**
 * Guard checks for the mechanisms added after 0.4.3: host-observed changes,
 * the any-failure escalation ladder, the cross-turn steer chain, advisory
 * rules (context-pressure handoff, unfinished items), incremental event reading and
 * decision telemetry.
 *
 * Fixtures use the real event shapes, including the session event types that
 * carry no `data.turn` (`user/message`) and the `workspace/changes` event that
 * announces a host-recorded change summary.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apply,
  evaluateAdvisories,
  evaluateTurn,
  normalizeOptions,
} from '../preset/turn-guard.mjs'
import { classifyVerificationCommand } from '../preset/guard/evidence.mjs'
import {
  createTurnLedger,
  freshUserTurn,
  toolOutcomes,
  turnEventsAttributed,
} from '../preset/guard/events.mjs'
import {
  observedMutationFacts,
  observedSummary,
  unobservedByTools,
} from '../preset/guard/observed.mjs'
import {
  advanceChain,
  createChainState,
  recordChainSteer,
  wordingTier,
} from '../preset/guard/loop.mjs'
import { DEFAULT_HANDOFF_THRESHOLD, pendingItems, pressureRatio } from '../preset/guard/workspace.mjs'
import { guardState } from '../preset/guard/state.mjs'
import { defaultTelemetryFile } from '../preset/guard/telemetry.mjs'
import {
  call,
  events,
  officialShell,
  resetSeq,
  result,
} from './fixtures/events.mjs'

let passed = 0
const check = (label, fn) => {
  fn()
  console.log(`  ok  ${label}`)
  passed += 1
}
const checkAsync = async (label, fn) => {
  await fn()
  console.log(`  ok  ${label}`)
  passed += 1
}

const textOf = steer => steer.content.map(block => block.text).join('\n')

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** A `user/message` event: no `data.turn`, so it inherits the open turn. */
function userMessage(sourceKind) {
  return {
    type: 'user/message',
    seq: 0,
    data: { role: 'user', source: { kind: sourceKind }, content: [{ type: 'text', text: 'hi' }] },
  }
}

/** The event the host appends when a turn opens. */
function turnStart(turn) {
  return { type: 'turn/start', seq: 0, data: { turn } }
}

/** The event the host appends when a turn closes. */
function turnEnd(turn) {
  return { type: 'turn/end', seq: 0, data: { turn, reason: { kind: 'completed' } } }
}

/** The event the host appends to announce a recorded change summary. */
function workspaceChanges(turn, seq = 0) {
  return { type: 'workspace/changes', seq, data: { turn } }
}

/** A session whose log grows and exposes the offset the ledger relies on. */
function growingSession(id, header = {}) {
  const log = []
  return {
    session: {
      id,
      header,
      get seq() { return log.length },
      snapshotEvents(fromSeq = 0, toSeqExclusive = log.length) {
        return log.slice(fromSeq, toSeqExclusive)
      },
    },
    log,
  }
}

function makeRun(config = {}, services = {}) {
  const handlers = new Map()
  const steers = []
  const warnings = []
  const infos = []
  const ctx = {
    on(name, handler) { handlers.set(name, handler) },
    get(name) { return services[name] },
    logger: {
      warn: message => warnings.push(message),
      info: message => infos.push(message),
    },
  }
  apply(ctx, config)
  const stop = async (list, turn, header = {}, id = `s-${Math.random().toString(36).slice(2)}`) => {
    const agent = {
      session: { id, header, snapshotEvents: () => list },
      steer(message) { steers.push(message) },
    }
    await handlers.get('agent/turn-stopping')({ agent, turn })
    return agent
  }
  return { stop, steers, warnings, infos, handlers }
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

resetSeq()

// ---- pure: escalation ladder ----

check('three different trailing failures escalate even without a repeated signature', () => {
  const outcomes = toolOutcomes(events(
    ...officialShell(1, 'c1', 'pwsh', 'npm test', 1),
    ...officialShell(1, 'c2', 'pwsh', 'npm run build', 1),
    ...officialShell(1, 'c3', 'pwsh', 'node tools/check.mjs', 1),
  ))
  const analysis = evaluateTurn(outcomes, { failStreak: 2, anyFailStreak: 3 })
  assert.equal(analysis.rule, 'escalate')
  assert.equal(analysis.trailingFailures, 3)
  assert.equal(analysis.failureStreak, 1)
})

check('escalate can be switched off without touching unstick', () => {
  const outcomes = toolOutcomes(events(
    ...officialShell(1, 'c1', 'pwsh', 'npm test', 1),
    ...officialShell(1, 'c2', 'pwsh', 'npm run build', 1),
    ...officialShell(1, 'c3', 'pwsh', 'node tools/check.mjs', 1),
  ))
  assert.equal(evaluateTurn(outcomes, { failStreak: 2, anyFailStreak: 3, escalate: false }).rule, 'allow')
  const same = toolOutcomes(events(
    ...officialShell(1, 'c1', 'pwsh', 'npm test', 1),
    ...officialShell(1, 'c2', 'pwsh', 'npm test', 1),
  ))
  assert.equal(evaluateTurn(same, { failStreak: 2, anyFailStreak: 3, escalate: false }).rule, 'unstick')
})

check('a successful call ends the trailing failure run', () => {
  const outcomes = toolOutcomes(events(
    ...officialShell(1, 'c1', 'pwsh', 'npm test', 1),
    ...officialShell(1, 'c2', 'pwsh', 'npm run build', 1),
    ...officialShell(1, 'c3', 'pwsh', 'node tools/check.mjs', 1),
    ...officialShell(1, 'c4', 'pwsh', 'npm test', 0),
  ))
  assert.equal(evaluateTurn(outcomes, { failStreak: 2, anyFailStreak: 3 }).rule, 'allow')
})

// ---- pure: host-observed changes ----

check('observedSummary merges the summaries announced for one turn', () => {
  const list = [workspaceChanges(1, 7), workspaceChanges(1, 9), workspaceChanges(2, 11)]
  const summaries = new Map([
    [7, { turn: 1, files: [{ path: 'src/a.ts', display: 'src/a.ts', added: 3, deleted: 1 }], total: 1, added: 3, deleted: 1 }],
    [9, { turn: 1, files: [{ path: 'src/b.ts', display: 'src/b.ts', added: 1, deleted: 0 }], total: 1, added: 1, deleted: 0 }],
    [11, { turn: 2, files: [{ path: 'src/c.ts', display: 'src/c.ts', added: 1, deleted: 0 }], total: 1, added: 1, deleted: 0 }],
  ])
  const merged = observedSummary(list, 1, seq => summaries.get(seq))
  assert.deepEqual(merged.files, ['src/a.ts', 'src/b.ts'])
  assert.equal(merged.total, 2)
  assert.equal(merged.added, 4)
  assert.deepEqual(observedSummary(list, 2, seq => summaries.get(seq)).files, ['src/c.ts'])
  assert.equal(observedSummary(list, 3, seq => summaries.get(seq)), null)
})

check('a throwing lookup degrades to no observation', () => {
  const merged = observedSummary([workspaceChanges(1, 1)], 1, () => { throw new Error('host read failed') })
  assert.equal(merged, null)
})

check('unobservedByTools reports writers the tool list cannot see', () => {
  const observed = { files: ['src/a.ts', 'dist/bundle.js'] }
  assert.deepEqual(unobservedByTools(observed, ['src/a.ts']), ['dist/bundle.js'])
  assert.deepEqual(unobservedByTools(observed, ['src/a.ts', 'dist/bundle.js']), [])
  assert.deepEqual(unobservedByTools(null, ['src/a.ts']), [])
})

check('observed files require verification even when no known tool mutated', () => {
  const outcomes = toolOutcomes(events(...officialShell(1, 'c1', 'pwsh', 'git status', 0)))
  const facts = observedMutationFacts({ files: ['dist/bundle.js'], total: 1, added: 2, deleted: 0 })
  const missing = evaluateTurn(outcomes, { observedMutations: facts })
  assert.equal(missing.rule, 'evidence')
  assert.deepEqual(missing.unprovenFiles, ['dist/bundle.js'])
  assert.equal(missing.observedFileCount, 1)
  assert.deepEqual(missing.unobservedFiles, ['dist/bundle.js'])

  const proven = evaluateTurn(
    toolOutcomes(events(...officialShell(1, 'c1', 'pwsh', 'npm test', 0))),
    { observedMutations: facts },
  )
  assert.equal(proven.rule, 'allow')
})

check('an observed documentation-only change stays exempt', () => {
  const facts = observedMutationFacts({ files: ['docs/guide.md'], total: 1, added: 1, deleted: 0 })
  const analysis = evaluateTurn([], { observedMutations: facts, documentationSuffixes: ['.md'] })
  assert.equal(analysis.rule, 'allow')
  assert.equal(analysis.documentationOnly, true)
})

check('observed files widen the report but do not override a satisfied scope', () => {
  const outcomes = toolOutcomes(events(
    call(1, 'c1', 'write', { file_path: 'src/a.ts' }), result(1, 'c1'),
    ...officialShell(1, 'c2', 'pwsh', 'npm test', 0),
  ))
  const facts = observedMutationFacts({ files: ['src/a.ts', 'dist/bundle.js'], total: 2, added: 4, deleted: 0 })
  const analysis = evaluateTurn(outcomes, { observedMutations: facts })
  assert.equal(analysis.rule, 'allow')
  assert.deepEqual(analysis.mutatedFiles, ['src/a.ts', 'dist/bundle.js'])
  assert.deepEqual(analysis.unobservedFiles, ['dist/bundle.js'])
})

// ---- pure: chain ----

check('chain resets on a human message and caps without one', () => {
  let state = createChainState()
  let step = advanceChain(state, { turn: 1, freshUserTurn: false, maxSteersPerChain: 2 })
  assert.equal(step.allowed, true)
  state = recordChainSteer(step.state, 'evidence')
  step = advanceChain(state, { turn: 2, freshUserTurn: false, maxSteersPerChain: 2 })
  assert.equal(step.allowed, true)
  state = recordChainSteer(step.state, 'evidence')
  step = advanceChain(state, { turn: 3, freshUserTurn: false, maxSteersPerChain: 2 })
  assert.equal(step.allowed, false)
  assert.equal(step.capped, true)

  step = advanceChain(step.state, { turn: 4, freshUserTurn: true, maxSteersPerChain: 2 })
  assert.equal(step.allowed, true)
  assert.equal(step.chain, 0)
})

check('wording tier follows the attempt, then the chain', () => {
  assert.equal(wordingTier({ attempt: 1, chain: 0 }), 1)
  assert.equal(wordingTier({ attempt: 2, chain: 1 }), 2)
  assert.equal(wordingTier({ attempt: 1, chain: 3 }), 3)
})

check('freshUserTurn only accepts a human message', () => {
  const list = [
    turnStart(1),
    ...events(call(1, 'c1', 'write', { file_path: 'a.ts' })),
    userMessage('workflow-turn-guard'),
    turnEnd(1),
    turnStart(2),
    ...events(call(2, 'c2', 'write', { file_path: 'b.ts' })),
    userMessage('user'),
  ]
  assert.equal(freshUserTurn(list, 1), false)
  assert.equal(freshUserTurn(list, 2), true)
})

check('a turn-less event after turn/end belongs to the next turn', () => {
  const list = [
    turnStart(1),
    ...events(call(1, 'c1', 'write', { file_path: 'a.ts' })),
    turnEnd(1),
    userMessage('user'),
  ]
  assert.equal(freshUserTurn(list, 1), false)
  assert.equal(freshUserTurn(list, 2), true)
})

// ---- pure: advisories ----

check('pressureRatio needs both numbers and a positive window', () => {
  assert.equal(pressureRatio({ pressureTokens: 500, contextWindow: 1000 }), 0.5)
  assert.equal(pressureRatio({ pressureTokens: 500 }), null)
  assert.equal(pressureRatio({ contextWindow: 1000 }), null)
  assert.equal(pressureRatio({ pressureTokens: 500, contextWindow: 0 }), null)
  assert.equal(pressureRatio(undefined), null)
})

check('DEFAULT_HANDOFF_THRESHOLD is 0.5', () => {
  assert.equal(DEFAULT_HANDOFF_THRESHOLD, 0.5)
})

check('pendingItems counts only unchecked boxes', () => {
  assert.equal(pendingItems('- [ ] one\n- [x] two\n* [ ] three\ntext'), 2)
  assert.equal(pendingItems('no boxes here'), 0)
  assert.equal(pendingItems(undefined), 0)
})

check('evaluateAdvisories stays silent without pressure, files or pending items', () => {
  assert.deepEqual(evaluateAdvisories({ handoffReminder: true, pressure: undefined }), [])
  assert.deepEqual(evaluateAdvisories({ handoffReminder: true, pressure: { pressureTokens: 490, contextWindow: 1000 } }), [])
  assert.deepEqual(evaluateAdvisories({ handoffReminder: true, handoffAlreadyNotified: true, pressure: { pressureTokens: 900, contextWindow: 1000 } }), [])
  assert.deepEqual(evaluateAdvisories({ handoffReminder: false, pressure: { pressureTokens: 900, contextWindow: 1000 } }), [])
  assert.deepEqual(evaluateAdvisories({ pending: { count: 0, files: [] } }), [])
  assert.deepEqual(
    evaluateAdvisories({ handoffReminder: true, pressure: { pressureTokens: 500, contextWindow: 1000 } }),
    [{ rule: 'handoff', ratio: 0.5, threshold: 0.5 }],
  )
  const advisories = evaluateAdvisories({
    handoffReminder: true,
    pressure: { pressureTokens: 900, contextWindow: 1000 },
    handoffThreshold: 0.6,
    pending: { count: 2, files: ['p.md'] },
  })
  assert.deepEqual(advisories.map(entry => entry.rule), ['handoff', 'pending'])
})

// ---- pure: incremental ledger ----

check('the ledger matches the full scan for every turn', () => {
  const { session, log } = growingSession('ledger')
  log.push(...events(
    call(1, 'c1', 'write', { file_path: 'a.ts' }), result(1, 'c1'),
    ...officialShell(1, 'c2', 'pwsh', 'npm test', 0),
  ))
  log.push(...events(call(2, 'c3', 'write', { file_path: 'b.ts' }), result(2, 'c3')))
  const ledger = createTurnLedger()
  assert.equal(ledger.advance(session), true)
  for (const turn of [1, 2]) {
    assert.deepEqual(
      ledger.outcomesForTurn(turn).map(outcome => [outcome.name, outcome.callId]),
      toolOutcomes(turnEventsAttributed(log, turn)).map(outcome => [outcome.name, outcome.callId]),
    )
  }
})

check('the ledger only reads the tail and rebuilds after a replacement', () => {
  const { session, log } = growingSession('tail')
  log.push(...events(call(1, 'c1', 'write', { file_path: 'a.ts' }), result(1, 'c1')))
  const ledger = createTurnLedger()
  ledger.advance(session)
  assert.equal(ledger.didRebuild(), true)

  const reads = []
  const spied = {
    ...session,
    get seq() { return session.seq },
    snapshotEvents(fromSeq = 0, to = session.seq) {
      reads.push(fromSeq)
      return session.snapshotEvents(fromSeq, to)
    },
  }
  log.push(...events(call(1, 'c2', 'write', { file_path: 'b.ts' }), result(1, 'c2')))
  ledger.advance(spied)
  assert.deepEqual(reads, [log.length - 2])
  assert.equal(ledger.outcomesForTurn(1).length, 2)

  // A replace op means earlier nodes changed: the bucket must be rebuilt.
  log.push({ type: 'tool/result', seq: log.length, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 }, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [] } } })
  reads.length = 0
  ledger.advance(spied)
  assert.equal(reads[0], 4, 'the tail is read first')
  assert.ok(reads.includes(0), 'a replacement forces a full re-read')
  assert.equal(ledger.didRebuild(), true)
})

check('a host without a log offset disables the ledger', () => {
  const ledger = createTurnLedger()
  assert.equal(ledger.advance({ id: 'x', snapshotEvents: () => [] }), false)
})

// ---- host adapter ----

await checkAsync('three different failures steer with the escalate wording', async () => {
  const run = makeRun()
  await run.stop(events(
    ...officialShell(1, 'c1', 'pwsh', 'npm test', 1),
    ...officialShell(1, 'c2', 'pwsh', 'npm run build', 1),
    ...officialShell(1, 'c3', 'pwsh', 'node tools/check.mjs', 1),
  ), 1)
  assert.equal(run.steers.length, 1)
  assert.match(textOf(run.steers[0]), /不全是同一类/)
})

await checkAsync('a host-observed change with no known tool mutation still asks for evidence', async () => {
  const summaries = new Map([[42, { turn: 1, files: [{ path: 'dist/bundle.js', display: 'dist/bundle.js', added: 12, deleted: 3 }], total: 1, added: 12, deleted: 3 }]])
  const run = makeRun({}, {
    workspaceChanges: { summary: (_id, seq) => summaries.get(seq) },
  })
  await run.stop([
    ...events(...officialShell(1, 'c1', 'pwsh', 'git status', 0)),
    workspaceChanges(1, 42),
  ], 1)
  assert.equal(run.steers.length, 1)
  assert.match(textOf(run.steers[0]), /bundle\.js/)
})

await checkAsync('observed:false keeps the tool-list behaviour', async () => {
  const summaries = new Map([[42, { turn: 1, files: [{ path: 'dist/bundle.js' }], total: 1, added: 1, deleted: 0 }]])
  const run = makeRun({ observed: false }, {
    workspaceChanges: { summary: (_id, seq) => summaries.get(seq) },
  })
  await run.stop([
    ...events(...officialShell(1, 'c1', 'pwsh', 'git status', 0)),
    workspaceChanges(1, 42),
  ], 1)
  assert.equal(run.steers.length, 0)
})

await checkAsync('the steer chain caps between human messages and resets on one', async () => {
  const run = makeRun({ maxSteersPerChain: 2 })
  const unverified = turn => [
    turnStart(turn),
    ...events(call(turn, `c${turn}`, 'write', { file_path: `a${turn}.ts` }), result(turn, `c${turn}`)),
    turnEnd(turn),
  ]
  const list = []
  const agent = id => ({ session: { id, header: {}, snapshotEvents: () => list }, steer: message => run.steers.push(message) })
  const fire = turn => run.handlers.get('agent/turn-stopping')({ agent: agent('chain'), turn })

  list.push(...unverified(1))
  await fire(1)
  list.push(...unverified(2))
  await fire(2)
  assert.equal(run.steers.length, 2)
  list.push(...unverified(3))
  await fire(3)
  assert.equal(run.steers.length, 2, 'third turn must not steer once the chain is capped')

  list.push(turnStart(4), userMessage('user'), ...events(call(4, 'c4', 'write', { file_path: 'a4.ts' }), result(4, 'c4')), turnEnd(4))
  await fire(4)
  assert.equal(run.steers.length, 3, 'a human message resets the chain')
  assert.equal(run.infos.length, 1, 'the cap is reported once, not on every turn')
})

await checkAsync('a guard steer is not a human message', async () => {
  const run = makeRun({ maxSteersPerChain: 1 })
  const list = []
  const agent = () => ({ session: { id: 'steer-chain', header: {}, snapshotEvents: () => list }, steer: message => run.steers.push(message) })
  const fire = turn => run.handlers.get('agent/turn-stopping')({ agent: agent(), turn })

  list.push(turnStart(1), ...events(call(1, 'c1', 'write', { file_path: 'a.ts' }), result(1, 'c1')), userMessage('workflow-turn-guard'), turnEnd(1))
  await fire(1)
  assert.equal(run.steers.length, 1)
  list.push(turnStart(2), ...events(call(2, 'c2', 'write', { file_path: 'b.ts' }), result(2, 'c2')), userMessage('workflow-turn-guard'), turnEnd(2))
  await fire(2)
  assert.equal(run.steers.length, 1)
})

await checkAsync('handoff latches after one steer, re-arms below 0.45, and resets through guardState.reset', async () => {
  let pressure = { pressureTokens: 490, contextWindow: 1000 }
  const run = makeRun({}, { tokenMeter: { contextPressure: () => pressure } })
  const id = `handoff-hysteresis-${Math.random().toString(36).slice(2)}`
  const fire = turn => run.stop(events(
    ...officialShell(turn, `c${turn}-${run.steers.length}`, 'bash', 'git status', 0),
  ), turn, {}, id)

  await fire(1)
  assert.equal(run.steers.length, 0, '0.49 must not trigger')

  pressure = { pressureTokens: 500, contextWindow: 1000 }
  await fire(2)
  assert.equal(run.steers.length, 1, '0.50 triggers once')
  assert.equal(guardState.peek(id).handoffNotified, true)
  assert.equal(guardState.peek(id).handoffNotifiedTurn, 2)

  // Same above-threshold band: neither a new turn nor repeated turn-stopping re-steers.
  pressure = { pressureTokens: 550, contextWindow: 1000 }
  await fire(3)
  await fire(3)
  assert.equal(run.steers.length, 1, 'latched handoff must not repeat inside the band')

  // 0.45 itself is not below `threshold - 0.05`, so it stays latched.
  pressure = { pressureTokens: 450, contextWindow: 1000 }
  await fire(4)
  assert.equal(run.steers.length, 1)
  assert.equal(guardState.peek(id).handoffNotified, true)

  // Dropping below 0.45 re-arms the latch; rising back to 0.5 reminds again.
  pressure = { pressureTokens: 449, contextWindow: 1000 }
  await fire(5)
  assert.equal(run.steers.length, 1)
  assert.equal(guardState.peek(id).handoffNotified, false)
  assert.equal(guardState.peek(id).handoffNotifiedTurn, null)

  pressure = { pressureTokens: 500, contextWindow: 1000 }
  await fire(6)
  assert.equal(run.steers.length, 2, 're-armed handoff triggers again at 0.5')

  guardState.reset(id)
  assert.equal(guardState.peek(id).handoffNotified, false)
  assert.equal(guardState.peek(id).handoffNotifiedTurn, null)
})

await checkAsync('missing or throwing tokenMeter pressure neither triggers handoff nor warns', async () => {
  const id = `handoff-nopressure-${Math.random().toString(36).slice(2)}`
  for (const contextPressure of [() => undefined, () => ({}), () => { throw new Error('meter unavailable') }]) {
    const run = makeRun({}, { tokenMeter: { contextPressure } })
    await run.stop(events(...officialShell(1, 'c1', 'bash', 'git status', 0)), 1, {}, id)
    assert.equal(run.steers.length, 0)
    assert.equal(run.warnings.length, 0)
  }
  const noMeter = makeRun({})
  await noMeter.stop(events(...officialShell(1, 'c1', 'bash', 'git status', 0)), 1, {}, id)
  assert.equal(noMeter.steers.length, 0)
})

await checkAsync('handoff latch is not set when the steer is blocked by the chain cap', async () => {
  const id = `handoff-capped-${Math.random().toString(36).slice(2)}`
  const run = makeRun({ maxSteersPerChain: 1 }, { tokenMeter: { contextPressure: () => ({ pressureTokens: 500, contextWindow: 1000 }) } })
  // Turn 1 spends the chain budget on an evidence steer (and 0.5 pressure does
  // not fire alongside a hard rule).
  await run.stop(events(call(1, 'c1', 'write', { file_path: 'a.ts' }), result(1, 'c1')), 1, {}, id)
  assert.equal(run.steers.length, 1)
  assert.equal(guardState.peek(id).handoffNotified, false)

  // Turn 2 hits the chain cap: no steer goes out, so the latch must stay clear.
  await run.stop(events(...officialShell(2, 'c2', 'bash', 'git status', 0)), 2, {}, id)
  assert.equal(run.steers.length, 1)
  assert.equal(guardState.peek(id).handoffNotified, false)
  assert.equal(guardState.peek(id).handoffNotifiedTurn, null)
})

await checkAsync('unfinished items only block when the project opts in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-workflow-pending-'))
  try {
    mkdirSync(join(dir, '.agent', 'workflow'), { recursive: true })
    writeFileSync(join(dir, '.agent', 'workflow', 'PROGRESS-migration.md'), '# Goal\n- [ ] ship\n- [ ] verify\n')
    const list = events(
      call(1, 'c1', 'write', { file_path: 'a.ts' }), result(1, 'c1'),
      ...officialShell(1, 'c2', 'pwsh', 'npm test', 0),
    )

    const off = makeRun()
    await off.stop(list, 1, { cwd: dir })
    assert.equal(off.steers.length, 0)

    const on = makeRun({ pending: true })
    await on.stop(list, 1, { cwd: dir })
    assert.equal(on.steers.length, 1)
    assert.match(textOf(on.steers[0]), /还有 2 项未完成/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await checkAsync('telemetry records the decision and the resolution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-workflow-telemetry-'))
  try {
    const file = join(dir, 'guard.jsonl')
    const run = makeRun({ telemetry: true, telemetryFile: file })
    const list = []
    const agent = () => ({ session: { id: 'telemetry', header: {}, snapshotEvents: () => list }, steer: message => run.steers.push(message) })
    const fire = turn => run.handlers.get('agent/turn-stopping')({ agent: agent(), turn })

    list.push(turnStart(1), ...events(call(1, 'c1', 'write', { file_path: 'a.ts' }), result(1, 'c1')))
    await fire(1)
    list.push(...officialShell(1, 'c2', 'pwsh', 'npm test', 0))
    await fire(1)

    await waitFor(() => {
      try { return readFileSync(file, 'utf8').trim().split('\n').length >= 2 } catch { return false }
    }, 'telemetry lines')

    const records = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const decision = records.find(record => record.type === 'decision')
    assert.equal(decision.rule, 'evidence')
    assert.equal(decision.decision, 'steer')
    assert.deepEqual(decision.unprovenFiles, ['a.ts'])
    const resolved = records.find(record => record.type === 'resolved')
    assert.equal(resolved.chain, 1)
    assert.equal(resolved.resolvedBy, 'continuation')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await checkAsync('a chain resolved by a returning human still reports the spent steers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-workflow-telemetry-human-'))
  try {
    const file = join(dir, 'guard.jsonl')
    const run = makeRun({ telemetry: true, telemetryFile: file })
    const list = []
    const agent = () => ({ session: { id: 'telemetry-human', header: {}, snapshotEvents: () => list }, steer: message => run.steers.push(message) })
    const fire = turn => run.handlers.get('agent/turn-stopping')({ agent: agent(), turn })

    list.push(turnStart(1), ...events(call(1, 'c1', 'write', { file_path: 'a.ts' }), result(1, 'c1')), turnEnd(1))
    await fire(1)
    assert.equal(run.steers.length, 1)

    // The user comes back and the model then verifies: the chain resets, but
    // the resolution record must still say one steer was spent.
    list.push(turnStart(2), userMessage('user'), ...officialShell(2, 'c2', 'pwsh', 'npm test', 0), turnEnd(2))
    await fire(2)

    await waitFor(() => {
      try { return readFileSync(file, 'utf8').includes('"resolved"') } catch { return false }
    }, 'resolved record')

    const resolved = readFileSync(file, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line))
      .find(record => record.type === 'resolved')
    assert.equal(resolved.chain, 1)
    assert.equal(resolved.resolvedBy, 'human-message')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await checkAsync('telemetry records decision.rule = handoff for a handoff steer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-workflow-telemetry-handoff-'))
  try {
    const file = join(dir, 'guard.jsonl')
    const run = makeRun(
      { telemetry: true, telemetryFile: file },
      { tokenMeter: { contextPressure: () => ({ pressureTokens: 500, contextWindow: 1000 }) } },
    )
    const id = `telemetry-handoff-${Math.random().toString(36).slice(2)}`
    await run.stop([
      turnStart(1),
      ...events(...officialShell(1, 'c1', 'bash', 'git status', 0)),
      turnEnd(1),
    ], 1, {}, id)
    assert.equal(run.steers.length, 1)

    await waitFor(() => {
      try { return readFileSync(file, 'utf8').trim().split('\n').length >= 1 } catch { return false }
    }, 'telemetry lines')

    const records = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const decision = records.find(record => record.type === 'decision')
    assert.equal(decision.rule, 'handoff')
    assert.equal(decision.decision, 'steer')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('every guard option in the preset is a known option', () => {
  // `normalizeOptions` ignores unknown keys, so a typo in the shipped YAML
  // would silently do nothing — the exact failure mode that hides a mechanism
  // being switched off by accident.
  const preset = readFileSync(join(ROOT, 'preset', 'agent.cordis.yml'), 'utf8')
  const at = preset.indexOf('- id: turn-guard')
  assert.ok(at > 0, 'turn-guard row missing')
  const rest = preset.slice(at)
  const end = rest.indexOf('\n- id:', 1)
  const block = end === -1 ? rest : rest.slice(0, end)
  const keys = [...block.matchAll(/^ {4}([a-zA-Z][a-zA-Z0-9]*):/gm)].map(match => match[1])
  const known = new Set(Object.keys(normalizeOptions({})))
  const unknown = keys.filter(key => !known.has(key))
  assert.deepEqual(unknown, [], `预设里的守卫选项拼错或已改名：${unknown.join(', ')}`)
  for (const required of ['observed', 'telemetry', 'escalate', 'maxSteersPerChain', 'handoffReminder', 'handoffThreshold']) {
    assert.ok(keys.includes(required), `预设必须显式声明 ${required}`)
  }
})

await checkAsync('telemetry stays outside the repository by default', async () => {
  assert.match(defaultTelemetryFile('D:/repo/app', 'C:/home/.dsh'), /oh-my-workflow[\\/]telemetry[\\/]app-[0-9a-f]{8}\.jsonl$/)
  assert.notEqual(defaultTelemetryFile('D:/repo/app', 'C:/h'), defaultTelemetryFile('D:/other/app', 'C:/h'))
})

check('probes from verify.json are strong evidence', () => {
  assert.equal(classifyVerificationCommand('curl -fsS http://localhost:3000/health', { probes: ['curl -fsS http://localhost:3000/health'] }, []).strong, true)
  assert.equal(classifyVerificationCommand('curl -fsS http://localhost:3000/health', {}, []).strong, false)
})

check('normalizeOptions validates the new options', () => {
  const options = normalizeOptions({})
  assert.equal(options.anyFailStreak, 3)
  assert.equal(options.maxSteersPerChain, 4)
  assert.equal(options.handoffReminder, true)
  assert.equal(options.handoffThreshold, 0.5)
  assert.equal(options.persist, undefined)
  assert.equal(options.pressureThreshold, undefined)
  assert.equal(options.telemetry, false)
  assert.deepEqual(options.mutationTools, ['write', 'edit'])
  assert.deepEqual(options.checkTools, ['bash', 'pwsh'])
  assert.throws(() => normalizeOptions({ handoffThreshold: 1.5 }), /must be a number in \(0, 1\]/)
  assert.throws(() => normalizeOptions({ handoffThreshold: 0 }), /must be a number in \(0, 1\]/)
  assert.throws(() => normalizeOptions({ handoffReminder: 'yes' }), /must be a boolean/)
  assert.throws(() => normalizeOptions({ anyFailStreak: 0 }), /positive integer/)
  assert.throws(() => normalizeOptions({ telemetryFile: 5 }), /must be a string/)
})

console.log(`\n${passed} checks passed`)

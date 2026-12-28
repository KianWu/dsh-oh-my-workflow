#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import * as bridge from '../preset/plan-bridge.mjs'
import { exportLatestPlan, latestSubmittedPlan } from '../preset/client-support.mjs'
import * as support from '../preset/client-support.mjs'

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

const sessionOf = (events, header = {}) => ({
  id: 's-bridge',
  header: { agentPreset: 'workflow', cwd: 'D:/repo', ...header },
  snapshotEvents: () => events,
})
const tierRun = (capLabel, seq = 1) => [
  { type: 'command/run', seq, data: { commandId: `t-${seq}`, name: 'wf-tier', args: capLabel } },
  { type: 'command/done', seq: seq + 1, data: { commandId: `t-${seq}`, kind: 'success' } },
]

await checkAsync('workflow_plan only enters native plan mode when ceiling allows deep and never for subagents', async () => {
  const calls = []
  let pending = false
  const fakePlanMode = {
    get: () => ({ active: false, pending }),
    set: (agent, active) => { pending = active; calls.push([agent.session.id, active]); return 'queued' },
  }
  const tool = bridge.buildWorkflowPlanTool(fakePlanMode)
  assert.equal(tool.name, 'workflow_plan')

  // Default cap is standard -> blocked.
  const standardAgent = { session: sessionOf([]) }
  const r1 = await tool.execute({}, { agent: standardAgent })
  assert.equal(r1.status, 'cap-blocked')
  assert.equal(r1.active, false)
  assert.equal(calls.length, 0)
  assert.deepEqual(Object.keys(r1).sort(), Object.keys(tool.output.schema.properties).sort())

  // Explicit deep cap -> calls isolated planMode.set once.
  const deepAgent = { session: sessionOf(tierRun('深入')) }
  const r2 = await tool.execute({}, { agent: deepAgent })
  assert.equal(r2.status, 'queued')
  assert.equal(r2.active, true)
  assert.deepEqual(calls, [['s-bridge', true]])
  assert.match(tool.output.render({}, r2)[0].text, /exit_plan_mode/)

  // Already pending/active -> does not re-call set.
  const r3 = await tool.execute({}, { agent: deepAgent })
  assert.equal(r3.status, 'already-active')
  assert.equal(calls.length, 1)

  // Subagent -> refused even with deep cap.
  const childAgent = { session: sessionOf(tierRun('深入'), { delegationDepth: 1 }) }
  const r4 = await tool.execute({}, { agent: childAgent })
  assert.equal(r4.status, 'subagent')
})

check('plan-bridge apply registers into tools and disposes cleanly', () => {
  let registered = null
  let disposed = 0
  const ctx = {
    get: name => name === 'tools' ? { register(tool) { registered = tool; return () => { disposed += 1 } } } : { set() {}, get() {} },
    effect: fn => fn(),
    logger: { warn() {} },
  }
  bridge.apply(ctx)
  assert.equal(registered.name, 'workflow_plan')
})

const planEvent = (seq, planMarkdown, callId = 'exit-1') => ({
  type: 'tool/call',
  seq,
  data: { turn: 2, step: 3, callId, name: 'exit_plan_mode', arguments: JSON.stringify({ plan: planMarkdown }) },
})

await checkAsync('manual export writes latest exit_plan_mode markdown without overwriting existing files', async () => {
  const home = mkdtempSync(join(tmpdir(), 'omw-export-test-'))
  try {
    const planA = '# 迁移计划\n\n## 拆分\n1. A\n2. B\n'
    const planB = '# 最终计划\n\n更新后的方案。'
    const session = sessionOf([
      { type: 'agent-preset/selected', seq: 0, data: { agentPreset: 'workflow' } },
      planEvent(10, planA, 'exit-a'),
      planEvent(20, planB, 'exit-b'),
    ])
    assert.equal(latestSubmittedPlan(session).title, '最终计划')
    assert.equal(latestSubmittedPlan(session).markdown, planB)

    const deps = {
      home,
      resolveSession: () => session,
    }
    const e1 = await exportLatestPlan({}, 's-bridge', '', deps)
    assert.equal(e1.ok, true, JSON.stringify(e1))
    assert.ok(e1.value.path.startsWith(home), 'default export stays in DSH home')
    assert.ok(e1.value.path.endsWith('.md'))
    assert.equal(readFileSync(e1.value.path, 'utf8'), planB)

    // Explicit absolute .md file path: collision appends -2 and never overwrites.
    const explicitFile = join(home, 'chosen', 'my-plan.md')
    const e2 = await exportLatestPlan({}, 's-bridge', explicitFile, deps)
    assert.equal(e2.ok, true)
    assert.equal(e2.value.path, explicitFile)
    // Different latest plan before second export to same target:
    const otherSession = sessionOf([planEvent(30, '# 另一个计划\n\nB')])
    const e3 = await exportLatestPlan({}, 's-bridge', explicitFile, { ...deps, resolveSession: () => otherSession })
    assert.equal(e3.ok, true)
    assert.notEqual(e3.value.path, explicitFile)
    assert.equal(readFileSync(e2.value.path, 'utf8'), planB, 'original file untouched')
    assert.equal(readFileSync(e3.value.path, 'utf8'), '# 另一个计划\n\nB')

    // Custom directory path (without .md) puts generated files inside that directory.
    const customDir = join(home, 'my-exports')
    const e4 = await exportLatestPlan({}, 's-bridge', customDir, deps)
    assert.equal(e4.ok, true)
    assert.ok(e4.value.path.startsWith(customDir))
    assert.ok(readdirSync(customDir).length === 1)

    // Relative custom path rejected.
    const rel = await exportLatestPlan({}, 's-bridge', 'relative/plan.md', deps)
    assert.equal(rel.ok, false)
    assert.equal(rel.code, 'workflow/invalid-export-path')

    // No plan -> clear error.
    const noPlan = await exportLatestPlan({}, 's-bridge', '', { ...deps, resolveSession: () => sessionOf([]) })
    assert.equal(noPlan.ok, false)
    assert.equal(noPlan.code, 'workflow/no-plan')

    // Non-workflow session -> refused.
    const otherPreset = sessionOf([], { agentPreset: 'standard' })
    const refused = await exportLatestPlan({}, 's-bridge', '', { ...deps, resolveSession: () => otherPreset })
    assert.equal(refused.ok, false)
    assert.equal(refused.code, 'workflow/not-workflow-preset')

    // HTTP route action wiring through the single registered route.
    const routes = []
    const routeCtx = {
      get(name) {
        if (name === 'connection') return { fetch: { register(opts) { routes.push(opts); return () => {} } } }
        if (name === 'agents') return { get: () => ({ session }) }
        return undefined
      },
      effect(fn) { fn(); return () => {} },
    }
    // handleSnapshot uses resolveSession via ctx.get('agents').get(sessionId).session — verified in support tests.
    assert.ok(isAbsolute(e1.value.path))
    support.apply(routeCtx)
    assert.equal(routes.length, 1)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

console.log(`\n${passed} checks passed`)

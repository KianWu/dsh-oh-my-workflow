#!/usr/bin/env node
import assert from 'node:assert/strict'

import * as tierCap from '../preset/tier-cap.mjs'
import { apply as applyCommands } from '../preset/commands.mjs'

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

const runEvent = (seq, id, args) => ({ type: 'command/run', seq, data: { commandId: id, name: 'wf-tier', args } })
const doneEvent = (seq, id, kind = 'success') => ({ type: 'command/done', seq, data: { commandId: id, kind } })
const sessionWith = (events, header = {}) => ({
  id: 's-cap',
  header: { cwd: 'D:/repo', agentPreset: 'workflow', ...header },
  snapshotEvents: () => events,
})

check('parseTierCap accepts ids and Chinese labels and rejects junk', () => {
  assert.equal(tierCap.parseTierCap(' quick '), 'quick')
  assert.equal(tierCap.parseTierCap('STANDARD'), 'standard')
  assert.equal(tierCap.parseTierCap('深入档'), 'deep')
  assert.equal(tierCap.parseTierCap('快速'), 'quick')
  assert.equal(tierCap.parseTierCap('标准档'), 'standard')
  assert.equal(tierCap.parseTierCap(''), null)
  assert.equal(tierCap.parseTierCap('极高'), null)
  assert.equal(tierCap.parseTierCap(undefined), null)
})

check('tierCapOf rebuilds from successful command/run args and ignores failed runs', () => {
  assert.equal(tierCap.tierCapOf([]), 'standard')
  assert.equal(tierCap.tierCapOf([], 'deep'), 'deep')
  const events = [
    runEvent(1, 'c1', '深入'),
    doneEvent(2, 'c1', 'success'),
    runEvent(3, 'c2', '快速'),
    doneEvent(4, 'c2', 'error'),
    runEvent(5, 'c3', 'standard'),
    doneEvent(6, 'c3', 'success'),
    runEvent(7, 'c4', '垃圾参数'),
    doneEvent(8, 'c4', 'success'),
  ]
  assert.equal(tierCap.tierCapOf(events), 'standard')
  assert.equal(tierCap.tierCapOf(events.slice(0, 2)), 'deep')
  const session = sessionWith(events)
  assert.equal(tierCap.tierCapOf(session), 'standard')
  events.push(runEvent(9, 'c5', '快速档'), doneEvent(10, 'c5', 'success'))
  assert.equal(tierCap.tierCapOf(session), 'quick', 'cache must invalidate when the log grows')
})

check('tierCapContextText states the allowed set for each ceiling without template braces', () => {
  assert.match(tierCap.tierCapContextText('quick'), /只能按快速档执行/)
  assert.match(tierCap.tierCapContextText('standard'), /禁止自动调用 workflow_plan/)
  assert.match(tierCap.tierCapContextText('deep'), /简单任务仍走快速档/)
  assert.match(tierCap.tierCapContextText('deep'), /workflow_plan/)
  assert.match(tierCap.tierCapContextText('deep'), /exit_plan_mode/)
  assert.doesNotMatch(tierCap.tierCapContextText('deep'), /\{\{/)
  for (const cap of ['quick', 'standard', 'deep']) {
    const text = tierCap.tierCapContextText(cap)
    assert.ok(text.length < 450, `${cap} 档位上下文应保持精简（实际 ${text.length} 字符）`)
    assert.doesNotMatch(text, /路由：/)
  }
})

check('protectedPathForCap blocks plan docs by ceiling and always allows handoff', () => {
  assert.equal(tierCap.protectedPathForCap('standard', 'D:\\repo\\.agent\\workflow\\plans\\p.md', 'D:/repo'), '.agent/workflow/plans/p.md')
  assert.equal(tierCap.protectedPathForCap('standard', '.agent/workflow/specs/s.md', 'D:/repo'), '.agent/workflow/specs/s.md')
  assert.equal(tierCap.protectedPathForCap('standard', '.agent/workflow/tickets/f/01.md', 'D:/repo'), '.agent/workflow/tickets/f/01.md')
  assert.equal(tierCap.protectedPathForCap('standard', '.agent/workflow/PROGRESS-a.md', 'D:/repo'), null)
  assert.equal(tierCap.protectedPathForCap('standard', 'docs/plan.md', 'D:/repo'), null)
  assert.equal(tierCap.protectedPathForCap('quick', '.agent/workflow/PROGRESS-a.md', 'D:/repo'), '.agent/workflow/progress-a.md')
  assert.equal(tierCap.protectedPathForCap('quick', '.agent/workflow/handoff/handoff-a.md', 'D:/repo'), null)
  assert.equal(tierCap.protectedPathForCap('deep', '.agent/workflow/plans/p.md', 'D:/repo'), '.agent/workflow/plans/p.md')
})

check('tierCapGuardReason enforces write/edit caps, skips children and honours explicit commands', () => {
  const baseEvents = [
    { type: 'agent-preset/selected', seq: 0, data: { agentPreset: 'workflow' } },
    { type: 'user/message', seq: 1, data: { source: { kind: 'user' } } },
    runEvent(2, 'c1', '标准'),
    doneEvent(3, 'c1', 'success'),
  ]
  const session = sessionWith(baseEvents)
  const exec = (name, file_path) => ({ name, arguments: { file_path }, agent: { session } })
  assert.match(tierCap.tierCapGuardReason(exec('write', 'D:\\repo\\.agent\\workflow\\plans\\p.md')), /原生评审|workflow_plan/)
  assert.equal(tierCap.tierCapGuardReason(exec('edit', 'D:/other/.agent/workflow/plans/p.md')), undefined, 'paths outside this project cwd are not blocked')
  assert.equal(tierCap.tierCapGuardReason(exec('edit', '.agent/workflow/handoff/h.md')), undefined)
  assert.equal(tierCap.tierCapGuardReason(exec('read', '.agent/workflow/plans/p.md')), undefined, 'only write/edit are file-mutation guards here')

  baseEvents.push({ type: 'user/message', seq: 4, data: { source: { kind: 'workflow-command', command: 'wf-spec' } } })
  assert.equal(tierCap.tierCapGuardReason(exec('write', '.agent/workflow/specs/s.md')), undefined, 'explicit /wf-spec turn bypasses')
  baseEvents.push({ type: 'user/message', seq: 5, data: { source: { kind: 'workflow-turn-guard' } } })
  assert.equal(tierCap.tierCapGuardReason(exec('write', '.agent/workflow/specs/s.md')), undefined, 'guard steer must not cancel explicit command exemption')
  baseEvents.push({ type: 'user/message', seq: 6, data: { source: { kind: 'user' } } })
  assert.match(tierCap.tierCapGuardReason(exec('write', '.agent/workflow/specs/s.md')), /档位上限/)

  const child = sessionWith(baseEvents, { delegationDepth: 1 })
  assert.equal(tierCap.tierCapGuardReason({ name: 'write', arguments: { file_path: '.agent/workflow/plans/p.md' }, agent: { session: child } }), undefined)

  const otherPreset = sessionWith([], { agentPreset: 'standard' })
  assert.equal(tierCap.tierCapGuardReason({ name: 'write', arguments: { file_path: '.agent/workflow/plans/p.md' }, agent: { session: otherPreset } }), undefined)
})

check('apply registers dynamic context and tool guard and disposes both cleanly', () => {
  const contexts = []
  const guards = []
  const disposed = []
  const effects = []
  const session = sessionWith([
    { type: 'agent-preset/selected', seq: 0, data: { agentPreset: 'workflow' } },
    runEvent(1, 'c1', '快速'),
    doneEvent(2, 'c1', 'success'),
  ])
  const ctx = {
    get(name) {
      if (name === 'systemPrompt') {
        return { context(def) { contexts.push(def); return () => disposed.push('context') } }
      }
      if (name === 'tools') {
        return { guard(fn) { guards.push(fn); return () => disposed.push('guard') } }
      }
      return undefined
    },
    effect(fn, label) {
      const dispose = fn()
      effects.push({ dispose, label })
    },
    logger: { warn() {} },
  }
  tierCap.apply(ctx, {})
  assert.equal(effects.length, 1)
  assert.equal(contexts.length, 1)
  assert.equal(contexts[0].interpolate, false)
  assert.match(contexts[0].text({ session }), /本对话档位上限：快速/)
  assert.equal(guards.length, 1)
  assert.match(guards[0]({ name: 'write', arguments: { file_path: '.agent/workflow/PROGRESS-x.md' }, agent: { session } }), /档位上限/)

  effects[0].dispose()
  assert.deepEqual(disposed.sort(), ['context', 'guard'])
  assert.throws(() => tierCap.apply({ ...ctx, effect() {} }, { defaultTierCap: 'nope' }), /defaultTierCap/)
})

await checkAsync('/wf-tier command sets caps without steering or waking the agent', async () => {
  const registered = []
  const ctx = {
    get: name => name === 'commands' ? { register(def) { registered.push(def); return () => {} } } : undefined,
    effect: fn => fn(),
    logger: { info() {}, warn() {} },
  }
  applyCommands(ctx)
  const def = registered.find(item => item.name === 'wf-tier')
  assert.ok(def !== undefined, '/wf-tier must be registered')
  assert.notEqual(def.recordInput, false, 'recordInput must stay on so command/run.args persists the cap')
  assert.ok(def.input?.hint)

  let steers = 0
  const agent = { session: { id: 's1', header: {} }, steer() { steers += 1 } }
  for (const [input, label] of [['快速', '快速'], ['standard', '标准'], ['深入', '深入']]) {
    const result = await def.handler({ agent, rawInput: input, commandId: `cmd-${input}` })
    assert.equal(result.kind, 'success')
    assert.ok(result.text.includes(label))
  }
  const invalid = await def.handler({ agent, rawInput: '超级档', commandId: 'cmd-bad' })
  assert.equal(invalid.kind, 'error')
  assert.equal(steers, 0, '/wf-tier must never steer the model')
})

console.log(`\n${passed} checks passed`)

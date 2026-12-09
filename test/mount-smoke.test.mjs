#!/usr/bin/env node
/**
 * Mount smoke test: every local preset row must actually wire itself up.
 *
 * `import-smoke` proves the modules load. This proves the next step: with a
 * minimal context that offers only what the row declares it needs, `apply()`
 * registers what it claims, does not throw, and cleans up after itself.
 *
 * Why it exists: 0.4.0 and 0.4.1 both shipped a preset that could not mount,
 * and neither the static composition check nor a real import caught it. A
 * wiring bug (wrong service name, a missing `ctx.effect`, a wrapper that stacks
 * on reload) is invisible until a user opens a Workflow session.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as behavior from '../preset/behavior.mjs'
import * as commands from '../preset/commands.mjs'
import * as compaction from '../preset/compaction.mjs'
import * as taskBoard from '../preset/task-board.mjs'
import * as turnGuard from '../preset/turn-guard.mjs'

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

/** A context that offers exactly what the rows declare, and records the rest. */
function fakeContext(services = {}) {
  const handlers = new Map()
  const sections = []
  const effects = []
  const warnings = []
  return {
    handlers,
    sections,
    effects,
    warnings,
    on(name, handler) { handlers.set(name, handler) },
    get(name) { return services[name] },
    logger: { warn: message => warnings.push(message) },
    systemPrompt: {
      section(input) {
        sections.push(input)
        return () => {
          const at = sections.indexOf(input)
          if (at >= 0) sections.splice(at, 1)
        }
      },
    },
    effect(execute, label) {
      const dispose = execute()
      effects.push({ label, dispose })
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
  }
}

// ---- workflow-behavior ----

check('behavior registers one verbatim section before the tool sections', () => {
  const ctx = fakeContext()
  behavior.apply(ctx)
  assert.equal(ctx.sections.length, 1)
  const section = ctx.sections[0]
  assert.equal(section.name, behavior.SECTION_NAME)
  assert.equal(section.interpolate, false)
  assert.ok(section.order < 500, 'behavior must sort before plan:policy')
  assert.ok(section.order < 1000, 'behavior must sort before tool:* sections')
  assert.match(section.text, /信息足够就动手/)
  assert.match(section.text, /证据与续跑/)
})

check('behavior honours enabled:false and a text override', () => {
  const off = fakeContext()
  behavior.apply(off, { enabled: false })
  assert.equal(off.sections.length, 0)

  const custom = fakeContext()
  behavior.apply(custom, { text: '自定义规范' })
  assert.equal(custom.sections[0].text, '自定义规范')
  assert.equal(custom.sections[0].interpolate, false)
})

check('behavior disposes its section with the fiber', () => {
  const ctx = fakeContext()
  behavior.apply(ctx)
  assert.equal(ctx.effects.length, 1)
  ctx.effects[0].dispose()
  assert.equal(ctx.sections.length, 0)
})

// ---- workflow-turn-guard ----

check('turn guard registers exactly one turn-stopping listener', () => {
  const ctx = fakeContext()
  turnGuard.apply(ctx)
  assert.deepEqual([...ctx.handlers.keys()], ['agent/turn-stopping'])

  const off = fakeContext()
  turnGuard.apply(off, { enabled: false })
  assert.equal(off.handlers.size, 0)
})

await checkAsync('turn guard steers once on an unproven edit and stays silent otherwise', async () => {
  const ctx = fakeContext()
  turnGuard.apply(ctx)
  const handler = ctx.handlers.get('agent/turn-stopping')
  const steers = []
  const session = id => ({
    id,
    header: {},
    snapshotEvents: () => [
      { type: 'tool/call', seq: 0, data: { turn: 1, step: 1, callId: 'c1', name: 'write', arguments: JSON.stringify({ file_path: 'a.ts' }) } },
      { type: 'tool/result', seq: 1, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [] } } },
    ],
  })
  await handler({ agent: { session: session('smoke'), steer: message => steers.push(message) }, turn: 1 })
  assert.equal(steers.length, 1)
  assert.equal(steers[0].source.kind, 'workflow-turn-guard')

  const quiet = fakeContext()
  turnGuard.apply(quiet, { evidence: false, unstick: false, escalate: false, persist: false })
  const quietSteers = []
  await quiet.handlers.get('agent/turn-stopping')({
    agent: { session: session('smoke-quiet'), steer: message => quietSteers.push(message) },
    turn: 1,
  })
  assert.equal(quietSteers.length, 0)
})

// ---- workflow-commands ----

check('the command row registers every /wf-* command and cleans up with the fiber', () => {
  const registered = []
  const ctx = fakeContext({
    commands: {
      register(definition) {
        // The host rejects a malformed definition by throwing; the row must not
        // swallow that into a half-registered surface.
        if (typeof definition.description !== 'string' || definition.description === '') {
          throw new TypeError(`command "${definition.name}" description must not be empty`)
        }
        if (typeof definition.handler !== 'function') throw new TypeError(`command "${definition.name}" handler must be a function`)
        registered.push(definition)
        return () => {
          const at = registered.indexOf(definition)
          if (at >= 0) registered.splice(at, 1)
        }
      },
    },
  })

  commands.apply(ctx)
  assert.equal(ctx.effects.length, 1)
  assert.deepEqual(registered.map(definition => definition.name), [...commands.COMMAND_NAMES])
  assert.equal(ctx.warnings.length, 0)

  ctx.effects[0].dispose()
  assert.deepEqual(registered, [], 'disposing the row must unregister every command')
})

check('the command row registers nothing when the host has no command registry', () => {
  const ctx = fakeContext()
  commands.apply(ctx)
  assert.equal(ctx.effects.length, 0)
  assert.equal(ctx.warnings.length, 0)

  const off = fakeContext({ commands: { register: () => () => {} } })
  commands.apply(off, { enabled: false })
  assert.equal(off.effects.length, 0)
})

// ---- workflow-task-board ----

check('the task-board row registers /wf-board and unregisters it on teardown', () => {
  const registered = []
  const ctx = fakeContext({
    commands: {
      register(definition) {
        registered.push(definition)
        return () => {
          const at = registered.indexOf(definition)
          if (at >= 0) registered.splice(at, 1)
        }
      },
    },
  })
  taskBoard.apply(ctx)
  assert.equal(ctx.effects.length, 1)
  assert.deepEqual(registered.map(definition => definition.name), ['wf-board'])
  assert.equal(ctx.warnings.length, 0)

  ctx.effects[0].dispose()
  assert.deepEqual(registered, [], 'disposing the row must unregister /wf-board')
})

check('the task-board row mounts without a command registry or a Team service', () => {
  const ctx = fakeContext()
  taskBoard.apply(ctx)
  assert.equal(ctx.effects.length, 0)
  assert.equal(ctx.warnings.length, 0)

  const off = fakeContext({ commands: { register: () => () => {} } })
  taskBoard.apply(off, { enabled: false })
  assert.equal(off.effects.length, 0)
})

await checkAsync('the task-board row never enables Team by itself', async () => {
  // The load-bearing rule of stage C: mounting the preset must not call
  // `setEnabled`. A fake service that records every call proves it.
  const calls = []
  const registered = []
  const ctx = fakeContext({
    commands: { register: definition => { registered.push(definition); return () => {} } },
    agentTeams: {
      isEnabled: () => { calls.push('isEnabled'); return false },
      setEnabled: async () => { calls.push('setEnabled') },
      createTask: async () => { calls.push('createTask'); return { id: 'task-1', revision: 1 } },
    },
  })
  taskBoard.apply(ctx)
  assert.deepEqual(calls, [], `挂载时不该调用 Team 服务，实际调用了：${calls.join(', ')}`)

  // A status read reports the off state without writing anything.
  const result = await registered[0].handler({
    agent: { session: { id: 's1', header: { cwd: mkdtempSync(join(tmpdir(), 'omw-mount-board-')) } } },
    rawInput: 'status',
  })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /未启用/)
  assert.deepEqual(calls.filter(name => name === 'setEnabled'), [], 'status 不得改动 Team 开关')
})

// ---- workflow-compaction ----

function fakeEngine(calls) {
  return {
    ctx: { llm: { stream(options) { calls.push(options); return 'streamed' } } },
    async summarize() {
      this.ctx.llm.stream({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'first' }] },
          { role: 'user', content: [{ type: 'text', text: 'host directive' }] },
        ],
      })
      return { summary: [{ type: 'text', text: '<analysis>scratch</analysis><summary>checkpoint</summary>' }] }
    },
  }
}

await checkAsync('compaction wraps the mounted engine and strips the scratchpad', async () => {
  const calls = []
  const engine = fakeEngine(calls)
  const original = engine.summarize
  const ctx = fakeContext({ compaction: engine })

  compaction.apply(ctx)
  assert.notEqual(engine.summarize, original, 'summarize must be wrapped')
  assert.equal(ctx.effects.length, 1)

  const result = await engine.summarize({}, null, undefined)
  assert.equal(calls.length, 1)
  const messages = calls[0].messages
  assert.equal(messages.length, 2, 'only the trailing directive is replaced')
  assert.equal(messages[0].content[0].text, 'first')
  assert.match(messages[1].content[0].text, /工作流状态/)
  assert.deepEqual(result.summary, [{ type: 'text', text: 'checkpoint' }])
})

check('compaction never stacks two wrappers and restores the original', () => {
  const engine = fakeEngine([])
  const original = engine.summarize
  const first = compaction.patchCompactionEngine(engine)
  assert.equal(typeof first, 'function')
  assert.equal(compaction.patchCompactionEngine(engine), undefined, 'a second patch must be a no-op')
  first()
  assert.equal(engine.summarize, original)
})

check('compaction degrades to the host behaviour when the engine is missing', () => {
  const ctx = fakeContext()
  compaction.apply(ctx)
  assert.equal(ctx.effects.length, 0)
  assert.equal(ctx.warnings.length, 1)

  const hookless = fakeContext({ compaction: { name: 'engine-without-summarize' } })
  compaction.apply(hookless)
  assert.equal(hookless.effects.length, 0)
  assert.equal(hookless.warnings.length, 1)
})

check('the compaction directive keeps the pruned-result and user-message rules', () => {
  const text = compaction.WORKFLOW_COMPACTION_INSTRUCTION
  assert.match(text, /tool result middle pruned/)
  assert.match(text, /所有用户消息/)
  assert.match(text, /工作流状态/)
  assert.match(text, /证据有时效/)
})

console.log(`\n${passed} checks passed`)

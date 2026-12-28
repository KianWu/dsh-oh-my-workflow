#!/usr/bin/env node
/**
 * `/wf-*` command checks.
 *
 * Three things are asserted here, none of which the static composition check
 * can see:
 *
 *  1. the row registers exactly the intended commands, with metadata the host's
 *     own `normalizeDefinition` accepts (name grammar, non-empty description,
 *     function handler);
 *  2. the skill commands load a skill, refuse one that is not user-invocable,
 *     and steer the host's canonical `<skill_content>` shape into the session;
 *  3. registration is scope-layered — a command registered from a preset row is
 *     visible to agents on that preset and to nobody else — and `/wf-status` /
 *     `/wf-stop` behave on an empty telemetry directory and on a spent chain.
 *
 * The fake registry mirrors the host's `ScopedLayers` semantics (global layer +
 * per-scope layers, reads merge the viewing agent's scope chain) and validates
 * definitions the way `normalizeDefinition` does, so these assertions test what
 * this row actually does: it registers through the context it was given.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as commands from '../preset/commands.mjs'
import { apply as applyGuard } from '../preset/turn-guard.mjs'
import { guardState } from '../preset/guard/state.mjs'
import { call, events, resetSeq, result } from './fixtures/events.mjs'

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

const COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u

/**
 * A registry for one registration scope.
 *
 * `register` validates exactly what the host validates and files the definition
 * into `scope`'s layer; `list(agent)` merges the global layer with the agent's
 * scope chain, like `ScopedLayers.merge`.
 */
function fakeRegistry(scope) {
  const global = new Map()
  const layers = new Map([[scope, new Map()]])
  const layerOf = key => layers.get(key) ?? layers.set(key, new Map()).get(key)
  return {
    register(definition) {
      if (!COMMAND_NAME.test(definition.name)) throw new TypeError(`command name "${definition.name}" must match ${COMMAND_NAME}`)
      if (typeof definition.description !== 'string' || definition.description.trim() === '') {
        throw new TypeError(`command "${definition.name}" description must not be empty`)
      }
      if (typeof definition.handler !== 'function') throw new TypeError(`command "${definition.name}" handler must be a function`)
      if (definition.input !== undefined && (typeof definition.input?.hint !== 'string' || definition.input.hint.trim() === '')) {
        throw new TypeError(`command "${definition.name}" input hint must be a non-empty string`)
      }
      const layer = layerOf(scope)
      if (layer.has(definition.name)) throw new Error(`command "${definition.name}" is already registered in this scope`)
      layer.set(definition.name, definition)
      return () => { layer.delete(definition.name) }
    },
    list(agent) {
      const merged = new Map(global)
      for (const key of agent?.scopeChain ?? []) {
        const layer = layers.get(key)
        if (layer !== undefined) for (const [name, definition] of layer) merged.set(name, definition)
      }
      return [...merged.keys()].sort()
    },
    definitions(agent) {
      return [...new Set([...global.values(), ...[...(agent?.scopeChain ?? [])].flatMap(key => [...(layers.get(key)?.values() ?? [])])])]
    },
  }
}

/** A context that offers what the row declares, and records the rest. */
function fakeContext({ registry, services = {} } = {}) {
  const effects = []
  const infos = []
  const warnings = []
  return {
    effects,
    infos,
    warnings,
    get(name) {
      if (name === 'commands') return registry
      return services[name]
    },
    logger: {
      info: message => infos.push(message),
      warn: message => warnings.push(message),
    },
    effect(execute, label) {
      const dispose = execute()
      effects.push({ label, dispose })
      return () => { if (typeof dispose === 'function') dispose() }
    },
  }
}

/** An agent on a given scope chain, with a recording `steer`. */
function fakeAgent({ id = 'session-1', scopeChain = ['agent-1', 'workflow'], skills, header = {}, steers = [] } = {}) {
  return {
    steers,
    scopeChain,
    session: { id, header },
    cwd: header.cwd,
    steer(message) { steers.push(message) },
    ctx: {
      get(name) { return name === 'skills' ? skills : undefined },
    },
  }
}

function skillDefinition(name, overrides = {}) {
  return {
    name,
    provider: 'filesystem',
    content: `# ${name}\n\nbody of ${name}`,
    invocation: { modelInvocable: false, userInvocable: true },
    ...overrides,
  }
}

/** A skills service that answers one name and records the lookup it received. */
function fakeSkills(entries) {
  const lookups = []
  return {
    lookups,
    async get(name, options = {}) {
      lookups.push({ name, options })
      return entries[name]
    },
  }
}

const invocationOf = (agent, rawInput = '') => ({
  commandId: 'cmd-1',
  agent,
  rawInput,
  attachments: [],
  signal: new AbortController().signal,
})

/** Register the row into a throwaway registry and return one handler. */
function handlerOf(name) {
  const registered = []
  const registry = {
    register(definition) {
      registered.push(definition)
      return () => {}
    },
  }
  commands.apply(fakeContext({ registry }))
  const found = registered.find(definition => definition.name === name)
  assert.ok(found !== undefined, `没有注册 /${name}`)
  return found.handler
}

resetSeq()

// ---- registration ----

check('every /wf-* command registers with metadata the host accepts', () => {
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ registry })
  commands.apply(ctx)

  assert.equal(ctx.effects.length, 1)
  assert.equal(ctx.warnings.length, 0, 'no registration may be rejected')
  const agent = { scopeChain: ['agent-1', 'workflow'] }
  assert.deepEqual(registry.list(agent), [...commands.COMMAND_NAMES].sort())
  assert.equal(registry.list(agent).length, 13)

  const definitions = registry.definitions(agent)
  assert.equal(definitions.length, 13)
  for (const definition of definitions) {
    assert.ok(COMMAND_NAME.test(definition.name), `${definition.name} 不符合宿主命令名语法`)
    assert.ok(definition.description.trim() !== '')
    assert.equal(typeof definition.handler, 'function')
  }
  const withInput = definitions.filter(definition => definition.input !== undefined)
  assert.equal(withInput.length, 11, 'skill commands and wf-tier take input')
  for (const definition of definitions.filter(entry => entry.name === 'wf-status' || entry.name === 'wf-stop')) {
    assert.equal(definition.recordInput, false)
  }
})

check('the command set stays the agreed thirteen', () => {
  assert.deepEqual([...commands.COMMAND_NAMES], [
    'wf-spec',
    'wf-tickets',
    'wf-implement',
    'wf-implement-spec',
    'wf-architecture',
    'wf-route',
    'wf-init',
    'wf-verify',
    'wf-review',
    'wf-handoff',
    'wf-tier',
    'wf-status',
    'wf-stop',
  ])
  assert.deepEqual(commands.SKILL_COMMANDS.slice(0, 5).map(entry => entry.skill), [
    'to-spec',
    'to-tickets',
    'implement',
    'implement-spec',
    'improve-codebase-architecture',
  ])
})

check('the remaining entries map to the workflow mainline skills', () => {
  const byCommand = new Map(commands.SKILL_COMMANDS.map(entry => [entry.command, entry.skill]))
  assert.equal(byCommand.get('wf-route'), 'wf-route')
  assert.equal(byCommand.get('wf-init'), 'wf-project-init')
  assert.equal(byCommand.get('wf-verify'), 'st-verify-loop')
  assert.equal(byCommand.get('wf-review'), 'code-review')
  assert.equal(byCommand.get('wf-handoff'), 'handoff')
})

check('commands are invisible outside the preset scope that registered them', () => {
  const registry = fakeRegistry('workflow')
  commands.apply(fakeContext({ registry }))

  assert.equal(registry.list({ scopeChain: ['agent-1', 'workflow'] }).length, 13)
  assert.deepEqual(registry.list({ scopeChain: ['agent-2', 'standard'] }), [])
  assert.deepEqual(registry.list({ scopeChain: [] }), [])
})

check('a host without a commands service registers nothing and still mounts', () => {
  const ctx = fakeContext({ registry: undefined })
  commands.apply(ctx)
  assert.equal(ctx.effects.length, 0)
  assert.equal(ctx.infos.length, 1)
  assert.match(ctx.infos[0], /commands 服务/)
})

check('enabled:false registers nothing', () => {
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ registry })
  commands.apply(ctx, { enabled: false })
  assert.equal(ctx.effects.length, 0)
  assert.deepEqual(registry.list({ scopeChain: ['agent-1', 'workflow'] }), [])
})

check('disposing the row unregisters every command', () => {
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ registry })
  commands.apply(ctx)
  assert.equal(registry.list({ scopeChain: ['agent-1', 'workflow'] }).length, 13)
  ctx.effects[0].dispose()
  assert.deepEqual(registry.list({ scopeChain: ['agent-1', 'workflow'] }), [])
})

// ---- skill commands ----

await checkAsync('a skill command steers the canonical skill block plus the user args', async () => {
  const skills = fakeSkills({ 'to-spec': skillDefinition('to-spec') })
  const steers = []
  const agent = fakeAgent({ skills, steers, header: { cwd: 'D:/repo/app' } })

  const result = await handlerOf('wf-spec')(invocationOf(agent, '  把登录流程写成规格  '))
  assert.equal(result.kind, 'success')
  assert.match(result.text, /to-spec/)
  assert.equal(steers.length, 1)

  const steer = steers[0]
  assert.equal(steer.role, 'user')
  assert.equal(steer.source.kind, 'workflow-command')
  assert.equal(steer.source.command, 'wf-spec')
  assert.match(steer.id, /workflow-command/)

  const texts = steer.content.map(block => block.text)
  assert.equal(texts.length, 2, 'the skill block and the user args are separate blocks')
  const block = texts[0]
  assert.ok(block.startsWith('<skill_content name="to-spec">'))
  assert.ok(block.includes('<skill_resources>'))
  assert.ok(block.includes('</skill_resources>'))
  assert.ok(block.includes('<skill_instructions>'))
  assert.ok(block.includes('body of to-spec'))
  assert.ok(block.endsWith('</skill_content>'))
  assert.ok(texts[1].includes('把登录流程写成规格'))
  assert.ok(!block.includes('把登录流程写成规格'), 'user text stays outside the skill wrapper')

  assert.equal(skills.lookups.length, 1)
  assert.equal(skills.lookups[0].name, 'to-spec')
  assert.equal(skills.lookups[0].options.cwd, 'D:/repo/app')
  assert.ok(skills.lookups[0].options.scope !== undefined, 'the lookup must carry a viewing scope')
})

await checkAsync('an empty argument steers only the skill block', async () => {
  const skills = fakeSkills({ 'to-tickets': skillDefinition('to-tickets') })
  const steers = []
  await handlerOf('wf-tickets')(invocationOf(fakeAgent({ skills, steers }), '   '))
  assert.equal(steers.length, 1)
  assert.equal(steers[0].content.length, 1)
})

await checkAsync('the canonical block mirrors the host resource hints', async () => {
  const skills = fakeSkills({
    'to-tickets': skillDefinition('to-tickets', {
      resourceBase: { kind: 'directory', path: 'D:/skills/to-tickets' },
    }),
  })
  const steers = []
  await handlerOf('wf-tickets')(invocationOf(fakeAgent({ skills, steers })))
  const block = steers[0].content[0].text
  assert.ok(block.includes('Base directory for this skill: D:/skills/to-tickets'))
  assert.ok(block.includes('Resolve relative paths mentioned by this skill'))
})

await checkAsync('a skill that forbids user invocation is refused without steering', async () => {
  const skills = fakeSkills({
    'to-spec': skillDefinition('to-spec', { invocation: { modelInvocable: true, userInvocable: false } }),
  })
  const steers = []
  const result = await handlerOf('wf-spec')(invocationOf(fakeAgent({ skills, steers })))
  assert.equal(result.kind, 'error')
  assert.match(result.text, /user-invocable/)
  assert.equal(steers.length, 0)
})

await checkAsync('a missing skill, a missing skills service and a missing steer are all errors', async () => {
  const handler = handlerOf('wf-spec')

  const missing = await handler(invocationOf(fakeAgent({ skills: fakeSkills({}) })))
  assert.equal(missing.kind, 'error')
  assert.match(missing.text, /不存在/)

  const noService = await handler(invocationOf(fakeAgent({ skills: undefined })))
  assert.equal(noService.kind, 'error')
  assert.match(noService.text, /skills 服务/)

  const noSteer = fakeAgent({ skills: fakeSkills({ 'to-spec': skillDefinition('to-spec') }) })
  noSteer.steer = undefined
  const refused = await handler(invocationOf(noSteer))
  assert.equal(refused.kind, 'error')
  assert.match(refused.text, /steer/)
})

await checkAsync('a throwing skill lookup becomes an error result, never a rejected handler', async () => {
  const skills = { async get() { throw new Error('provider exploded') } }
  const result = await handlerOf('wf-spec')(invocationOf(fakeAgent({ skills })))
  assert.equal(result.kind, 'error')
  assert.match(result.text, /provider exploded/)
})

check('scopeOf reads the host scope tag and degrades to undefined', () => {
  const tag = Symbol('dsh.scope')
  const parent = Object.create(null, { [tag]: { value: 'preset-key', enumerable: false } })
  assert.equal(commands.scopeOf(parent), 'preset-key')
  assert.equal(commands.scopeOf(Object.create(parent)), 'preset-key', 'the tag is inherited')
  assert.equal(commands.scopeOf({}), undefined)
  assert.equal(commands.scopeOf(null), undefined)
  assert.equal(commands.scopeOf('ctx'), undefined)
})

// ---- /wf-status ----

async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'oh-my-workflow-status-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    return await fn(home)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
}

await checkAsync('/wf-status reports an empty telemetry directory without failing', async () => {
  await withHome(async home => {
    const result = await handlerOf('wf-status')(invocationOf(fakeAgent({ header: { cwd: 'D:/repo/app' } })))
    assert.equal(result.kind, 'success')
    assert.match(result.text, /还没有守卫遥测/)
    assert.match(result.text, /没有读到任何 \*\.jsonl/)
    assert.ok(result.text.includes(join(home, 'oh-my-workflow', 'telemetry')))
    // Nothing may be dropped silently: the project-config line is always there.
    assert.match(result.text, /项目自定义 telemetryFile：未包含/)
  })
})

await checkAsync('/wf-status includes the telemetryFile a project declares', async () => {
  const project = mkdtempSync(join(tmpdir(), 'oh-my-workflow-status-project-'))
  try {
    mkdirSync(join(project, '.agent', 'workflow'), { recursive: true })
    writeFileSync(
      join(project, '.agent', 'workflow', 'verify.json'),
      JSON.stringify({ commands: ['node custom-check.mjs'], telemetryFile: 'custom/decisions.jsonl' }),
    )
    mkdirSync(join(project, 'custom'), { recursive: true })
    const records = [
      { type: 'decision', sessionId: 'p1', turn: 1, rule: 'evidence', decision: 'steer' },
      { type: 'decision', sessionId: 'p1', turn: 2, rule: 'allow', decision: 'allow' },
      { type: 'resolved', sessionId: 'p1', chain: 1, resolvedBy: 'continuation' },
    ]
    writeFileSync(join(project, 'custom', 'decisions.jsonl'), `${records.map(record => JSON.stringify(record)).join('\n')}\n`)

    await withHome(async () => {
      const result = await handlerOf('wf-status')(invocationOf(fakeAgent({ id: 'p1', header: { cwd: project } })))
      assert.equal(result.kind, 'success')
      assert.match(result.text, /决策：2 条（1 个会话）/)
      assert.match(result.text, /steer：1 条/)
      assert.match(result.text, /已解决（resolved）：1 次/)
      assert.ok(result.text.includes(join(project, 'custom', 'decisions.jsonl')), 'the declared file must be named')
      assert.match(result.text, /声明于 \.agent\/workflow\/verify\.json/)
    })
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
})

await checkAsync('/wf-status says so when a declared telemetryFile cannot be read', async () => {
  const project = mkdtempSync(join(tmpdir(), 'oh-my-workflow-status-missing-'))
  try {
    mkdirSync(join(project, '.agent', 'workflow'), { recursive: true })
    writeFileSync(join(project, '.agent', 'workflow', 'guard.json'), JSON.stringify({ telemetryFile: 'nope.jsonl' }))

    await withHome(async () => {
      const result = await handlerOf('wf-status')(invocationOf(fakeAgent({ header: { cwd: project } })))
      assert.equal(result.kind, 'success')
      assert.match(result.text, /声明的文件读取失败，未纳入统计/)
      assert.match(result.text, /guard\.json/)
    })
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
})

await checkAsync('/wf-status aggregates rules, steers, caps, resolutions and unseen files', async () => {
  await withHome(async home => {
    const dir = join(home, 'oh-my-workflow', 'telemetry')
    mkdirSync(dir, { recursive: true })
    const records = [
      { type: 'decision', sessionId: 's1', turn: 1, rule: 'evidence', decision: 'steer', observed: { unseenByTools: ['dist/a.js'] } },
      { type: 'decision', sessionId: 's1', turn: 2, rule: 'evidence', decision: 'budget' },
      { type: 'decision', sessionId: 's1', turn: 3, rule: 'unstick', decision: 'steer' },
      { type: 'decision', sessionId: 's1', turn: 4, rule: 'evidence', decision: 'chain-cap' },
      { type: 'decision', sessionId: 's2', turn: 1, rule: 'allow', decision: 'allow', observed: { unseenByTools: ['dist/a.js', 'dist/b.js'] } },
      { type: 'resolved', sessionId: 's1', chain: 2, resolvedBy: 'human-message' },
      { type: 'resolved', sessionId: 's2', chain: 1, resolvedBy: 'continuation' },
    ]
    writeFileSync(join(dir, 'app-12345678.jsonl'), `${records.map(record => JSON.stringify(record)).join('\n')}\n`)
    writeFileSync(join(dir, 'broken.jsonl'), 'not json\n')

    const result = await handlerOf('wf-status')(invocationOf(fakeAgent({ id: 's1', header: { cwd: 'D:/repo/app' } })))
    assert.equal(result.kind, 'success')
    assert.match(result.text, /决策：5 条（2 个会话）/)
    assert.match(result.text, /evidence 3/)
    assert.match(result.text, /unstick 1/)
    assert.match(result.text, /allow 1/)
    assert.match(result.text, /steer：2 条/)
    assert.match(result.text, /链耗尽（chain-cap）：1 次/)
    assert.match(result.text, /已解决（resolved）：2 次/)
    assert.match(result.text, /宿主观测到但工具没看到的文件：2 个（出现在 2 条决策里）/)
    assert.match(result.text, /本会话（s1）：4 条决策/)
    assert.match(result.text, /1 行无法解析/)
  })
})

// ---- /wf-stop ----

await checkAsync('/wf-stop zeroes a capped steer chain so the guard can nudge again', async () => {
  const handlers = new Map()
  const steers = []
  applyGuard({ on: (name, handler) => handlers.set(name, handler), logger: {} }, { maxSteersPerChain: 1 })
  const sessionId = `stop-${Math.random().toString(36).slice(2)}`
  const list = []
  const agent = {
    session: { id: sessionId, header: {}, snapshotEvents: () => list },
    steer: message => steers.push(message),
  }
  const fire = turn => handlers.get('agent/turn-stopping')({ agent, turn })
  const unverified = turn => events(call(turn, `c${turn}`, 'write', { file_path: `a${turn}.ts` }), result(turn, `c${turn}`))

  list.push(...unverified(1))
  await fire(1)
  assert.equal(steers.length, 1, 'the first turn steers')
  assert.equal(guardState.peek(sessionId).chain.steers, 1)

  list.push(...unverified(2))
  await fire(2)
  assert.equal(steers.length, 1, 'the capped chain no longer steers')

  const stopResult = await handlerOf('wf-stop')(invocationOf(agent))
  assert.equal(stopResult.kind, 'success')
  assert.match(stopResult.text, /已重置/)
  assert.match(stopResult.text, /1 条/)

  const after = guardState.peek(sessionId)
  assert.equal(after.chain.steers, 0)
  assert.equal(after.chain.capped, false)
  assert.equal(after.turnSpent.size, 0)
  assert.equal(after.claimed.size, 0)

  list.push(...unverified(3))
  await fire(3)
  assert.equal(steers.length, 2, 'after the reset the guard may steer again')
})

await checkAsync('/wf-stop leaves other sessions alone and reports an unknown session', async () => {
  const parent = `parent-${Math.random().toString(36).slice(2)}`
  const child = `child-${Math.random().toString(36).slice(2)}`
  guardState.session(parent).chain = { steers: 3, capped: true, lastRule: 'evidence', lastTurn: 2, startedAtTurn: 1 }
  guardState.session(child).chain = { steers: 1, capped: false, lastRule: 'unstick', lastTurn: 1, startedAtTurn: 1 }

  const handler = handlerOf('wf-stop')
  const result = await handler(invocationOf(fakeAgent({ id: child })))
  assert.equal(result.kind, 'success')
  assert.equal(guardState.peek(child).chain.steers, 0)
  assert.equal(guardState.peek(parent).chain.steers, 3, 'a parent session must keep its own chain')

  const unknown = await handler(invocationOf(fakeAgent({ id: `unknown-${Math.random().toString(36).slice(2)}` })))
  assert.equal(unknown.kind, 'success')
  assert.match(unknown.text, /没有可重置/)

  const noSession = await handler({ commandId: 'cmd-x', agent: {}, rawInput: '', signal: new AbortController().signal })
  assert.equal(noSession.kind, 'error')
  assert.match(noSession.text, /会话 id/)
})

check('the shared state store starts every session from the guard defaults', () => {
  const state = guardState.session(`fresh-${Math.random().toString(36).slice(2)}`)
  assert.equal(state.capNoted, false)
  assert.equal(state.chain.steers, 0)
  assert.equal(state.claimed.size, 0)
  assert.equal(state.turnSpent.size, 0)
  // An unknown id must not throw.
  assert.equal(guardState.session(undefined).chain.steers, 0)
})

await checkAsync('/wf-tier returns usage errors and sets caps without steering the model', async () => {
  const steers = []
  const agent = fakeAgent({ steers })
  const handler = handlerOf('wf-tier')
  for (const [input, label] of [['快速', '快速'], ['standard', '标准'], ['深入', '深入']]) {
    const result = await handler(invocationOf(agent, input))
    assert.equal(result.kind, 'success')
    assert.ok(result.text.includes(label))
  }
  const invalid = await handler(invocationOf(agent, '极高'))
  assert.equal(invalid.kind, 'error')
  assert.match(invalid.text, /快速\|标准\|深入/)
  assert.equal(steers.length, 0)
})

console.log(`\n${passed} checks passed`)

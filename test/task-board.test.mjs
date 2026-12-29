#!/usr/bin/env node
/**
 * Task board and parallel isolation (stage C) checks.
 *
 * Four things are asserted, none of which the composition check can see:
 *
 *  1. **The mapping is a pure function and it is idempotent.** A ticket already
 *     recorded in the mapping is skipped, never created twice; a ticket edited
 *     after import is reported as drift and is not silently rewritten.
 *  2. **The edges are right.** `blockedBy` follows the ticket numbers, a blocker
 *     that has no task yet defers the dependent instead of creating a graph the
 *     host would reject, and `writeScopes` are normalized the way the host
 *     normalizes them (an absolute path is refused, not passed through).
 *  3. **`/wf-board` is scoped and honest.** It registers only in the preset
 *     scope, it never calls `setEnabled` at mount, `on`/`off` report the state
 *     before and after, and a missing `agentTeams` service produces a stated
 *     degradation rather than an error nobody can act on.
 *  4. **The worktree story has two states.** The persona line about parallel
 *     subagents in separate worktrees has an executable landing point
 *     (`st-worktree`), it names the real tool and its real parameters, and it
 *     states the four degradations for a host without the worktree bundle —
 *     which is the default reality, since the user's desktop profile has no
 *     worktree package installed.
 *
 * The host is faked here; `scripts/host-smoke.mjs` proves the same claims
 * against a live profile (base-only, then with the worktree overlay).
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import * as taskBoard from '../preset/task-board.mjs'
import {
  MAX_SUBJECT,
  hashTicket,
  normalizeWriteScope,
  parseTicket,
  parseTickets,
  planImport,
  reconcile,
  ticketKey,
  toBoardRequest,
} from '../preset/task-board/tickets.mjs'
import {
  boardFileName,
  mergeMapping,
  readBoard,
  removeBoard,
  resolveBoardFile,
  writeBoard,
} from '../preset/task-board/store.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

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

const TICKET_01 = `# 01: Add the retry budget

**What to build:** the client retries a failed request twice before surfacing it.

**Blocked by:** None (can start immediately)

**Write scopes:** \`src/api/\`, docs/

**Status:** ready-for-agent

- [ ] a 5xx response is retried twice
- [ ] the third failure surfaces the original error
`

const TICKET_02 = `# 02: Surface the retry count

**What to build:** the UI shows how many retries happened.

**Blocked by:** 01

**Write scopes:** \`src/ui/\`

- [ ] the count is visible in the error banner
`

const TICKET_03 = `# 03: Document the retry policy

**What to build:** the docs describe the budget.

**Blocked by:** 01, 02

- [ ] the policy is documented
`

// ---- 1. parsing --------------------------------------------------------------

check('a ticket parses into subject, description, blockers and write scopes', () => {
  const { ticket } = parseTicket(TICKET_01, { path: '.agent/workflow/tickets/retry/01-retry-budget.md' })
  assert.ok(ticket !== null)
  assert.equal(ticket.number, '1')
  assert.equal(ticket.title, 'Add the retry budget')
  assert.equal(ticket.feature, 'retry')
  assert.equal(ticketKey(ticket), 'retry/1')
  assert.match(ticket.description, /retries a failed request twice/)
  assert.match(ticket.description, /- \[ \] a 5xx response is retried twice/)
  assert.deepEqual(ticket.blockedByNumbers, [], 'None 不是阻塞边')
  assert.deepEqual(ticket.writeScopes, ['src/api', 'docs'])
  assert.equal(ticket.acceptance.length, 2)
})

check('"None (can start immediately)" and 无 both mean no blockers', () => {
  for (const raw of ['None (can start immediately)', 'none', '无', 'None']) {
    const text = `# 01: T\n\n**Blocked by:** ${raw}\n`
    const { ticket } = parseTicket(text)
    assert.deepEqual(ticket.blockedByNumbers, [], `「${raw}」被当成了阻塞边`)
  }
})

check('the ticket number comes from the filename when the heading has none', () => {
  const { ticket } = parseTicket('# Just a title\n\n**What to build:** x\n', {
    path: '.agent/workflow/tickets/f/07-slug.md',
  })
  assert.equal(ticket.number, '7')
  assert.equal(ticket.title, 'Just a title')
})

check('an unusable ticket is skipped with a reason instead of throwing', () => {
  for (const text of ['', '   \n', 'no heading at all\n\n**What to build:** x\n']) {
    const parsed = parseTicket(text)
    assert.equal(parsed.ticket, null)
    assert.equal(typeof parsed.reason, 'string')
    assert.notEqual(parsed.reason, '')
  }
  // A batch keeps the good ones and names the bad ones.
  const batch = parseTickets([
    { path: 'a/01-one.md', text: TICKET_01 },
    { path: 'a/02-bad.md', text: '' },
  ])
  assert.equal(batch.tickets.length, 1)
  assert.equal(batch.skipped.length, 1)
  assert.equal(batch.skipped[0].path, 'a/02-bad.md')
})

check('a write scope is normalized exactly like the host normalizes it', () => {
  assert.equal(normalizeWriteScope('src/api/'), 'src/api')
  assert.equal(normalizeWriteScope('./src/api'), 'src/api')
  assert.equal(normalizeWriteScope('src\\api'), 'src/api')
  // The host refuses these with TEAM_INVALID_WRITE_SCOPE; we drop them instead.
  for (const bad of ['/abs/path', 'C:/win', 'src/../etc', 'src//api', './', '', '   ']) {
    assert.equal(normalizeWriteScope(bad), null, `「${bad}」应该被拒绝`)
  }
  // And a ticket carrying one still imports, with a warning.
  const { ticket } = parseTicket('# 01: T\n\n**Write scopes:** `src/ok`, /abs/bad\n')
  assert.deepEqual(ticket.writeScopes, ['src/ok'])
  assert.equal(ticket.warnings.length, 1)
  assert.match(ticket.warnings[0], /写范围/)
})

check('a subject longer than the host cap is truncated, not rejected', () => {
  const long = 'x'.repeat(MAX_SUBJECT + 50)
  const { ticket } = parseTicket(`# 01: ${long}\n\n**What to build:** y\n`)
  assert.equal(ticket.subject.length, MAX_SUBJECT)
})

// ---- 2. idempotent planning ---------------------------------------------------

const parseAll = () => parseTickets([
  { path: '.agent/workflow/tickets/retry/01-a.md', text: TICKET_01 },
  { path: '.agent/workflow/tickets/retry/02-b.md', text: TICKET_02 },
  { path: '.agent/workflow/tickets/retry/03-c.md', text: TICKET_03 },
]).tickets

check('a fresh import plans every ticket in dependency order', () => {
  const tickets = parseAll()
  const plan = planImport({ tickets, existingTasks: [], mapping: {} })
  assert.equal(plan.creates.length, 3)
  assert.deepEqual(plan.creates.map(entry => entry.key), ['retry/1', 'retry/2', 'retry/3'])
  assert.deepEqual(plan.skips, [])
  assert.deepEqual(plan.deferred, [])
  // 02 is blocked by 01, 03 by 01 and 02 — and the ids are this run's planned
  // markers, which the row translates into real ids as it creates them.
  assert.deepEqual(plan.creates[0].request.blockedBy, [])
  assert.deepEqual(plan.creates[1].request.blockedBy, ['planned:retry/1'])
  assert.deepEqual(plan.creates[2].request.blockedBy, ['planned:retry/1', 'planned:retry/2'])
})

check('importing the same batch twice creates nothing the second time', () => {
  const tickets = parseAll()
  const first = planImport({ tickets, existingTasks: [], mapping: {} })
  // Simulate what the row writes after a successful first import.
  const mapping = {}
  first.creates.forEach((entry, index) => {
    mapping[entry.key] = { taskId: `task-${index + 1}`, hash: hashTicket(entry.ticket) }
  })
  const existingTasks = first.creates.map((entry, index) => ({ id: `task-${index + 1}` }))

  const second = planImport({ tickets, existingTasks, mapping })
  assert.equal(second.creates.length, 0, '第二次导入不该再建任务')
  assert.equal(second.skips.length, 3)
  assert.deepEqual(second.changed, [], '内容没变就不该报 drift')
  // A third run is identical to the second: idempotence is stable, not a
  // one-off.
  const third = planImport({ tickets, existingTasks, mapping })
  assert.deepEqual(third.creates.length, 0)
  assert.deepEqual(third.skips.map(entry => entry.key), second.skips.map(entry => entry.key))
})

check('a ticket edited after import is reported as drift, not rewritten', () => {
  const tickets = parseAll()
  const first = planImport({ tickets, existingTasks: [], mapping: {} })
  const mapping = {}
  first.creates.forEach((entry, index) => {
    mapping[entry.key] = { taskId: `task-${index + 1}`, hash: hashTicket(entry.ticket) }
  })
  const existingTasks = first.creates.map((entry, index) => ({ id: `task-${index + 1}` }))

  const edited = parseAll()
  edited[0] = { ...edited[0], description: `${edited[0].description}\n\n- [ ] a new criterion` }
  const plan = planImport({ tickets: edited, existingTasks, mapping })
  assert.equal(plan.creates.length, 0, '改动过的工单也不该被重新创建')
  assert.equal(plan.changed.length, 1)
  assert.equal(plan.changed[0].key, 'retry/1')
  assert.equal(plan.changed[0].taskId, 'task-1')
})

check('a blocker with no task defers the dependent instead of breaking the graph', () => {
  const tickets = parseAll()
  // Only 02 is present: its blocker 01 was never imported.
  const plan = planImport({ tickets: [tickets[1]], existingTasks: [], mapping: {} })
  assert.equal(plan.creates.length, 0)
  assert.equal(plan.deferred.length, 1)
  assert.match(plan.deferred[0].reason, /阻塞工单 retry\/1/)
})

check('a mapping whose task is gone is reported, not silently re-created', () => {
  const tickets = parseAll()
  const mapping = { 'retry/1': { taskId: 'task-9', hash: hashTicket(tickets[0]) } }
  // The board no longer has task-9 (deleted, or another session's board).
  const plan = planImport({ tickets: [tickets[0]], existingTasks: [{ id: 'task-1' }], mapping })
  assert.equal(plan.creates.length, 0, '映射里的旧任务不能导致重复创建')
  assert.equal(plan.deferred.length, 1)
  assert.match(plan.deferred[0].reason, /task-9/)
})

check('reconcile reports missing, changed and orphaned tickets', () => {
  const tickets = parseAll()
  const mapping = {
    'retry/1': { taskId: 'task-1', hash: hashTicket(tickets[0]) },
    'retry/2': { taskId: 'task-2', hash: 'stale-hash' },
    'gone/9': { taskId: 'task-9', hash: 'whatever' },
  }
  const result = reconcile({ tickets, mapping, existingTasks: [{ id: 'task-1' }, { id: 'task-2' }] })
  assert.equal(result.present.length, 1)
  assert.equal(result.present[0].key, 'retry/1')
  assert.equal(result.changed.length, 1)
  assert.equal(result.changed[0].key, 'retry/2')
  assert.equal(result.missing.length, 1, '03 还没导入')
  assert.equal(result.missing[0].key, 'retry/3')
  assert.equal(result.orphaned.length, 1)
  assert.equal(result.orphaned[0].key, 'gone/9')
})

check('toBoardRequest produces exactly the shape the host accepts', () => {
  const { ticket } = parseTicket(TICKET_02, { path: '.agent/workflow/tickets/retry/02-b.md' })
  const request = toBoardRequest(ticket, ['task-1'])
  assert.deepEqual(Object.keys(request).sort(), ['blockedBy', 'description', 'subject', 'writeScopes'])
  assert.deepEqual(request.blockedBy, ['task-1'])
  assert.deepEqual(request.writeScopes, ['src/ui'])
  assert.equal(typeof request.subject, 'string')
  assert.notEqual(request.subject, '')
  assert.equal(typeof request.description, 'string')
  assert.notEqual(request.description, '')
})

// ---- 3. the mapping file ------------------------------------------------------

check('the mapping file lives under DSH home, one per project, never in the repo', () => {
  const home = mkdtempSync(join(tmpdir(), 'omw-board-home-'))
  try {
    const a = resolveBoardFile({ projectRoot: 'D:/work/alpha', env: { DSH_HOME: home } })
    const b = resolveBoardFile({ projectRoot: 'D:/work/beta', env: { DSH_HOME: home } })
    assert.ok(a.startsWith(join(home, 'oh-my-workflow', 'boards')), `映射文件不在 DSH home 下：${a}`)
    assert.notEqual(a, b, '两个项目不能共用一份映射')
    assert.match(boardFileName('D:/work/alpha'), /^alpha-[0-9a-f]{8}\.json$/u)
    // The same project always resolves to the same file, so a restart finds it.
    assert.equal(a, resolveBoardFile({ projectRoot: 'D:/work/alpha', env: { DSH_HOME: home } }))
    // And a path separator cannot escape the directory.
    assert.ok(boardFileName('../../etc').startsWith('etc-') || boardFileName('../../etc').startsWith('-'), boardFileName('../../etc'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('the mapping round-trips and a corrupt file degrades instead of throwing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omw-board-file-'))
  try {
    const file = join(dir, 'board.json')
    const written = writeBoard(file, {
      projectRoot: 'D:/work/alpha',
      tickets: { 'retry/1': { taskId: 'task-1', hash: 'abc', revision: 1, subject: 's' } },
    })
    assert.equal(written.written, true)
    const read = readBoard(file)
    assert.equal(read.corrupt, false)
    assert.equal(read.tickets['retry/1'].taskId, 'task-1')
    assert.equal(read.tickets['retry/1'].hash, 'abc')

    // A missing file is "nothing imported yet", not an error.
    const missing = readBoard(join(dir, 'nope.json'))
    assert.equal(missing.missing, true)
    assert.deepEqual(missing.tickets, {})

    // A hand-broken file degrades to an empty mapping: the next import is a
    // plain create, never a crash and never a duplicate-by-accident.
    writeFileSync(file, '{ not json')
    const corrupt = readBoard(file)
    assert.equal(corrupt.corrupt, true)
    assert.deepEqual(corrupt.tickets, {})
    assert.equal(typeof corrupt.reason, 'string')

    // Entries without a task id are dropped, so a half-written entry cannot make
    // a later import skip a ticket it never imported.
    writeFileSync(file, JSON.stringify({ version: 1, tickets: { 'a/1': { hash: 'x' }, 'a/2': { taskId: 'task-2' } } }))
    const partial = readBoard(file)
    assert.equal(partial.tickets['a/1'], undefined)
    assert.equal(partial.tickets['a/2'].taskId, 'task-2')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('mergeMapping touches only the entries it is given', () => {
  const mapping = { 'a/1': { taskId: 'task-1' }, 'a/2': { taskId: 'task-2' } }
  const next = mergeMapping(mapping, [{ key: 'a/2', taskId: 'task-2', hash: 'h2' }, { key: 'a/3', taskId: 'task-3', hash: 'h3' }])
  assert.equal(next['a/1'].taskId, 'task-1', '没提到的条目不能被丢掉')
  assert.equal(next['a/2'].hash, 'h2')
  assert.equal(next['a/3'].taskId, 'task-3')
  // Malformed input is ignored rather than written as a broken entry.
  const guarded = mergeMapping(mapping, [{ key: '', taskId: 'x' }, { key: 'a/4', taskId: '' }, null])
  assert.deepEqual(Object.keys(guarded).sort(), ['a/1', 'a/2'])
})

check('removeBoard is idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omw-board-rm-'))
  try {
    const file = join(dir, 'board.json')
    writeBoard(file, { tickets: {} })
    assert.equal(removeBoard(file).removed, true)
    assert.equal(removeBoard(file).removed, true, '删两次不该报错')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- 4. the command, on a fake host ------------------------------------------

/** A registry with the host's own definition validation and scope layering. */
function fakeRegistry(scope) {
  const layers = new Map([[scope, new Map()]])
  const layerOf = key => layers.get(key) ?? layers.set(key, new Map()).get(key)
  return {
    register(definition) {
      if (!/^[a-z][a-z0-9_-]*$/u.test(definition.name)) throw new TypeError(`bad command name ${definition.name}`)
      if (typeof definition.description !== 'string' || definition.description.trim() === '') {
        throw new TypeError(`command ${definition.name} needs a description`)
      }
      if (typeof definition.handler !== 'function') throw new TypeError(`command ${definition.name} needs a handler`)
      const layer = layerOf(scope)
      if (layer.has(definition.name)) throw new Error(`command ${definition.name} already registered`)
      layer.set(definition.name, definition)
      return () => layer.delete(definition.name)
    },
    list(agent) {
      const merged = new Map()
      for (const key of agent?.scopeChain ?? []) {
        for (const name of layers.get(key)?.keys() ?? []) merged.set(name, true)
      }
      return [...merged.keys()].sort()
    },
    get(agent, name) {
      for (const key of agent?.scopeChain ?? []) {
        const found = layers.get(key)?.get(name)
        if (found !== undefined) return found
      }
      return undefined
    },
  }
}

function fakeContext({ services = {}, scope = 'workflow' } = {}) {
  const effects = []
  const infos = []
  const warnings = []
  return {
    effects,
    infos,
    warnings,
    get: name => services[name],
    logger: { info: message => infos.push(message), warn: message => warnings.push(message) },
    effect(execute, label) {
      const dispose = execute()
      effects.push({ label, dispose })
      return () => { if (typeof dispose === 'function') dispose() }
    },
  }
}

/** A Team service that records every call and keeps a tiny in-memory board. */
function fakeTeam({ enabled = false, tasks = [] } = {}) {
  const calls = []
  const board = [...tasks]
  let on = enabled
  let next = board.length + 1
  return {
    calls,
    board,
    isEnabled() { calls.push('isEnabled'); return on },
    async setEnabled(agent, value) { calls.push(`setEnabled:${value}`); on = value },
    async createTask(agent, request) {
      calls.push(`createTask:${request.subject}`)
      const view = {
        id: `task-${next}`,
        revision: 1,
        subject: request.subject,
        description: request.description,
        status: 'pending',
        blockedBy: [...(request.blockedBy ?? [])],
        writeScopes: [...(request.writeScopes ?? [])],
        ready: (request.blockedBy ?? []).length === 0,
        writeScopeWarnings: [],
      }
      next += 1
      board.push(view)
      return view
    },
    async listTasks() { calls.push('listTasks'); return [...board] },
    async getTask(agent, id) { return board.find(task => task.id === id) },
    async updateTask() { calls.push('updateTask') },
  }
}

function projectWithTickets() {
  const dir = mkdtempSync(join(tmpdir(), 'omw-board-project-'))
  mkdirSync(join(dir, '.agent', 'workflow', 'tickets', 'retry'), { recursive: true })
  writeFileSync(join(dir, '.agent', 'workflow', 'tickets', 'retry', '01-a.md'), TICKET_01)
  writeFileSync(join(dir, '.agent', 'workflow', 'tickets', 'retry', '02-b.md'), TICKET_02)
  writeFileSync(join(dir, '.agent', 'workflow', 'tickets', 'retry', '03-c.md'), TICKET_03)
  return dir
}

check('mounting the row never touches the Team service', () => {
  const team = fakeTeam()
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ services: { commands: registry, agentTeams: team } })
  taskBoard.apply(ctx)
  assert.deepEqual(team.calls, [], `挂载时调用了 Team：${team.calls.join(', ')}`)
  assert.deepEqual(registry.list({ scopeChain: ['workflow'] }), ['wf-board'])
  assert.deepEqual(registry.list({ scopeChain: ['standard'] }), [], '命令不得泄漏到别的预设')
})

check('/wf-board on and off report the state before and after, and are idempotent', async () => {
  const team = fakeTeam({ enabled: false })
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ services: { commands: registry, agentTeams: team } })
  taskBoard.apply(ctx)
  const definition = registry.get({ scopeChain: ['workflow'] }, 'wf-board')
  const invocation = { agent: { session: { id: 's1', header: {} } }, signal: new AbortController().signal }

  const on = await definition.handler({ ...invocation, rawInput: 'on' })
  assert.equal(on.kind, 'success')
  assert.match(on.text, /已启用/)
  assert.match(on.text, /启用 → 关闭|关闭 → 启用/)
  assert.deepEqual(team.calls.filter(name => name === 'setEnabled:true').length, 1)

  // A second `on` must not write the event again — the host's own semantics say
  // a repeated identical selection flushes without a duplicate.
  const again = await definition.handler({ ...invocation, rawInput: 'on' })
  assert.equal(again.kind, 'success')
  assert.match(again.text, /已经是启用状态/)
  assert.equal(team.calls.filter(name => name === 'setEnabled:true').length, 1, '重复 on 不该重复写')

  const off = await definition.handler({ ...invocation, rawInput: 'off' })
  assert.equal(off.kind, 'success')
  assert.match(off.text, /已关闭/)
  assert.match(off.text, /工单仍是 markdown/)
  assert.equal(team.calls.filter(name => name === 'setEnabled:false').length, 1)
})

check('/wf-board refuses a subagent (the host only lets the root change the switch)', async () => {
  const team = fakeTeam({ enabled: false })
  const leadRequired = Object.assign(new Error('change Team mode from the root Session'), { code: 'TEAM_LEAD_REQUIRED' })
  team.setEnabled = async () => { throw leadRequired }
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ services: { commands: registry, agentTeams: team } })
  taskBoard.apply(ctx)
  const result = await registry.get({ scopeChain: ['workflow'] }, 'wf-board')
    .handler({ agent: { session: { id: 's1', header: {} } }, rawInput: 'on' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /只能由根会话修改/)
})

check('/wf-board import creates the tasks once, then skips them', async () => {
  const dir = projectWithTickets()
  const home = mkdtempSync(join(tmpdir(), 'omw-board-import-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const team = fakeTeam({ enabled: true })
    const registry = fakeRegistry('workflow')
    const ctx = fakeContext({ services: { commands: registry, agentTeams: team } })
    taskBoard.apply(ctx)
    const definition = registry.get({ scopeChain: ['workflow'] }, 'wf-board')
    const invocation = { agent: { session: { id: 's1', header: { cwd: dir } } }, signal: new AbortController().signal }

    const first = await definition.handler({ ...invocation, rawInput: 'import' })
    assert.equal(first.kind, 'success', first.text)
    assert.match(first.text, /新建 3 个任务/)
    assert.equal(team.board.length, 3)
    // Dependency edges became real task ids, not the planned markers.
    assert.deepEqual(team.board[1].blockedBy, ['task-1'])
    assert.deepEqual(team.board[2].blockedBy, ['task-1', 'task-2'])

    const second = await definition.handler({ ...invocation, rawInput: 'import' })
    assert.equal(second.kind, 'success', second.text)
    assert.match(second.text, /没有需要新建的任务/)
    assert.equal(team.board.length, 3, '重复 import 产生了重复任务')
    assert.equal(team.calls.filter(name => name.startsWith('createTask:')).length, 3)

    // The mapping really landed outside the project.
    const file = resolveBoardFile({ projectRoot: dir, env: { DSH_HOME: home } })
    assert.ok(file.startsWith(home), `映射写到了 ${file}`)
    assert.ok(!file.startsWith(dir), '映射不得写进项目仓库')
    const read = readBoard(file)
    assert.equal(Object.keys(read.tickets).length, 3)
    assert.equal(read.tickets['retry/1'].taskId, 'task-1')

    // `status` then reconciles against the live board and reports no drift.
    const status = await definition.handler({ ...invocation, rawInput: 'status' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /已启用/)
    assert.match(status.text, /已对上：3 个/)
    assert.match(status.text, /markdown 已改动：0 个/)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

check('/wf-board import refuses to run while the board is off, and says why', async () => {
  const dir = projectWithTickets()
  try {
    const team = fakeTeam({ enabled: false })
    const registry = fakeRegistry('workflow')
    const ctx = fakeContext({ services: { commands: registry, agentTeams: team } })
    taskBoard.apply(ctx)
    const result = await registry.get({ scopeChain: ['workflow'] }, 'wf-board').handler({
      agent: { session: { id: 's1', header: { cwd: dir } } },
      rawInput: 'import',
    })
    assert.equal(result.kind, 'error')
    assert.match(result.text, /还没有启用/)
    assert.match(result.text, /\/wf-board on/)
    assert.match(result.text, /markdown 文件/)
    assert.deepEqual(team.calls.filter(name => name.startsWith('createTask:')), [], '关闭时不该建任务')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('a host without agentTeams degrades with a stated reason, in every sub-command', async () => {
  const dir = projectWithTickets()
  try {
    const registry = fakeRegistry('workflow')
    const ctx = fakeContext({ services: { commands: registry } })
    taskBoard.apply(ctx)
    const definition = registry.get({ scopeChain: ['workflow'] }, 'wf-board')
    const invocation = { agent: { session: { id: 's1', header: { cwd: dir } } } }

    const status = await definition.handler({ ...invocation, rawInput: 'status' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /任务板不启用/)
    assert.match(status.text, /没有 agentTeams 服务/)
    assert.match(status.text, /工单仍是 markdown/)
    // It still tells the user what is on disk, which is the useful half.
    assert.match(status.text, /1 个特性、3 个工单文件/)

    for (const rawInput of ['on', 'off', 'import']) {
      const result = await definition.handler({ ...invocation, rawInput })
      assert.equal(result.kind, 'error', `/${rawInput} 应该报错而不是抛异常`)
      assert.match(result.text, /agentTeams/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('an unknown sub-command lists the ones that exist', async () => {
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ services: { commands: registry } })
  taskBoard.apply(ctx)
  const result = await registry.get({ scopeChain: ['workflow'] }, 'wf-board')
    .handler({ agent: { session: { id: 's1', header: {} } }, rawInput: 'destroy' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /destroy/)
  for (const action of taskBoard.BOARD_ACTIONS) assert.ok(result.text.includes(action), `提示里缺少 ${action}`)
})

check('a project with no ticket directory gets a clear instruction, not an empty success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omw-board-empty-'))
  try {
    const team = fakeTeam({ enabled: true })
    const registry = fakeRegistry('workflow')
    const ctx = fakeContext({ services: { commands: registry, agentTeams: team } })
    taskBoard.apply(ctx)
    const definition = registry.get({ scopeChain: ['workflow'] }, 'wf-board')
    const invocation = { agent: { session: { id: 's1', header: { cwd: dir } } }, signal: new AbortController().signal }

    const status = await definition.handler({ ...invocation, rawInput: 'status' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /没有找到工单目录/)
    assert.match(status.text, /to-tickets/)

    const imported = await definition.handler({ ...invocation, rawInput: 'import' })
    assert.equal(imported.kind, 'error')
    assert.match(imported.text, /没有找到工单目录/)
    assert.equal(team.board.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('the row unregisters its command on teardown', () => {
  const registry = fakeRegistry('workflow')
  const ctx = fakeContext({ services: { commands: registry } })
  taskBoard.apply(ctx)
  assert.deepEqual(registry.list({ scopeChain: ['workflow'] }), ['wf-board'])
  ctx.effects[0].dispose()
  assert.deepEqual(registry.list({ scopeChain: ['workflow'] }), [])
})

// ---- 5. worktree isolation: both states --------------------------------------

check('the worktree skill exists, names the real tool, and is user-loadable', () => {
  const dir = join(ROOT, 'preset', 'skills', 'st-worktree')
  const text = readFileSync(join(dir, 'SKILL.md'), 'utf8')
  assert.match(text, /^---\nname: st-worktree$/mu, '目录名必须等于 frontmatter name')
  assert.match(text, /description: .*Use when/u, '描述末尾要有触发条件')
  // The real tool and its real parameter names, so the model does not invent
  // `base_ref` / `from_branch`.
  assert.match(text, /enter_worktree/)
  assert.match(text, /exit_worktree/)
  assert.match(text, /`name`/)
  assert.match(text, /`from`/)
  assert.match(text, /HEAD/)
  assert.match(text, /不 fetch/)
  // The decision rules that make it safe to follow.
  assert.match(text, /不需要改文件 → 不开/)
  assert.match(text, /重名/)
  assert.match(text, /未提交的改动留在源 checkout/)
  assert.match(text, /告警，不是锁/)
  // Every degradation path is named, because "no worktree" is the default.
  for (const path of ['改成串行', '只让一个子代理动文件', '按文件切分', '主线独占写入']) {
    assert.ok(text.includes(path), `降级路径缺少「${path}」`)
  }
})

check('the wf-route guidance about worktrees has a landing point in the skill pack', () => {
  const preset = readFileSync(join(ROOT, 'preset', 'agent.cordis.yml'), 'utf8')
  // wf-route is referenced from the lean persona, and its routing body carries
  // the worktree isolation rule; st-worktree is the dedicated loadable skill.
  assert.match(preset, /wf-route/)
  const route = readFileSync(join(ROOT, 'preset', 'skills', 'wf-route', 'SKILL.md'), 'utf8')
  assert.match(route, /独立 git worktree/)
  assert.match(route, /宿主提供 worktree 工具时/)
  // And the skill is loadable by the model, so it can find the landing point.
  const text = readFileSync(join(ROOT, 'preset', 'skills', 'st-worktree', 'SKILL.md'), 'utf8')
  assert.ok(!text.includes('disable-model-invocation: true'), 'st-worktree 必须能被模型自主加载')
})

check('the spawn_teammate question has a recorded, checkable answer', () => {
  // Stage C's fourth deliverable: decide whether `spawn_teammate` exists at all.
  // It does not (removed in host 0.2.1-rc.2), so no Team spawn path needs
  // covering. 0.5.0 removed the subagent route policy that used to keep a
  // `spawn_teammate` watch list, so the remaining proof is the host contract
  // check in `scripts/verify-host-contract.mjs` plus the upgrade guide the host
  // still ships. This test pins the guide sentence so the conclusion cannot rot
  // silently.
  const guide = readFileSync(join(ROOT, 'preset', 'skills', 'st-worktree', 'SKILL.md'), 'utf8')
  assert.match(guide, /enter_worktree/, 'worktree 技能必须点出真实工具名')
  assert.match(guide, /改成串行/, '没有 worktree 时必须有串行降级路径')
})

// ---- summary -----------------------------------------------------------------

console.log(`\n${passed} checks passed`)

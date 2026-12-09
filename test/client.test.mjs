#!/usr/bin/env node
/**
 * Client-half smoke, run in Node.
 *
 * The headless host smoke has no DOM and no web bundle, so the client can
 * never be loaded there. This file is the substitute: it executes the real
 * `client/client.js` through a stub `window.__ModuleLoader__`, materializes the
 * factory with a stub `require('react')` and a fake host context, and then
 * renders every registered component.
 *
 * What it can prove:
 *   - the wrapper shape and the five slot registrations;
 *   - the preset gate (a non-workflow session renders nothing at all);
 *   - that the status bar, the tier chip, the evidence card, the command row
 *     and the assistant actions render and send the right `/wf-*` commands;
 *   - that a missing host snapshot removes exactly one line and nothing else;
 *   - that nothing leaks (retains are released, poll timers are cleared).
 *
 * What it cannot prove — and does not claim to: how any of this looks in a real
 * browser. That is the manual checklist in the README.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = join(ROOT, 'client', 'client.js')
const SOURCE = readFileSync(BUNDLE, 'utf8')

let passed = 0
const failures = []

function ok(condition, label) {
  if (condition) {
    passed += 1
    console.log(`  ok   ${label}`)
  } else {
    failures.push(label)
    console.log(`  FAIL ${label}`)
  }
}

function eq(actual, expected, label) {
  const same = Object.is(actual, expected)
  ok(same, same ? label : `${label}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`)
}

function section(title) {
  console.log(`\n[${title}]`)
}

/* ─────────────────────────── fake DOM ─────────────────────────── */

function createDocument() {
  const head = { children: [], appendChild(node) { this.children.push(node); return node } }
  const document = {
    head,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        attributes: {},
        textContent: '',
        setAttribute(name, value) { this.attributes[name] = String(value) },
      }
    },
    querySelector(selector) {
      const match = /\[data-plugin-css="([^"]+)"\]/.exec(selector)
      if (match === null) return null
      return head.children.find(node => node.attributes['data-plugin-css'] === match[1]) ?? null
    },
  }
  return document
}

function depsChanged(previous, next) {
  if (previous === undefined || next === undefined) return true
  if (previous.length !== next.length) return true
  for (let i = 0; i < previous.length; i += 1) if (!Object.is(previous[i], next[i])) return true
  return false
}

/**
 * A hook runtime just rich enough for this client: state survives re-renders,
 * effects run after a render and clean up on unmount, and `createElement` is
 * recorded as a plain tree so assertions can read text and fire handlers.
 *
 * Every hook call is also appended to `instance.hookCalls`, because React
 * identifies hooks by CALL ORDER and the bug this file pins (React #310) is
 * exactly a render whose hook count differs from the previous one. Recording
 * the sequence is what lets a test compare two renders directly.
 */
function createReactStub() {
  const elements = []
  let current = null

  const record = name => {
    if (current !== null) current.hookCalls.push(name)
  }

  function createElement(type, props, ...children) {
    const flat = []
    const push = child => {
      if (Array.isArray(child)) child.forEach(push)
      else flat.push(child)
    }
    children.forEach(push)
    const element = { type, props: props ?? {}, children: flat }
    elements.push(element)
    return element
  }

  function cell() {
    const instance = current
    const index = instance.cursor
    instance.cursor += 1
    if (instance.cells[index] === undefined) instance.cells[index] = {}
    return instance.cells[index]
  }

  const react = {
    createElement,
    elements,
    useState(initial) {
      record('useState')
      const slot = cell()
      if (!('value' in slot)) slot.value = typeof initial === 'function' ? initial() : initial
      const instance = current
      const setter = next => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (Object.is(value, slot.value)) return
        slot.value = value
        instance.dirty = true
      }
      return [slot.value, setter]
    },
    useRef(initial) {
      record('useRef')
      const slot = cell()
      if (slot.ref === undefined) slot.ref = { current: initial }
      return slot.ref
    },
    useMemo(factory, deps) {
      record('useMemo')
      const slot = cell()
      if (!('deps' in slot) || depsChanged(slot.deps, deps)) {
        slot.deps = deps
        slot.value = factory()
      }
      return slot.value
    },
    useCallback(fn, deps) {
      record('useCallback')
      const slot = cell()
      if (!('deps' in slot) || depsChanged(slot.deps, deps)) {
        slot.deps = deps
        slot.fn = fn
      }
      return slot.fn
    },
    useEffect(create, deps) {
      record('useEffect')
      const slot = cell()
      const instance = current
      if (!('deps' in slot) || depsChanged(slot.deps, deps)) {
        slot.deps = deps
        slot.create = create
        slot.pending = true
        if (!instance.effects.includes(slot)) instance.effects.push(slot)
      }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      record('useSyncExternalStore')
      const slot = cell()
      const instance = current
      if (slot.subscribe !== subscribe) {
        if (typeof slot.unsubscribe === 'function') {
          try { slot.unsubscribe() } catch { /* ignore */ }
        }
        slot.subscribe = subscribe
        slot.unsubscribe = subscribe(() => { instance.dirty = true })
      }
      return getSnapshot()
    },
    /** Render one component into a fresh instance and settle its effects. */
    render(Component, props) {
      const instance = {
        Component,
        props: props ?? {},
        cells: [],
        cursor: 0,
        effects: [],
        dirty: false,
        renders: 0,
        hookCalls: [],
        hookSequences: [],
      }
      instance.output = react.rerender(instance)
      return instance
    },
    rerender(instance) {
      instance.cursor = 0
      instance.dirty = false
      instance.renders += 1
      instance.hookCalls = []
      const previous = current
      current = instance
      let output
      try {
        output = instance.Component(instance.props)
      } finally {
        current = previous
      }
      // One entry per render: the exact hook call sequence React would compare.
      instance.hookSequences.push([...instance.hookCalls])
      for (const effect of instance.effects) {
        if (effect.pending !== true) continue
        effect.pending = false
        if (typeof effect.cleanup === 'function') {
          try { effect.cleanup() } catch { /* ignore */ }
          effect.cleanup = undefined
        }
        const result = effect.create()
        if (typeof result === 'function') effect.cleanup = result
      }
      return output
    },
    /** Run every effect cleanup and every store unsubscribe, as an unmount would. */
    unmount(instance) {
      for (const cell of instance.cells) {
        if (cell !== null && typeof cell === 'object' && typeof cell.unsubscribe === 'function') {
          try { cell.unsubscribe() } catch { /* ignore */ }
          cell.unsubscribe = undefined
        }
      }
      for (const effect of instance.effects) {
        if (typeof effect.cleanup === 'function') {
          try { effect.cleanup() } catch { /* ignore */ }
          effect.cleanup = undefined
        }
      }
    },
  }
  return react
}

/* ─────────────────────────── tree helpers ─────────────────────────── */

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.children !== undefined) return node.children.map(textOf).join('')
  return ''
}

function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    node.forEach(child => findAll(child, predicate, out))
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.children !== undefined) node.children.forEach(child => findAll(child, predicate, out))
  return out
}

function buttonsOf(node) {
  return findAll(node, element => element.type === 'button')
}

/**
 * Parent pointers for every element in a rendered tree, so a test can walk a
 * click from an inner row up to its ancestors the way DOM bubbling does.
 */
function buildParentMap(node, map = new Map(), parent = null) {
  if (node === null || node === undefined || typeof node !== 'object') return map
  if (Array.isArray(node)) {
    node.forEach(child => buildParentMap(child, map, parent))
    return map
  }
  if (node.props !== undefined) map.set(node, parent)
  if (Array.isArray(node.children)) node.children.forEach(child => buildParentMap(child, map, node))
  return map
}

/**
 * Simulate a native `mousedown` / `pointerdown` bubbling from `target` up
 * through the rendered tree to `document`, calling each node's React handler
 * for that phase. Stops the moment a handler calls `event.stopPropagation()`.
 * Only if the event survives to the top is `document.dispatch` called — which
 * is exactly how the host's own `document`-level close listener would fire.
 */
function simulateBubble(document, parents, target, type) {
  const handlerKey = type === 'pointerdown' ? 'onPointerDown' : 'onMouseDown'
  const event = {
    type,
    target,
    stopped: false,
    hostReceived: false,
    stopPropagation() { this.stopped = true },
    preventDefault() { this.defaultPrevented = true },
  }
  let node = target
  while (node !== null && node !== undefined) {
    const handler = node.props && node.props[handlerKey]
    if (typeof handler === 'function') {
      handler(event)
      if (event.stopped) break
    }
    node = parents.get(node) ?? null
  }
  if (!event.stopped) document.dispatch(type, event)
  return event
}

/* ─────────────────────────── fake host ─────────────────────────── */

const WORKFLOW_EVENTS = [
  { type: 'agent-preset/selected', seq: 1, data: { agentPreset: 'workflow' } },
  { type: 'turn/start', seq: 2, data: { turn: 1 } },
  { type: 'user/message', seq: 3, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '修一下这个 bug' }] } },
  { type: 'tool/call', seq: 4, data: { turn: 1, callId: 'c1', name: 'edit', arguments: JSON.stringify({ file_path: 'src/a.js' }) } },
  { type: 'tool/result', seq: 5, data: { turn: 1, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'edited' }] } } },
  { type: 'tool/call', seq: 6, data: { turn: 1, callId: 'c2', name: 'ops_bash', arguments: JSON.stringify({ command: 'npm test' }) } },
  {
    type: 'tool/result',
    seq: 7,
    data: {
      turn: 1,
      message: { toolCallId: 'c2', content: [{ type: 'text', text: 'all green' }] },
      meta: { opsShell: { exitCode: 0 } },
    },
  },
  { type: 'assistant/message', seq: 8, data: { turn: 1, content: [{ type: 'text', text: '本轮按标准档处理，改动已验证。' }] } },
  { type: 'turn/end', seq: 9, data: { turn: 1 } },
  { type: 'turn/start', seq: 10, data: { turn: 2 } },
  { type: 'user/message', seq: 11, data: { source: { kind: 'workflow-turn-guard' }, content: [{ type: 'text', text: 'workflow 检查点 — …' }] } },
  { type: 'tool/call', seq: 12, data: { turn: 2, callId: 'c3', name: 'write', arguments: JSON.stringify({ file_path: 'docs/x.md' }) } },
  { type: 'tool/result', seq: 13, data: { turn: 2, message: { toolCallId: 'c3', content: [{ type: 'text', text: 'written' }] } } },
  { type: 'turn/end', seq: 14, data: { turn: 2 } },
]

const STANDARD_EVENTS = [
  { type: 'agent-preset/selected', seq: 1, data: { agentPreset: 'standard' } },
  { type: 'turn/start', seq: 2, data: { turn: 1 } },
  { type: 'tool/call', seq: 3, data: { turn: 1, callId: 'c1', name: 'edit', arguments: JSON.stringify({ file_path: 'src/a.js' }) } },
  { type: 'tool/result', seq: 4, data: { turn: 1, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'edited' }] } } },
]

function toEntries(events) {
  return events.map(event => ({ type: 'event', event }))
}

function createBinding(events) {
  const commands = []
  const listeners = new Set()
  let snapshot = { entries: toEntries(events), hasMore: false, revision: 1 }
  return {
    commands,
    session: {
      command(line) {
        commands.push(line)
        return Promise.resolve({ ok: true, value: { matched: true } })
      },
    },
    eventSource: {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    publish(next) {
      snapshot = { entries: toEntries(next), hasMore: false, revision: snapshot.revision + 1 }
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

function createHost(options = {}) {
  const registered = []
  const injected = []
  const retained = []
  const released = []
  const binding = options.binding ?? null
  const sessions = {
    binding(id) {
      return options.borrowed === false ? undefined : binding
    },
    retain(id, opts) {
      if (options.retainThrows === true) throw new Error('no scope')
      if (binding === null) throw new Error('no binding')
      retained.push({ id, source: opts && opts.source })
      return {
        sessionId: id,
        binding,
        ready: Promise.resolve(binding),
        release() { released.push(id) },
      }
    },
  }
  const ctx = {
    slots: {
      inject(name, callback) {
        injected.push(name)
        return callback()
      },
      register(opts, Component) {
        registered.push({ opts, Component })
        return { dispose() {} }
      },
    },
    sessions,
    get(name) {
      if (name === 'sessions') return sessions
      return undefined
    },
  }
  return { ctx, registered, injected, retained, released, sessions }
}

/* ─────────────────────────── load the real bundle ─────────────────────────── */

function loadBundle(options = {}) {
  const document = options.document ?? createDocument()
  const intervals = []
  let registration = null
  const window = {
    __ModuleLoader__: {
      load(entry) { registration = entry },
    },
  }
  const fetchStub = options.fetch ?? (() => Promise.reject(new Error('no route')))
  const run = new Function('window', 'document', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', SOURCE)
  run(
    window,
    document,
    options.console ?? console,
    setTimeout,
    clearTimeout,
    (fn, ms) => { intervals.push({ fn, ms }); return intervals.length },
    id => { if (intervals[id - 1] !== undefined) intervals[id - 1] = null },
    fetchStub,
  )
  if (registration === null) throw new Error('bundle 没有调用 window.__ModuleLoader__.load()')
  const react = createReactStub()
  // The only module the client may require is `react` (the host seed table).
  // Anything else is a build-chain leak and must fail here, loudly.
  const plugin = registration.factory(specifier => {
    if (specifier === 'react') return react
    throw new Error(`测试台没有为 require(${JSON.stringify(specifier)}) 准备桩件`)
  })
  return { registration, plugin, react, document, intervals, window }
}

async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

/** Render until the instance stops asking for a re-render. */
async function renderSettled(react, Component, props) {
  const instance = react.render(Component, props)
  for (let i = 0; i < 6 && instance.dirty; i += 1) {
    await settle()
    instance.output = react.rerender(instance)
  }
  await settle()
  if (instance.dirty) instance.output = react.rerender(instance)
  return instance
}

/* ══════════════════════════════════════════════════════════════════════ */

section('1. 包装形状与接线')
const bundle = loadBundle()
const { plugin, react } = bundle
{
  eq(bundle.registration.id, 'dsh-oh-my-workflow', '[1] 注册 id 等于包名')
  eq(plugin.name, 'oh-my-workflow-client', '[1] 插件名')
  eq(Array.isArray(plugin.inject) && plugin.inject.includes('slots'), true, '[1] inject 声明了 slots（客户端服务名）')
  eq(typeof plugin.apply, 'function', '[1] 导出 apply')
  eq(bundle.document.head.children.length, 0, '[1] 物化 factory 不注入样式（副作用都在 apply 里）')

  const host = createHost({ binding: createBinding(WORKFLOW_EVENTS) })
  plugin.apply(host.ctx)
  eq(bundle.document.head.children.length, 1, '[1] apply 注入一份样式')
  plugin.__internals.installStyles()
  eq(bundle.document.head.children.length, 1, '[1] 重复安装样式是幂等的')

  const bySlot = new Map()
  for (const entry of host.registered) {
    const list = bySlot.get(entry.opts.name) ?? []
    list.push(entry)
    bySlot.set(entry.opts.name, list)
  }
  eq(host.registered.length, 16, '[1] 共注册 16 个条目（4 个具名 slot + 12 个 commandview）')
  eq(bySlot.get('conversation.composer.dock')?.length, 1, '[1] 注册了 conversation.composer.dock')
  eq(bySlot.get('conversation.input.left')?.length, 1, '[1] 注册了 conversation.input.left')
  eq(bySlot.get('conversation.input.model.options') === undefined, true,
    '[1] 不注册 conversation.input.model.options（子代理模型已移交 dsh-subagent-models）')
  eq(bySlot.get('conversation.input.right') === undefined, true,
    '[1] 不注册 conversation.input.right（子代理入口随功能一起移除）')
  eq(bySlot.get('conversation.chat.turnTail')?.length, 1, '[1] turnTail 只有证据卡')
  eq((bySlot.get('conversation.chat.turnTail') ?? [])[0].opts.id, 'oh-my-workflow.turn-evidence', '[1] turnTail 的唯一 id 是证据卡')
  eq(bySlot.get('conversation.chat.assistant-actions')?.length, 1, '[1] 注册了 conversation.chat.assistant-actions')
  const commandKeys = (bySlot.get('conversation.chat.commandview') ?? []).map(entry => entry.opts.key).sort()
  eq(commandKeys.join(','), [...plugin.__internals.COMMAND_NAMES].sort().join(','), '[1] commandview 按 12 个命令名 keyed')
  eq(bySlot.get('conversation.composer.dock')[0].opts.id, 'oh-my-workflow.dock', '[1] dock 用自己的 id（不覆盖官方条目）')
  // Every remaining entry uses an id of its own: reusing a shipped id would
  // REPLACE that official entry instead of sitting beside it.
  eq(bySlot.get('conversation.composer.dock')[0].opts.id, 'oh-my-workflow.dock',
    '[1] 状态条用自己的 id（不覆盖官方条目）')
  ok(host.registered.every(entry => entry.opts.priority === undefined), '[1] slot 条目没有传 priority（宿主自动分配）')
  eq(new Set(host.injected).size, 5, '[1] 只对 5 个 slot 调 slots.inject')
}

section('2. 纯函数：预设判定、档位、证据')
{
  const internals = plugin.__internals
  eq(internals.presetOf(WORKFLOW_EVENTS), 'workflow', '[2] 从 agent-preset/selected 读出预设')
  eq(internals.presetOf(STANDARD_EVENTS), 'standard', '[2] 非 workflow 预设如实读出')
  eq(internals.presetOf([]), null, '[2] 没有事件时判定不出来（返回 null，不猜）')
  eq(internals.isWorkflowSession(WORKFLOW_EVENTS), true, '[2] workflow 会话判定为真')
  eq(internals.isWorkflowSession(STANDARD_EVENTS), false, '[2] standard 会话判定为假')
  eq(internals.latestTurn(WORKFLOW_EVENTS), 2, '[2] 最新轮次为 2')
  eq(internals.latestTurn([]), null, '[2] 空窗口没有轮次')

  const first = internals.summarizeTurn(WORKFLOW_EVENTS, 1)
  eq(first.mutationCount, 1, '[2] 第 1 轮 1 处改动')
  eq(first.mutatedFiles.join(','), 'src/a.js', '[2] 改动文件来自工具参数')
  eq(first.verified === null ? null : first.verified.command, 'npm test', '[2] 最后一次强验证命令是 npm test')
  eq(first.verified === null ? null : first.verified.exitCode, 0, '[2] 强验证退出码 0')
  eq(first.guardSteers, 0, '[2] 第 1 轮没有守卫打回')
  eq(first.documentationOnly, false, '[2] src/a.js 不是纯文档改动')

  const second = internals.summarizeTurn(WORKFLOW_EVENTS, 2)
  eq(second.guardSteers, 1, '[2] 第 2 轮有 1 次守卫打回')
  eq(second.verified, null, '[2] 第 2 轮没有强验证')
  eq(second.documentationOnly, true, '[2] docs/x.md 属于纯文档改动')

  eq(internals.classifyCommand('npm test', []).strong, true, '[2] npm test 是强验证')
  eq(internals.classifyCommand('echo hi', []).strong, false, '[2] echo 不是强验证')
  eq(internals.classifyCommand('node ./src/a.js', ['src/a.js']).strong, true, '[2] 跑被改文件算强验证')
  eq(internals.classifyCommand('node ./src/b.js', ['src/a.js']).strong, false, '[2] 跑无关文件不算')

  eq(internals.tierOf(WORKFLOW_EVENTS)?.id, 'standard', '[2] 档位从模型自述解析')
  eq(internals.tierOf(WORKFLOW_EVENTS)?.source, 'model', '[2] 来源标注为模型自述')
  const withCommand = [
    ...WORKFLOW_EVENTS,
    { type: 'command/run', seq: 20, data: { name: 'wf-route', rawInput: ' 深入 ' } },
  ]
  eq(internals.tierOf(withCommand)?.id, 'deep', '[2] /wf-route 的参数优先于模型自述')
  eq(internals.tierOf(withCommand)?.source, 'command', '[2] 来源标注为命令请求')
  eq(internals.tierOf(STANDARD_EVENTS), null, '[2] 没有声明时档位为 null（不猜）')

  eq(internals.eventChain(WORKFLOW_EVENTS).steers, 1, '[2] 事件链：人工消息之后的 1 次打回')
  const afterHuman = [
    ...WORKFLOW_EVENTS,
    { type: 'user/message', seq: 30, data: { source: { kind: 'user' } } },
  ]
  eq(internals.eventChain(afterHuman).steers, 0, '[2] 人工消息把事件链清零')

  const degraded = internals.deriveView(WORKFLOW_EVENTS, null)
  eq(degraded.chain, null, '[2] 没有宿主快照时不显示 steer 链（不报错）')
  const hosted = internals.deriveView(WORKFLOW_EVENTS, {
    workflow: true,
    chain: { steers: 2, capped: true, lastRule: 'evidence', limit: 4 },
    options: { maxSteersPerChain: 4 },
    telemetry: { decisions: 3 },
  })
  eq(hosted.chain?.steers, 2, '[2] 有宿主快照时显示链长度')
  eq(hosted.chain?.capped, true, '[2] 有宿主快照时显示封顶')
  eq(hosted.options?.maxSteersPerChain, 4, '[2] 生效选项透传')
  const foreign = internals.deriveView(STANDARD_EVENTS, { workflow: true, chain: { steers: 9 } })
  eq(foreign.chain, null, '[2] 非 workflow 会话即使快照声称 workflow 也不采信')
}

section('3. 宿主快照读取与降级')
{
  const internals = plugin.__internals
  eq(await internals.fetchSnapshot('s1'), null, '[3] 路由不存在时降级为 null')
  const failing = loadBundle({ fetch: () => Promise.resolve({ ok: false, status: 404, json: async () => ({}) }) })
  eq(await failing.plugin.__internals.fetchSnapshot('s1'), null, '[3] HTTP 失败降级为 null')
  const malformed = loadBundle({ fetch: () => Promise.resolve({ ok: true, json: async () => ({ ok: true }) }) })
  eq(await malformed.plugin.__internals.fetchSnapshot('s1'), null, '[3] 响应缺 value 时降级为 null')
  const good = loadBundle({
    fetch: (route, init) => {
      good.request = { route, init }
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, value: { workflow: true, chain: { steers: 1 } } }) })
    },
  })
  const value = await good.plugin.__internals.fetchSnapshot('s1')
  eq(value?.chain?.steers, 1, '[3] 成功时返回快照值')
  eq(good.request.route, 'api/oh-my-workflow.snapshot', '[3] 请求走文档相对路由')
  eq(good.request.init.method, 'POST', '[3] 用 POST')
  eq(JSON.parse(good.request.init.body).sessionId, 's1', '[3] 请求体带 sessionId')
  eq(JSON.parse(good.request.init.body).telemetry, false, '[3] 界面不显示遥测，所以轮询不读遥测文件')
}

section('4. 组件渲染：workflow 会话')
{
  const binding = createBinding(WORKFLOW_EVENTS)
  const host = createHost({ binding })
  plugin.apply(host.ctx)
  const entries = new Map()
  for (const entry of host.registered) {
    // `turnTail` keys on slot + id (there can be more than one); everything else
    // keeps the plain slot key.
    const key = entry.opts.name === 'conversation.chat.commandview'
      ? `command:${entry.opts.key}`
      : (entry.opts.name === 'conversation.chat.turnTail' ? `turnTail:${entry.opts.id}` : entry.opts.name)
    entries.set(key, entry.Component)
  }
  const evidenceCard = entries.get('turnTail:oh-my-workflow.turn-evidence')
  ok(evidenceCard !== undefined, '[4] 证据卡能取到')

  const dock = await renderSettled(react, entries.get('conversation.composer.dock'), { sessionId: 's1' })
  const dockText = textOf(dock.output)
  ok(dock.output !== null, '[4] 状态条在 workflow 会话渲染')
  ok(dockText.includes('档位：标准（模型自述）'), `[4] 状态条显示档位与其来源（实际：${dockText}）`)
  ok(dockText.includes('第 2 轮'), '[4] 状态条显示最新轮次')
  ok(dockText.includes('改动 1 处'), '[4] 状态条显示本轮改动')
  ok(dockText.includes('强验证：无'), '[4] 本轮无强验证时如实显示')
  ok(dockText.includes('守卫打回 ×1'), '[4] 状态条显示守卫打回次数')
  ok(!dockText.includes('steer 链'), '[4] 没有宿主快照时不显示 steer 链那一项')
  const verifyButton = buttonsOf(dock.output).find(button => textOf(button) === '补验证')
  ok(verifyButton !== undefined, '[4] 状态条有「补验证」按钮')
  verifyButton.props.onClick()
  eq(binding.commands.join(','), '/wf-verify', '[4] 「补验证」执行 /wf-verify')

  const chip = await renderSettled(react, entries.get('conversation.input.left'), { sessionId: 's1' })
  const chipButtons = buttonsOf(chip.output)
  eq(chipButtons.length, 3, '[4] 档位芯片有 3 个档位')
  ok(chipButtons.every(button => String(button.props.title).includes('不能强制')), '[4] 每个档位按钮都写明不能强制模型')
  chipButtons[0].props.onClick()
  chipButtons[1].props.onClick()
  chipButtons[2].props.onClick()
  eq(binding.commands.slice(1).join(','), '/wf-route 快速,/wf-route 标准,/wf-route 深入', '[4] 档位芯片只下发 /wf-route 指令')

  const card = await renderSettled(react, evidenceCard, { sessionId: 's1', turn: { turn: 1 } })
  const cardText = textOf(card.output)
  ok(card.output !== null, '[4] 证据卡在有事实的轮次渲染')
  ok(cardText.includes('本轮改动 1 处') && cardText.includes('src/a.js'), '[4] 证据卡列出改动文件')
  ok(cardText.includes('npm test') && cardText.includes('退出码 0'), '[4] 证据卡显示最后一次强验证命令与退出码')
  ok(cardText.includes('守卫未打回'), '[4] 证据卡显示守卫状态')
  const emptyCard = await renderSettled(react, evidenceCard, { sessionId: 's1', turn: { turn: 99 } })
  eq(emptyCard.output, null, '[4] 没有事件的轮次不渲染证据卡')

  const actions = await renderSettled(react, entries.get('conversation.chat.assistant-actions'), { sessionId: 's1', messageId: 'm1' })
  const actionButtons = buttonsOf(actions.output)
  eq(actionButtons.map(button => textOf(button)).join(','), '转为工单,交接', '[4] 助手动作有「转为工单」「交接」')
  actionButtons[0].props.onClick()
  actionButtons[1].props.onClick()
  eq(binding.commands.slice(4).join(','), '/wf-tickets,/wf-handoff', '[4] 两个动作分别执行 /wf-tickets 与 /wf-handoff')

  const commandRow = await renderSettled(react, entries.get('command:wf-verify'), {
    sessionId: 's1',
    node: { kind: 'command', seq: 3, name: 'wf-verify', args: ' 改动 ', outcome: { kind: 'success', text: '已加载技能 st-verify-loop 并注入会话' } },
  })
  const rowText = textOf(commandRow.output)
  ok(rowText.includes('/wf-verify'), '[4] 命令行显示命令名')
  ok(rowText.includes('改动'), '[4] 命令行显示参数')
  ok(rowText.includes('完成'), '[4] 命令行显示结果状态')
  ok(rowText.includes('已加载技能'), '[4] 命令行显示结果文本')
  const foreignRow = await renderSettled(react, entries.get('command:wf-verify'), {
    sessionId: 's1',
    node: { kind: 'command', seq: 4, name: 'team', args: null, outcome: null },
  })
  eq(foreignRow.output, null, '[4] 非 wf-* 命令行不渲染（不抢官方条目）')
  const brokenRow = await renderSettled(react, entries.get('command:wf-status'), { sessionId: 's1' })
  eq(brokenRow.output, null, '[4] 缺 node 时不渲染')

  // A second, independent render of the same events must say the same thing:
  // nothing is accumulated in client memory.
  const secondBinding = createBinding(WORKFLOW_EVENTS)
  const secondHost = createHost({ binding: secondBinding })
  plugin.apply(secondHost.ctx)
  const secondDock = await renderSettled(react, secondHost.registered[0].Component, { sessionId: 's1' })
  eq(textOf(secondDock.output), dockText, '[4] 同一批事件重新渲染得到同样的状态（UI 不是唯一真相）')
}

section('5. 闸门：非 workflow 会话一律不渲染')
{
  const host = createHost({ binding: createBinding(STANDARD_EVENTS) })
  plugin.apply(host.ctx)
  for (const entry of host.registered) {
    const props = entry.opts.name === 'conversation.chat.turnTail'
      ? { sessionId: 's2', turn: { turn: 1 } }
      : { sessionId: 's2', node: { name: 'wf-verify', args: null, outcome: null } }
    const instance = await renderSettled(react, entry.Component, props)
    eq(instance.output, null, `[5] standard 会话不渲染 ${entry.opts.name}${entry.opts.key === undefined ? '' : `（${entry.opts.key}）`}`)
  }

  const unknown = createHost({ binding: createBinding([{ type: 'turn/start', seq: 1, data: { turn: 1 } }]) })
  plugin.apply(unknown.ctx)
  const unknownDock = await renderSettled(react, unknown.registered[0].Component, { sessionId: 's3' })
  eq(unknownDock.output, null, '[5] 判不出预设时不渲染（不猜）')
  const unknownRow = await renderSettled(
    react,
    unknown.registered.find(entry => entry.opts.key === 'wf-verify').Component,
    { sessionId: 's3', node: { name: 'wf-verify', args: null, outcome: { kind: 'success', text: 'ok' } } },
  )
  ok(unknownRow.output !== null, '[5] 窗口里没有预设事件时，wf-* 命令行仍渲染（命令名本身就是凭证）')

  const noBinding = createHost({ binding: null, borrowed: false, retainThrows: true })
  plugin.apply(noBinding.ctx)
  const noBindingDock = await renderSettled(react, noBinding.registered[0].Component, { sessionId: 's4' })
  eq(noBindingDock.output, null, '[5] 拿不到会话绑定时不渲染')

  const noSessions = { registered: [] }
  const noSessionsCtx = {
    slots: {
      inject: (name, callback) => callback(),
      register: (opts, Component) => { noSessions.registered.push({ opts, Component }); return { dispose() {} } },
    },
    get: () => undefined,
  }
  plugin.apply(noSessionsCtx)
  const noSessionsDock = await renderSettled(react, noSessions.registered[0].Component, { sessionId: 's5' })
  eq(noSessionsDock.output, null, '[5] 宿主没有 sessions 服务时不渲染')

  // The two failure paths below log through the bundle's `console`; a silent
  // one keeps the expected errors out of this report.
  const quiet = loadBundle({ console: { error() {}, warn() {}, log() {} } })
  let threw = false
  try {
    quiet.plugin.apply({ slots: { inject: () => { throw new Error('slot not declared') }, register: () => ({}) } })
  } catch {
    threw = true
  }
  eq(threw, false, '[5] slot 注册失败不抛错（只少那一项）')

  let noSlotsThrew = false
  try {
    quiet.plugin.apply({})
  } catch {
    noSlotsThrew = true
  }
  eq(noSlotsThrew, false, '[5] 宿主没有 slots 服务时 apply 不抛错')
}

section('6. 宿主快照存在时的状态条 + 资源释放')
{
  const snapshot = {
    workflow: true,
    chain: { steers: 2, capped: true, lastRule: 'evidence', limit: 4 },
    options: { maxSteersPerChain: 4, evidence: true },
    telemetry: { decisions: 7, steers: 3 },
  }
  const hosted = loadBundle({
    fetch: () => Promise.resolve({ ok: true, json: async () => ({ ok: true, value: snapshot }) }),
  })
  const binding = createBinding(WORKFLOW_EVENTS)
  const host = createHost({ binding, borrowed: false })
  hosted.plugin.apply(host.ctx)
  const dock = await renderSettled(hosted.react, host.registered[0].Component, { sessionId: 's1' })
  const text = textOf(dock.output)
  ok(text.includes('steer 链 2/4'), `[6] 状态条显示宿主 steer 链（实际：${text}）`)
  ok(text.includes('已封顶'), '[6] 状态条显示链已封顶')
  eq(host.retained.length, 1, '[6] 会话未被借用时自己 retain 一次')
  eq(host.retained[0].source, 'oh-my-workflow', '[6] retain 带自己的来源标签')
  ok(hosted.intervals.length >= 1, '[6] 状态条注册了快照轮询定时器')
  hosted.react.unmount(dock)
  eq(host.released.join(','), 's1', '[6] 卸载时释放 retain')
  ok(hosted.intervals.every(entry => entry === null || entry === undefined), '[6] 卸载时清掉轮询定时器')
  eq(binding.listenerCount(), 0, '[6] 卸载时退订事件窗口')
}

section('7. 宿主支持行：快照路由')
{
  const support = await import('../preset/client-support.mjs')
  eq(support.name, 'workflow-client-support', '[7] 宿主行名')
  eq(support.SNAPSHOT_PATH, '/api/oh-my-workflow.snapshot', '[7] 注册绝对路径')
  eq(support.SNAPSHOT_ROUTE, 'api/oh-my-workflow.snapshot', '[7] 浏览器侧文档相对路径')

  const session = {
    header: { agentPreset: 'workflow', cwd: '/tmp/project' },
    snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'workflow' } }],
  }
  const guardState = {
    peek: id => (id === 's1'
      ? { chain: { steers: 2, capped: true, lastRule: 'evidence', lastTurn: 3 }, options: { maxSteersPerChain: 4, evidence: true } }
      : undefined),
  }
  const ctx = { get: name => (name === 'agents' ? { get: id => (id === 's1' ? { session } : undefined) } : undefined) }
  const snapshot = await support.buildSnapshot(ctx, 's1', {
    guardState,
    now: () => '2026-12-04T00:00:00.000Z',
    resolveTelemetrySources: async () => ({ paths: [] }),
    readTelemetry: async () => ({ records: [] }),
  })
  eq(snapshot.workflow, true, '[7] workflow 会话返回 workflow: true')
  eq(snapshot.chain?.steers, 2, '[7] 快照带 steer 链长度')
  eq(snapshot.chain?.capped, true, '[7] 快照带封顶标记')
  eq(snapshot.chain?.limit, 4, '[7] 封顶上限来自生效选项')
  eq(snapshot.options?.evidence, true, '[7] 快照带生效选项')
  eq(snapshot.telemetry?.decisions, 0, '[7] 空遥测目录也有汇总（不报错）')

  const eventOnly = { header: {}, snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'workflow' } }] }
  const eventCtx = { get: name => (name === 'sessions' ? { get: () => eventOnly } : undefined) }
  eq((await support.buildSnapshot(eventCtx, 's1', { guardState })).workflow, true, '[7] header 没有预设时退回 durable 事件')

  // ── 预设判定顺序：事件优先，header 兜底（0.5.0 真实故障回归）─────────────
  // `header.agentPreset` 是会话创建时的初始预设；用户切预设只追加一条
  // `agent-preset/selected` 事件，宿主不会回写 header。header 优先会让宿主侧
  // 把已切到 workflow 的会话判成 `ops-ptc`，而客户端（只读事件）判定正确 ——
  // 这就是 UI 控件与宿主判定不一致的根因。
  const switched = {
    header: { agentPreset: 'ops-ptc', cwd: '/tmp/project' },
    snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'workflow' } }],
  }
  eq(support.presetOfSession(switched), 'workflow', '[7] header 与事件冲突时以事件为准（切换后的当前预设）')
  const switchedCtx = { get: name => (name === 'sessions' ? { get: () => switched } : undefined) }
  const switchedSnapshot = await support.buildSnapshot(switchedCtx, 's1', { guardState })
  eq(switchedSnapshot.workflow, true, '[7] header=ops-ptc / 事件=workflow 的会话必须按 workflow 放行')
  eq(switchedSnapshot.preset, 'workflow', '[7] 快照回显的预设来自事件，不是 header')
  eq(switchedSnapshot.reason, null, '[7] 放行后不再有 not-workflow-preset 原因')

  eq(
    support.presetOfSession({ header: { agentPreset: 'workflow' }, snapshotEvents: () => [] }),
    'workflow',
    '[7] 事件为空时用 header 兜底（会话从未切换过）',
  )
  eq(
    support.presetOfSession({ header: {}, snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'workflow' } }] }),
    'workflow',
    '[7] header 为空时用事件',
  )
  eq(support.presetOfSession({ header: {}, snapshotEvents: () => [] }), null, '[7] 两者都空返回 null，不猜')
  eq(support.presetOfSession({}), null, '[7] 没有 header 也没有事件时返回 null')
  eq(
    support.presetOfSession({
      header: { agentPreset: 'ops-ptc' },
      snapshotEvents: () => [
        { type: 'agent-preset/selected', data: { agentPreset: 'workflow' } },
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'agent-preset/selected', data: { agentPreset: 'standard' } },
      ],
    }),
    'standard',
    '[7] 取最后一条 agent-preset/selected',
  )
  eq(
    support.presetOfSession({ header: { agentPreset: 'workflow' }, snapshotEvents: () => { throw new Error('disposed') } }),
    'workflow',
    '[7] 日志读不到时退回 header，而不是判成未知预设',
  )

  const foreign = { header: { agentPreset: 'standard' } }
  const foreignCtx = { get: name => (name === 'sessions' ? { get: () => foreign } : undefined) }
  const foreignSnapshot = await support.buildSnapshot(foreignCtx, 's1', { guardState })
  eq(foreignSnapshot.workflow, false, '[7] 非 workflow 预设不返回守卫事实')
  eq(foreignSnapshot.chain, null, '[7] 非 workflow 预设的 chain 为 null')
  eq(foreignSnapshot.reason, 'not-workflow-preset', '[7] 原因写明是预设不符')

  const missing = await support.buildSnapshot({ get: () => undefined }, 's1', { guardState })
  eq(missing.workflow, false, '[7] 找不到活会话时不返回守卫事实')
  eq(missing.reason, 'no-live-session', '[7] 原因写明没有活会话')

  const unreadable = await support.buildSnapshot(ctx, 's1', {
    guardState,
    resolveTelemetrySources: async () => { throw new Error('EACCES') },
  })
  eq(unreadable.telemetry, null, '[7] 遥测读不到时该项为 null（界面少一行，不报错）')

  // The route itself.
  const routes = []
  const routeCtx = {
    get: name => (name === 'connection'
      ? { fetch: { register(route) { routes.push(route); return async () => {} } } }
      : (name === 'agents' ? { get: () => ({ session }) } : undefined)),
    effect(fn) { fn(); return () => {} },
  }
  support.apply(routeCtx)
  eq(routes.length, 1, '[7] apply 只注册一条路由（快照；子代理面板已移除）')
  eq(routes[0].path, '/api/oh-my-workflow.snapshot', '[7] 路由路径正确')
  eq(routes[0].methods.join(','), 'POST', '[7] 只接受 POST')
  eq(routes[0].requestBody, 'buffered', '[7] 请求体 buffered')

  const ok = await routes[0].fetch(new Request('http://host/api/oh-my-workflow.snapshot', {
    method: 'POST',
    body: JSON.stringify({ sessionId: 's1', telemetry: false }),
  }))
  const okBody = await ok.json()
  eq(ok.status, 200, '[7] 正常请求返回 200')
  eq(okBody.ok, true, '[7] 响应体 ok')
  eq(okBody.value.workflow, true, '[7] 响应带快照')
  eq(okBody.value.telemetry, null, '[7] telemetry:false 时不读遥测')

  const withTelemetry = await routes[0].fetch(new Request('http://host/api/oh-my-workflow.snapshot', {
    method: 'POST',
    body: JSON.stringify({ sessionId: 's1', telemetry: true }),
  }))
  const telemetryBody = await withTelemetry.json()
  eq(telemetryBody.value.telemetry === null || typeof telemetryBody.value.telemetry === 'object', true, '[7] telemetry:true 时返回汇总或 null（读不到不报错）')

  const bad = await routes[0].fetch(new Request('http://host/api/oh-my-workflow.snapshot', { method: 'POST', body: 'not json' }))
  eq(bad.status, 400, '[7] 非 JSON 请求体返回 400')
  const empty = await routes[0].fetch(new Request('http://host/api/oh-my-workflow.snapshot', { method: 'POST', body: '{}' }))
  eq(empty.status, 400, '[7] 缺 sessionId 返回 400')

  let noConnectionThrew = false
  try {
    support.apply({ get: () => undefined })
  } catch {
    noConnectionThrew = true
  }
  eq(noConnectionThrew, false, '[7] 宿主没有 connection 服务时 apply 不抛错')
}

section('9. Cordis 注入回归：未声明 sessions 时五个组件不崩溃')
{
  /**
   * A context that behaves like the real one.
   *
   * Cordis proxies every context: reading a service the calling plugin did not
   * declare does **not** answer `undefined`, it throws
   * `cannot get property "<name>" without inject`. `ctx.get(name)` is the
   * inject-free read and answers `undefined` instead. Both halves matter here,
   * because the bug being pinned was a bare `ctx.sessions` outside try/catch
   * that escaped a React render and took out all six surfaces at once.
   *
   * The proxy throws for *every* undeclared property, not just `sessions`, so a
   * future stray `ctx.something` read fails this test instead of a user's UI.
   */
  function createCordisContext({ declared, slots, sessions }) {
    const names = new Set(declared)
    const services = { slots, sessions }
    const base = {
      get(name) {
        return names.has(name) ? services[name] : undefined
      },
    }
    return new Proxy(base, {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined
        if (Object.hasOwn(target, prop)) return target[prop]
        if (names.has(prop)) return services[prop]
        throw new Error(`cannot get property "${prop}" without inject`)
      },
    })
  }

  // The fake must actually be hostile, or every assertion below is vacuous.
  const hostileProbe = createCordisContext({ declared: ['slots'], slots: {}, sessions: null })
  let probeThrew = false
  try { void hostileProbe.sessions } catch { probeThrew = true }
  eq(probeThrew, true, '[9] 假 ctx 忠实复刻 Cordis：未声明时读 ctx.sessions 抛错')
  eq(hostileProbe.get('sessions'), undefined, '[9] 假 ctx 忠实复刻 Cordis：ctx.get 未声明时返回 undefined')

  // -- the declaration itself ------------------------------------------------
  eq(Array.isArray(plugin.inject), true, '[9] inject 是数组')
  eq(plugin.inject.includes('sessions'), true, '[9] inject 声明了 sessions（客户端服务名，崩溃根因）')
  eq(plugin.inject.includes('slots'), true, '[9] inject 仍然声明了 slots')
  eq(plugin.inject.includes('sessions'), true, `[9] inject 实际内容：${JSON.stringify(plugin.inject)}`)

  // -- the read helper never throws ------------------------------------------
  // Wrapped: on the buggy version these calls *throw* (that was the crash), and
  // an uncaught throw would abort this file instead of reporting a FAIL.
  const attempt = fn => {
    try { return { value: fn() } } catch (error) { return { threw: error } }
  }
  const internals = plugin.__internals
  const viaHostile = attempt(() => internals.sessionsOf(hostileProbe))
  eq(viaHostile.threw === undefined, true,
    `[9] sessionsOf 在未声明 sessions 的 ctx 上不抛错（实际：${viaHostile.threw === undefined ? '未抛错' : viaHostile.threw.message}）`)
  eq(viaHostile.value ?? null, null, '[9] sessionsOf 在未声明 sessions 的 ctx 上返回 null')
  eq(attempt(() => internals.sessionsOf(null)).value, null, '[9] sessionsOf(null) 返回 null')
  eq(attempt(() => internals.sessionsOf({})).value, null, '[9] sessionsOf({}) 返回 null')
  const viaServiceOf = attempt(() => internals.serviceOf(hostileProbe, 'sessions'))
  eq(viaServiceOf.threw === undefined, true, '[9] serviceOf 对未声明服务不抛错')
  eq(viaServiceOf.value, undefined, '[9] serviceOf 对未声明服务返回 undefined')

  // -- apply() survives a host that withholds both services -------------------
  let applyThrew = false
  try {
    const hostileHost = createCordisContext({ declared: [], slots: undefined, sessions: undefined })
    plugin.apply(hostileHost)
  } catch {
    applyThrew = true
  }
  eq(applyThrew, false, '[9] 宿主既不声明 slots 也不声明 sessions 时 apply 不抛错')

  // -- the five surfaces -----------------------------------------------------
  const cases = [
    ['conversation.composer.dock', 'DockStatus', { sessionId: 's1' }, true],
    ['conversation.input.left', 'TierChip', { sessionId: 's1' }, true],
    ['conversation.chat.turnTail', 'TurnEvidenceCard', { sessionId: 's1', turn: { turn: 1 } }, true],
    ['conversation.chat.assistant-actions', 'AssistantActions', { sessionId: 's1', messageId: 'm1' }, true],
    [
      'conversation.chat.commandview',
      'CommandRow',
      { sessionId: 's1', node: { kind: 'command', seq: 3, name: 'wf-verify', args: null, outcome: { kind: 'success', text: 'ok' } } },
      // The command row keeps rendering without a session service: the `wf-*`
      // command name is itself the proof of where the row came from.
      false,
    ],
  ]

  const undeclared = createCordisContext({ declared: ['slots'], slots: undefined, sessions: undefined })
  for (const [slot, name, props, expectNull] of cases) {
    let output
    let threw = false
    try {
      const instance = await renderSettled(react, candidate => internals[name](undeclared, candidate), props)
      output = instance.output
    } catch (error) {
      threw = true
      output = error
    }
    eq(threw, false, `[9] 未声明 sessions 时 ${name}（${slot}）不崩溃`)
    if (expectNull) {
      eq(output, null, `[9] 未声明 sessions 时 ${name} 降级为不渲染（null）`)
    } else {
      ok(output !== null, `[9] 未声明 sessions 时 ${name} 仍渲染（命令名本身就是凭证）`)
    }
  }

  // -- and the same five still work on a healthy context ---------------------
  const healthyHost = createHost({ binding: createBinding(WORKFLOW_EVENTS) })
  const healthy = createCordisContext({
    declared: ['slots', 'sessions'],
    slots: healthyHost.ctx.slots,
    sessions: healthyHost.ctx.sessions,
  })
  for (const [slot, name, props] of cases) {
    const instance = await renderSettled(react, candidate => internals[name](healthy, candidate), props)
    ok(instance.output !== null, `[9] 正常 ctx 下 ${name}（${slot}）仍然渲染`)
  }

  // Reading a declared service is a value, not a throwing getter.
  eq(attempt(() => healthy.sessions).value === healthyHost.ctx.sessions, true, '[9] 正常 ctx 下 ctx.sessions 就是会话服务本身')
  eq(attempt(() => internals.sessionsOf(healthy)).value === healthyHost.ctx.sessions, true, '[9] sessionsOf 正常 ctx 下取到会话服务')

  // A ctx whose `get` is missing entirely (plain-object test doubles) still works.
  const plain = {
    slots: healthyHost.ctx.slots,
    get sessions() { return healthyHost.ctx.sessions },
  }
  eq(attempt(() => internals.sessionsOf(plain)).value === healthyHost.ctx.sessions, true, '[9] 没有 ctx.get 的普通对象 ctx 也能取到 sessions')
}

section('11. hooks 顺序回归：两次渲染的 hook 数量与顺序必须一致（React #310）')
{
  /**
   * The real browser failure this section pins.
   *
   * React identifies hooks by CALL ORDER. A component that renders once with
   * `{sessionId}` (no preset readable yet, so `view.workflow === false`) and
   * then once with a workflow session must call the SAME hooks in the SAME
   * order both times. 0.5.0 shipped exactly this bug in a since-removed panel:
   * it returned `null` right after `useWorkflowSession`, so render 1 called 4
   * hooks and render 2 called 14 — React threw `Minified React error #310` and
   * the host's SlotErrorBoundary removed that whole slot entry.
   *
   * The stub records every hook call per render (`instance.hookSequences`), so
   * the assertion is a direct comparison of the two sequences — no browser, no
   * jsdom, and no assumption about WHICH hooks they are.
   *
   * Both directions are exercised for every component that reads a session:
   * non-workflow → workflow (the crash) and workflow → non-workflow.
   */
  const assertStableHooks = async (label, Component, props) => {
    // One bundle per direction: the stub React instance lives inside the
    // factory, so a component must always be rendered through the stub of the
    // bundle that produced it.
    //
    // The session's preset is flipped by PUBLISHING new events on the same
    // binding, not by swapping `sessions.binding`: the access token is memoized
    // on `[ctx, sessionId]`, so a swapped service would never reach the
    // component. Publishing is also the real path — an `agent-preset/selected`
    // event is exactly how a live session changes preset under a mounted slot.
    const bundleA = loadBundle()
    const reactA = bundleA.react
    const pluginA = bundleA.plugin
    const bindingA = createBinding(STANDARD_EVENTS)
    const hostA = createHost({ binding: bindingA })
    pluginA.apply(hostA.ctx)
    const instance = await renderSettled(reactA, candidate => pluginA.__internals[Component](hostA.ctx, candidate), props)
    // The output of the settled non-workflow render, captured BEFORE the preset
    // flips — reading `instance.output` later would read the workflow render.
    const nonWorkflowOutput = instance.output
    const nonWorkflowSequence = instance.hookSequences[instance.hookSequences.length - 1] ?? []

    // Same instance, but the session is now a workflow one: the exact second
    // render that used to crash.
    bindingA.publish(WORKFLOW_EVENTS)
    instance.dirty = true
    instance.output = reactA.rerender(instance)
    const workflowSequence = instance.hookSequences[instance.hookSequences.length - 1] ?? []

    eq(
      workflowSequence.length,
      nonWorkflowSequence.length,
      `[11] ${label}：非 workflow → workflow 两次渲染的 hook 数量必须一致（实际 ${nonWorkflowSequence.length} → ${workflowSequence.length}）`,
    )
    eq(
      workflowSequence.join(','),
      nonWorkflowSequence.join(','),
      `[11] ${label}：两次渲染的 hook 顺序必须完全一致（实际 ${nonWorkflowSequence.join(',')} → ${workflowSequence.join(',')}）`,
    )
    eq(nonWorkflowOutput, null, `[11] ${label}：非 workflow 会话不渲染任何东西`)
    ok(instance.output !== null, `[11] ${label}：切到 workflow 后渲染出来（不是被 #310 打掉）`)
    reactA.unmount(instance)

    // The reverse direction: a workflow session first, then a non-workflow one.
    const bundleB = loadBundle()
    const reactB = bundleB.react
    const pluginB = bundleB.plugin
    const bindingB = createBinding(WORKFLOW_EVENTS)
    const hostB = createHost({ binding: bindingB })
    pluginB.apply(hostB.ctx)
    const instanceB = await renderSettled(reactB, candidate => pluginB.__internals[Component](hostB.ctx, candidate), props)
    const workflowFirst = instanceB.hookSequences[instanceB.hookSequences.length - 1] ?? []
    ok(instanceB.output !== null, `[11] ${label}：workflow 会话渲染出来`)
    bindingB.publish(STANDARD_EVENTS)
    instanceB.dirty = true
    instanceB.output = reactB.rerender(instanceB)
    const nonWorkflowSecond = instanceB.hookSequences[instanceB.hookSequences.length - 1] ?? []
    eq(
      nonWorkflowSecond.join(','),
      workflowFirst.join(','),
      `[11] ${label}：workflow → 非 workflow 的 hook 顺序也必须一致`,
    )
    eq(instanceB.output, null, `[11] ${label}：切到非 workflow 后不再渲染`)
    reactB.unmount(instanceB)
  }

  await assertStableHooks('DockStatus', 'DockStatus', { sessionId: 's1' })
  await assertStableHooks('TierChip', 'TierChip', { sessionId: 's1' })
  await assertStableHooks('TurnEvidenceCard', 'TurnEvidenceCard', { sessionId: 's1', turn: { turn: 1 } })
  await assertStableHooks('AssistantActions', 'AssistantActions', { sessionId: 's1' })

  // `CommandRow` keys on the command name rather than the session, so its two
  // renders differ in the `node` prop: absent, then a `wf-*` node. That is the
  // shape that called zero hooks and then one.
  {
    const bundle_ = loadBundle()
    const react_ = bundle_.react
    const host = createHost({ binding: createBinding(WORKFLOW_EVENTS) })
    bundle_.plugin.apply(host.ctx)
    const Row = bundle_.plugin.__internals.CommandRow
    const instance = await renderSettled(react_, candidate => Row(host.ctx, candidate), { sessionId: 's1' })
    const withoutNode = instance.hookSequences[0] ?? []
    instance.props = { sessionId: 's1', node: { name: 'wf-verify', args: null, outcome: { kind: 'success', text: 'ok' } } }
    instance.dirty = true
    instance.output = react_.rerender(instance)
    const withNode = instance.hookSequences[1] ?? []
    eq(
      withNode.join(','),
      withoutNode.join(','),
      `[11] CommandRow：没有 node 与有 node 的两次渲染 hook 顺序必须一致（实际 ${withoutNode.join(',')} → ${withNode.join(',')}）`,
    )
    ok(instance.output !== null, '[11] 有 wf-* 节点时命令行仍渲染')
    react_.unmount(instance)
  }
}

if (failures.length > 0) {
  console.log(`\n❌ 客户端冒烟失败 ${failures.length} 项（通过 ${passed} 项）：`)
  for (const failure of failures) console.log(`   - ${failure}`)
  process.exit(1)
}
console.log(`\n✅ 客户端冒烟通过 ${passed} 项（Node 侧；浏览器行为见 README 的人工验收清单）`)

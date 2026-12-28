#!/usr/bin/env node
/**
 * Client-half smoke, run in Node.
 *
 * Executes the real `client/client.js` through a stub `window.__ModuleLoader__`,
 * materializes its factory with a minimal hook runtime (`useSyncExternalStore`
 * included) and renders the registered slots:
 *   - `conversation.input.left`  — WorkflowTrigger (`oh-my-workflow.panel-trigger`)
 *   - `shell.overlay`            — WorkflowPanel (`oh-my-workflow.panel`)
 *   - `conversation.chat.commandview` — CommandRow keyed by command name
 * plus pure functions and the host snapshot in `preset/client-support.mjs`.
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

function deepEq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  ok(a === b, a === b ? label : `${label}（期望 ${b}，实际 ${a}）`)
}

function section(title) {
  console.log(`\n[${title}]`)
}

/* ─────────────────────────── fake DOM ─────────────────────────── */

function createDocument() {
  const listeners = new Map()
  const head = {
    children: [],
    appendChild(node) {
      if (node.parentNode && node.parentNode !== head && typeof node.parentNode.removeChild === 'function') {
        node.parentNode.removeChild(node)
      }
      if (!this.children.includes(node)) this.children.push(node)
      node.parentNode = this
      return node
    },
    removeChild(node) {
      const index = this.children.indexOf(node)
      if (index >= 0) this.children.splice(index, 1)
      node.parentNode = null
      return node
    },
  }
  const document = {
    head,
    body: { appendChild() { throw new Error('panel must not append to document.body') } },
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        attributes: {},
        textContent: '',
        parentNode: null,
        setAttribute(name, value) { this.attributes[name] = String(value) },
        getAttribute(name) { return this.attributes[name] ?? null },
        remove() { if (this.parentNode) this.parentNode.removeChild(this) },
      }
    },
    querySelector(selector) {
      const match = /\[data-plugin-css="([^"]+)"\]/.exec(selector)
      if (match === null) return null
      return head.children.find(node => node.attributes['data-plugin-css'] === match[1]) ?? null
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || []
      const index = list.indexOf(fn)
      if (index >= 0) list.splice(index, 1)
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event || { type, target: null })
    },
    listenerCount(type) { return (listeners.get(type) || []).length },
  }
  return document
}

function depsChanged(previous, next) {
  if (previous === undefined || next === undefined) return true
  if (previous.length !== next.length) return true
  for (let i = 0; i < previous.length; i += 1) if (!Object.is(previous[i], next[i])) return true
  return false
}

/** Minimal hook runtime (records hook sequences so React #310 regressions fail). */
function createReactStub(options = {}) {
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

  if (options.noExternalStore !== true) {
    react.useSyncExternalStore = function (subscribe, getSnapshot) {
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
    }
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
  if (Array.isArray(node.children)) node.children.forEach(child => findAll(child, predicate, out))
  return out
}

function buttonsOf(node) {
  return findAll(node, element => element.type === 'button')
}

function buttonByProp(node, prop, value) {
  return buttonsOf(node).find(button => button.props[prop] === value)
}

/* ─────────────────────────── fake host ─────────────────────────── */

const WORKFLOW_EVENTS = [
  { type: 'agent-preset/selected', seq: 1, data: { agentPreset: 'workflow' } },
  { type: 'turn/start', seq: 2, data: { turn: 1 } },
  { type: 'user/message', seq: 3, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '修一下这个 bug' }] } },
  { type: 'tool/call', seq: 4, data: { turn: 1, callId: 'c1', name: 'edit', arguments: JSON.stringify({ file_path: 'src/a.js' }) } },
  { type: 'tool/result', seq: 5, data: { turn: 1, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'edited' }] } } },
  { type: 'tool/call', seq: 6, data: { turn: 1, callId: 'c2', name: 'bash', arguments: JSON.stringify({ command: 'npm test' }) } },
  {
    type: 'tool/result',
    seq: 7,
    data: {
      turn: 1,
      message: { toolCallId: 'c2', content: [{ type: 'text', text: 'all green' }] },
      meta: { exitCode: 0 },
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

const VERIFIED_WORKFLOW_EVENTS = WORKFLOW_EVENTS.slice(0, 9).map(event => (
  event.type === 'user/message'
    ? { ...event, data: { source: { kind: 'workflow-turn-guard' }, content: event.data.content } }
    : event
))

const STANDARD_EVENTS = [
  { type: 'agent-preset/selected', seq: 1, data: { agentPreset: 'standard' } },
  { type: 'turn/start', seq: 2, data: { turn: 1 } },
  { type: 'tool/call', seq: 3, data: { turn: 1, callId: 'c1', name: 'edit', arguments: JSON.stringify({ file_path: 'src/a.js' }) } },
  { type: 'tool/result', seq: 4, data: { turn: 1, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'edited' }] } } },
]

const RECT = { left: 100, top: 680, bottom: 708, right: 230, width: 130, height: 28 }
const CLICK_EVENT = { currentTarget: { getBoundingClientRect: () => RECT } }

function toEntries(events) {
  return events.map(event => ({ type: 'event', event }))
}

function createBinding(events, options = {}) {
  const commands = []
  const listeners = new Set()
  let snapshot = { entries: toEntries(events), hasMore: false, revision: 1 }
  const binding = {
    commands,
    commandImpl: options.commandImpl ?? null,
    commandLines: [],
    session: options.noCommand === true ? {} : {
      command(line) {
        binding.commandLines.push(line)
        if (binding.commandImpl !== null) {
          commands.push(line)
          return binding.commandImpl(line)
        }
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
  return binding
}

function createHost(options = {}) {
  const registered = []
  const injected = []
  const retained = []
  const released = []
  const effectDisposers = []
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
  if (options.withEffect === true) {
    ctx.effect = fn => {
      const dispose = fn()
      effectDisposers.push(dispose)
      return dispose
    }
  }
  return { ctx, registered, injected, retained, released, effectDisposers, sessions }
}

/* ─────────────────────────── load the real bundle ─────────────────────────── */

function loadBundle(options = {}) {
  const document = options.document ?? createDocument()
  const intervals = []
  let registration = null
  const windowListeners = new Map()
  const window = {
    innerWidth: 1024,
    innerHeight: 768,
    __ModuleLoader__: {
      load(entry) { registration = entry },
    },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, [])
      windowListeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type) || []
      const index = list.indexOf(fn)
      if (index >= 0) list.splice(index, 1)
    },
    dispatch(type, event) {
      for (const fn of [...(windowListeners.get(type) || [])]) fn(event || { type })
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
  const react = createReactStub({ noExternalStore: options.noExternalStore === true })
  const plugin = registration.factory(specifier => {
    if (specifier === 'react') return react
    throw new Error(`测试台没有为 require(${JSON.stringify(specifier)}) 准备桩件`)
  })
  return {
    registration,
    plugin,
    react,
    document,
    window,
    intervals,
    windowListenerCount(type) { return (windowListeners.get(type) || []).length },
  }
}

async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

async function flush(react, instances) {
  const list = Array.isArray(instances) ? instances : [instances]
  await settle(4)
  for (let round = 0; round < 6; round += 1) {
    for (const instance of list) {
      if (instance.dirty) instance.output = react.rerender(instance)
    }
    await settle(2)
  }
}

async function renderSettled(react, Component, props) {
  const instance = react.render(Component, props)
  for (let i = 0; i < 8 && instance.dirty; i += 1) {
    await settle(2)
    instance.output = react.rerender(instance)
  }
  await settle(2)
  if (instance.dirty) instance.output = react.rerender(instance)
  return instance
}

/** Mount trigger + overlay panel from one `apply` so they share the view-store. */
async function mountWorkbench(bundle, host, sessionId = 's1') {
  bundle.plugin.apply(host.ctx)
  const triggerEntry = host.registered.find(entry => entry.opts.name === 'conversation.input.left')
  const panelEntry = host.registered.find(entry => entry.opts.name === 'shell.overlay')
  const trigger = await renderSettled(bundle.react, triggerEntry.Component, { sessionId })
  const panel = await renderSettled(bundle.react, panelEntry.Component, {})
  return { trigger, panel }
}

async function openPanel(bundle, workbench) {
  workbench.trigger.output.props.onClick(CLICK_EVENT)
  await flush(bundle.react, [workbench.trigger, workbench.panel])
}

/* ══════════════════════════════════════════════════════════════════════ */

section('1. 包装形状、唯一入口 + shell.overlay 槽位与样式生命周期')
{
  const bundle = loadBundle()
  const { plugin, document } = bundle
  eq(bundle.registration.id, 'dsh-oh-my-workflow', '[1] 注册 id 等于包名')
  eq(plugin.name, 'oh-my-workflow-client', '[1] 插件名保持 oh-my-workflow-client')
  deepEq(plugin.inject, ['slots', 'sessions'], '[1] exports.inject 恰为 [slots, sessions]')
  eq(typeof plugin.apply, 'function', '[1] 导出 apply')
  eq(document.head.children.length, 0, '[1] 物化 factory 不注入样式')
  deepEq(plugin.__internals.SLOTS, {
    trigger: 'conversation.input.left',
    panel: 'shell.overlay',
    commandView: 'conversation.chat.commandview',
  }, '[1] SLOTS 常量恰为 trigger/panel/commandView 三项')
  eq(plugin.__internals.TIER_HONESTY, undefined, '[1] 已删除 TIER_HONESTY')
  ok(!('不能强制' in plugin.__internals), '[1] __internals 无旧声明')

  const host = createHost({ binding: createBinding(WORKFLOW_EVENTS), withEffect: true })
  plugin.apply(host.ctx)
  eq(document.head.children.length, 1, '[1] apply 注入一份样式')
  plugin.__internals.installStyles()
  eq(document.head.children.length, 1, '[1] 重复 installStyles 幂等')
  ok(document.head.children[0].textContent.includes('.omw-panel') && document.head.children[0].textContent.includes('.omw-trigger'),
    '[1] 样式使用 omw- 前缀')

  const bySlot = new Map()
  for (const entry of host.registered) {
    const list = bySlot.get(entry.opts.name) ?? []
    list.push(entry)
    bySlot.set(entry.opts.name, list)
  }
  eq(bySlot.size, 3, '[1] 只注册 3 个槽位名')
  eq(bySlot.get('conversation.input.left')?.length, 1, '[1] conversation.input.left 只有一个条目')
  deepEq(bySlot.get('conversation.input.left')[0].opts, {
    name: 'conversation.input.left',
    id: 'oh-my-workflow.panel-trigger',
    order: 30,
    label: 'Workflow 工作流',
  }, '[1] 触发器注册参数 id/order/label 精确匹配')
  eq(bySlot.get('shell.overlay')?.length, 1, '[1] shell.overlay 只有一个面板条目')
  deepEq(bySlot.get('shell.overlay')[0].opts, {
    name: 'shell.overlay',
    id: 'oh-my-workflow.panel',
    order: 910,
    label: 'Workflow 面板',
  }, '[1] 面板注册参数 id/order/label 精确匹配')
  eq(bySlot.get('conversation.composer.dock'), undefined, '[1] 不再注册 composer.dock')
  eq(bySlot.get('conversation.chat.turnTail'), undefined, '[1] 不再注册 chat.turnTail')
  eq(bySlot.get('conversation.chat.assistant-actions'), undefined, '[1] 不再注册 assistant-actions')

  const names = plugin.__internals.COMMAND_NAMES
  eq(names.length, 14, '[1] COMMAND_NAMES 含原 12 个 + wf-tier + wf-board（14 个）')
  ok(names.includes('wf-route') && names.includes('wf-tier') && names.includes('wf-board'), '[1] wf-route / wf-tier / wf-board 均在列')
  const commandKeys = (bySlot.get('conversation.chat.commandview') ?? []).map(entry => entry.opts.key).sort()
  deepEq(commandKeys, [...names].sort(), '[1] commandview 按 COMMAND_NAMES keyed')
  eq(host.registered.length, 16, '[1] 注册条目总数 16（1 触发器 + 1 面板 + 14 commandview）')
  eq(host.injected.join(',').includes('shell.overlay'), true, '[1] slots.inject 覆盖 shell.overlay')
  eq(new Set(host.injected).size, 3, '[1] 只对 3 个 slot 调 slots.inject')

  for (const dispose of host.effectDisposers) if (typeof dispose === 'function') dispose()
  eq(document.head.children.length, 0, '[1] 插件卸载 effect disposer 移除 style 节点')
  eq(typeof plugin.__internals.TierChip, 'undefined', '[1] 已删除 TierChip')
  eq(typeof plugin.__internals.DockStatus, 'undefined', '[1] 已删除 DockStatus')
  eq(typeof plugin.__internals.TurnEvidenceCard, 'undefined', '[1] 已删除 TurnEvidenceCard')
  eq(typeof plugin.__internals.AssistantActions, 'undefined', '[1] 已删除 AssistantActions')
}

section('2. 纯函数：事件、官方工具证据、tierCapOf 与 deriveView')
{
  const internals = loadBundle().plugin.__internals
  eq(internals.presetOf(WORKFLOW_EVENTS), 'workflow', '[2] 从 agent-preset/selected 读出预设')
  eq(internals.presetOf(STANDARD_EVENTS), 'standard', '[2] 非 workflow 预设如实读出')
  eq(internals.presetOf([]), null, '[2] 没有事件时返回 null')
  eq(internals.isWorkflowSession(WORKFLOW_EVENTS), true, '[2] workflow 会话判定为真')
  eq(internals.latestTurn(WORKFLOW_EVENTS), 2, '[2] 最新轮次为 2')
  eq(internals.latestTurn([]), null, '[2] 空窗口没有轮次')

  deepEq(internals.MUTATION_TOOLS, ['write', 'edit'], '[2] MUTATION_TOOLS 只含 write/edit')
  deepEq(internals.OFFICIAL_MUTATION_TOOLS, ['write', 'edit'], '[2] OFFICIAL_MUTATION_TOOLS 只含 write/edit')
  deepEq(internals.CHECK_TOOLS, ['bash', 'pwsh'], '[2] CHECK_TOOLS 只含 bash/pwsh')
  eq(internals.opsOutcomeOf, undefined, '[2] 已删除 opsOutcomeOf')
  eq(internals.opsShellOf, undefined, '[2] 已删除 opsShellOf')
  eq(internals.mutationFact({ name: 'ops_write_file', args: { path: 'a' } }), null, '[2] ops_write_file 不算改动')
  eq(internals.shellFact({ name: 'ops_bash', args: { command: 'npm test' } }), null, '[2] ops_bash 不算官方 shell 证据')
  const officialEdit = internals.mutationFact({ name: 'edit', args: { file_path: 'src/a.js' }, isError: false })
  eq(officialEdit.changed, true, '[2] 官方 edit 成功计为改动')
  eq(officialEdit.reason, 'official-success', '[2] 官方 edit reason 为 official-success')

  const first = internals.summarizeTurn(WORKFLOW_EVENTS, 1)
  eq(first.mutationCount, 1, '[2] 第 1 轮 1 处改动')
  eq(first.mutatedFiles.join(','), 'src/a.js', '[2] 改动文件来自工具参数')
  eq(first.verified?.command, 'npm test', '[2] 最后一次强验证命令是 npm test')
  eq(first.verified?.exitCode, 0, '[2] 强验证退出码 0')
  eq(first.guardSteers, 0, '[2] 第 1 轮没有守卫打回')
  const second = internals.summarizeTurn(WORKFLOW_EVENTS, 2)
  eq(second.guardSteers, 1, '[2] 第 2 轮有 1 次守卫打回')
  eq(second.verified, null, '[2] 第 2 轮没有强验证')
  eq(second.documentationOnly, true, '[2] docs/x.md 属于纯文档改动')

  eq(internals.tierCapOf([]), 'standard', '[2] 无设置默认上限 standard')
  eq(internals.tierCapOf([{ type: 'command/run', data: { name: 'wf-tier', args: ' 快速 ' } }]), 'quick', '[2] /wf-tier 快速 -> quick')
  eq(internals.tierCapOf([{ type: 'command/run', data: { name: 'wf-tier', args: '快速档' } }]), 'quick', '[2] 快速档 -> quick')
  eq(internals.tierCapOf([{ type: 'command/run', data: { name: 'wf-tier', rawInput: '深入' } }]), 'deep', '[2] 兼容 rawInput 深入 -> deep')
  eq(internals.tierCapOf([{ type: 'command/run', data: { name: 'wf-tier', args: '深入档' } }]), 'deep', '[2] 深入档 -> deep')
  eq(internals.tierCapOf([
    { type: 'command/run', seq: 1, data: { name: 'wf-tier', commandId: 'c1', args: '深入' } },
    { type: 'command/run', seq: 2, data: { name: 'wf-tier', commandId: 'c2', args: 'quick' } },
    { type: 'command/done', seq: 3, data: { commandId: 'c2', kind: 'error' } },
  ]), 'deep', '[2] 失败的 wf-tier 被忽略，采用上一次成功值 deep')
  eq(internals.tierCapOf([
    { type: 'command/run', seq: 1, data: { name: 'wf-tier', commandId: 'c1', args: '快速' } },
  ]), 'quick', '[2] 尚无 command/done 的刚下发命令也立即生效')
  eq(internals.tierCapOf([
    { type: 'command/run', seq: 1, data: { name: 'wf-tier', args: 'adventure' } },
  ]), 'standard', '[2] 非法参数忽略并回落 standard')
  eq(internals.tierCapOf([{ type: 'command/run', data: { name: 'wf-route', args: '深入' } }]), 'standard',
    '[2] /wf-route 不再决定档位上限')

  const withModel = [...WORKFLOW_EVENTS, { type: 'assistant/message', seq: 30, data: { content: [{ type: 'text', text: '这个任务按深入档做' }] } }]
  eq(internals.modelTierOf(withModel)?.id, 'deep', '[2] modelTierOf 解析最近一次模型自述')
  const viewDefault = internals.deriveView(WORKFLOW_EVENTS, null)
  eq(viewDefault.tierCap, 'standard', '[2] deriveView 默认 tierCap 为 standard')
  eq(viewDefault.modelTier?.id, 'standard', '[2] deriveView modelTier 为模型自述标准')
  const viewDeep = internals.deriveView(
    [...WORKFLOW_EVENTS, { type: 'command/run', seq: 40, data: { name: 'wf-tier', args: '深入', commandId: 'd1' } }],
    { workflow: true, tierCap: 'standard', context: { ratio: 0.52 } },
  )
  eq(viewDeep.tierCap, 'deep', '[2] 事件里 /wf-tier 优先于快照 tierCap')
  eq(viewDeep.context?.ratio, 0.52, '[2] deriveView 透传宿主 context.ratio')
  eq(internals.deriveView(WORKFLOW_EVENTS, { workflow: true, tierCap: 'quick' }).tierCap, 'quick', '[2] 无事件记录时用快照 tierCap 兜底')

  const hosted = internals.deriveView(WORKFLOW_EVENTS, {
    workflow: true,
    chain: { steers: 2, capped: true, lastRule: 'evidence', limit: 4 },
    options: { maxSteersPerChain: 4 },
    telemetry: { decisions: 3 },
  })
  eq(hosted.chain?.steers, 2, '[2] 有宿主快照时保留 chain')
  eq(hosted.telemetry?.decisions, 3, '[2] 有宿主快照时保留 telemetry')
  const foreign = internals.deriveView(STANDARD_EVENTS, { workflow: true, chain: { steers: 9 }, tierCap: 'deep' })
  eq(foreign.workflow, false, '[2] 非 workflow 会话 workflow=false')
  eq(foreign.chain, null, '[2] 非 workflow 会话不采信宿主 chain')
  eq(foreign.tierCap, 'standard', '[2] 非 workflow 会话不采信宿主 tierCap')
}

section('3. 命令执行辅助与宿主快照读取降级')
{
  const internals = loadBundle().plugin.__internals
  const lines = []
  const binding = { session: { command: line => { lines.push(line); return Promise.resolve({ ok: true, value: { matched: true } }) } } }
  await internals.runCommand(binding, '/wf-status')
  eq(lines.join(','), '/wf-status', '[3] runCommand 调用 session.command(line)')

  const errors = []
  await internals.invokeCommand(binding, '/wf-a', err => errors.push(err))
  await internals.invokeCommand({ session: { command: () => Promise.reject(new Error('网络断开')) } }, '/wf-b', err => errors.push(err))
  await internals.invokeCommand({ session: { command: () => ({ ok: false, error: { message: '宿主拒绝' } }) } }, '/wf-c', err => errors.push(err))
  await internals.invokeCommand({ session: { command: () => ({ ok: false, error: '字符串错' }) } }, '/wf-d', err => errors.push(err))
  await internals.invokeCommand({ session: { command: () => ({ ok: true, matched: false }) } }, '/wf-e', err => errors.push(err))
  await internals.invokeCommand({ session: { command: () => { throw new Error('同步抛错') } } }, '/wf-f', err => errors.push(err))
  deepEq(errors, [null, '网络断开', '宿主拒绝', '字符串错', '命令未匹配', '同步抛错'], '[3] invokeCommand 覆盖同步 throw / reject / RemoteResult 各错误形态')

  eq(await internals.fetchSnapshot('s1'), null, '[3] 路由不存在时降级为 null')
  const failing = loadBundle({ fetch: () => Promise.resolve({ ok: false, status: 404, json: async () => ({}) }) })
  eq(await failing.plugin.__internals.fetchSnapshot('s1'), null, '[3] HTTP 失败降级为 null')
  const good = loadBundle({
    fetch: (route, init) => {
      good.request = { route, init }
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, value: { workflow: true, tierCap: 'deep' } }) })
    },
  })
  const value = await good.plugin.__internals.fetchSnapshot('s1')
  eq(value?.tierCap, 'deep', '[3] 成功时返回快照值')
  eq(good.request.route, 'api/oh-my-workflow.snapshot', '[3] 请求走文档相对路由')
  eq(good.request.init.method, 'POST', '[3] 用 POST')
}

section('4. 触发器与面板：三页签、档位乐观更新与说明、操作命令与错误、验收与交接提醒')
{
  const snapshotValue = {
    workflow: true,
    tierCap: 'standard',
    defaultTierCap: 'standard',
    chain: { steers: 2, capped: true, lastRule: 'evidence', limit: 4 },
    options: { maxSteersPerChain: 4 },
    telemetry: { decisions: 7, steers: 3, chainCaps: 1 },
    context: { ratio: 0.52, pressureTokens: 52000, contextWindow: 100000, handoffThreshold: 0.5, handoffNotified: false },
  }
  const bundle = loadBundle({
    fetch: () => Promise.resolve({ ok: true, json: async () => ({ ok: true, value: snapshotValue }) }),
  })
  const { react } = bundle
  const internals = bundle.plugin.__internals
  const binding = createBinding(VERIFIED_WORKFLOW_EVENTS)
  const host = createHost({ binding })
  bundle.plugin.apply(host.ctx)
  const triggerComp = host.registered.find(e => e.opts.name === 'conversation.input.left').Component
  const panelComp = host.registered.find(e => e.opts.name === 'shell.overlay').Component

  const closedPanel = await renderSettled(react, panelComp, {})
  eq(closedPanel.output, null, '[4] 未 open 时 shell.overlay 面板返回 null')
  react.unmount(closedPanel)

  const trigger = await renderSettled(react, triggerComp, { sessionId: 's1' })
  ok(trigger.output !== null, '[4] workflow 会话触发器渲染')
  eq(textOf(trigger.output).replace(/\s+/g, ''), '工作流·标准', '[4] 触发器显示「工作流 · 标准」（默认上限）')
  eq(trigger.output.props['aria-expanded'], false, '[4] 关闭时 aria-expanded=false')
  ok(findAll(trigger.output, el => el.props.className === 'omw-trigger-dot').length === 1, '[4] ratio=0.52 >= 0.5 时触发器有琥珀色提醒圆点')

  trigger.output.props.onClick(CLICK_EVENT)
  await flush(react, trigger)
  eq(trigger.output.props['aria-expanded'], true, '[4] 点击触发器后 aria-expanded=true')

  const panel = await renderSettled(react, panelComp, {})
  ok(panel.output !== null, '[4] 打开后面板渲染')
  eq(panel.output.props.role, 'dialog', '[4] 面板 role=dialog')
  eq(panel.output.props['aria-label'], 'Workflow 工作台', '[4] 面板 aria-label=Workflow 工作台')
  eq(panel.output.props.className, 'omw-panel', '[4] 面板 class=omw-panel')
  eq(panel.output.props['data-omw'], 'panel', '[4] 面板 data-omw=panel')
  eq(panel.output.props.style.width, 328, '[4] 面板内联宽 328')
  ok(panel.output.props.style.bottom > 0 && panel.output.props.style.top === undefined,
    `[4] 面板底部锚定在按钮上方（bottom=${panel.output.props.style.bottom}，按钮 top=${RECT.top}）`)
  eq(Math.round(RECT.top + panel.output.props.style.bottom), (globalThis.window?.innerHeight || 768) + 8, '[4] 面板底边与触发按钮顶边固定相距 8px，不随页签内容高度漂移')
  ok(panel.output.props.style.left >= 8, '[4] 面板 left 夹在视口内')

  const tabs = buttonsOf(panel.output).filter(b => typeof b.props['data-tab'] === 'string')
  eq(tabs.map(b => textOf(b)).join(','), '档位,操作,验收', '[4] 顶部三个页签：档位 / 操作 / 验收')
  const activeTab = tabs.find(b => b.props['aria-selected'] === true)
  eq(activeTab?.props['data-tab'], 'tier', '[4] 默认激活档位页')

  const tierText0 = textOf(panel.output)
  ok(tierText0.includes('本对话档位上限（最多用到）'), '[4] 档位页说明标题正确')
  ok(findAll(panel.output, el => el.props['data-omw'] === 'cap-value').some(el => textOf(el) === '标准'), '[4] 档位页居中大号当前上限显示「标准」')
  ok(tierText0.includes('本任务模型判断：未声明') || tierText0.includes('本任务模型判断：标准档'),
    `[4] 显示本任务模型判断行（实际：${tierText0.includes('本任务模型判断') ? '已包含' : tierText0}）`)
  // VERIFIED_WORKFLOW_EVENTS turn 1 has model text "本轮按标准档处理" -> 标准档
  ok(tierText0.includes('本任务模型判断：标准档'), '[4] 模型自述标准档正确显示为标准档')
  ok(tierText0.includes('52%') && tierText0.includes('50%'), '[4] 上下文区块显示 52% 与 50% 阈值')
  ok(tierText0.includes('上下文已达 50%，建议交接新会话'), '[4] ratio>=0.5 显示交接提醒文案')
  const handoffNow = buttonByProp(panel.output, 'data-command', '/wf-handoff')
  ok(handoffNow !== undefined && textOf(handoffNow) === '立即交接', '[4] ratio>=0.5 显示「立即交接」按钮')

  const quickBtn = buttonByProp(panel.output, 'data-tier', 'quick')
  const deepBtn = buttonByProp(panel.output, 'data-tier', 'deep')
  deepBtn.props.onClick()
  ok(panel.output !== null, '[4] 点击深入后先不改 output 引用（状态在下次渲染生效）')
  // Optimistic highlight before publishing any event:
  const afterOptimisticRender = react.rerender(panel)
  const deepOn = buttonByProp(afterOptimisticRender, 'data-tier', 'deep')
  eq(deepOn.props['aria-pressed'], true, '[4] 点击深入后立即乐观高亮（未等事件）')
  ok(deepOn.props.className.includes('omw-tier-on'), '[4] active 按钮带 omw-tier-on class')
  ok(textOf(afterOptimisticRender).includes('深入时走原生计划评审'),
    '[4] 深入档说明文案完整显示')
  ok(textOf(afterOptimisticRender).includes('允许档位：快速、标准、深入'), '[4] 深入档允许集合说明')
  await flush(react, [trigger, panel])
  eq(binding.commands.join(','), '/wf-tier 深入', '[4] 点击深入下发 /wf-tier 深入')

  // Publish durable command/run -> aligns naturally and stays on deep.
  binding.publish([
    ...VERIFIED_WORKFLOW_EVENTS,
    { type: 'command/run', seq: 50, data: { name: 'wf-tier', commandId: 't1', args: '深入' } },
    { type: 'command/done', seq: 51, data: { commandId: 't1', kind: 'success' } },
  ])
  await flush(react, [trigger, panel])
  ok(textOf(trigger.output).includes('深入'), '[4] command/run 到达后触发器上限文案同步为深入')
  eq(buttonByProp(panel.output, 'data-tier', 'deep').props['aria-pressed'], true, '[4] command/run 到达后 deep 保持选中')

  // Quick button sends Chinese argument.
  buttonByProp(panel.output, 'data-tier', 'quick').props.onClick()
  await flush(react, panel)
  ok(binding.commands.includes('/wf-tier 快速'), '[4] 点击快速下发 /wf-tier 快速')
  eq(buttonByProp(panel.output, 'data-tier', 'quick').props['aria-pressed'], true, '[4] 快速乐观高亮')
  ok(textOf(panel.output).includes('不做任何计划、不拷问，直接执行并验证'), '[4] 快速档说明文案正确')
  ok(textOf(panel.output).includes('允许档位：仅快速'), '[4] 快速档允许集合说明')
  binding.publish([
    ...VERIFIED_WORKFLOW_EVENTS,
    { type: 'command/run', seq: 52, data: { name: 'wf-tier', commandId: 't2', args: 'quick' } },
    { type: 'command/done', seq: 53, data: { commandId: 't2', kind: 'success' } },
  ])
  await flush(react, [trigger, panel])

  // Failed /wf-tier rolls back optimistic and shows inline alert, panel stays open.
  binding.commandImpl = line => (line.startsWith('/wf-tier') ? Promise.resolve({ ok: false, error: { message: '上限修改被宿主拒绝' } }) : Promise.resolve({ ok: true }))
  buttonByProp(panel.output, 'data-tier', 'deep').props.onClick()
  await flush(react, panel)
  eq(buttonByProp(panel.output, 'data-tier', 'quick').props['aria-pressed'], true, '[4] 设置失败后回滚到 quick 高亮')
  const tierAlert = findAll(panel.output, el => el.props.className === 'omw-error')[0]
  ok(tierAlert !== undefined && tierAlert.props.role === 'alert' && textOf(tierAlert).includes('上限修改被宿主拒绝'),
    '[4] /wf-tier 失败在面板内显示 role=alert 错误文案')
  ok(panel.output !== null, '[4] /wf-tier 失败后面板仍保持打开')
  binding.commandImpl = null

  // Inside mousedown (target inside .omw-panel) does not close; outside mousedown closes.
  bundle.document.dispatch('mousedown', { type: 'mousedown', target: { className: 'omw-panel omw-panel-body' } })
  await flush(react, [trigger, panel])
  ok(panel.output !== null, '[4] 点击面板内部不关闭面板')
  bundle.document.dispatch('mousedown', { type: 'mousedown', target: { className: 'unrelated-outside' } })
  await flush(react, [trigger, panel])
  eq(panel.output, null, '[4] 点击外部关闭面板')
  eq(bundle.document.listenerCount('mousedown'), 0, '[4] 关闭后移除 document mousedown 监听')

  // Reopen via trigger and run all action buttons.
  await openPanel(bundle, { trigger, panel })
  ok(panel.output !== null, '[4] 再次点击触发器重新打开面板（并刷新 trigger output）')
  // trigger instance was updated by flush; click via store? Use trigger output:
  buttonByProp(panel.output, 'data-tab', 'action').props.onClick()
  await flush(react, panel)
  const expectedActions = [
    ['/wf-verify', '补验证'],
    ['/wf-tickets', '转为工单'],
    ['/wf-handoff', '交接'],
    ['/wf-spec', '写规格'],
    ['/wf-implement', '实现'],
    ['/wf-review', '评审'],
    ['/wf-architecture', '架构优化'],
    ['/wf-init', '项目初始化'],
    ['/wf-status', '守卫状态'],
    ['/wf-stop', '重置守卫'],
    ['/wf-board on', '开启任务板'],
    ['/wf-board off', '关闭任务板'],
    ['/wf-board import', '导入工单到任务板'],
  ]
  for (const [command, label] of expectedActions) {
    const btn = buttonByProp(panel.output, 'data-command', command)
    ok(btn !== undefined && textOf(btn) === label, `[4] 操作页包含「${label}」(${command}) 按钮`)
  }
  for (const item of internals.ACTION_ITEMS) {
    const btn = buttonByProp(panel.output, 'data-command', item.command)
    const tip = String(btn.props.title || '')
    ok(tip.includes(item.command) && tip.includes(item.hint) && tip.includes('\n') && tip.length > item.hint.length,
      `[4] 按钮「${item.label}」悬停提示同时包含命令与功能简介`)
    if (item.skill) ok(tip.includes(item.skill), `[4] 按钮「${item.label}」悬停提示包含对应技能 ${item.skill}`)
  }
  binding.commands.length = 0
  // Each successful action closes the panel, so reopen for each via the trigger instance.
  for (const [command] of expectedActions) {
    if (panel.output === null) await openPanelFresh(bundle, trigger, panel)
    buttonByProp(panel.output, 'data-tab', 'action').props.onClick()
    await flush(react, panel)
    buttonByProp(panel.output, 'data-command', command).props.onClick()
    await flush(react, [trigger, panel])
    eq(panel.output, null, `[4] 动作 ${command} 成功后关闭面板`)
  }
  eq(binding.commands.join('|'), expectedActions.map(a => a[0]).join('|'), '[4] 13 个动作按钮依次下发正确命令')

  // Error on an action keeps panel open and shows error text.
  await openPanelFresh(bundle, trigger, panel)
  buttonByProp(panel.output, 'data-tab', 'action').props.onClick()
  await flush(react, panel)
  binding.commandImpl = () => Promise.reject(new Error('wf-verify 执行异常'))
  buttonByProp(panel.output, 'data-command', '/wf-verify').props.onClick()
  await flush(react, panel)
  ok(panel.output !== null, '[4] 动作 Promise reject 后面板不关闭')
  ok(textOf(panel.output).includes('wf-verify 执行异常'), '[4] reject 错误文案显示在面板上')
  binding.commandImpl = () => ({ ok: false, error: { reason: '只有 workflow 会话可用' } })
  buttonByProp(panel.output, 'data-command', '/wf-tickets').props.onClick()
  await flush(react, panel)
  ok(textOf(panel.output).includes('只有 workflow 会话可用'), '[4] RemoteResult reason 错误文案显示在面板上')
  binding.commandImpl = null

  // Escape closes and cleans up listeners.
  bundle.document.dispatch('keydown', { key: 'Escape' })
  await flush(react, [trigger, panel])
  eq(panel.output, null, '[4] Escape 关闭面板')

  // Acceptance tab on a session whose context is healthy (< 0.5):
  const healthyBundle = loadBundle({
    fetch: () => Promise.resolve({ ok: true, json: async () => ({ ok: true, value: {
      workflow: true,
      chain: { steers: 2, capped: true, lastRule: 'evidence', limit: 4 },
      options: { maxSteersPerChain: 4 },
      telemetry: { decisions: 7, steers: 3, chainCaps: 1 },
      context: { ratio: 0.2, handoffThreshold: 0.5, handoffNotified: false },
    } }) }),
  })
  const healthyBinding = createBinding(VERIFIED_WORKFLOW_EVENTS)
  const healthyHost = createHost({ binding: healthyBinding })
  healthyBundle.plugin.apply(healthyHost.ctx)
  const hTriggerComp = healthyHost.registered.find(e => e.opts.name === 'conversation.input.left').Component
  const hPanelComp = healthyHost.registered.find(e => e.opts.name === 'shell.overlay').Component
  const hTrigger = await renderSettled(healthyBundle.react, hTriggerComp, { sessionId: 's1' })
  eq(findAll(hTrigger.output, el => el.props.className === 'omw-trigger-dot').length, 0, '[4] ratio=0.2 时触发器无提醒圆点')
  hTrigger.output.props.onClick(CLICK_EVENT)
  await flush(healthyBundle.react, hTrigger)
  const hPanel = await renderSettled(healthyBundle.react, hPanelComp, {})
  buttonByProp(hPanel.output, 'data-tab', 'accept').props.onClick()
  await flush(healthyBundle.react, hPanel)
  const acceptText = textOf(hPanel.output)
  ok(acceptText.includes('第 1 轮'), `[4] 验收页显示当前轮次（实际：${acceptText}）`)
  ok(acceptText.includes('1 处') && acceptText.includes('src/a.js'), '[4] 验收页显示改动数与文件列表')
  ok(acceptText.includes('npm test') && acceptText.includes('退出码 0'), '[4] 验收页显示最后一次强验证命令与退出码')
  ok(acceptText.includes('1 次'), '[4] 验收页显示本轮守卫打回次数')
  ok(acceptText.includes('steer 链 2/4') && acceptText.includes('已封顶'), '[4] 验收页显示宿主 steer 链计数/上限与封顶提示')
  ok(acceptText.includes('决策 7') && acceptText.includes('steer 3'), '[4] 验收页显示 telemetry 决策/steer 摘要')
  eq(healthyBinding.commands.length, 0, '[4] 切到验收页不会误下发命令')
  healthyBundle.react.unmount(hTrigger)
  healthyBundle.react.unmount(hPanel)

  // 「立即交接」 executes /wf-handoff and closes the panel.
  trigger.output = react.rerender(trigger)
  const curPanel = await renderSettled(react, panelComp, {})
  if (curPanel.output === null) await openPanelFresh(bundle, trigger, panel)
  const tierTabBtn = buttonByProp(panel.output, 'data-tab', 'tier')
  tierTabBtn.props.onClick()
  await flush(react, panel)
  const handoffBtn = buttonByProp(panel.output, 'data-command', '/wf-handoff')
  ok(handoffBtn !== undefined && textOf(handoffBtn) === '立即交接', '[4] 高上下文下档位页有立即交接按钮')
  binding.commands.length = 0
  handoffBtn.props.onClick()
  await flush(react, [trigger, panel])
  eq(binding.commands.join(','), '/wf-handoff', '[4] 立即交接下发 /wf-handoff')
  eq(panel.output, null, '[4] 立即交接成功后关闭面板')

  react.unmount(trigger)
  react.unmount(panel)
}

async function openPanelFresh(bundle, trigger, panel) {
  // Close if open via Escape, then open via the trigger's click handler with fresh rerenders.
  bundle.document.dispatch('keydown', { key: 'Escape' })
  await flush(bundle.react, [trigger, panel])
  trigger.output = bundle.react.rerender(trigger)
  trigger.output.props.onClick(CLICK_EVENT)
  await flush(bundle.react, [trigger, panel])
}

section('5. 非 workflow 会话 / 不可下发命令 / 宿主快照缺失降级 / CommandRow')
{
  const internals = loadBundle().plugin.__internals

  const stdBundle = loadBundle()
  const stdHost = createHost({ binding: createBinding(STANDARD_EVENTS) })
  stdBundle.plugin.apply(stdHost.ctx)
  for (const entry of stdHost.registered) {
    const props = entry.opts.name === 'conversation.chat.commandview'
      ? { sessionId: 's2', node: { name: 'wf-verify', args: null, outcome: null } }
      : { sessionId: 's2' }
    const instance = await renderSettled(stdBundle.react, entry.Component, props)
    eq(instance.output, null, `[5] standard 会话不渲染 ${entry.opts.name}${entry.opts.key ? `(${entry.opts.key})` : ''}`)
  }

  // Standard session but store already open -> panel still null.
  const storeBundle = loadBundle()
  const storeHost = createHost({ binding: createBinding(STANDARD_EVENTS) })
  storeBundle.plugin.apply(storeHost.ctx)
  const customStore = storeBundle.plugin.__internals.createViewStore()
  customStore.openFor('s2', { left: 20, top: 600 })
  const openForeign = await renderSettled(storeBundle.react,
    candidate => storeBundle.plugin.__internals.WorkflowPanel(storeHost.ctx, candidate, customStore), {})
  eq(openForeign.output, null, '[5] view-store 已 open 但会话非 workflow 时面板返回 null')
  storeBundle.react.unmount(openForeign)

  // Workflow session with eventSource but session.command missing -> buttons disabled.
  const noCmdBundle = loadBundle()
  const noCmdBinding = createBinding(WORKFLOW_EVENTS, { noCommand: true })
  const noCmdHost = createHost({ binding: noCmdBinding })
  noCmdBundle.plugin.apply(noCmdHost.ctx)
  const ncTriggerComp = noCmdHost.registered.find(e => e.opts.name === 'conversation.input.left').Component
  const ncPanelComp = noCmdHost.registered.find(e => e.opts.name === 'shell.overlay').Component
  const ncTrigger = await renderSettled(noCmdBundle.react, ncTriggerComp, { sessionId: 's1' })
  ok(ncTrigger.output !== null, '[5] 无 command 方法时触发器仍显示状态')
  ncTrigger.output.props.onClick(CLICK_EVENT)
  await flush(noCmdBundle.react, ncTrigger)
  const ncPanel = await renderSettled(noCmdBundle.react, ncPanelComp, {})
  buttonByProp(ncPanel.output, 'data-tab', 'action').props.onClick()
  await flush(noCmdBundle.react, ncPanel)
  ok(textOf(ncPanel.output).includes('当前会话不可下发命令'), '[5] canCommand=false 提示当前会话不可下发命令')
  const ncButtons = buttonsOf(ncPanel.output).filter(b => typeof b.props['data-command'] === 'string')
  ok(ncButtons.length > 0 && ncButtons.every(b => b.props.disabled === true), '[5] canCommand=false 时动作按钮全部禁用')
  noCmdBundle.react.unmount(ncTrigger)
  noCmdBundle.react.unmount(ncPanel)

  // No snapshot: trigger shows no dot, tier tab context says 统计中, panel still renders.
  const nsBinding = createBinding(WORKFLOW_EVENTS)
  const cleanBundle = loadBundle()
  const cleanHost = createHost({ binding: nsBinding })
  const cleanWb = await mountWorkbench(cleanBundle, cleanHost, 's1')
  await openPanel(cleanBundle, cleanWb)
  ok(textOf(cleanWb.panel.output).includes('统计中'), '[5] 没有宿主快照时上下文占比显示「统计中」')
  eq(findAll(cleanWb.trigger.output, el => el.props.className === 'omw-trigger-dot').length, 0, '[5] 没有快照时不显示触发器圆点')
  cleanBundle.react.unmount(cleanWb.trigger)
  cleanBundle.react.unmount(cleanWb.panel)

  // CommandRow behaviour and keyed wf-tier / wf-board entries.
  const crBundle = loadBundle()
  const crHost = createHost({ binding: createBinding(WORKFLOW_EVENTS) })
  crBundle.plugin.apply(crHost.ctx)
  const findRow = key => crHost.registered.find(e => e.opts.name === 'conversation.chat.commandview' && e.opts.key === key).Component
  for (const key of ['wf-verify', 'wf-route', 'wf-tier', 'wf-board']) {
    const row = await renderSettled(crBundle.react, findRow(key), {
      sessionId: 's1',
      node: { kind: 'command', seq: 3, name: key, args: key === 'wf-tier' ? '深入' : '', outcome: { kind: 'success', text: '已完成设置' } },
    })
    ok(row.output !== null && textOf(row.output).includes('/' + key) && textOf(row.output).includes('完成'), `[5] 命令行 ${key} 正常渲染`)
    crBundle.react.unmount(row)
  }
  const nonWfRow = await renderSettled(crBundle.react, findRow('wf-verify'), {
    sessionId: 's1', node: { kind: 'command', name: 'team', args: null, outcome: null },
  })
  eq(nonWfRow.output, null, '[5] 非 wf-* 命令名不渲染 CommandRow')
  crBundle.react.unmount(nonWfRow)

  // Retain release + event unsubscribe when both trigger & panel unmount.
  const leakBundle = loadBundle({
    fetch: () => Promise.resolve({ ok: true, json: async () => ({ ok: true, value: { workflow: true } }) }),
  })
  const leakBinding = createBinding(WORKFLOW_EVENTS)
  const leakHost = createHost({ binding: leakBinding, borrowed: false })
  const leakWb = await mountWorkbench(leakBundle, leakHost, 's1')
  await openPanel(leakBundle, leakWb)
  ok(leakHost.retained.length >= 1, '[5] 打开触发器与面板后产生 retain')
  eq(leakHost.released.length, 0, '[5] 挂载期间未提前释放 retain')
  leakBundle.react.unmount(leakWb.trigger)
  leakBundle.react.unmount(leakWb.panel)
  ok(leakHost.released.includes('s1'), '[5] 卸载后 release retain')
  eq(leakBinding.listenerCount(), 0, '[5] 卸载后无残留事件订阅')
}

section('6. 切换会话页签重置 / useSyncExternalStore 缺失回退 / resize 关闭')
{
  // Panel on session s1 <-> s2 switch resets tab to tier.
  const perSession = {
    sessions: {
      binding: id => createBindingForId(id),
      retain: () => null,
    },
    slots: { inject: (name, cb) => cb(), register: () => ({ dispose() {} }) },
    get(name) { return name === 'sessions' ? this.sessions : undefined },
  }
  function createBindingForId(id) {
    return createBinding(id === 's1' ? WORKFLOW_EVENTS : STANDARD_EVENTS)
  }
  const switchBundle = loadBundle()
  switchBundle.plugin.apply(perSession)
  const PanelComp = (ctx, props, s) => switchBundle.plugin.__internals.WorkflowPanel(ctx, props, s)
  const s2Store = switchBundle.plugin.__internals.createViewStore()
  s2Store.openFor('s1', { left: 10, top: 500 })
  const sp = await renderSettled(switchBundle.react, c => PanelComp(perSession, c, s2Store), {})
  buttonByProp(sp.output, 'data-tab', 'accept').props.onClick()
  await flush(switchBundle.react, sp)
  eq(buttonByProp(sp.output, 'data-tab', 'accept').props['aria-selected'], true, '[6] 操作后验收页激活')
  s2Store.openFor('s2', { left: 10, top: 500 })
  await flush(switchBundle.react, sp)
  eq(sp.output, null, '[6] 切到非 workflow 会话 s2 不崩且面板为 null')
  s2Store.openFor('s1', { left: 10, top: 500 })
  await flush(switchBundle.react, sp)
  eq(buttonByProp(sp.output, 'data-tab', 'tier').props['aria-selected'], true, '[6] 切回会话页签重置为 tier')
  switchBundle.react.unmount(sp)

  // Fallback without useSyncExternalStore.
  const fbBundle = loadBundle({ noExternalStore: true })
  const fbHost = createHost({ binding: createBinding(WORKFLOW_EVENTS) })
  fbBundle.plugin.apply(fbHost.ctx)
  const fbTriggerComp = fbHost.registered.find(e => e.opts.name === 'conversation.input.left').Component
  const fbPanelComp = fbHost.registered.find(e => e.opts.name === 'shell.overlay').Component
  const fbTrigger = await renderSettled(fbBundle.react, fbTriggerComp, { sessionId: 's1' })
  const fbPanel = await renderSettled(fbBundle.react, fbPanelComp, {})
  eq(fbPanel.output, null, '[6] 无 useSyncExternalStore 时初始关闭')
  fbTrigger.output.props.onClick(CLICK_EVENT)
  await flush(fbBundle.react, [fbTrigger, fbPanel])
  ok(fbPanel.output !== null, '[6] 无 useSyncExternalStore 时通过 useState+useEffect 订阅打开面板')

  // window resize closes the panel and removes listener afterwards.
  fbBundle.window.dispatch('resize', { type: 'resize' })
  await flush(fbBundle.react, [fbTrigger, fbPanel])
  eq(fbPanel.output, null, '[6] window resize 关闭面板')
  eq(fbBundle.windowListenerCount('resize'), 0, '[6] 关闭后移除 window resize 监听')
  fbBundle.react.unmount(fbTrigger)
  fbBundle.react.unmount(fbPanel)
}

section('7. Cordis 未声明服务不崩溃 + hooks 顺序一致（React #310）')
{
  function createCordisContext({ declared, slots, sessions }) {
    const names = new Set(declared)
    const services = { slots, sessions }
    const base = {
      get(name) { return names.has(name) ? services[name] : undefined },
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

  const internals = loadBundle().plugin.__internals
  const hostile = createCordisContext({ declared: [], slots: undefined, sessions: undefined })
  let applyThrew = false
  try { internals.serviceOf(hostile, 'sessions'); internals.sessionsOf(hostile); } catch { applyThrew = true }
  eq(applyThrew, false, '[7] sessionsOf / serviceOf 在未声明 sessions 的敌意 ctx 上不抛错')
  eq(internals.sessionsOf(hostile), null, '[7] sessionsOf 敌意 ctx 返回 null')

  const hostiles = createHost({})
  const hostileBundle = loadBundle()
  // apply with hostile proxy (slots undeclared -> registerEntry false, effect undeclared -> guarded).
  let hostileApplyThrew = false
  try { hostileBundle.plugin.apply(hostile) } catch { hostileApplyThrew = true }
  eq(hostileApplyThrew, false, '[7] apply 在敌意 Proxy ctx（连 effect 属性都抛错）上不抛错')
  void hostiles

  const hBundle = loadBundle()
  const openStore = hBundle.plugin.__internals.createViewStore()
  openStore.openFor('s1', { left: 20, top: 500 })
  for (const [name, props] of [
    ['WorkflowTrigger', { sessionId: 's1' }],
    ['WorkflowPanel', {}],
  ]) {
    let threw = false
    let out
    try {
      const fn = hBundle.plugin.__internals[name]
      const inst = await renderSettled(hBundle.react, candidate => fn(hostile, candidate, openStore), props)
      out = inst.output
    } catch { threw = true }
    eq(threw, false, `[7] 未声明 sessions 时 ${name} 渲染不崩溃`)
    eq(out, null, `[7] 未声明 sessions 时 ${name} 降级为 null`)
  }

  // CommandRow under undeclared sessions still renders on wf-* node.
  const undeclaredSlots = createCordisContext({ declared: [], slots: undefined, sessions: undefined })
  const crB = loadBundle()
  const crOut = await renderSettled(crB.react,
    candidate => crB.plugin.__internals.CommandRow(undeclaredSlots, candidate),
    { sessionId: 's1', node: { name: 'wf-verify', args: null, outcome: { kind: 'success', text: 'ok' } } })
  ok(crOut.output !== null, '[7] 未声明 sessions 时 CommandRow 仍渲染')

  // Hook-order regression: non-workflow <-> workflow flips for Trigger & Panel.
  async function assertStableHookOrder(label, renderComponent, props, startEvents, nextEvents, expectFirstNull) {
    const b = loadBundle()
    const react = b.react
    const binding = createBinding(startEvents)
    const host = createHost({ binding })
    b.plugin.apply(host.ctx)
    const inst = await renderSettled(react, renderComponent(b.plugin.__internals, host.ctx), props)
    const firstSeq = [...(inst.hookSequences[inst.hookSequences.length - 1] || [])]
    const firstOut = inst.output
    binding.publish(nextEvents)
    inst.dirty = true
    react.rerender(inst)
    await settle(4)
    inst.output = react.rerender(inst)
    const secondSeq = [...(inst.hookSequences[inst.hookSequences.length - 1] || [])]
    eq(secondSeq.join(','), firstSeq.join(','), `[11→7] ${label} 两次不同状态渲染 hook 顺序一致`)
    eq(firstOut === null, expectFirstNull, `[11→7] ${label} 初始渲染输出符合预期（null=${expectFirstNull}）`)
    react.unmount(inst)
  }

  await assertStableHookOrder('WorkflowTrigger 非workflow→workflow',
    (it, ctx) => p => it.WorkflowTrigger(ctx, p), { sessionId: 's1' }, STANDARD_EVENTS, WORKFLOW_EVENTS, true)
  await assertStableHookOrder('WorkflowTrigger workflow→非workflow',
    (it, ctx) => p => it.WorkflowTrigger(ctx, p), { sessionId: 's1' }, WORKFLOW_EVENTS, STANDARD_EVENTS, false)

  // Panel while open in store: session flips standard -> workflow -> standard.
  {
    const b = loadBundle()
    const react = b.react
    const binding = createBinding(STANDARD_EVENTS)
    const host = createHost({ binding })
    b.plugin.apply(host.ctx)
    const store = b.plugin.__internals.createViewStore()
    store.openFor('s1', { left: 10, top: 600 })
    const Panel = candidate => b.plugin.__internals.WorkflowPanel(host.ctx, candidate, store)
    const inst = await renderSettled(react, Panel, {})
    const seq0 = inst.hookSequences[inst.hookSequences.length - 1] || []
    eq(inst.output, null, '[7] 打开的 store 但非 workflow 会话面板为 null')
    binding.publish(WORKFLOW_EVENTS)
    inst.dirty = true
    await flush(react, inst)
    const seq1 = inst.hookSequences[inst.hookSequences.length - 1] || []
    eq(seq1.join(','), seq0.join(','), '[7] Panel 非workflow→workflow hook 顺序完全一致')
    ok(inst.output !== null, '[7] Panel 切到 workflow 后成功渲染（未被 React #310 丢弃）')
    binding.publish(STANDARD_EVENTS)
    inst.dirty = true
    await flush(react, inst)
    eq(inst.output, null, '[7] Panel workflow→非workflow 回到 null')
    eq((inst.hookSequences[inst.hookSequences.length - 1] || []).join(','), seq0.join(','), '[7] Panel workflow→非workflow hook 顺序一致')
    react.unmount(inst)
  }

  // CommandRow missing node -> with node hook sequence unchanged.
  {
    const b = loadBundle()
    const host = createHost({ binding: createBinding(WORKFLOW_EVENTS) })
    b.plugin.apply(host.ctx)
    const inst = await renderSettled(b.react, p => b.plugin.__internals.CommandRow(host.ctx, p), { sessionId: 's1' })
    const seq0 = inst.hookSequences[inst.hookSequences.length - 1]
    inst.props = { sessionId: 's1', node: { name: 'wf-verify', args: null, outcome: null } }
    inst.dirty = true
    b.react.rerender(inst)
    eq((inst.hookSequences[inst.hookSequences.length - 1] || []).join(','), seq0.join(','), '[7] CommandRow 有无 node 的 hook 顺序一致')
    b.react.unmount(inst)
  }
}

section('8. 宿主支持行：tierCapOfSession 与 buildSnapshot 的 tierCap / context')
{
  const support = await import('../preset/client-support.mjs')
  eq(typeof support.tierCapOfSession, 'function', '[8] 导出 tierCapOfSession')

  const events = [
    { type: 'command/run', seq: 1, data: { name: 'wf-tier', commandId: 'a', args: '深入' } },
    { type: 'command/run', seq: 2, data: { name: 'wf-tier', commandId: 'b', args: '快速' } },
    { type: 'command/done', seq: 3, data: { commandId: 'b', kind: 'error' } },
    { type: 'command/run', seq: 4, data: { name: 'wf-tier', commandId: 'c', rawInput: '标准档' } },
    { type: 'command/done', seq: 5, data: { commandId: 'c', kind: 'success' } },
  ]
  eq(support.tierCapOfSession({ snapshotEvents: () => events }), 'standard', '[8] 失败 run 忽略，最后一次成功 run（标准档）生效')
  eq(support.tierCapOfSession({ snapshotEvents: () => events.slice(0, 3) }), 'deep', '[8] 后续快速失败回退到之前的深入')
  eq(support.tierCapOfSession({ events: [{ type: 'command/run', data: { name: 'wf-tier', args: 'deep' } }] }), 'deep', '[8] 无 snapshotEvents 时读 session.events')
  eq(support.tierCapOfSession({ snapshotEvents: () => { throw new Error('disposed') } }), 'standard', '[8] 事件读取抛错返回默认 standard')
  eq(support.tierCapOfSession({ snapshotEvents: () => [] }, 'quick'), 'quick', '[8] defaultCap 参数生效')

  const session = {
    header: { agentPreset: 'workflow', cwd: '/tmp/project' },
    snapshotEvents: () => [
      { type: 'agent-preset/selected', data: { agentPreset: 'workflow' } },
      { type: 'command/run', seq: 10, data: { name: 'wf-tier', commandId: 'k1', args: '快速' } },
      { type: 'command/done', seq: 11, data: { commandId: 'k1', kind: 'success' } },
    ],
  }
  let pressureSessionArg = null
  const tokenMeter = {
    contextPressure(s) {
      pressureSessionArg = s
      return { pressureTokens: 26000, contextWindow: 50000 }
    },
  }
  const guardState = {
    peek: id => (id === 's1'
      ? { chain: { steers: 2, capped: true, lastRule: 'evidence', lastTurn: 3 }, options: { maxSteersPerChain: 4, handoffThreshold: 0.65 }, handoffNotified: true }
      : undefined),
  }
  const ctx = {
    get: name => {
      if (name === 'agents') return { get: id => (id === 's1' ? { session } : undefined) }
      if (name === 'tokenMeter') return tokenMeter
      return undefined
    },
  }
  const snapshot = await support.buildSnapshot(ctx, 's1', {
    guardState,
    now: () => '2026-12-28T00:00:00.000Z',
    resolveTelemetrySources: async () => ({ paths: [] }),
    readTelemetry: async () => ({ records: [] }),
  })
  eq(snapshot.workflow, true, '[8] workflow 会话 workflow: true')
  eq(snapshot.tierCap, 'quick', '[8] buildSnapshot.tierCap 来自 wf-tier 事件（quick）')
  eq(snapshot.defaultTierCap, 'standard', '[8] buildSnapshot.defaultTierCap 为 standard')
  ok(pressureSessionArg === session, '[8] contextPressure 收到的是真实 session 对象（record 不是名字）')
  eq(snapshot.context?.ratio, 0.52, '[8] context.ratio = pressureTokens / contextWindow = 0.52')
  eq(snapshot.context?.pressureTokens, 26000, '[8] context.pressureTokens 透传')
  eq(snapshot.context?.contextWindow, 50000, '[8] context.contextWindow 透传')
  eq(snapshot.context?.handoffThreshold, 0.65, '[8] context.handoffThreshold 取 record.options.handoffThreshold')
  eq(snapshot.context?.handoffNotified, true, '[8] context.handoffNotified 取 record.handoffNotified')
  eq(snapshot.chain?.steers, 2, '[8] 原 chain 字段保持兼容')
  eq(snapshot.options?.maxSteersPerChain, 4, '[8] 原 options 字段保持兼容')
  eq(snapshot.telemetry?.decisions, 0, '[8] 原 telemetry 字段保持兼容')

  // Without guard record yet (no turns run): contextPressure still called, defaults threshold 0.5.
  const noRecordCtx = {
    get: name => (name === 'sessions' ? { get: () => session } : (name === 'tokenMeter' ? tokenMeter : undefined)),
  }
  const freshSnap = await support.buildSnapshot(noRecordCtx, 'other-session', {
    guardState,
    telemetry: false,
  })
  eq(freshSnap.workflow, true, '[8] 没有 guard record 的新 workflow 会话仍 workflow: true')
  eq(freshSnap.context?.ratio, 0.52, '[8] 未跑轮次也尝试读取 contextPressure 得到 ratio')
  eq(freshSnap.context?.handoffThreshold, 0.5, '[8] 无 record.options 时 handoffThreshold 默认 0.5')
  eq(freshSnap.context?.handoffNotified, false, '[8] 无 record 时 handoffNotified 默认 false')

  // tokenMeter throws / missing -> ratio and numeric fields null.
  const brokenMeterCtx = {
    get: name => (name === 'sessions' ? { get: () => session } : (name === 'tokenMeter' ? { contextPressure() { throw new Error('meter down') } } : undefined)),
  }
  const brokenSnap = await support.buildSnapshot(brokenMeterCtx, 's1', { guardState, telemetry: false })
  eq(brokenSnap.context?.ratio, null, '[8] contextPressure 抛错时 ratio=null')
  eq(brokenSnap.context?.pressureTokens, null, '[8] contextPressure 抛错时 pressureTokens=null')
  eq(brokenSnap.context?.contextWindow, null, '[8] contextPressure 抛错时 contextWindow=null')

  const zeroWindowCtx = {
    get: name => (name === 'sessions' ? { get: () => session } : (name === 'tokenMeter' ? { contextPressure: () => ({ pressureTokens: 100, contextWindow: 0 }) } : undefined)),
  }
  eq((await support.buildSnapshot(zeroWindowCtx, 's1', { guardState, telemetry: false })).context.ratio, null, '[8] contextWindow=0 时 ratio=null')

  const foreign = { header: { agentPreset: 'standard' } }
  const foreignCtx = { get: name => (name === 'sessions' ? { get: () => foreign } : undefined) }
  const foreignSnapshot = await support.buildSnapshot(foreignCtx, 's1', { guardState })
  eq(foreignSnapshot.workflow, false, '[8] 非 workflow 会话仍 workflow: false')
  eq(foreignSnapshot.reason, 'not-workflow-preset', '[8] 非 workflow 原因 not-workflow-preset')
  eq(foreignSnapshot.chain, null, '[8] 非 workflow chain 为 null')
  eq(foreignSnapshot.tierCap, null, '[8] 非 workflow 不带 tierCap（null）')

  const missing = await support.buildSnapshot({ get: () => undefined }, 's1', { guardState })
  eq(missing.workflow, false, '[8] 找不到活会话 workflow: false')
  eq(missing.reason, 'no-live-session', '[8] 原因 no-live-session')

  // Route still works end-to-end via apply(ctx).
  const routes = []
  const routeCtx = {
    get: name => (name === 'connection'
      ? { fetch: { register(route) { routes.push(route); return async () => {} } } }
      : (name === 'agents' ? { get: () => ({ session }) } : (name === 'tokenMeter' ? tokenMeter : undefined))),
    effect(fn) { fn(); return () => {} },
  }
  support.apply(routeCtx)
  eq(routes.length, 1, '[8] apply 只注册一条快照路由')
  const okRes = await routes[0].fetch(new Request('http://host/api/oh-my-workflow.snapshot', {
    method: 'POST',
    body: JSON.stringify({ sessionId: 's1', telemetry: false }),
  }))
  const body = await okRes.json()
  eq(okRes.status, 200, '[8] 路由返回 200')
  eq(body.value?.tierCap, 'quick', '[8] 路由响应带 tierCap')
  eq(body.value?.context?.ratio, 0.52, '[8] 路由响应带 context.ratio')
  const badRes = await routes[0].fetch(new Request('http://host/api/oh-my-workflow.snapshot', { method: 'POST', body: 'not json' }))
  eq(badRes.status, 400, '[8] 非 JSON body 返回 400')
}

section('9. 新增回归：命令业务失败、幽灵轮次、切会话残留、阈值与手动导出')
{
  const pureBundle = loadBundle()
  const pure = pureBundle.plugin.__internals

  const baseTurn = pure.latestTurn(VERIFIED_WORKFLOW_EVENTS)
  const withCmds = [
    ...VERIFIED_WORKFLOW_EVENTS,
    { type: 'turn/end', seq: 800, data: { turn: baseTurn } },
    { type: 'command/run', seq: 801, data: { commandId: 'cghost', name: 'wf-tier', args: '快速' } },
    { type: 'command/done', seq: 802, data: { commandId: 'cghost', kind: 'success' } },
  ]
  eq(pure.latestTurn(withCmds), baseTurn, '[9] turn/end 后的命令日志事件不会把 latestTurn 推进到幽灵轮次')

  const st = pure.commandDoneState([
    { type: 'command/run', seq: 1, data: { commandId: 'c1', name: 'wf-board', args: ' on' } },
    { type: 'command/done', seq: 2, data: { commandId: 'c1', kind: 'error', text: '任务板未启用' } },
  ], '/wf-board on', {})
  ok(st.state === 'done' && st.ok === false && st.error === '任务板未启用', '[9] commandDoneState 从 command/done 识别宿主业务错误文本')

  {
    const shared = createBinding(VERIFIED_WORKFLOW_EVENTS)
    let sharedLive = [...VERIFIED_WORKFLOW_EVENTS]
    let seqCursor = 950
    shared.commandImpl = line => {
      const name = line.split(' ')[0].slice(1)
      const id = 'd' + (++seqCursor)
      sharedLive = [...sharedLive,
        { type: 'command/run', seq: ++seqCursor, data: { commandId: id, name } },
        { type: 'command/done', seq: ++seqCursor, data: { commandId: id, kind: 'error', text: '请先执行 /wf-board on' } }]
      shared.publish(sharedLive)
      return Promise.resolve({ ok: true, value: { matched: true } })
    }
    let seenErr = 'UNSET'
    await pure.invokeCommand({ session: { command: l => shared.session.command(l) }, eventSource: shared.eventSource }, '/wf-board on', err => { seenErr = err })
    eq(seenErr, '请先执行 /wf-board on', '[9] invokeCommand 在 RPC 成功回执下仍展示 command/done 业务错误')

    const host = createHost({ binding: shared })
    pureBundle.plugin.apply(host.ctx)
    const trig = host.registered.find(e => e.opts.name === 'conversation.input.left').Component
    const pnl = host.registered.find(e => e.opts.name === 'shell.overlay').Component
    const r = pureBundle.react
    const tInst = await renderSettled(r, trig, { sessionId: 's1' })
    const pInst = await renderSettled(r, pnl, {})
    tInst.output.props.onClick(CLICK_EVENT)
    await flush(r, [tInst, pInst])
    buttonByProp(pInst.output, 'data-tab', 'action').props.onClick()
    await flush(r, pInst)
    buttonByProp(pInst.output, 'data-command', '/wf-board on').props.onClick()
    await flush(r, [tInst, pInst])
    ok(pInst.output !== null, '[9] 动作命令业务失败后不关闭面板')
    const alerts = findAll(pInst.output, el => el.props && el.props.role === 'alert')
    ok(alerts.length === 1 && textOf(alerts[0]).includes('请先执行 /wf-board on'), '[9] 动作命令业务失败在面板 role=alert 显示具体原因')
    r.unmount(tInst)
    r.unmount(pInst)
  }

  {
    const b = loadBundle()
    const host = createHost({ binding: createBinding(VERIFIED_WORKFLOW_EVENTS) })
    b.plugin.apply(host.ctx)
    const trig = host.registered.find(e => e.opts.name === 'conversation.input.left').Component
    const pnl = host.registered.find(e => e.opts.name === 'shell.overlay').Component
    const r = b.react
    const tInst = await renderSettled(r, trig, { sessionId: 's1' })
    const pInst = await renderSettled(r, pnl, {})
    tInst.output.props.onClick(CLICK_EVENT)
    await flush(r, [tInst, pInst])
    ok(pInst.output !== null, '[9] 切会话前浮层已打开')
    r.unmount(tInst)
    await flush(r, pInst)
    eq(pInst.output, null, '[9] 触发器卸载（切会话/切预设）时自动收起面板，不向旧会话下发命令')
  }

  {
    const snap = { workflow: true, context: { ratio: 0.55, handoffThreshold: 0.6, handoffNotified: false } }
    const b = loadBundle({ fetch: () => Promise.resolve({ ok: true, json: async () => ({ ok: true, value: snap }) }) })
    const host = createHost({ binding: createBinding(VERIFIED_WORKFLOW_EVENTS) })
    b.plugin.apply(host.ctx)
    const trig = host.registered.find(e => e.opts.name === 'conversation.input.left').Component
    const pnl = host.registered.find(e => e.opts.name === 'shell.overlay').Component
    const r = b.react
    const tInst = await renderSettled(r, trig, { sessionId: 's1' })
    const pInst = await renderSettled(r, pnl, {})
    await flush(r, [tInst, pInst])
    ok(findAll(tInst.output, el => el.props && el.props.className === 'omw-trigger-dot').length === 0, '[9] 阈值配置为 60% 时，55% 不亮交接提醒点')
    tInst.output.props.onClick(CLICK_EVENT)
    await flush(r, [tInst, pInst])
    ok(textOf(pInst.output).includes('交接阈值 60%') && !textOf(pInst.output).includes('上下文已达 50%'), '[9] 面板文案使用配置的 handoffThreshold 60%')
  }

  ok(pure.CSS.includes('pointer-events:auto') && !pure.CSS.includes('#fca5a5') && !pure.CSS.includes('color:#fbbf24')
    && pure.CSS.includes('var(--dsw-alias-state-error-primary'), '[9] CSS 包含 pointer-events:auto 且移除低对比度硬编码浅色文字')

  {
    const calls = []
    const b = loadBundle({
      fetch: (route, init) => {
        const body = JSON.parse(init.body)
        if (body.action === 'export-plan') {
          calls.push({ route, body })
          if (body.path === 'D:/bad') {
            return Promise.resolve({ ok: false, status: 400, json: async () => ({ ok: false, error: { code: 'bad', message: '导出目录不可写' } }) })
          }
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, value: { path: 'D:/saved/plan.md', title: 't', bytes: 10 } }) })
        }
        return Promise.resolve({ ok: true, json: async () => ({ ok: true, value: { workflow: true, tierCap: 'standard', context: { ratio: 0.2, handoffThreshold: 0.5 } } }) })
      },
    })
    const okRes = await b.plugin.__internals.exportLatestPlan('s1', 'D:/out/a.md')
    eq(okRes.ok, true, '[9] exportLatestPlan 成功响应')
    eq(calls[0].body.path, 'D:/out/a.md', '[9] exportLatestPlan 发送自定义路径与 export-plan action')
    const errRes = await b.plugin.__internals.exportLatestPlan('s1', 'D:/bad')
    eq(errRes.error, '导出目录不可写', '[9] exportLatestPlan 解析宿主错误 message')

    const host = createHost({ binding: createBinding(VERIFIED_WORKFLOW_EVENTS) })
    b.plugin.apply(host.ctx)
    const trig = host.registered.find(e => e.opts.name === 'conversation.input.left').Component
    const pnl = host.registered.find(e => e.opts.name === 'shell.overlay').Component
    const r = b.react
    const tInst = await renderSettled(r, trig, { sessionId: 's1' })
    const pInst = await renderSettled(r, pnl, {})
    tInst.output.props.onClick(CLICK_EVENT)
    await flush(r, [tInst, pInst])
    buttonByProp(pInst.output, 'data-tab', 'action').props.onClick()
    await flush(r, pInst)
    const exportBtn = findAll(pInst.output, el => el.props && el.props['data-omw'] === 'export-plan')[0]
    ok(exportBtn !== undefined, '[9] 操作页存在「导出最近计划为 .md」按钮')
    ok(String(exportBtn.props.title || '').includes('绝不覆盖'), '[9] 导出按钮悬停提示说明手动导出与不覆盖规则')
    exportBtn.props.onClick()
    await flush(r, [tInst, pInst])
    const resultNodes = findAll(pInst.output, el => el.props && el.props['data-omw'] === 'export-result')
    ok(pInst.output !== null && resultNodes.length === 1 && textOf(resultNodes[0]).includes('D:/saved/plan.md'), '[9] 导出成功后面板保持打开并显示导出文件路径')
    r.unmount(tInst)
    r.unmount(pInst)
  }
}

if (failures.length > 0) {
  console.log(`\n❌ 客户端冒烟失败 ${failures.length} 项（通过 ${passed} 项）：`)
  for (const failure of failures) console.log(`   - ${failure}`)
  process.exit(1)
}
console.log(`\n✅ 客户端冒烟通过 ${passed} 项（Node 侧；浏览器行为见 README 的人工验收清单）`)

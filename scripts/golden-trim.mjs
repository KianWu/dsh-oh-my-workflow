#!/usr/bin/env node
/**
 * Cut a real DSH session log down to a reviewable golden fixture.
 *
 *   node scripts/golden-trim.mjs --source <raw.jsonl> --out <name.jsonl>
 *        [--turns 5,6,10] [--ptc-view] [--note "<provenance>"]
 *
 * The raw logs live outside this repository (`D:/CodeFile/Agents/.tmp/*.jsonl`
 * on the machine that produced them) and may disappear at any time, so the
 * fixtures this script writes are committed snapshots. Re-running the script
 * needs the raw log again; `npm test` never needs it.
 *
 * ## Trimming rules (also documented in `test/fixtures/sessions/README.md`)
 *
 * 1. **Event types.** Only what the guard reads survives: `turn/start`,
 *    `turn/end`, `user/message`, `tool/call`, `tool/result`,
 *    `workspace/changes`, `step/start`, `step/end`. Everything else is
 *    dropped and counted — including `assistant/message`, `request/*`,
 *    `compaction/*`, `job/*`, `approval/*`, `tool/ptc-dispatch*`.
 * 2. **Fields.** Only the fields the guard reads survive. `tool/call.arguments`
 *    is kept **in full** (the guard matches verification commands against the
 *    basename of the files a turn changed) and `tool/result` keeps its **full
 *    text blocks** (the guard falls back to the host's `[exit code: N]`
 *    marker). `user/message.content` is dropped: only `source.kind` decides
 *    whether a turn was opened by a human. `tool/result.meta` is projected to
 *    the OPS facts the guard reads (`opsOutcome`, `opsShell`, `exitCode`
 *    shapes) and nothing else.
 * 3. **Turns.** `--turns` keeps a subset so a fixture stays under 300 KB
 *    without truncating any text the guard reads. Attribution is computed over
 *    the **whole** log while streaming, and the script then re-reads its own
 *    output and fails if re-attributing the fixture would move any event to a
 *    different turn.
 * 4. **Sensitive content.** Every kept event is scanned (see
 *    `SENSITIVE_PATTERNS` in `golden-lib.mjs`), in this order:
 *    - credential-shaped hits and `X:\Users\<name>` (in **any** escaping depth:
 *      a JSONL line escapes a separator once in a text block and twice inside
 *      `tool/call.arguments`);
 *    - machine-specific absolute prefixes — the session's own `cwd` is added
 *      automatically, `--redact-prefix` adds more (the workspace root, a
 *      project root);
 *    - a drive-root safety net, so no `X:\firstSegment` survives;
 *    - machine literals: `os.userInfo().username` **and** the home directory
 *      basename (on Windows the home is often named after a numeric account
 *      id, which is a different string from the user name).
 *    Everything is replaced by `«redacted:<id>»` and counted. Bare keywords in
 *    prose and environment-variable names (`apiKeyEnv: MAGPIE_GATEWAY_KEY`) are
 *    counted, recorded in `MANIFEST.json` and left alone. The script refuses to
 *    finish if its own post-write scan still finds a hard hit, a machine
 *    literal, a user home or a drive root.
 * 5. **`--ptc-view`.** Derives a second fixture from the same log in which every
 *    `tool/ptc-dispatch` event becomes a `tool/call` + `tool/result` pair (the
 *    turn and step are taken from the root call) and the root `run_code`
 *    events are dropped. **The guard does not read these events in
 *    production** — this view exists to measure the blind spot, not to claim
 *    coverage.
 *
 * @module dsh-oh-my-workflow/scripts/golden-trim
 */
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

import {
  KEEP_EVENT_TYPES,
  MANIFEST_FILE,
  MAX_FIXTURE_BYTES,
  SESSIONS_DIR,
  defaultRedactLiterals,
  literalDigest,
  parseJsonl,
  redactSensitive,
  scanFixture,
} from './golden-lib.mjs'
import { attributeTurns } from '../preset/guard/events.mjs'

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function parseArgs(argv) {
  const args = { turns: null, ptcView: false, note: '', softNote: '', source: '', out: '', literals: [], prefixes: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--source') args.source = argv[++index] ?? ''
    else if (arg === '--out') args.out = argv[++index] ?? ''
    else if (arg === '--turns') args.turns = argv[++index] ?? ''
    else if (arg === '--note') args.note = argv[++index] ?? ''
    else if (arg === '--soft-note') args.softNote = argv[++index] ?? ''
    else if (arg === '--redact') args.literals.push(argv[++index] ?? '')
    else if (arg === '--redact-prefix') args.prefixes.push(argv[++index] ?? '')
    else if (arg === '--ptc-view') args.ptcView = true
    else throw new Error(`不认识的参数：${arg}`)
  }
  if (args.source === '') throw new Error('缺少 --source <raw.jsonl>')
  if (args.out === '') throw new Error('缺少 --out <name.jsonl>')
  if (!args.out.endsWith('.jsonl')) throw new Error('--out 必须以 .jsonl 结尾')
  const turns = args.turns === null || args.turns === ''
    ? null
    : args.turns.split(',').map(part => Number(part.trim())).filter(Number.isInteger)
  if (turns !== null && turns.length === 0) throw new Error('--turns 没有解析出任何轮次号')
  return {
    ...args,
    turnList: turns,
    literals: [...new Set([...defaultRedactLiterals(), ...args.literals])].filter(value => value !== ''),
    prefixes: [...new Set(args.prefixes)].filter(value => value !== ''),
  }
}

/** Only the text blocks; the guard's `contentText` ignores every other block. */
function textBlocks(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return []
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
}

/** The OPS / process facts `evidence.mjs` and `mutations.mjs` actually read. */
function projectMeta(meta) {
  if (!isRecord(meta)) return undefined
  const out = {}
  if (isRecord(meta.opsOutcome)) out.opsOutcome = meta.opsOutcome
  if (isRecord(meta.opsShell)) out.opsShell = meta.opsShell
  if (isRecord(meta.presentationMeta) && isRecord(meta.presentationMeta.opsOutcome)) {
    out.presentationMeta = { opsOutcome: meta.presentationMeta.opsOutcome }
  }
  for (const key of ['exitCode', 'signal']) {
    if (meta[key] !== undefined) out[key] = meta[key]
  }
  for (const key of ['shell', 'bash', 'pwsh', 'process']) {
    if (isRecord(meta[key]) && meta[key].exitCode !== undefined) out[key] = { exitCode: meta[key].exitCode }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function projectToolCall(event) {
  const data = event.data ?? {}
  const projected = {
    type: 'tool/call',
    seq: event.seq,
    data: {
      turn: data.turn,
      step: data.step,
      callId: data.callId,
      name: data.name,
      arguments: data.arguments,
    },
  }
  if (event.surfaceOp !== undefined) projected.surfaceOp = event.surfaceOp
  return projected
}

function projectToolResult(event) {
  const data = event.data ?? {}
  const message = isRecord(data.message) ? data.message : {}
  const projectedMessage = {
    role: message.role,
    source: message.source,
    toolCallId: message.toolCallId,
    content: textBlocks(message.content),
    isError: message.isError === true,
  }
  const messageMeta = projectMeta(message.meta)
  if (messageMeta !== undefined) projectedMessage.meta = messageMeta
  const projected = {
    type: 'tool/result',
    seq: event.seq,
    data: { turn: data.turn, step: data.step, message: projectedMessage },
  }
  const meta = projectMeta(data.meta)
  if (meta !== undefined) projected.data.meta = meta
  if (event.surfaceOp !== undefined) projected.surfaceOp = event.surfaceOp
  return projected
}

function projectSimple(event) {
  const projected = { type: event.type, seq: event.seq, data: {} }
  const data = event.data ?? {}
  for (const key of ['turn', 'step', 'reason']) {
    if (data[key] !== undefined) projected.data[key] = data[key]
  }
  if (event.type === 'user/message') {
    projected.data.role = data.role
    projected.data.source = isRecord(data.source) ? { kind: data.source.kind } : data.source
  }
  if (event.surfaceOp !== undefined) projected.surfaceOp = event.surfaceOp
  return projected
}

/** A `tool/ptc-dispatch` event rewritten as the call/result pair it stands for. */
function liftPtc(event, rootCalls) {
  const data = event.data ?? {}
  const root = rootCalls.get(data.rootCallId)
  const turn = root?.turn
  const step = root?.step
  const callId = typeof data.subCallId === 'string' ? data.subCallId : `${data.rootCallId}:ptc:?`
  const call = {
    type: 'tool/call',
    seq: event.seq,
    derived: 'tool/ptc-dispatch',
    data: {
      turn,
      step,
      callId,
      name: data.name,
      arguments: JSON.stringify(isRecord(data.arguments) ? data.arguments : {}),
    },
  }
  const message = {
    role: 'tool',
    source: { kind: 'tool', callId },
    toolCallId: callId,
    content: textBlocks(data.content),
    isError: data.isError === true,
  }
  const result = {
    type: 'tool/result',
    seq: event.seq,
    derived: 'tool/ptc-dispatch',
    data: { turn, step, message },
  }
  const meta = projectMeta(data.meta)
  if (meta !== undefined) result.data.meta = meta
  return [call, result]
}

const KEEP = new Set(KEEP_EVENT_TYPES)

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const outFile = join(SESSIONS_DIR, args.out)

  const sourceCounts = new Map()
  const keptCounts = new Map()
  const kept = []
  const rootCalls = new Map()
  const unassignedPtc = []
  const prefixes = [...args.prefixes]
  let lines = 0
  let badLines = 0
  let sourceBytes = 0
  let current
  let closed = false

  const rl = createInterface({ input: createReadStream(args.source, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of rl) {
    sourceBytes += Buffer.byteLength(line, 'utf8')
    if (line.trim() === '') continue
    lines += 1
    let event
    try {
      event = JSON.parse(line)
    } catch {
      badLines += 1
      continue
    }
    const type = typeof event?.type === 'string' ? event.type : '(none)'
    sourceCounts.set(type, (sourceCounts.get(type) ?? 0) + 1)

    // The session's own working directory is a machine-specific prefix; redact
    // it without being told, so a regeneration cannot forget.
    if (type === 'session' && typeof event?.cwd === 'string' && event.cwd.trim() !== '') {
      prefixes.push(event.cwd.trim())
    }

    // Mirror `attributeTurns` over the WHOLE log, including dropped events:
    // a dropped event that declares a turn still moves the attribution cursor.
    const declared = event?.data?.turn
    if (typeof declared === 'number') {
      current = declared
      closed = event?.type === 'turn/end'
    } else if (typeof current === 'number' && closed) {
      current += 1
      closed = false
    }
    const attributedTurn = current

    if (type === 'tool/call' && typeof event.data?.callId === 'string') {
      rootCalls.set(event.data.callId, { turn: event.data.turn, step: event.data.step })
    }

    const wanted = args.turnList === null || args.turnList.includes(attributedTurn)
    if (!wanted) continue

    let projected
    if (args.ptcView) {
      if (type === 'tool/ptc-dispatch') {
        const [call, result] = liftPtc(event, rootCalls)
        if (typeof call.data.turn !== 'number') unassignedPtc.push(call.data.callId)
        for (const item of [call, result]) {
          kept.push({ event: item, turn: attributedTurn })
          keptCounts.set(item.type, (keptCounts.get(item.type) ?? 0) + 1)
        }
        continue
      }
      if (type === 'tool/call' || type === 'tool/result') continue
      if (!KEEP.has(type)) continue
      projected = projectSimple(event)
    } else if (!KEEP.has(type)) {
      continue
    } else if (type === 'tool/call') {
      projected = projectToolCall(event)
    } else if (type === 'tool/result') {
      projected = projectToolResult(event)
    } else {
      projected = projectSimple(event)
    }
    kept.push({ event: projected, turn: attributedTurn })
    keptCounts.set(type, (keptCounts.get(type) ?? 0) + 1)
  }

  // ---- redact, then write ----
  const uniquePrefixes = [...new Set(prefixes.map(value => value.replace(/[\\/]+$/, '')))].filter(value => value !== '')
  const redactions = new Map()
  const linesOut = []
  for (const entry of kept) {
    const { text, counts } = redactSensitive(JSON.stringify(entry.event), {
      literals: args.literals,
      prefixes: uniquePrefixes,
    })
    for (const [id, count] of Object.entries(counts)) redactions.set(id, (redactions.get(id) ?? 0) + count)
    linesOut.push(text)
  }
  const body = `${linesOut.join('\n')}\n`
  const bytes = Buffer.byteLength(body, 'utf8')
  if (bytes > MAX_FIXTURE_BYTES) {
    throw new Error(`fixture 超过 ${MAX_FIXTURE_BYTES} 字节（实际 ${bytes}）：减少 --turns 或换一段日志`)
  }

  // ---- verify: re-attributing the fixture must not move any event ----
  const { events: reparsed } = parseJsonl(body)
  const reattributed = attributeTurns(reparsed)
  if (reattributed.length !== kept.length) {
    throw new Error(`回读校验失败：写出 ${kept.length} 个事件，回读 ${reattributed.length} 个`)
  }
  const moved = []
  for (let index = 0; index < kept.length; index += 1) {
    if (reattributed[index].turn !== kept[index].turn) {
      moved.push({ seq: kept[index].event.seq, type: kept[index].event.type, from: kept[index].turn, to: reattributed[index].turn })
    }
  }
  if (moved.length > 0) {
    throw new Error(`回读校验失败：${moved.length} 个事件在裁剪后被归到别的轮次（例如 ${JSON.stringify(moved.slice(0, 3))}）`)
  }

  writeFileSync(outFile, body, 'utf8')

  // ---- manifest ----
  const scan = scanFixture(body, { literals: args.literals })
  const entry = {
    file: args.out,
    source: args.source.replace(/\\/g, '/'),
    sourceBytes,
    sourceLines: lines,
    sourceBadLines: badLines,
    view: args.ptcView ? 'ptc-view' : 'root-events',
    turns: args.turnList === null ? 'all' : [...args.turnList],
    lines: linesOut.length,
    bytes,
    keptEvents: Object.fromEntries([...keptCounts.entries()].sort()),
    sourceEvents: Object.fromEntries([...sourceCounts.entries()].sort()),
    ptcSubCalls: sourceCounts.get('tool/ptc-dispatch') ?? 0,
    ptcSubCallsWithoutRootCall: unassignedPtc.length,
    // Digests only: committing the literal itself would defeat the redaction.
    redactLiteralDigests: args.literals.map(literalDigest),
    redactPrefixDigests: uniquePrefixes.map(literalDigest),
    redactions: Object.fromEntries([...redactions.entries()].sort()),
    sensitive: scan,
    softNote: args.softNote,
    note: args.note,
  }

  let manifest = { schema: 1, fixtures: [] }
  try {
    const parsed = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'))
    if (isRecord(parsed) && Array.isArray(parsed.fixtures)) manifest = parsed
  } catch {
    // First write: start a fresh manifest.
  }
  manifest.schema = 1
  manifest.fixtures = manifest.fixtures
    .filter(item => isRecord(item) && item.file !== args.out)
    .concat([entry])
    .sort((left, right) => String(left.file).localeCompare(String(right.file)))
  writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  console.log(`已写出 ${outFile}`)
  console.log(`  来源：${args.source}（${sourceBytes} 字节 / ${lines} 行）`)
  console.log(`  视图：${entry.view}；轮次：${JSON.stringify(entry.turns)}`)
  console.log(`  保留事件：${JSON.stringify(entry.keptEvents)}`)
  console.log(`  体积：${bytes} 字节 / ${linesOut.length} 行（上限 ${MAX_FIXTURE_BYTES}）`)
  console.log(`  脱敏字面量：${args.literals.length} 个（摘要 ${JSON.stringify(entry.redactLiteralDigests)}）`)
  console.log(`  脱敏前缀：${uniquePrefixes.length} 个（摘要 ${JSON.stringify(entry.redactPrefixDigests)}）`)
  console.log(`  脱敏：${JSON.stringify(entry.redactions)}`)
  console.log(`  扫描（写出的文件）：hard=${JSON.stringify(scan.hard)} soft=${JSON.stringify(scan.soft)} literals=${JSON.stringify(scan.literals)} userHomes=${scan.userHomes} driveRoots=${scan.driveRoots}`)
  console.log(`  PTC 子调用（来源日志全量）：${entry.ptcSubCalls}，其中 ${unassignedPtc.length} 个找不到根调用`)
  if (scan.hard.length > 0 || scan.literals.length > 0 || scan.userHomes > 0 || scan.driveRoots > 0) {
    throw new Error('写出后扫描仍发现敏感内容或绝对路径；fixture 不应入库')
  }
}

main().catch(error => {
  console.error(`❌ golden-trim 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})

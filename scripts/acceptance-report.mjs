#!/usr/bin/env node
/**
 * Acceptance + measurement report.
 *
 *   node scripts/acceptance-report.mjs
 *   node scripts/acceptance-report.mjs --json
 *   node scripts/acceptance-report.mjs --runs <dir> --telemetry <dir|file> --cwd <dir>
 *
 * It aggregates three sources into one comparable snapshot:
 *
 *  1. `scripts/acceptance/runs/<id>/RESULT.md` — the acceptance task set. The
 *     harness has **no model execution**: a run only exists after a human ran
 *     the task in a real DSH session, so an empty `runs` directory is a normal
 *     state, not an error.
 *  2. Guard decision telemetry — the same files `/wf-status` reads, through the
 *     same helpers, so the two can never disagree.
 *  3. The golden fixtures + baseline — the real-log evidence for how much the
 *     guard misses, in particular the PTC sub-calls it never reads.
 *
 * Every rate prints its own definition, because "达成率" and "steer 命中率"
 * are meaningless without knowing the denominator. Missing data prints an
 * explicit "no data" line and the exit code stays 0.
 *
 * @module dsh-oh-my-workflow/scripts/acceptance-report
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { TASKS } from './acceptance/tasks.mjs'
import {
  GOLDEN_FILE,
  MANIFEST_FILE,
  ROOT,
  readJson,
} from './golden-lib.mjs'
import {
  listTelemetry,
  readTelemetry,
  resolveTelemetrySources,
  summarizeTelemetry,
} from '../preset/commands.mjs'

const DEFAULT_RUNS = join(ROOT, 'scripts', 'acceptance', 'runs')

function parseArgs(argv) {
  const args = { runs: DEFAULT_RUNS, telemetry: null, cwd: process.cwd(), json: false, golden: true }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--runs') args.runs = resolve(argv[++index] ?? '')
    else if (arg === '--telemetry') args.telemetry = resolve(argv[++index] ?? '')
    else if (arg === '--cwd') args.cwd = resolve(argv[++index] ?? '')
    else if (arg === '--json') args.json = true
    else if (arg === '--no-golden') args.golden = false
    else throw new Error(`不认识的参数：${arg}`)
  }
  return args
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// `\b` does not fire after a CJK character in JavaScript regexes, so the
// Chinese alternatives must not be followed by a word boundary.
const PASS_RE = /^\s*(?:(?:pass|passed|ok|yes)\b|通过|是|✅)/i
const FAIL_RE = /^\s*(?:(?:fail|failed|no)\b|失败|否|✗|❌)/i

/** `通过 / 失败：` field of a RESULT.md, classified. */
function verdictOf(text) {
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*[-*]\s*通过\s*\/\s*失败\s*[：:]\s*(.*)$/)
    if (match === null) continue
    const value = match[1].trim()
    if (value === '') return { verdict: 'unknown', raw: '' }
    if (PASS_RE.test(value)) return { verdict: 'pass', raw: value }
    if (FAIL_RE.test(value)) return { verdict: 'fail', raw: value }
    return { verdict: 'unknown', raw: value }
  }
  return { verdict: 'unknown', raw: '' }
}

/** Every run directory that carries a RESULT.md, plus the task metadata. */
function readRuns(dir) {
  const runs = []
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return { dir, exists: false, runs }
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory()) continue
    const resultFile = join(dir, entry.name, 'RESULT.md')
    if (!existsSync(resultFile)) continue
    let text = ''
    try {
      text = readFileSync(resultFile, 'utf8')
    } catch {
      continue
    }
    const task = TASKS.find(item => item.id.toLowerCase() === entry.name.toLowerCase())
    runs.push({
      id: entry.name,
      taskId: task?.id ?? null,
      kind: task === undefined ? 'unknown' : (task.manual ? 'manual' : 'auto'),
      ...verdictOf(text),
    })
  }
  return { dir, exists: true, runs }
}

function rate(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return null
  return numerator / denominator
}

const percent = value => (value === null ? 'n/a（分母为 0）' : `${(value * 100).toFixed(1)}%`)

function summarizeRuns({ dir, exists, runs }) {
  const judged = runs.filter(run => run.verdict !== 'unknown')
  const pass = runs.filter(run => run.verdict === 'pass').length
  const fail = runs.filter(run => run.verdict === 'fail').length
  const byKind = kind => {
    const subset = judged.filter(run => run.kind === kind)
    const ok = subset.filter(run => run.verdict === 'pass').length
    return { judged: subset.length, pass: ok, fail: subset.length - ok, rate: rate(ok, subset.length) }
  }
  return {
    dir,
    exists,
    taskTotal: TASKS.length,
    autoTotal: TASKS.filter(task => !task.manual).length,
    manualTotal: TASKS.filter(task => task.manual).length,
    runsWithResult: runs.length,
    judged: judged.length,
    pass,
    fail,
    unknown: runs.length - judged.length,
    achievement: rate(pass, judged.length),
    auto: byKind('auto'),
    manual: byKind('manual'),
    notRun: TASKS.map(task => task.id).filter(id => !runs.some(run => (run.taskId ?? run.id).toLowerCase() === id.toLowerCase())),
    detail: runs,
  }
}

async function summarizeTelemetryFor(args) {
  if (args.telemetry !== null) {
    let paths = []
    try {
      paths = statSync(args.telemetry).isDirectory() ? await listTelemetry(args.telemetry) : [args.telemetry]
    } catch {
      paths = []
    }
    const { files, records, lines, badLines } = await readTelemetry(paths)
    return { dir: args.telemetry, note: '显式指定的遥测路径（--telemetry）', files, records, lines, badLines }
  }
  const { dir, paths, note } = await resolveTelemetrySources(args.cwd)
  const { files, records, lines, badLines } = await readTelemetry(paths)
  return { dir, note, files, records, lines, badLines }
}

function summarizeGuard({ dir, note, files, records, lines, badLines }) {
  const summary = summarizeTelemetry(records)
  const rules = [...summary.rules.entries()].sort((left, right) => right[1] - left[1])
  const nonAllow = rules.filter(([rule]) => rule !== 'allow').reduce((total, [, count]) => total + count, 0)
  return {
    dir,
    note,
    files: files.length,
    lines,
    badLines,
    records: records.length,
    decisions: summary.decisions,
    sessions: summary.sessions.size,
    rules: Object.fromEntries(rules),
    nonAllowDecisions: nonAllow,
    ruleHitRate: rate(nonAllow, summary.decisions),
    steers: summary.steers,
    steerHitRate: rate(summary.steers, nonAllow),
    resolved: summary.resolved,
    resolvedRate: rate(summary.resolved, summary.steers),
    chainCaps: summary.chainCaps,
    unseenFiles: summary.unseenFiles.size,
    unseenRecords: summary.unseenRecords,
  }
}

/** Real-log evidence for what the guard does not read. */
function summarizeUncovered(baseline, manifest) {
  const fixtures = isRecord(manifest) && Array.isArray(manifest.fixtures) ? manifest.fixtures : []
  const groups = new Map()
  for (const entry of fixtures) {
    if (!isRecord(entry)) continue
    const key = String(entry.source ?? entry.file)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(entry)
  }
  const sources = []
  for (const [source, entries] of groups) {
    const ptcSubCalls = Math.max(...entries.map(entry => Number(entry.ptcSubCalls) || 0))
    const views = entries.map(entry => {
      const decisions = isRecord(baseline) && isRecord(baseline.logs) && Array.isArray(baseline.logs[entry.file])
        ? baseline.logs[entry.file]
        : []
      const rules = {}
      for (const decision of decisions) rules[decision.rule] = (rules[decision.rule] ?? 0) + 1
      return { file: entry.file, view: entry.view, turns: entry.turns, rules, decisions: decisions.length }
    })
    sources.push({ source, ptcSubCalls, views })
  }
  return { sources }
}

function goldenBlock() {
  const baseline = readJson(GOLDEN_FILE)
  if (baseline === null) return { present: false, file: GOLDEN_FILE }
  let digest = null
  try {
    digest = createHash('sha1').update(readFileSync(GOLDEN_FILE)).digest('hex').slice(0, 12)
  } catch {
    digest = null
  }
  return {
    present: true,
    file: GOLDEN_FILE,
    sha1: digest,
    totals: baseline.totals ?? null,
    guardOptions: baseline.guardOptions ?? null,
  }
}

function renderText(report) {
  const lines = []
  const runs = report.runs
  const guard = report.guard
  const uncovered = report.uncovered

  lines.push('oh-my-workflow 验收与度量报告')
  lines.push(`生成时间：${report.generatedAt}    工作目录：${report.cwd}`)
  lines.push('')

  lines.push('== 1. 验收任务集（人工执行 + 自动评分）==')
  lines.push(`运行目录：${runs.dir}${runs.exists ? '' : '（不存在）'}`)
  lines.push(`任务总数 ${runs.taskTotal}（AUTO ${runs.autoTotal} / MANUAL ${runs.manualTotal}）`)
  if (runs.runsWithResult === 0) {
    lines.push('没有数据：还没有任何 runs/*/RESULT.md。')
    lines.push('  达成率无法计算（分母为 0）。准备一个任务：node scripts/acceptance/run.mjs T1.1')
    lines.push('  注意：本验收台没有模型自动执行能力，任务必须在真实 DSH 会话里跑完后才有结果。')
  } else {
    lines.push(`有 RESULT.md 的运行：${runs.runsWithResult} 个；已判定 ${runs.judged}（PASS ${runs.pass} / FAIL ${runs.fail}），未判定 ${runs.unknown}`)
    lines.push(`达成率（PASS / 已判定）：${percent(runs.achievement)}`)
    lines.push(`  AUTO 达成率：${percent(runs.auto.rate)}（${runs.auto.pass}/${runs.auto.judged}）`)
    lines.push(`  MANUAL 达成率：${percent(runs.manual.rate)}（${runs.manual.pass}/${runs.manual.judged}）`)
    lines.push(`未执行的任务（${runs.notRun.length}）：${runs.notRun.length === 0 ? '（无）' : runs.notRun.join(' ')}`)
    if (runs.unknown > 0) {
      const pending = runs.detail.filter(run => run.verdict === 'unknown').map(run => run.id)
      lines.push(`未判定（${runs.unknown}）：${pending.join(' ')} —— RESULT.md 的「通过 / 失败」没填或无法识别`)
    }
  }
  lines.push('')

  lines.push('== 2. 守卫决策遥测 ==')
  lines.push(`扫描：${guard.dir}（${guard.files} 个文件，${guard.lines} 行${guard.badLines > 0 ? `，${guard.badLines} 行无法解析` : ''}）`)
  lines.push(guard.note)
  if (guard.records === 0) {
    lines.push('没有数据：没有读到任何守卫遥测记录。')
    lines.push('  steer 命中率 / resolved 率 / 链耗尽次数都无法计算。守卫开启 telemetry 后每条决策写一行。')
  } else {
    const rules = Object.entries(guard.rules)
    lines.push(`决策 ${guard.decisions} 条（${guard.sessions} 个会话）`)
    lines.push(`规则：${rules.length === 0 ? '（无）' : rules.map(([rule, count]) => `${rule} ${count}`).join(' · ')}`)
    lines.push(`规则命中率（非 allow 决策 / 全部决策）：${percent(guard.ruleHitRate)}（${guard.nonAllowDecisions}/${guard.decisions}）`)
    lines.push(`steer 命中率（发出 steer 的决策 / 非 allow 决策）：${percent(guard.steerHitRate)}（${guard.steers}/${guard.nonAllowDecisions}）`)
    lines.push(`resolved 率（以放行收尾的链 / 发出的 steer）：${percent(guard.resolvedRate)}（${guard.resolved}/${guard.steers}）`)
    lines.push(`链耗尽（chain-cap）：${guard.chainCaps} 次`)
    lines.push(`宿主观测到但工具没看到的文件：${guard.unseenFiles} 个（出现在 ${guard.unseenRecords} 条决策里）`)
  }
  lines.push('')

  lines.push('== 3. 未覆盖写入者（PTC）==')
  if (uncovered.sources.length === 0) {
    lines.push('没有数据：test/fixtures/sessions/MANIFEST.json 缺失或没有 fixture。')
  } else {
    for (const source of uncovered.sources) {
      lines.push(`来源日志：${source.source}`)
      lines.push(`  守卫不读的 tool/ptc-dispatch 子调用：${source.ptcSubCalls} 个`)
      for (const view of source.views) {
        const rules = Object.entries(view.rules).map(([rule, count]) => `${rule} ${count}`).join(' · ') || '（无决策）'
        lines.push(`  ${view.view.padEnd(11)} ${view.file}（轮次 ${JSON.stringify(view.turns)}）：${rules}`)
      }
      const root = source.views.find(view => view.view === 'root-events')
      const ptc = source.views.find(view => view.view === 'ptc-view')
      if (root !== undefined && ptc !== undefined) {
        const missed = (ptc.rules.evidence ?? 0) - (root.rules.evidence ?? 0)
        lines.push(`  → 同一批轮次上，守卫在根路径漏掉了 ${missed} 轮「改了文件但没有成功验证」（PTC 视图才看得见）`)
      }
    }
    lines.push('  说明：守卫在生产里不读 tool/ptc-dispatch；ptc-view fixture 只用于量化盲区，不代表覆盖。')
  }
  lines.push(`遥测里的同类信号（宿主观测到但工具没看到）：${guard.records === 0 ? '没有数据' : `${guard.unseenFiles} 个文件 / ${guard.unseenRecords} 条决策`}`)
  lines.push('')

  lines.push('== 4. 金标准基线（跨版本比较用）==')
  if (!report.golden.present) {
    lines.push(`没有数据：读不到 ${report.golden.file}；先运行 node scripts/golden-update.mjs`)
  } else {
    const totals = report.golden.totals
    lines.push(`基线：${report.golden.file}（sha1 ${report.golden.sha1}）`)
    if (totals !== null) {
      lines.push(`日志 ${totals.logs} 份 / 轮次 ${totals.turns} 个；规则 ${JSON.stringify(totals.rules)}`)
      lines.push(`缺证据轮次 ${totals.evidenceMissing}；纯文档豁免 ${totals.documentationOnly}；有改动轮次 ${totals.turnsWithMutations}；有验证轮次 ${totals.turnsWithVerifications}`)
    }
    const options = report.golden.guardOptions
    if (options !== null) {
      lines.push(`判定参数：failStreak ${options.failStreak} · anyFailStreak ${options.anyFailStreak} · evidenceScope ${options.evidenceScope} · observed ${options.observed}`)
    }
    lines.push('比较两个版本时：先比「规则」与「判定参数」，再比达成率；基线 sha1 变了说明决策本身变了。')
  }

  return lines.join('\n')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const runs = summarizeRuns(readRuns(args.runs))
  const guard = summarizeGuard(await summarizeTelemetryFor(args))
  const baseline = args.golden ? readJson(GOLDEN_FILE) : null
  const manifest = args.golden ? readJson(MANIFEST_FILE) : null
  const report = {
    generatedAt: new Date().toISOString(),
    cwd: args.cwd,
    runs,
    guard,
    uncovered: summarizeUncovered(baseline, manifest),
    golden: args.golden ? goldenBlock() : { present: false, file: GOLDEN_FILE },
  }

  if (args.json) {
    console.log(JSON.stringify(report, null, 2))
    return
  }
  console.log(renderText(report))
}

main().catch(error => {
  console.error(`❌ acceptance-report 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})

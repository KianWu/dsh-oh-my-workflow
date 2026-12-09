/**
 * Bug tri-state: `verified` / `partial` / `failed`.
 *
 * A bug report has one question behind it — "is it actually fixed?" — and the
 * usual failure is answering it with prose. The guard already answers a
 * narrower version of that question for every turn: did a real foreground
 * process exit 0 after the change (`guard/evidence.mjs`), and did every changed
 * file end up proven (`evaluateTurn` in `turn-guard.mjs`)? This module turns
 * those facts into the three states a bug report needs, so the verdict is
 * derived from evidence instead of from confidence.
 *
 * The rules, in the order they decide:
 *
 *  1. **failed** — no successful verification of any strength. Nothing was
 *     proven, so nothing is fixed, whatever the diff looks like.
 *  2. **partial** — something was proven, but not for every changed file, or
 *     only by a command that is not a real check of this project (a target run
 *     that never named an edited file, a weak probe). The change is real and
 *     the check is real; the *coverage* is not.
 *  3. **verified** — every changed file is covered by a strong check that ran
 *     after the change, and no failure is still trailing.
 *
 * A bug with no code change at all cannot be `verified`: a report that is only
 * explained is `partial` at best, and `failed` when nothing was run. That is
 * the case people most often mislabel, so it is decided first.
 *
 * @module dsh-oh-my-workflow/guard/triage
 */

/** The three states, in increasing strength. */
export const BUG_STATES = Object.freeze(['failed', 'partial', 'verified'])

/** Stable reason codes; the report prints the human wording. */
export const TRIAGE_REASONS = Object.freeze({
  /** No completed shell command at all. */
  noVerification: 'no-verification',
  /** A completed command, but not a real check of this project. */
  weakVerification: 'weak-verification',
  /** A strong check ran, but some changed file was never covered. */
  uncoveredFiles: 'uncovered-files',
  /** A failure streak is still trailing at the end of the turn. */
  trailingFailure: 'trailing-failure',
  /** Nothing in the workspace changed, so no behaviour could have changed. */
  noMutation: 'no-mutation',
  /** Every changed file is covered by a strong check after the change. */
  covered: 'covered',
})

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const stringList = value => (Array.isArray(value) ? value.filter(item => typeof item === 'string' && item !== '') : [])

/**
 * Classify one bug fix.
 *
 * @param analysis - a turn analysis: `{ mutationCount, mutatedFiles,
 *   unprovenFiles, verifications, failureStreak, trailingFailures }`. Only
 *   `evaluateTurn()` produces this shape; a partial object degrades to `failed`
 *   rather than to a lucky `verified`.
 * @param options - `{ requireMutation?: boolean }`. Defaults to `true`: a fix
 *   with no workspace change is `partial` even when a check passed, because a
 *   passing check cannot prove a change that does not exist.
 * @returns `{ state, reasons, covered, uncovered, strong, completed }`.
 */
export function classifyBugOutcome(analysis, options = {}) {
  const facts = isRecord(analysis) ? analysis : {}
  const requireMutation = options.requireMutation !== false
  const mutatedFiles = stringList(facts.mutatedFiles)
  const unprovenFiles = stringList(facts.unprovenFiles)
  const verifications = Array.isArray(facts.verifications) ? facts.verifications.filter(isRecord) : []
  const completed = verifications.filter(fact => fact.completed === true)
  const strong = completed.filter(fact => fact.strong === true)
  const trailing = Number.isFinite(facts.trailingFailures) ? facts.trailingFailures : 0
  const mutationCount = Number.isFinite(facts.mutationCount) ? facts.mutationCount : mutatedFiles.length

  const reasons = []
  const uncovered = [...new Set([...unprovenFiles, ...(mutationCount > 0 && strong.length === 0 ? mutatedFiles : [])])]

  if (completed.length === 0) reasons.push(TRIAGE_REASONS.noVerification)
  else if (strong.length === 0) reasons.push(TRIAGE_REASONS.weakVerification)
  if (completed.length > 0 && uncovered.length > 0) reasons.push(TRIAGE_REASONS.uncoveredFiles)
  if (trailing > 0) reasons.push(TRIAGE_REASONS.trailingFailure)
  if (mutationCount === 0) reasons.push(TRIAGE_REASONS.noMutation)

  let state
  if (completed.length === 0) {
    state = 'failed'
  } else if (strong.length === 0) {
    state = 'partial'
  } else if (trailing > 0) {
    // A check that passes while a failure is still trailing means the last
    // thing the turn did was fail; that is not a fixed bug.
    state = 'failed'
  } else if (uncovered.length > 0) {
    state = 'partial'
  } else if (requireMutation && mutationCount === 0) {
    state = 'partial'
  } else {
    state = 'verified'
    reasons.push(TRIAGE_REASONS.covered)
  }

  return {
    state,
    reasons,
    covered: state === 'verified',
    uncovered,
    strong: strong.length,
    completed: completed.length,
  }
}

/** One-line human wording per reason code. */
export function describeTriageReason(reason) {
  if (reason === TRIAGE_REASONS.noVerification) return '没有任何成功结束的验证命令（只有读回文件、后台作业或仍在运行的进程都不算）'
  if (reason === TRIAGE_REASONS.weakVerification) return '跑完了命令，但它不是对本项目的真实检查（例如只跑了一个没提到被改文件的脚本）'
  if (reason === TRIAGE_REASONS.uncoveredFiles) return '有强检查，但部分被改文件没有被它覆盖'
  if (reason === TRIAGE_REASONS.trailingFailure) return '轮次结束时仍有失败未被消化（最后一次运行是失败的）'
  if (reason === TRIAGE_REASONS.noMutation) return '工作区没有任何改动，通过的检查无法证明修复'
  if (reason === TRIAGE_REASONS.covered) return '每个被改文件都被改动之后的强检查覆盖'
  return String(reason)
}

/** The table the skill prints, kept here so the wording cannot drift. */
export const TRIAGE_TABLE = Object.freeze([
  { state: 'verified', when: '强检查在改动之后跑过，且覆盖每个被改文件，且没有遗留失败', output: '修复已验证：命令 + 退出码 + 覆盖的文件' },
  { state: 'partial', when: '有成功命令但强度不足，或只覆盖部分文件，或根本没有改动', output: '部分验证：哪条命令、覆盖了什么、哪些文件没被覆盖' },
  { state: 'failed', when: '没有成功命令，或结束时仍有失败', output: '未验证：最后一条失败输出 + 下一步要跑的确切命令' },
])

/**
 * Render the verdict block a bug-fix report must contain.
 *
 * @param result - the value {@link classifyBugOutcome} returned.
 * @param options - `{ commands?: string[], files?: string[] }` context to name.
 * @returns the block, ready to paste into a reply or a PROGRESS file.
 */
export function formatTriage(result, options = {}) {
  const state = typeof result?.state === 'string' ? result.state : 'failed'
  const commands = stringList(options.commands)
  const files = stringList(options.files)
  const lines = [`bug 判定：${state}`]
  for (const reason of Array.isArray(result?.reasons) ? result.reasons : []) {
    lines.push(`  - ${describeTriageReason(reason)}`)
  }
  if (commands.length > 0) lines.push(`  证据命令：${commands.join('；')}`)
  if (files.length > 0) lines.push(`  涉及文件：${files.join('、')}`)
  if (state !== 'verified') {
    lines.push('  下一步：跑一条真实检查并贴出命令与最后几行输出；不要用「应该没问题」代替。')
  }
  return lines.join('\n')
}

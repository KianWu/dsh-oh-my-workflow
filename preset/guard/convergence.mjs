/**
 * Convergence: the explicit stop condition for a verify loop.
 *
 * `st-verify-loop` already says "stop after 5 iterations" and "stop when the
 * same error appears twice", but both were prose. Prose is exactly what a model
 * under pressure skips, and the failure mode is expensive: a loop that keeps
 * "fixing" a green-looking check, or one that never declares victory and keeps
 * editing. This module turns the loop's stopping rule into arithmetic.
 *
 * The rule has four parts, checked in this order:
 *
 *  1. **no iterations** — nothing was run, so nothing converged;
 *  2. **repeated signature** — the last two failures are the same command with
 *     the same error. This outranks the iteration cap because running it a
 *     third time cannot help: switch to `st-unstick`, do not wait;
 *  3. **iteration cap** — the loop spent its budget. Stop editing and hand back;
 *  4. **threshold** — `threshold` *consecutive* passes with no failure in
 *     between. A single green run is not convergence: the loop's own history
 *     includes a failure, and one pass after a failure proves the last fix, not
 *     that the fix is stable.
 *
 * `converged` is the only value that ends the loop as "done"; every other
 * reason ends it as "hand back to the user".
 *
 * @module dsh-oh-my-workflow/guard/convergence
 */

/** Defaults, also the values the skill quotes. */
export const CONVERGENCE = Object.freeze({
  /** Consecutive passing runs required before the loop may stop. */
  threshold: 2,
  /** Hard iteration cap, counted in fix-and-rerun cycles. */
  maxIterations: 5,
})

/** Stable reason codes. */
export const CONVERGENCE_REASONS = Object.freeze({
  converged: 'converged',
  belowThreshold: 'below-threshold',
  iterationCap: 'iteration-cap',
  repeatedSignature: 'repeated-signature',
  noIterations: 'no-iterations',
})

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const positive = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback)

/**
 * Decide whether a verify loop has converged.
 *
 * @param input - `{ passes, failures, iterations, threshold?, maxIterations?,
 *   lastSignature?, previousSignature?, lastFailed? }`.
 *   `passes` is the current run of consecutive passes; `failures` is the total
 *   failure count; `iterations` is the number of fix-and-rerun cycles spent.
 * @returns `{ converged, reason, passes, iterations, threshold, maxIterations }`.
 */
export function classifyConvergence(input = {}) {
  const facts = isRecord(input) ? input : {}
  const threshold = positive(facts.threshold, CONVERGENCE.threshold)
  const maxIterations = positive(facts.maxIterations, CONVERGENCE.maxIterations)
  const iterations = Number.isInteger(facts.iterations) && facts.iterations >= 0 ? facts.iterations : 0
  const failures = Number.isInteger(facts.failures) && facts.failures >= 0 ? facts.failures : 0
  const rawPasses = Number.isInteger(facts.passes) && facts.passes >= 0 ? facts.passes : 0
  // A trailing failure means the consecutive-pass run is over, whatever the
  // caller counted: the loop's state is derived, never trusted blindly.
  const passes = facts.lastFailed === true ? 0 : rawPasses

  const base = { passes, iterations, threshold, maxIterations, failures }
  if (iterations === 0 && failures === 0 && passes === 0) {
    return { ...base, converged: false, reason: CONVERGENCE_REASONS.noIterations }
  }
  const lastSignature = typeof facts.lastSignature === 'string' ? facts.lastSignature : ''
  const previousSignature = typeof facts.previousSignature === 'string' ? facts.previousSignature : ''
  if (lastSignature !== '' && lastSignature === previousSignature) {
    return { ...base, converged: false, reason: CONVERGENCE_REASONS.repeatedSignature }
  }
  if (iterations >= maxIterations) {
    return { ...base, converged: false, reason: CONVERGENCE_REASONS.iterationCap }
  }
  if (passes >= threshold) {
    return { ...base, converged: true, reason: CONVERGENCE_REASONS.converged }
  }
  return { ...base, converged: false, reason: CONVERGENCE_REASONS.belowThreshold }
}

/**
 * The one-line verdict a verify-loop report carries.
 *
 * @param result - the value {@link classifyConvergence} returned.
 * @returns the text, naming the next action when the loop has to stop.
 */
export function formatConvergence(result) {
  const reason = typeof result?.reason === 'string' ? result.reason : CONVERGENCE_REASONS.belowThreshold
  const passes = Number.isInteger(result?.passes) ? result.passes : 0
  const threshold = Number.isInteger(result?.threshold) ? result.threshold : CONVERGENCE.threshold
  const iterations = Number.isInteger(result?.iterations) ? result.iterations : 0
  const maxIterations = Number.isInteger(result?.maxIterations) ? result.maxIterations : CONVERGENCE.maxIterations
  if (reason === CONVERGENCE_REASONS.converged) {
    return `收敛：连续 ${passes} 次真实检查通过（阈值 ${threshold}），停止改动并贴出最终输出。`
  }
  if (reason === CONVERGENCE_REASONS.repeatedSignature) {
    return `未收敛：同一个修法连续失败两次（同一命令 + 同一错误）。停止编辑，改用 st-unstick 核对共同前提。`
  }
  if (reason === CONVERGENCE_REASONS.iterationCap) {
    return `未收敛：已用 ${iterations}/${maxIterations} 次迭代仍未通过。停止编辑，贴出最后一次报错，改用 st-unstick。`
  }
  if (reason === CONVERGENCE_REASONS.noIterations) {
    return '未收敛：还没有跑过任何真实检查。先跑一条会失败的检查，再开始改。'
  }
  return `未收敛：连续通过 ${passes}/${threshold} 次。再跑一次同一条命令；只有连续通过才收工。`
}

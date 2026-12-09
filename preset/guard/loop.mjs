/**
 * Guard steer chain: cross-turn escalation and the single-loop cap.
 *
 * The per-turn budget (`maxSteersPerTurn`) stops the guard from nagging inside
 * one turn, but nothing used to stop it from nagging forever: a goal driver, a
 * scheduled prompt or a subagent instruction opens a new turn without the user
 * ever coming back, and every new turn reset the counter. Two failure modes
 * follow — a model that keeps ending turns unverified, and a guard that keeps
 * waking it (the "cancel and it still loops" class of bug other workflow
 * plugins hit).
 *
 * This module owns the only cross-turn counter the guard keeps:
 *
 *  - a **human message** (`source.kind === 'user'`) resets the chain — the user
 *    is present again, so the guard starts from a clean slate;
 *  - every other turn opener (guard steer, goal round, schedule, subagent)
 *    continues the chain;
 *  - once the chain reaches `maxSteersPerChain`, the guard stops steering and
 *    reports instead. It never blocks the turn; it simply stops adding fuel.
 *
 * Pure functions only: the adapter owns the session-keyed state map.
 *
 * @module dsh-oh-my-workflow/guard/loop
 */

/** A fresh chain: no steers spent since the last human message. */
export function createChainState() {
  return { steers: 0, capped: false, lastRule: null, lastTurn: -1, startedAtTurn: -1 }
}

/**
 * Advance the chain for one turn-close.
 *
 * @param state - previous chain state.
 * @param input - `{ turn, freshUserTurn, maxSteersPerChain }`.
 * @returns `{ state, allowed, chain, limit, capped }`; `allowed === false`
 *   means the guard must not steer this turn.
 */
export function advanceChain(state, input = {}) {
  const next = { ...(state ?? createChainState()) }
  const turn = typeof input.turn === 'number' ? input.turn : undefined

  if (input.freshUserTurn === true) {
    next.steers = 0
    next.capped = false
    next.lastRule = null
    next.startedAtTurn = turn ?? -1
  }
  if (turn !== undefined) next.lastTurn = turn

  const limit = Number.isInteger(input.maxSteersPerChain) && input.maxSteersPerChain > 0
    ? input.maxSteersPerChain
    : Number.POSITIVE_INFINITY
  const allowed = next.steers < limit
  if (!allowed) next.capped = true

  return { state: next, allowed, chain: next.steers, limit, capped: next.capped }
}

/** Record one spent steer. */
export function recordChainSteer(state, rule) {
  const next = { ...(state ?? createChainState()) }
  next.steers += 1
  if (typeof rule === 'string' && rule !== '') next.lastRule = rule
  return next
}

/**
 * Which wording tier a steer gets.
 *
 *  1 — first reminder in this turn;
 *  2 — the same rule fired again in this turn;
 *  3 — the chain has been going for a while: stop trying, hand back.
 *
 * @param input - `{ attempt, chain }`; `attempt` is 1-based within the turn.
 */
export function wordingTier(input = {}) {
  const attempt = Number.isInteger(input.attempt) && input.attempt > 0 ? input.attempt : 1
  const chain = Number.isInteger(input.chain) && input.chain > 0 ? input.chain : 0
  if (chain >= 3) return 3
  if (attempt >= 2) return 2
  return 1
}

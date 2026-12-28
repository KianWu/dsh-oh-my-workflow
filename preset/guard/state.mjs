/**
 * Guard session state — the only mutable state the turn guard keeps between
 * turns, and the seam `/wf-stop` resets through.
 *
 * Why a module and not a local `Map` inside `apply()`:
 *
 *  - the guard row and the command row are two separate preset rows, so they
 *    cannot share a closure; a module singleton is the smallest thing both can
 *    reach, and both resolve to the same module instance because the rows load
 *    the same file from the same package;
 *  - an operator needs a way to say "stop counting, start over" from the UI,
 *    which is impossible while the state is private to one row's `apply()`.
 *
 * What lives here, per **session id**:
 *
 *  - `ledger`    — the incremental event cursor (`createTurnLedger`);
 *  - `chain`     — the cross-turn steer chain (`createChainState`);
 *  - `capNoted`  — whether the chain cap has already been reported once;
 *  - `claimed` / `turnSpent` — the per-turn steer budget and its de-duplication.
 *
 * Keying by session id is what keeps a parent session and its subagents
 * independent: a subagent that burns its own chain never spends the parent's.
 * An unknown id degrades to the literal key `unknown` rather than throwing.
 *
 * Both maps are bounded: sessions are evicted oldest-first, and the budget maps
 * are trimmed per session, so a long-lived host process cannot grow without
 * limit.
 *
 * @module dsh-oh-my-workflow/guard/state
 */
import { createTurnLedger } from './events.mjs'
import { createChainState } from './loop.mjs'

const DEFAULT_MAX_SESSIONS = 16
const DEFAULT_CLAIM_LIMIT = 200

const keyOf = id => (typeof id === 'string' && id !== '' ? id : 'unknown')

/**
 * Create one state store.
 *
 * @param options - `{ maxSessions, claimLimit }`; both are positive integers.
 * @returns `{ session, claim, reset, peek, size }`.
 */
export function createGuardState(options = {}) {
  const maxSessions = Number.isInteger(options.maxSessions) && options.maxSessions > 0
    ? options.maxSessions
    : DEFAULT_MAX_SESSIONS
  const claimLimit = Number.isInteger(options.claimLimit) && options.claimLimit > 0
    ? options.claimLimit
    : DEFAULT_CLAIM_LIMIT

  const sessions = new Map()

  /** Read (creating on first use) the state record of one session. */
  const session = id => {
    const key = keyOf(id)
    let state = sessions.get(key)
    if (state === undefined) {
      state = {
        ledger: createTurnLedger(),
        chain: createChainState(),
        capNoted: false,
        claimed: new Map(),
        turnSpent: new Map(),
        handoffNotified: false,
        handoffNotifiedTurn: null,
        // The guard row's normalized options, recorded on the session's first
        // turn close. The client-support row reads it to report the options
        // that are actually in force; `null` means "no turn has closed yet",
        // and the client then shows nothing rather than guessing.
        options: null,
      }
      sessions.set(key, state)
      if (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value)
    }
    return state
  }

  return {
    session,

    /**
     * Spend one steer from a turn's budget.
     *
     * @param id - session id.
     * @param claimKey - `${sessionId}:${turn}:${rule}`; the same rule in the
     *   same turn may only be re-claimed when the log has grown.
     * @param turnKey - `${sessionId}:${turn}`; the whole turn's budget.
     * @param seen - number of events read for this turn.
     * @param maxSteersPerTurn - the guard's configured per-turn cap.
     * @returns the 1-based attempt number, or `0` when the guard must stay
     *   silent (budget spent, or nothing new since the last claim).
     */
    claim(id, claimKey, turnKey, seen, maxSteersPerTurn) {
      const state = session(id)
      if ((state.turnSpent.get(turnKey) ?? 0) >= maxSteersPerTurn) return 0
      const entry = state.claimed.get(claimKey)
      if (entry !== undefined && (entry.count >= maxSteersPerTurn || seen <= entry.seen)) return 0
      const count = (entry?.count ?? 0) + 1
      state.claimed.set(claimKey, { count, seen })
      state.turnSpent.set(turnKey, (state.turnSpent.get(turnKey) ?? 0) + 1)
      for (const map of [state.claimed, state.turnSpent]) {
        if (map.size > claimLimit) map.delete(map.keys().next().value)
      }
      return count
    },

    /**
     * Forget one session's chain and per-turn budget.
     *
     * The event ledger is deliberately kept: it is a read cursor, not a budget,
     * and dropping it would make the next turn rescan the whole log.
     *
     * @param id - session id.
     * @returns `{ existed, steers, capped, lastRule, turnBudget }` describing
     *   what was dropped, so the caller can report it.
     */
    reset(id) {
      const state = sessions.get(keyOf(id))
      if (state === undefined) {
        return { existed: false, steers: 0, capped: false, lastRule: null, turnBudget: 0 }
      }
      const before = {
        existed: true,
        steers: state.chain.steers,
        capped: state.chain.capped,
        lastRule: state.chain.lastRule,
        turnBudget: state.turnSpent.size,
      }
      state.chain = createChainState()
      state.capNoted = false
      state.claimed.clear()
      state.turnSpent.clear()
      state.handoffNotified = false
      state.handoffNotifiedTurn = null
      return before
    },

    /** Read one session's state without creating it. */
    peek(id) {
      return sessions.get(keyOf(id))
    },

    /** Number of sessions currently tracked. */
    size() {
      return sessions.size
    },
  }
}

/**
 * The store the guard row, the command row and the client-support row share.
 *
 * A singleton on purpose: `/wf-stop` must reach the same counters the guard
 * just spent, and the client-support row must read the same chain the guard
 * wrote. It is keyed on `globalThis` rather than on module identity because
 * those three rows do not resolve from the same base — the guard and the
 * commands live in the preset file's scope, the client-support row in the
 * profile's — and a `link:` or junction install can hand the same file two
 * different URLs, which would silently give each row its own store. One store
 * per process is the invariant that matters; tests use unique session ids
 * instead of a fresh store, which is also what a real host does.
 */
const GLOBAL_KEY = Symbol.for('dsh-oh-my-workflow.guard-state')

/** @type {ReturnType<typeof createGuardState> | undefined} */
const globalScope = /** @type {Record<symbol, unknown>} */ (globalThis)

export const guardState = globalScope[GLOBAL_KEY] ?? (globalScope[GLOBAL_KEY] = createGuardState())

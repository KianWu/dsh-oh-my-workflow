/**
 * Host-observed workspace changes.
 *
 * The guard's own mutation facts come from a fixed tool list, so any other
 * writer is invisible: a formatter run through the shell, `git apply`, a
 * `sed -i`, an MCP tool, a `run_code` sub-call. The host already records what
 * a turn actually changed — the `workspace/changes` Session event announces a
 * summary that the `workspaceChanges` service serves by event sequence — so
 * the guard can read the authoritative list instead of guessing from tool
 * names.
 *
 * Contract notes verified against the installed host:
 *  - the event carries only `{ turn }`; the summary lives behind the service;
 *  - `summary(sessionId, seq)` returns `undefined` for an unknown sequence or
 *    a disposed session, and never throws for a missing record;
 *  - the recorder itself listens on `agent/turn-stopping`, so the event for
 *    the stopping turn usually exists by the time the guard runs — but the
 *    guard must stay correct when it does not (listener order is not a
 *    contract), so every use here is optional and additive;
 *  - outside a git repository the summary lists file-tool edits only, so
 *    shell-driven changes stay invisible there. That limitation is the host's,
 *    not this module's.
 *
 * @module dsh-oh-my-workflow/guard/observed
 */
import { attributeTurns } from './events.mjs'

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Sequence numbers of the `workspace/changes` events attributed to one turn. */
export function observedChangeSeqs(events, turn) {
  return attributeTurns(events)
    .filter(entry => entry.turn === turn && entry.event?.type === 'workspace/changes')
    .map(entry => entry.event?.seq)
    .filter(seq => typeof seq === 'number' && Number.isFinite(seq))
}

/**
 * Merge the summaries announced for one turn.
 *
 * @param events - events attributed to (or covering) the turn.
 * @param turn - the turn number.
 * @param lookup - `(seq) => summary | undefined`; typically
 *   `seq => ctx.get('workspaceChanges')?.summary(session.id, seq)`.
 * @returns `{ seqs, files, total, added, deleted }`, or `null` when the turn
 *   announced nothing this guard can read.
 */
export function observedSummary(events, turn, lookup) {
  if (typeof lookup !== 'function') return null
  const seqs = observedChangeSeqs(events, turn)
  if (seqs.length === 0) return null

  const files = []
  const seen = new Set()
  let total = 0
  let added = 0
  let deleted = 0

  for (const seq of seqs) {
    let summary
    try {
      summary = lookup(seq)
    } catch {
      // A host read failure must never decide a turn; the tool facts remain.
      continue
    }
    if (!isRecord(summary)) continue
    for (const file of Array.isArray(summary.files) ? summary.files : []) {
      const path = typeof file?.path === 'string' && file.path !== ''
        ? file.path
        : typeof file?.display === 'string' && file.display !== ''
          ? file.display
          : undefined
      if (path === undefined || seen.has(path)) continue
      seen.add(path)
      files.push(path)
    }
    if (Number.isFinite(summary.total)) total += summary.total
    if (Number.isFinite(summary.added)) added += summary.added
    if (Number.isFinite(summary.deleted)) deleted += summary.deleted
  }

  if (files.length === 0) return null
  return { seqs, files, total: Math.max(total, files.length), added, deleted }
}

/**
 * Turn an observed summary into mutation facts shaped like `mutationFact()`.
 *
 * The host already compared before and after, so these facts are `changed`
 * and `confirmed` without any tool-result guessing.
 */
export function observedMutationFacts(observed) {
  if (!isRecord(observed) || !Array.isArray(observed.files) || observed.files.length === 0) return []
  return [{
    tool: 'workspace/changes',
    source: 'host-observed',
    changed: true,
    confirmed: true,
    status: 'completed',
    dryRun: false,
    effectState: 'applied',
    paths: [...observed.files],
    reason: 'host-observed',
  }]
}

/**
 * Files the guard's tool facts did not name.
 *
 * This is the measurement that matters: a non-empty result means a writer the
 * tool list cannot see changed the workspace this turn.
 */
export function unobservedByTools(observed, toolPaths) {
  if (!isRecord(observed) || !Array.isArray(observed.files)) return []
  const known = new Set((Array.isArray(toolPaths) ? toolPaths : []).map(normalize))
  return observed.files.filter(path => !known.has(normalize(path)))
}

/** Compare paths by their final segment so absolute and relative forms match. */
function normalize(path) {
  return String(path).replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
}

export { normalize as normalizeObservedPath }

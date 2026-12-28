/**
 * Mutation facts: did this turn actually change files?
 *
 * Official `write`/`edit` are trusted only when the tool result is not an
 * error.
 */
import { pathsFromArguments } from './events.mjs'

/** Official file-mutation tools registered by `dsh-tool-fs`. */
export const OFFICIAL_MUTATION_TOOLS = Object.freeze(['write', 'edit'])

export const MUTATION_TOOLS = Object.freeze([...OFFICIAL_MUTATION_TOOLS])

const OFFICIAL = new Set(OFFICIAL_MUTATION_TOOLS)

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** True when `name` is a mutation tool the guard understands. */
export function isMutationTool(name) {
  return OFFICIAL.has(name)
}

/**
 * Reduce one tool outcome to a mutation fact.
 *
 * Returns `null` for non-mutation tools. For mutations:
 *   changed   — may have modified the filesystem (worth verifying)
 *   confirmed — the tool result confirmed completion
 *   status    — completed | error
 *   dryRun    — preview only, never a change
 *   effectState / reason — diagnostic facts
 */
export function mutationFact(outcome) {
  const name = outcome?.name
  if (!isMutationTool(name)) return null
  const paths = pathsFromArguments(outcome.args)

  const changed = outcome.isError !== true
  return {
    tool: name,
    source: 'official',
    changed,
    confirmed: changed,
    status: changed ? 'completed' : 'error',
    dryRun: false,
    effectState: changed ? 'applied' : 'none',
    paths,
    reason: changed ? 'official-success' : 'tool-error',
  }
}

/** True when every path is a document or a process record under `.agent/`. */
export function onlyDocumentation(paths, suffixes = []) {
  if (!Array.isArray(paths) || paths.length === 0) return false
  const lowered = suffixes.map(suffix => String(suffix).toLowerCase())
  return paths.every(candidate => {
    const normalized = String(candidate).replace(/\\/g, '/').toLowerCase()
    // Work records (PROGRESS, tickets, ledger, handoff) are documentation even
    // when their extension is .tsv or has no suffix.
    if (normalized === '.agent' || normalized.startsWith('.agent/') || normalized.includes('/.agent/')) return true
    return lowered.some(suffix => normalized.endsWith(suffix))
  })
}

export { isRecord }

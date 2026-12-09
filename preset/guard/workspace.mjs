/**
 * Project-side facts the guard reads around a turn: context pressure, the
 * long-task progress files, and unfinished checklist items.
 *
 * Everything here is advisory input to a steer, never a gate: a missing file,
 * an unreadable directory or a host without a token meter must leave the turn
 * exactly as it would have been.
 *
 * @module dsh-oh-my-workflow/guard/workspace
 */
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Directory that holds the workflow work records, relative to the project. */
export const WORK_RECORDS_DIR = join('.agent', 'workflow')

/**
 * Fraction of the context window in use, or `null` when the host cannot say.
 *
 * `tokenMeter.contextPressure(session)` returns `{ pressureTokens,
 * contextWindow }` and leaves either field absent until its source events are
 * recorded, so an early turn legitimately has no ratio.
 */
export function pressureRatio(pressure) {
  if (!isRecord(pressure)) return null
  const used = pressure.pressureTokens
  const window = pressure.contextWindow
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null
  if (typeof window !== 'number' || !Number.isFinite(window) || window <= 0) return null
  return used / window
}

/**
 * Long-task progress files under `.agent/workflow/`.
 *
 * One file per task (`PROGRESS-<task-slug>.md`); the guard only needs to know
 * that a long task exists and whether this turn touched its file.
 *
 * @returns absolute paths, or `[]` when the directory is missing.
 */
export async function progressFiles(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return []
  const dir = join(cwd, WORK_RECORDS_DIR)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter(entry => entry.isFile() && /^PROGRESS-.+\.md$/i.test(entry.name))
    .map(entry => join(dir, entry.name))
    .sort()
}

/** Basename of a path, lowercased and separator-normalized. */
function baseName(path) {
  return String(path).replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
}

/**
 * True when none of this turn's mutated paths is one of the progress files.
 *
 * @param files - progress file paths.
 * @param mutatedFiles - paths the turn changed.
 */
export function staleProgress(files, mutatedFiles) {
  if (!Array.isArray(files) || files.length === 0) return false
  const touched = new Set((Array.isArray(mutatedFiles) ? mutatedFiles : []).map(baseName))
  return !files.some(file => touched.has(baseName(file)))
}

/**
 * Count unfinished checklist items in one work record.
 *
 * Only `- [ ]` / `* [ ]` boxes count. A record that uses prose instead of
 * checkboxes yields 0, which is the safe answer: the guard must not invent
 * pending work.
 */
export function pendingItems(text) {
  if (typeof text !== 'string' || text === '') return 0
  let count = 0
  for (const line of text.split('\n')) {
    if (/^\s*[-*]\s+\[\s\]/.test(line)) count += 1
  }
  return count
}

/**
 * Read the given work records and count their unfinished items.
 *
 * @returns `{ count, files }` where `files` lists the records that still have
 *   unfinished items. Unreadable files are skipped.
 */
export async function readPending(files) {
  const list = Array.isArray(files) ? files : []
  let count = 0
  const withPending = []
  for (const file of list) {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const items = pendingItems(text)
    if (items > 0) {
      count += items
      withPending.push(file)
    }
  }
  return { count, files: withPending }
}

export { baseName as workRecordBaseName }

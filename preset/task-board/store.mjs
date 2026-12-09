/**
 * Ticket ↔ task-board mapping — the durable half.
 *
 * The mapping file records, for one project, which ticket became which Team
 * task. It lives under `$DSH_HOME/oh-my-workflow/boards/`, **never in the
 * project repository**: the board belongs to a session tree, and a mapping that
 * travelled with the repository would point at task ids that do not exist in
 * anyone else's session.
 *
 * The file is deliberately small and human-readable:
 *
 * ```json
 * {
 *   "version": 1,
 *   "updatedAt": "2026-12-07T…",
 *   "tickets": { "feature/01": { "taskId": "task-1", "hash": "…", "revision": 1 } }
 * }
 * ```
 *
 * Two rules, both inherited from the rest of this package:
 *
 *  1. **Nothing here throws at a file boundary.** A corrupt mapping costs one
 *     log line and degrades to "nothing imported yet", which makes the next
 *     import a plain create — never a crash and never a duplicate.
 *  2. **Writes are atomic** (temp file beside the target, then rename), so a
 *     half-written mapping cannot make a later import re-create everything.
 *
 * @module dsh-oh-my-workflow/task-board/store
 */
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

/** Directory (under the DSH home) that holds board mappings. */
export const BOARD_DIR = join('oh-my-workflow', 'boards')

/** On-disk schema version. Bumped only for a breaking shape change. */
export const BOARD_VERSION = 1

/** Maximum tickets recorded per board (the host's own task cap is 256). */
const MAX_ENTRIES = 256

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const messageOf = error => String((error && error.message) || error)

const isNotFound = error => isRecord(error) && error.code === 'ENOENT'

/** The DSH home directory, honouring `DSH_HOME` exactly like the rest of the package. */
export function resolveDshHome(env = process.env) {
  const fromEnv = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return fromEnv !== '' ? fromEnv : join(homedir(), '.dsh')
}

/**
 * A stable, filesystem-safe board name.
 *
 * Two projects must not share one mapping (their task ids belong to different
 * session trees), so the file name carries both the project path digest and the
 * project's own basename, which makes the file identifiable by eye.
 *
 * @param projectRoot - absolute path of the project the board belongs to.
 * @returns a file name such as `oh-my-workflow-a1b2c3d4.json`.
 */
export function boardFileName(projectRoot) {
  const source = String(projectRoot ?? '').trim()
  const normalized = source.replaceAll('\\', '/').replace(/\/+$/u, '')
  const base = normalized === ''
    ? 'unknown'
    : (normalized.split('/').at(-1) || 'unknown').replace(/[^a-zA-Z0-9._-]+/gu, '-').slice(0, 48) || 'unknown'
  let digest = '00000000'
  if (normalized !== '') {
    // A tiny non-cryptographic digest is enough here: the file name only has to
    // separate two projects, and the mapping content is what actually matters.
    let hash = 0x811c9dc5
    for (let index = 0; index < normalized.length; index += 1) {
      hash ^= normalized.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    digest = hash.toString(16).padStart(8, '0')
  }
  return `${base}-${digest}.json`
}

/**
 * Resolve the mapping file for a project.
 *
 * @param options - `{ projectRoot, file, env }`; an explicit `file` wins (tests
 *   and an operator who keeps the mapping elsewhere).
 * @returns an absolute path.
 */
export function resolveBoardFile(options = {}) {
  const explicit = typeof options.file === 'string' ? options.file.trim() : ''
  if (explicit !== '') return isAbsolute(explicit) ? explicit : resolve(explicit)
  return join(resolveDshHome(options.env), BOARD_DIR, boardFileName(options.projectRoot))
}

/** Normalize one mapping entry, or `null` when it is unusable. */
function normalizeEntry(raw) {
  if (!isRecord(raw)) return null
  const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : ''
  if (taskId === '') return null
  const entry = { taskId }
  if (typeof raw.hash === 'string' && raw.hash !== '') entry.hash = raw.hash
  if (Number.isSafeInteger(raw.revision) && raw.revision > 0) entry.revision = raw.revision
  if (typeof raw.subject === 'string' && raw.subject !== '') entry.subject = raw.subject.slice(0, 200)
  return entry
}

/**
 * Read a mapping file.
 *
 * @param file - absolute path; defaults to {@link resolveBoardFile}.
 * @param deps - `{ fs }` test seam.
 * @returns `{ file, projectRoot, tickets, missing, corrupt, reason? }` — never throws.
 */
export function readBoard(file, deps = {}) {
  const fs = deps.fs ?? { readFileSync }
  const path = typeof file === 'string' && file !== '' ? file : resolveBoardFile()
  let text
  try {
    text = fs.readFileSync(path, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return { file: path, projectRoot: '', tickets: {}, missing: true, corrupt: false }
    return { file: path, projectRoot: '', tickets: {}, missing: false, corrupt: true, reason: messageOf(error) }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { file: path, projectRoot: '', tickets: {}, missing: false, corrupt: true, reason: `JSON 解析失败：${messageOf(error)}` }
  }
  const source = isRecord(parsed) && isRecord(parsed.tickets) ? parsed.tickets : {}
  const tickets = {}
  let dropped = 0
  for (const [key, value] of Object.entries(source)) {
    if (typeof key !== 'string' || key === '' || Object.keys(tickets).length >= MAX_ENTRIES) {
      dropped += 1
      continue
    }
    const entry = normalizeEntry(value)
    if (entry === null) {
      dropped += 1
      continue
    }
    tickets[key] = entry
  }
  return {
    file: path,
    projectRoot: isRecord(parsed) && typeof parsed.projectRoot === 'string' ? parsed.projectRoot : '',
    tickets,
    missing: false,
    corrupt: false,
    dropped: dropped === 0 ? undefined : dropped,
  }
}

/**
 * Write a mapping file atomically.
 *
 * @param file - absolute path; defaults to {@link resolveBoardFile}.
 * @param payload - `{ projectRoot, tickets }`.
 * @param deps - `{ fs, pid }` test seam.
 * @returns `{ file, tickets, written }`.
 */
export function writeBoard(file, payload = {}, deps = {}) {
  const fs = deps.fs ?? { mkdirSync, writeFileSync, renameSync }
  const pid = Number.isInteger(deps.pid) ? deps.pid : process.pid
  const path = typeof file === 'string' && file !== '' ? file : resolveBoardFile(payload)
  const source = isRecord(payload.tickets) ? payload.tickets : {}
  const tickets = {}
  for (const [key, value] of Object.entries(source)) {
    if (Object.keys(tickets).length >= MAX_ENTRIES) break
    const entry = normalizeEntry(value)
    if (entry !== null) tickets[key] = entry
  }
  const body = {
    version: BOARD_VERSION,
    updatedAt: new Date().toISOString(),
    projectRoot: typeof payload.projectRoot === 'string' ? payload.projectRoot : '',
    tickets,
  }
  fs.mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
  fs.renameSync(temp, path)
  return { file: path, tickets, written: true }
}

/**
 * Merge freshly created tasks into a mapping.
 *
 * Only the entries the caller passes are touched, so a partial import cannot
 * drop the record of a ticket it did not look at.
 *
 * @param mapping - `{ [key]: entry }`.
 * @param created - `[{ key, taskId, hash, subject? }]`.
 * @returns a new mapping object.
 */
export function mergeMapping(mapping, created) {
  const next = { ...(isRecord(mapping) ? mapping : {}) }
  for (const entry of Array.isArray(created) ? created : []) {
    if (!isRecord(entry)) continue
    const key = typeof entry.key === 'string' ? entry.key.trim() : ''
    const taskId = typeof entry.taskId === 'string' ? entry.taskId.trim() : ''
    if (key === '' || taskId === '') continue
    next[key] = normalizeEntry({
      taskId,
      hash: entry.hash,
      revision: entry.revision,
      subject: entry.subject,
    })
  }
  return next
}

/**
 * Drop one mapping entry (used when the user deletes a board).
 *
 * @param mapping - `{ [key]: entry }`.
 * @param key - the ticket key.
 * @returns a new mapping object.
 */
export function dropMapping(mapping, key) {
  const next = { ...(isRecord(mapping) ? mapping : {}) }
  delete next[key]
  return next
}

/**
 * A stat-keyed reader, so a command sees a hand-edited mapping without a
 * restart and without re-reading the file on every call.
 *
 * @param options - `{ file, projectRoot, env, statSync, readFileSync }`.
 * @returns `{ file(), read(force?) }`.
 */
export function createBoardCache(options = {}) {
  const statSyncFn = typeof options.statSync === 'function' ? options.statSync : statSync
  const readFileSyncFn = typeof options.readFileSync === 'function' ? options.readFileSync : readFileSync
  let last = null
  const file = () => resolveBoardFile(options)
  return {
    file,
    read(force = false) {
      const path = file()
      let signature = null
      try {
        const stat = statSyncFn(path)
        signature = `${stat.mtimeMs}:${stat.size}`
      } catch {
        signature = null
      }
      if (!force && last !== null && last.file === path && last.signature === signature) return last
      const result = readBoard(path, { fs: { readFileSync: readFileSyncFn } })
      last = { ...result, signature, file: path }
      return last
    },
  }
}

/**
 * Remove a mapping file.
 *
 * @param file - absolute path.
 * @param deps - `{ fs }` test seam.
 * @returns `{ file, removed }` — a missing file is not an error.
 */
export function removeBoard(file, deps = {}) {
  const fs = deps.fs ?? { rmSync }
  const path = typeof file === 'string' ? file : ''
  if (path === '') return { file: '', removed: false }
  try {
    fs.rmSync(path, { force: true })
    return { file: path, removed: true }
  } catch (error) {
    return { file: path, removed: false, reason: messageOf(error) }
  }
}

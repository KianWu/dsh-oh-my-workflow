/**
 * Guard decision telemetry.
 *
 * The guard's rules were tuned blind: nothing recorded how often a rule fired,
 * how often the model complied, or how often a rule fired on a turn that was
 * actually fine. Without that, every rule change is a guess and "达成率" has
 * no regression test. This writer is the measurement side: one JSON line per
 * decision, cheap enough to leave on, and impossible to fail a turn with.
 *
 * Guarantees:
 *  - never throws, never rejects, never blocks the turn path (writes are
 *    queued and awaited by nobody);
 *  - writes outside the repository by default, so a quick-tier task leaves no
 *    file in the project and nothing can be committed by accident;
 *  - one line per record, appended, so the file is a plain JSONL stream that
 *    `jq`, a spreadsheet or a later analysis script can read.
 *
 * @module dsh-oh-my-workflow/guard/telemetry
 */
import { createHash } from 'node:crypto'
import { appendFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Directory (under the DSH home) that holds guard telemetry by default. */
export const TELEMETRY_DIR = join('oh-my-workflow', 'telemetry')

/**
 * Default telemetry file for one project.
 *
 * Keyed by working directory so several projects do not share one stream, and
 * named with a short digest so two projects with the same basename stay apart.
 */
export function defaultTelemetryFile(cwd, home = resolveHome()) {
  const dir = typeof cwd === 'string' && cwd.trim() !== '' ? cwd.trim() : 'unknown-cwd'
  const digest = createHash('sha1').update(dir).digest('hex').slice(0, 8)
  const name = dir.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? 'project'
  const safe = name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 48) || 'project'
  return join(home, TELEMETRY_DIR, `${safe}-${digest}.jsonl`)
}

function resolveHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return join(homedir(), '.dsh')
}

/** Resolve a configured telemetry path against the project directory. */
export function resolveTelemetryFile(configured, cwd) {
  if (typeof configured === 'string' && configured.trim() !== '') {
    const value = configured.trim()
    return isAbsolute(value) ? value : resolve(typeof cwd === 'string' ? cwd : '.', value)
  }
  return defaultTelemetryFile(cwd)
}

/** Keep a list short enough to stay readable in a JSONL line. */
export function compactList(values, limit = 10) {
  const list = Array.isArray(values) ? values.filter(value => typeof value === 'string') : []
  return list.length > limit ? [...list.slice(0, limit), `…+${list.length - limit}`] : list
}

/**
 * Create a telemetry writer.
 *
 * @param options - `{ file, logger }`; `file` is the resolved absolute path.
 * @returns `{ file, record(entry), settled() }`.
 */
export function createTelemetry(options = {}) {
  const file = typeof options.file === 'string' ? options.file : ''
  const logger = options.logger
  let queue = Promise.resolve()
  let warned = false

  const warnOnce = message => {
    if (warned) return
    warned = true
    try {
      logger?.warn?.(message)
    } catch {
      // A logger that throws is not a reason to fail a turn either.
    }
  }

  return {
    file,
    /**
     * Append one record. Resolves when the line is written; the caller may
     * ignore the promise.
     */
    record(entry) {
      let line
      try {
        line = `${JSON.stringify({ ts: new Date().toISOString(), ...(isRecord(entry) ? entry : {}) })}\n`
      } catch (error) {
        warnOnce(`workflow-turn-guard: telemetry record is not serializable: ${String((error && error.message) || error)}`)
        return queue
      }
      if (file === '') return queue
      queue = queue.then(async () => {
        try {
          await mkdir(dirname(file), { recursive: true })
          await appendFile(file, line, 'utf8')
        } catch (error) {
          warnOnce(`workflow-turn-guard: telemetry write failed (${file}): ${String((error && error.message) || error)}`)
        }
      })
      return queue
    },
    /** Await every queued write; used by tests and by shutdown paths. */
    settled() {
      return queue
    },
  }
}

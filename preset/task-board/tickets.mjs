/**
 * Ticket ↔ task-board mapping — the pure half.
 *
 * A Workflow project keeps its tickets as markdown files
 * (`.agent/workflow/tickets/<feature>/<NN>-<slug>.md`, the shape `to-tickets`
 * writes). The host's Team board (`agentTeams`) wants a task DAG: `subject`,
 * `description`, `blockedBy` (task ids) and advisory `writeScopes`.
 *
 * This module owns the translation and nothing else, so it can be tested
 * without a host:
 *
 *  - {@link parseTicket} reads one markdown file into a normalized ticket;
 *  - {@link planImport} turns a batch into an **idempotent** create plan: a
 *    ticket already recorded in the mapping file is skipped, never created a
 *    second time, and a changed ticket is reported as drift instead of being
 *    silently rewritten;
 *  - {@link hashTicket} is the reconciliation key: the mapping stores it, so
 *    `status` can say which tickets the board no longer matches.
 *
 * **Markdown stays a source of truth.** The board is a projection: the mapping
 * file records which ticket became which task id, and every write is derived
 * from the markdown file. Nothing here writes a ticket back, so a hand-edited
 * ticket is never overwritten by the board — it shows up as `changed` and the
 * user decides.
 *
 * Two rules that are load-bearing:
 *
 *  1. **A blocker is only wired once its task id exists.** An import runs in
 *     dependency order; a ticket whose blocker has not been created yet is
 *     deferred with a stated reason, because the host's own graph check rejects
 *     a `blockedBy` id that is missing, self-referential or cyclic.
 *  2. **Nothing here throws at a text boundary.** A hand-written ticket is user
 *     data: an unparseable field becomes a warning and the ticket is skipped
 *     with a reason, never a crash.
 *
 * @module dsh-oh-my-workflow/task-board/tickets
 */
import { createHash } from 'node:crypto'

/** Host limits, mirrored from `dsh-agent-team` so a plan never gets rejected. */
export const MAX_SUBJECT = 200
export const MAX_DESCRIPTION = 16384

/** Filename shape `to-tickets` writes: `<NN>-<slug>.md`. */
export const TICKET_FILE_PATTERN = /^(\d{1,3})-(.+)\.md$/u

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/**
 * Normalize one workspace-relative write scope.
 *
 * Mirrors the host's own `writeScope()`: backslashes become slashes, a leading
 * `./` and trailing slashes are dropped, and an absolute path, a drive letter,
 * an empty segment, `.` or `..` makes the value unusable. The host would throw
 * `TEAM_INVALID_WRITE_SCOPE`; here it returns `null` so the caller can report a
 * warning and keep the rest of the ticket.
 *
 * @param value - a user-authored path prefix.
 * @returns the normalized prefix, or `null`.
 */
export function normalizeWriteScope(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  if (normalized === '') return null
  if (normalized.startsWith('/') || /^[a-z]:/iu.test(normalized)) return null
  const segments = normalized.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return null
  return normalized
}

/** Split a `**Write scopes:**` value into candidates (backticks, commas, spaces). */
function splitScopes(raw) {
  return String(raw)
    .replace(/`/gu, ' ')
    .split(/[,、;，；\s]+/u)
    .map(part => part.trim())
    .filter(part => part !== '' && part.toLowerCase() !== 'none')
}

/**
 * Read the `**Field:** value` map out of a markdown ticket.
 *
 * A field's value runs until the next field line, the next heading, or the
 * acceptance checklist — the checklist is a separate block in the template, and
 * letting it bleed into `**Write scopes:**` would turn every criterion into a
 * path prefix. Plain bullet lists inside a field are kept: only checkbox items
 * and headings end a value.
 *
 * @param body - markdown after the title line.
 * @returns a `Map<lowercased field, value>`.
 */
function readFields(body) {
  const fields = new Map()
  let current = null
  const lines = []
  const flush = () => {
    if (current !== null) fields.set(current, lines.join('\n').trim())
  }
  for (const line of body.split('\n')) {
    if (/^#{1,6}\s/u.test(line) || /^\s*[-*]\s+\[[ xX]\]/u.test(line)) {
      flush()
      current = null
      continue
    }
    const match = /^\s*\*\*([^*]+?)\*\*\s*(.*)$/u.exec(line)
    if (match !== null) {
      flush()
      // `**Blocked by:** …` and `**Blocked by** …` are both common; the colon is
      // part of the label's presentation, not its identity.
      current = match[1].trim().toLowerCase().replace(/[:：]\s*$/u, '')
      lines.length = 0
      if (match[2].trim() !== '') lines.push(match[2].trim())
      continue
    }
    if (current !== null) lines.push(line)
  }
  flush()
  return fields
}

/**
 * Parse one markdown ticket.
 *
 * Accepted shape (the `to-tickets` template, all fields but the title optional):
 *
 * ```markdown
 * # 01: Add the retry budget
 *
 * **What to build:** one paragraph.
 *
 * **Blocked by:** 01, 02 — or "None (can start immediately)".
 *
 * **Write scopes:** `src/api/`, `docs/`
 *
 * - [ ] acceptance criterion
 * ```
 *
 * @param text - the file contents.
 * @param options - `{ path, feature }`; `path` only feeds diagnostics and the
 *   fallback number, `feature` names the ticket group (the directory slug).
 * @returns `{ ticket }` or `{ ticket: null, reason }` — never throws.
 */
export function parseTicket(text, options = {}) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ticket: null, reason: '文件为空' }
  }
  const path = typeof options.path === 'string' ? options.path : ''
  const feature = firstString(options.feature) || featureOf(path)
  const fromFile = TICKET_FILE_PATTERN.exec(baseName(path))

  const lines = text.split('\n')
  let titleLine = ''
  let bodyStart = 0
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^#\s+(.+)$/u.exec(lines[index])
    if (match !== null) {
      titleLine = match[1].trim()
      bodyStart = index + 1
      break
    }
  }
  if (titleLine === '') return { ticket: null, reason: '没有一级标题（# <NN>: <标题>）' }

  const heading = /^(\d{1,3})\s*[:：.]\s*(.+)$/u.exec(titleLine)
  const number = heading !== null
    ? String(Number(heading[1]))
    : (fromFile !== null ? String(Number(fromFile[1])) : '')
  const title = (heading !== null ? heading[2] : titleLine).trim()
  if (title === '') return { ticket: null, reason: '标题为空' }

  const body = lines.slice(bodyStart).join('\n')
  const fields = readFields(body)

  const what = firstString(fields.get('what to build'), fields.get('what it delivers'), fields.get('description'))
  const blockedRaw = firstString(fields.get('blocked by'), fields.get('blocked-by'), fields.get('blockers'))
  const scopesRaw = firstString(fields.get('write scopes'), fields.get('write scope'), fields.get('write-scopes'))
  const status = firstString(fields.get('status'))

  const acceptance = []
  for (const line of body.split('\n')) {
    const match = /^\s*[-*]\s+\[[ xX]\]\s*(.+)$/u.exec(line)
    if (match !== null) acceptance.push(match[1].trim())
  }

  const warnings = []
  const blockedByNumbers = []
  if (blockedRaw !== '' && !/^none\b/iu.test(blockedRaw) && !/^无/u.test(blockedRaw)) {
    for (const match of blockedRaw.matchAll(/(\d{1,3})/gu)) {
      const value = String(Number(match[1]))
      if (!blockedByNumbers.includes(value)) blockedByNumbers.push(value)
    }
    if (blockedByNumbers.length === 0) {
      warnings.push(`「Blocked by」没有可识别的工单编号：${blockedRaw.slice(0, 80)}`)
    }
  }

  const writeScopes = []
  for (const candidate of splitScopes(scopesRaw)) {
    const normalized = normalizeWriteScope(candidate)
    if (normalized === null) {
      warnings.push(`写范围不是合法的相对路径前缀，已忽略：${candidate.slice(0, 80)}`)
      continue
    }
    if (!writeScopes.includes(normalized)) writeScopes.push(normalized)
  }

  const descriptionParts = []
  if (what !== '') descriptionParts.push(what)
  if (acceptance.length > 0) {
    descriptionParts.push(acceptance.map(item => `- [ ] ${item}`).join('\n'))
  }
  const description = descriptionParts.join('\n\n')

  return {
    ticket: {
      key: `${feature === '' ? '' : `${feature}/`}${number === '' ? title : number}`,
      feature,
      number,
      title,
      subject: title.slice(0, MAX_SUBJECT),
      description: description.slice(0, MAX_DESCRIPTION),
      blockedByNumbers,
      blockedByRaw: blockedRaw,
      writeScopes,
      acceptance,
      status: status === '' ? null : status,
      path,
      warnings,
    },
  }
}

function baseName(path) {
  const normalized = String(path).replaceAll('\\', '/')
  const at = normalized.lastIndexOf('/')
  return at >= 0 ? normalized.slice(at + 1) : normalized
}

/** The feature slug: the directory name a ticket file lives in. */
export function featureOf(path) {
  const normalized = String(path ?? '').replaceAll('\\', '/')
  const segments = normalized.split('/').filter(segment => segment !== '')
  if (segments.length < 2) return ''
  return segments[segments.length - 2]
}

/**
 * Parse a whole batch.
 *
 * @param files - `[{ path, text }]`.
 * @returns `{ tickets, skipped }` — tickets in file order, skipped ones with a
 *   reason. Never throws.
 */
export function parseTickets(files) {
  const list = Array.isArray(files) ? files : []
  const tickets = []
  const skipped = []
  for (const file of list) {
    if (!isRecord(file)) continue
    const parsed = parseTicket(file.text, { path: file.path, feature: file.feature })
    if (parsed.ticket === null) {
      skipped.push({ path: String(file.path ?? ''), reason: parsed.reason })
      continue
    }
    tickets.push(parsed.ticket)
  }
  // Dependency order: a lower number is a blocker of a higher one in the
  // template `to-tickets` writes, and the host rejects a blocker that does not
  // exist yet, so creation order has to follow the numbers.
  const ordered = [...tickets].sort((left, right) => {
    const leftNumber = left.number === '' ? Number.MAX_SAFE_INTEGER : Number(left.number)
    const rightNumber = right.number === '' ? Number.MAX_SAFE_INTEGER : Number(right.number)
    if (leftNumber !== rightNumber) return leftNumber - rightNumber
    return String(left.path).localeCompare(String(right.path))
  })
  return { tickets: ordered, skipped }
}

/**
 * The reconciliation hash of one ticket.
 *
 * Stable across imports and across machines (no paths, no timestamps), so the
 * mapping file can say "this ticket changed since it was imported".
 *
 * @param ticket - a parsed ticket.
 * @returns a hex digest.
 */
export function hashTicket(ticket) {
  const source = isRecord(ticket) ? ticket : {}
  const payload = JSON.stringify({
    subject: source.subject ?? '',
    description: source.description ?? '',
    blockedBy: [...(source.blockedByNumbers ?? [])].sort(),
    writeScopes: [...(source.writeScopes ?? [])].sort(),
  })
  return createHash('sha256').update(payload).digest('hex')
}

/**
 * Turn one ticket into the host's `createTask` request.
 *
 * @param ticket - a parsed ticket.
 * @param blockedBy - already-resolved task ids.
 * @returns `{ subject, description, blockedBy, writeScopes }`.
 */
export function toBoardRequest(ticket, blockedBy = []) {
  const source = isRecord(ticket) ? ticket : {}
  return {
    subject: String(source.subject ?? '').slice(0, MAX_SUBJECT),
    description: String(source.description ?? '').slice(0, MAX_DESCRIPTION),
    blockedBy: [...blockedBy],
    writeScopes: [...(source.writeScopes ?? [])],
  }
}

/** The mapping key of one ticket: `<feature>/<number>`, or the title when unnumbered. */
export function ticketKey(ticket) {
  const source = isRecord(ticket) ? ticket : {}
  const feature = firstString(source.feature)
  const number = firstString(source.number)
  const tail = number !== '' ? number : String(source.title ?? '').trim()
  return feature === '' ? tail : `${feature}/${tail}`
}

/**
 * Plan an import.
 *
 * The plan is idempotent by construction: a ticket whose key is already in
 * `mapping` and whose task still exists is **skipped**, not re-created. A
 * ticket whose content changed since it was imported is reported in `changed`
 * (the board is stale for it) but is still skipped — rewriting the board from
 * markdown is a decision the user makes, not a side effect of a status read.
 *
 * @param options - `{ tickets, existingTasks, mapping }`:
 *   - `tickets`: parsed tickets, any order (re-sorted here);
 *   - `existingTasks`: the board's current task views (or just their ids);
 *   - `mapping`: `{ [key]: { taskId, hash, revision? } }`.
 * @returns `{ creates, skips, deferred, changed, skippedFiles }`:
 *   - `creates`: `[{ key, ticket, request }]` in creation order;
 *   - `skips`: `[{ key, taskId, reason }]`;
 *   - `deferred`: `[{ key, reason }]` — the ticket cannot be created yet;
 *   - `changed`: `[{ key, taskId, was, now }]` — reconciliation drift.
 */
export function planImport(options = {}) {
  const tickets = Array.isArray(options.tickets) ? options.tickets : []
  const existingTasks = Array.isArray(options.existingTasks) ? options.existingTasks : []
  const mapping = isRecord(options.mapping) ? options.mapping : {}

  const existingIds = new Set()
  for (const task of existingTasks) {
    if (typeof task === 'string') existingIds.add(task)
    else if (isRecord(task) && typeof task.id === 'string') existingIds.add(task.id)
  }

  // A key resolves to a task id once it exists on the board or once this plan
  // has decided to create it. `resolved` grows in creation order, which is why
  // the loop below walks the dependency order and not the file order.
  const resolved = new Map()
  for (const [key, entry] of Object.entries(mapping)) {
    if (isRecord(entry) && typeof entry.taskId === 'string' && entry.taskId !== '') {
      if (existingIds.size === 0 || existingIds.has(entry.taskId)) resolved.set(key, entry.taskId)
    }
  }

  const creates = []
  const skips = []
  const deferred = []
  const changed = []
  const planned = new Set()

  for (const ticket of tickets) {
    const key = ticketKey(ticket)
    const hash = hashTicket(ticket)
    const recorded = isRecord(mapping[key]) ? mapping[key] : null

    if (recorded !== null && typeof recorded.taskId === 'string' && resolved.has(key)) {
      skips.push({ key, taskId: recorded.taskId, reason: 'already-imported' })
      if (typeof recorded.hash === 'string' && recorded.hash !== hash) {
        changed.push({ key, taskId: recorded.taskId, was: recorded.hash, now: hash })
      }
      continue
    }
    if (recorded !== null && typeof recorded.taskId === 'string' && !resolved.has(key)) {
      // The mapping names a task the board no longer has (deleted, or another
      // session's board). Report it and stop: re-creating under a stale key is
      // exactly the duplicate this module exists to prevent.
      deferred.push({ key, reason: `映射里的任务 ${recorded.taskId} 已不在任务板上（被删除，或来自另一个会话）` })
      continue
    }

    const blockers = []
    let missing = null
    for (const number of ticket.blockedByNumbers ?? []) {
      const blockerKey = ticket.feature === '' ? number : `${ticket.feature}/${number}`
      const taskId = resolved.get(blockerKey)
      if (taskId === undefined) {
        missing = blockerKey
        break
      }
      if (!blockers.includes(taskId)) blockers.push(taskId)
    }
    if (missing !== null) {
      deferred.push({ key, reason: `阻塞工单 ${missing} 还没有对应的任务（依赖顺序无法满足）` })
      continue
    }

    creates.push({ key, ticket, request: toBoardRequest(ticket, blockers) })
    planned.add(key)
    // A planned task has no id yet; the row fills it in as it creates. Marking
    // the key resolvable keeps later tickets' blockers from being deferred for
    // a dependency this same import is about to satisfy.
    resolved.set(key, `planned:${key}`)
  }

  return { creates, skips, deferred, changed, planned: [...planned] }
}

/**
 * Reconcile a mapping against the tickets on disk, without planning any write.
 *
 * @param options - `{ tickets, mapping, existingTasks }`.
 * @returns `{ missing, changed, orphaned, present }`:
 *   - `missing`: tickets with no task on the board;
 *   - `changed`: tickets whose content differs from the imported hash;
 *   - `orphaned`: mapping keys with no matching ticket file.
 */
export function reconcile(options = {}) {
  const tickets = Array.isArray(options.tickets) ? options.tickets : []
  const mapping = isRecord(options.mapping) ? options.mapping : {}
  const existingTasks = Array.isArray(options.existingTasks) ? options.existingTasks : []
  const existingIds = new Set()
  for (const task of existingTasks) {
    if (typeof task === 'string') existingIds.add(task)
    else if (isRecord(task) && typeof task.id === 'string') existingIds.add(task.id)
  }
  const byKey = new Map()
  for (const ticket of tickets) byKey.set(ticketKey(ticket), ticket)

  const missing = []
  const changed = []
  const present = []
  for (const [key, ticket] of byKey) {
    const recorded = isRecord(mapping[key]) ? mapping[key] : null
    if (recorded === null || typeof recorded.taskId !== 'string') {
      missing.push({ key, title: ticket.title })
      continue
    }
    if (existingIds.size > 0 && !existingIds.has(recorded.taskId)) {
      missing.push({ key, title: ticket.title, taskId: recorded.taskId, gone: true })
      continue
    }
    if (typeof recorded.hash === 'string' && recorded.hash !== hashTicket(ticket)) {
      changed.push({ key, title: ticket.title, taskId: recorded.taskId })
      continue
    }
    present.push({ key, title: ticket.title, taskId: recorded.taskId })
  }

  const orphaned = []
  for (const [key, entry] of Object.entries(mapping)) {
    if (byKey.has(key)) continue
    orphaned.push({ key, taskId: isRecord(entry) ? entry.taskId ?? null : null })
  }

  return { missing, changed, orphaned, present }
}

/**
 * A short human summary of a plan, for a command receipt.
 *
 * @param plan - the result of {@link planImport}.
 * @returns one line per outcome, in the order a reader cares about.
 */
export function describePlan(plan) {
  const value = isRecord(plan) ? plan : {}
  const lines = []
  const creates = value.creates ?? []
  const skips = value.skips ?? []
  const deferred = value.deferred ?? []
  const changed = value.changed ?? []
  lines.push(`将新建 ${creates.length} 个任务，跳过 ${skips.length} 个已导入的，延迟 ${deferred.length} 个`)
  for (const entry of creates) lines.push(`  + ${entry.key}：${entry.request.subject}`)
  for (const entry of deferred) lines.push(`  … ${entry.key}：${entry.reason}`)
  for (const entry of changed) lines.push(`  ! ${entry.key}：markdown 已改动（任务 ${entry.taskId} 与当前文件不一致，未自动改写）`)
  return lines.join('\n')
}

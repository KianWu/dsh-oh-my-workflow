/**
 * Spec freshness: one search of the existing specs, tickets and ADRs before
 * implementation starts, with a verdict that is a file rather than a feeling.
 *
 * The failure this prevents is cheap to describe and expensive to hit: a change
 * gets implemented against a spec that was superseded two tickets ago, or
 * "fixes" something an ADR explicitly decided against, or re-opens a ticket
 * somebody already closed. Reading the repository does not surface any of that,
 * because specs and tickets are prose, not code.
 *
 * The check is deliberately mechanical, because a mechanical check is the only
 * one that produces a repeatable artifact:
 *
 *  - **one search** over the project's own document roots (no web, no second
 *    pass, no "let me also grep the tests");
 *  - tokens come from the request itself — identifiers, paths and quoted
 *    phrases — never from a model's guess at synonyms;
 *  - every hit carries the file, the line and the matched token, so the model
 *    can quote it instead of paraphrasing;
 *  - the verdict is one of `clear` / `overlap` / `conflict` / `empty`, and each
 *    maps to a fixed sentence that goes into the reply.
 *
 * `empty` is not a pass: a project with no spec/ticket/ADR directory has
 * nothing to check against, and saying "no conflicts" there would be a lie.
 *
 * @module dsh-oh-my-workflow/guard/spec-freshness
 */

/** Directories searched, in the order the report lists them. */
export const SPEC_ROOTS = Object.freeze([
  { kind: 'spec', dir: '.agent/workflow/specs' },
  { kind: 'ticket', dir: '.agent/workflow/tickets' },
  { kind: 'adr', dir: '.agent/workflow/decisions' },
  { kind: 'plan', dir: '.agent/workflow/plans' },
  { kind: 'spec', dir: 'docs/specs' },
  { kind: 'adr', dir: 'docs/adr' },
])

/** Verdicts. `clear` and `empty` are the only ones that need no user decision. */
export const FRESHNESS_VERDICTS = Object.freeze(['clear', 'overlap', 'conflict', 'empty'])

/** Frontmatter statuses that make a document stale on its own. */
const STALE_STATUS = new Set(['superseded', 'rejected', 'deprecated', 'abandoned', 'withdrawn'])
/** Statuses that mean "this work is already claimed done". */
const DONE_STATUS = new Set(['done', 'completed', 'closed', 'resolved', 'merged', 'shipped'])

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Lowercase, separator-normalized form used for token comparison. */
function normalizeToken(value) {
  return String(value).replace(/\\/g, '/').toLowerCase()
}

/**
 * Tokens worth searching for, extracted from a request.
 *
 * Kept narrow on purpose: backticked spans, path-like strings, dotted file
 * names, and identifiers that are visibly identifiers (`snake_case`,
 * `kebab-case`, `camelCase`, `PascalCase`). A plain English word matches half
 * the repository and would make every verdict `overlap`, which is the same as
 * having no check at all.
 *
 * @param request - the user's request text.
 * @returns unique tokens, longest first (so the report quotes the specific one).
 */
export function requestTokens(request) {
  const text = typeof request === 'string' ? request : ''
  const found = new Set()
  for (const match of text.matchAll(/`([^`\n]{2,80})`/g)) {
    const value = match[1].trim()
    if (value !== '' && !/\s{2,}/.test(value)) found.add(value)
  }
  const patterns = [
    // Path-like: `preset/guard/state.mjs`, `docs\adr\1.md`.
    /[A-Za-z0-9_.-]*[/\\][A-Za-z0-9_.-]+/g,
    // Dotted file names: `state.mjs`, `verify.json`.
    /[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,6}\b/g,
    // snake_case and kebab-case identifiers.
    /[a-z][a-z0-9]*(?:_[a-z0-9]+)+/g,
    /[a-z][a-z0-9]*(?:-[a-z0-9]+)+/g,
    // camelCase and PascalCase identifiers.
    /\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+\b/g,
    /\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/g,
  ]
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) found.add(match[0])
  }
  const list = [...found]
    .map(token => token.trim())
    .filter(token => token.length >= 3 && token.length <= 120)
    .map(token => ({ raw: token, key: normalizeToken(token) }))
    .filter(entry => entry.key !== '')
  // Longest first: `preset/guard/state.mjs` is a better citation than `state`.
  list.sort((left, right) => right.key.length - left.key.length)
  const seen = new Set()
  const unique = []
  for (const entry of list) {
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    unique.push(entry)
  }
  return unique.slice(0, 24)
}

/** Frontmatter-ish header of a markdown document. */
function headerOf(text) {
  const source = typeof text === 'string' ? text : ''
  const front = {}
  const end = source.indexOf('\n---', 3)
  if (source.startsWith('---') && end > 0) {
    for (const line of source.slice(3, end).split('\n')) {
      const match = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/)
      if (match) front[match[1].toLowerCase()] = match[2].trim().replace(/^["'](.*)["']$/, '$1')
    }
  }
  const titleMatch = source.match(/^#\s+(.+)$/m)
  return {
    status: typeof front.status === 'string' ? front.status.toLowerCase() : null,
    title: titleMatch?.[1]?.trim() ?? (typeof front.title === 'string' ? front.title : null),
    id: typeof front.id === 'string' ? front.id : null,
  }
}

/**
 * Search one document for the request's tokens.
 *
 * @param document - `{ path, kind, text }`.
 * @param tokens - the value {@link requestTokens} returned.
 * @returns the hits, each with its 1-based line number.
 */
export function scanDocument(document, tokens) {
  const text = typeof document?.text === 'string' ? document.text : ''
  const list = Array.isArray(tokens) ? tokens : []
  const lines = text.split('\n')
  const hits = []
  const matched = new Set()
  for (let index = 0; index < lines.length; index += 1) {
    const line = normalizeToken(lines[index])
    for (const token of list) {
      if (token.key === '' || matched.has(token.key)) continue
      if (!line.includes(token.key)) continue
      matched.add(token.key)
      hits.push({ token: token.raw, line: index + 1 })
      break
    }
  }
  const header = headerOf(text)
  return {
    path: typeof document?.path === 'string' ? document.path : '',
    kind: typeof document?.kind === 'string' ? document.kind : 'spec',
    title: header.title,
    status: header.status,
    hits,
    matched: [...matched],
  }
}

/**
 * Decide one document's contribution to the verdict.
 *
 * A stale status (superseded/rejected/deprecated) is a conflict whenever the
 * document is about this request at all: implementing against a decision that
 * was reversed is the exact failure this check exists for. A document that
 * claims the work is already done is a conflict too, but a weaker one — it may
 * be a genuinely finished predecessor — so it is reported as `claimed`.
 */
export function classifyDocument(scan) {
  if (!isRecord(scan) || !Array.isArray(scan.hits) || scan.hits.length === 0) return null
  const status = typeof scan.status === 'string' ? scan.status : null
  if (status !== null && STALE_STATUS.has(status)) {
    return { level: 'conflict', path: scan.path, kind: scan.kind, status, title: scan.title, hits: scan.hits, why: 'stale-status' }
  }
  if (status !== null && DONE_STATUS.has(status)) {
    return { level: 'claimed', path: scan.path, kind: scan.kind, status, title: scan.title, hits: scan.hits, why: 'already-done' }
  }
  return { level: 'mention', path: scan.path, kind: scan.kind, status, title: scan.title, hits: scan.hits, why: 'overlap' }
}

/**
 * The freshness check: one search, one verdict.
 *
 * @param input - `{ request, documents, searchedDirs }`.
 *   `documents` is `[{ path, kind, text }]`, already read from disk;
 *   `searchedDirs` is the list of roots that were actually scanned.
 * @returns `{ verdict, statement, conflicts, claims, mentions, tokens, searched }`.
 */
export function checkSpecFreshness(input = {}) {
  const documents = Array.isArray(input.documents) ? input.documents : []
  const searched = Array.isArray(input.searchedDirs) ? input.searchedDirs : []
  const tokens = requestTokens(input.request)

  if (documents.length === 0) {
    return {
      verdict: 'empty',
      statement: `规格保鲜：没有可检索的规格 / 工单 / ADR（扫过 ${searched.length} 个目录，均为空或不存在）。这不等于「无冲突」，只是没有可对照的既有文档；按新规格实现，并在交接里写明这一点。`,
      conflicts: [],
      claims: [],
      mentions: [],
      tokens,
      searched,
    }
  }

  const classified = []
  for (const document of documents) {
    const scan = scanDocument(document, tokens)
    const verdict = classifyDocument(scan)
    if (verdict !== null) classified.push(verdict)
  }
  const conflicts = classified.filter(entry => entry.level === 'conflict')
  const claims = classified.filter(entry => entry.level === 'claimed')
  const mentions = classified.filter(entry => entry.level === 'mention')

  const verdict = conflicts.length > 0 ? 'conflict' : (claims.length > 0 || mentions.length > 0 ? 'overlap' : 'clear')
  const statement = (() => {
    if (verdict === 'conflict') {
      return `规格保鲜：发现 ${conflicts.length} 处冲突——${conflicts.map(entry => `${entry.path}${entry.status === null ? '' : `（status: ${entry.status}）`}`).join('、')}。实现前必须先向用户确认：是改这些文档，还是照旧实现。`
    }
    if (verdict === 'overlap') {
      const parts = []
      if (claims.length > 0) parts.push(`${claims.length} 个已完成的工单/规格提到同一处`)
      if (mentions.length > 0) parts.push(`${mentions.length} 个文档有相关记述`)
      return `规格保鲜：无直接冲突，但有重叠——${parts.join('，')}。实现时以现有文档为准，不要另起一套。`
    }
    return `规格保鲜：无冲突声明——扫过 ${documents.length} 个文档（${searched.length} 个目录），请求里的 ${tokens.length} 个标识符没有一个命中。`
  })()

  return { verdict, statement, conflicts, claims, mentions, tokens, searched }
}

/**
 * Render the freshness section a report or PROGRESS file keeps.
 *
 * @param result - the value {@link checkSpecFreshness} returned.
 * @param options - `{ limit? }`.
 * @returns the block.
 */
export function formatFreshness(result, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 10
  const lines = [`规格保鲜：${result?.verdict ?? 'empty'}`, `  ${result?.statement ?? ''}`]
  for (const entry of [...(result?.conflicts ?? []), ...(result?.claims ?? []), ...(result?.mentions ?? [])].slice(0, limit)) {
    const hits = (entry.hits ?? []).slice(0, 3).map(hit => `「${hit.token}」第 ${hit.line} 行`).join('、')
    lines.push(`  - ${entry.path}${entry.title === null ? '' : `（${entry.title}）`}：${hits}`)
  }
  return lines.join('\n')
}

/**
 * Shared logic for the golden session-log regression.
 *
 * Three consumers share this module so they can never disagree:
 *
 *  - `scripts/golden-trim.mjs`   — cuts a real session log down to a fixture;
 *  - `test/golden.test.mjs`      — replays every fixture and compares against
 *                                  `test/fixtures/golden-decisions.json`;
 *  - `scripts/golden-update.mjs` — the only writer of that baseline;
 *  - `scripts/acceptance-report.mjs` — reads the baseline totals for the
 *                                  cross-version comparison block.
 *
 * The replay is deliberately **model-free and host-free**: it parses a JSONL
 * event log with `preset/guard/events.mjs` and calls the pure `evaluateTurn`
 * from `preset/turn-guard.mjs`. No network, no DSH, no session — a few
 * milliseconds per fixture.
 *
 * ## Why `observed` is off
 *
 * A real log's `workspace/changes` event carries only `{ turn }`; the summary
 * itself is served by the live `workspaceChanges` host service keyed by event
 * sequence. Replaying a log therefore cannot reproduce the host-observed path,
 * so the golden baseline covers the **tool-facts path only** and passes
 * `observedMutations: []`. The observed path stays covered by
 * `test/guard-extended.test.mjs` with synthetic summaries.
 *
 * @module dsh-oh-my-workflow/scripts/golden-lib
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { attributeTurns, toolOutcomes, turnEventsAttributed } from '../preset/guard/events.mjs'
import { evaluateTurn, normalizeOptions } from '../preset/turn-guard.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Committed, trimmed session-log fixtures. */
export const SESSIONS_DIR = join(ROOT, 'test', 'fixtures', 'sessions')

/** The decision baseline; only `scripts/golden-update.mjs` may write it. */
export const GOLDEN_FILE = join(ROOT, 'test', 'fixtures', 'golden-decisions.json')

/** Provenance + trimming statistics of every fixture. */
export const MANIFEST_FILE = join(SESSIONS_DIR, 'MANIFEST.json')

/** Per-fixture size budget. A fixture is a reviewable sample, not an archive. */
export const MAX_FIXTURE_BYTES = 300 * 1024

/**
 * Event types a fixture keeps. Everything else is dropped by the trimmer:
 * the guard never reads it, and keeping it would only add bytes and secrets.
 */
export const KEEP_EVENT_TYPES = Object.freeze([
  'turn/start',
  'turn/end',
  'user/message',
  'tool/call',
  'tool/result',
  'workspace/changes',
  'step/start',
  'step/end',
])

/**
 * Sensitive-content patterns.
 *
 * `hard` patterns look like an actual credential or a machine-specific path: a
 * hit is redacted before the fixture is written and again asserted absent by
 * the test. `soft` patterns are the bare keywords the audit asks about; they
 * appear in ordinary prose ("首步上下文 token") and in environment-variable
 * names (`apiKeyEnv: MAGPIE_GATEWAY_KEY`) far more often than in a secret, so
 * they are counted and reported rather than rewritten — the count is pinned in
 * `MANIFEST.json` so a new occurrence cannot slip in unnoticed.
 *
 * ## Why every path separator is `\\+|\/`
 *
 * A fixture line is JSON, so a real path separator is **escaped**: one
 * backslash becomes two bytes in a `content` text block and four in
 * `tool/call.arguments` (a JSON string inside the event JSON). A pattern that
 * allows only one separator character silently misses every backslash path and
 * only catches the forward-slash form — that is exactly how the first version
 * of this module let `C:\Users\<name>` through. The separator class therefore
 * accepts one *or more* backslashes or a single forward slash, and the
 * drive-root pattern requires at least two backslashes so a JSON escape such as
 * `g:\n` is not mistaken for a path.
 *
 * ## Why a drive letter may follow a JSON escape
 *
 * The obvious guard — "the drive letter must not be preceded by a word
 * character", which is what keeps `https://` and `res://` out — also rejects
 * `]\nD:\CodeFile\Agents`, because in the raw line the `\n` escape leaves a
 * literal `n` right before the `D`. The start assertion therefore accepts a
 * preceding JSON escape (`\n`, `\t`, `\r`, `\b`, `\f`, `\"`, `\\`, `\/`) as
 * well as any non-word character. A scheme can never satisfy it: the letter
 * before a scheme's colon is always preceded by another letter of the scheme.
 */
const DRIVE_START = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[ntrbf"\\/]))`
const SEPARATOR = String.raw`(?:\\+|\/)`
const SEGMENT = String.raw`[^\\/"'\s]+`

export const SENSITIVE_PATTERNS = Object.freeze({
  hard: Object.freeze([
    { id: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{8,}/g },
    { id: 'bearer-credential', re: /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/gi },
    { id: 'private-key-block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
    // Assignment shapes only: a bare keyword in prose ("authorization
    // statements", "首步上下文 token") is not a credential and must not be
    // rewritten, or the fixture would stop looking like a real log.
    { id: 'api-key-assignment', re: /\bapi[_-]?key\b\s*["']?\s*[:=]\s*["']?[A-Za-z0-9._-]{8,}/gi },
    { id: 'token-assignment', re: /\b(?:access|refresh|auth|api|id)?[_-]?token\b\s*["']?\s*[:=]\s*["']?[A-Za-z0-9._-]{12,}/gi },
    { id: 'password-assignment', re: /\bpass(?:word|wd)\b\s*["']?\s*[:=]\s*["']?\S{6,}/gi },
    { id: 'authorization-header', re: /\bauthorization\b\s*["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{8,}/gi },
    // Whole `C:\Users\<name>` (any escaping depth, either slash) — the user
    // home is the single most identifying string in a session log.
    { id: 'user-home', re: new RegExp(`${DRIVE_START}[A-Za-z]:${SEPARATOR}Users${SEPARATOR}${SEGMENT}`, 'g') },
    { id: 'posix-user-home', re: /\/home\/[^/"'\s]+/g },
  ]),
  soft: Object.freeze([
    { id: 'keyword-token', re: /\btoken\b/gi },
    // `apiKey`, `api_key` and `apiKeyEnv` alike: a name, never a value.
    { id: 'keyword-api-key', re: /\bapi[_-]?key[A-Za-z]*\b/gi },
    { id: 'keyword-password', re: /\bpass(?:word|wd)\b/gi },
    { id: 'keyword-authorization', re: /\bauthorization\b/gi },
    { id: 'keyword-sk-prefix', re: /\bsk-/g },
    // Environment-variable names such as `MAGPIE_GATEWAY_KEY` /
    // `OPENAI_API_KEY`: reviewed soft hits, not credentials. The body class
    // allows `_` so a multi-segment name matches from its first character.
    { id: 'env-var-name', re: /\b[A-Z][A-Z0-9_]{2,}_(?:KEY|KEYS|TOKEN|SECRET|PASSWORD|CREDENTIALS?)\b/g },
  ]),
})

/**
 * The safety net: any drive-letter root left after the specific patterns.
 *
 * It requires at least two backslashes (a JSON-escaped separator) or a forward
 * slash, so a JSON escape such as `g:\n` is not mistaken for a path, and it
 * keeps the remaining segments — and therefore every basename the guard
 * matches on — intact.
 */
export const DRIVE_ROOT_PATTERN = new RegExp(`${DRIVE_START}[A-Za-z]:(?:\\\\+|\\/)${SEGMENT}`, 'g')

/** Every `X:\Users\...` occurrence, whatever the escaping depth. */
export const USER_HOME_PATTERN = new RegExp(`${DRIVE_START}[A-Za-z]:${SEPARATOR}Users${SEPARATOR}${SEGMENT}`, 'g')

/** What a redaction leaves behind, so a reviewer can see it happened. */
export const REDACTION_MARK = '«redacted'

const REDACTION_RE = /«redacted:[a-z-]+»/g

/** Remove this module's own redaction markers before scanning. */
export function stripRedactionMarks(text) {
  return typeof text === 'string' ? text.replace(REDACTION_RE, '') : ''
}

/** Escape a literal for use inside a RegExp. */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A boundary-guarded, case-insensitive matcher for one literal. */
function literalPattern(literal) {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(literal)}(?![A-Za-z0-9])`, 'gi')
}

/**
 * A matcher for an absolute path prefix in any escaping depth.
 *
 * `D:\CodeFile\Agents` appears as `D:\\CodeFile\\Agents` in a text block,
 * `D:\\\\CodeFile\\\\Agents` inside `tool/call.arguments`, and as
 * `D:/CodeFile/Agents` in MSYS-style output. All three must match.
 */
export function pathPrefixPattern(prefix) {
  const segments = String(prefix)
    .replace(/[\\/]+$/, '')
    .split(/[\\/]+/)
    .filter(segment => segment !== '')
    .map(escapeRegExp)
  if (segments.length === 0) return null
  return new RegExp(`${DRIVE_START}${segments.join(SEPARATOR)}`, 'gi')
}

/** True when `text` contains the absolute path prefix in any escaping depth. */
export function containsPathPrefix(text, prefix) {
  const pattern = pathPrefixPattern(prefix)
  if (pattern === null || typeof text !== 'string') return false
  return pattern.test(text)
}

/**
 * Machine-specific literals that must never reach a fixture.
 *
 * Two different strings identify this machine, and only one of them is
 * `os.userInfo().username`: on Windows the home directory is often named after
 * a numeric account id (`C:\Users\27483`), which no path pattern catches once
 * the path form has been redacted — a bare `27483` in `ls -la` output or a git
 * author line would survive. Both are therefore redacted as literals.
 *
 * The manifest records only a **digest** of each literal: writing the literal
 * itself into the repository would defeat the purpose. `test/golden.test.mjs`
 * re-derives both and asserts they are absent from every fixture.
 */
export function defaultRedactLiterals() {
  const literals = []
  try {
    const username = os.userInfo().username
    if (typeof username === 'string' && username.length >= 4) literals.push(username)
  } catch {
    // No user info: the path patterns are still applied.
  }
  try {
    const home = os.homedir()
    const base = typeof home === 'string' ? home.replace(/[\\/]+$/, '').split(/[\\/]+/).pop() : ''
    if (typeof base === 'string' && base.length >= 4 && !literals.includes(base)) literals.push(base)
  } catch {
    // No home directory: nothing to add.
  }
  return literals
}

/** A short, non-reversible fingerprint of a literal, safe to commit. */
export function literalDigest(literal) {
  return createHash('sha1').update(String(literal).toLowerCase(), 'utf8').digest('hex').slice(0, 12)
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Scan a whole fixture text and return per-pattern counts.
 *
 * This module's own redaction markers are stripped first, so a marker never
 * counts as a hit against itself. `literals` are machine-specific strings the
 * trimmer redacted (user name, home directory name); they are reported
 * separately so the test can assert they are gone. `driveRoots` and
 * `userHomes` are counted from the dedicated patterns so the test can assert
 * "no absolute Windows path at all", which is stronger than checking the user
 * home alone.
 */
export function scanFixture(text, options = {}) {
  const clean = stripRedactionMarks(text)
  const literals = Array.isArray(options.literals) ? options.literals : []
  const hard = new Map()
  const soft = new Map()
  const found = new Map()
  for (const { id, re } of SENSITIVE_PATTERNS.hard) {
    const count = [...clean.matchAll(re)].length
    if (count > 0) hard.set(id, count)
  }
  for (const { id, re } of SENSITIVE_PATTERNS.soft) {
    const count = [...clean.matchAll(re)].length
    if (count > 0) soft.set(id, count)
  }
  for (const literal of literals) {
    if (typeof literal !== 'string' || literal === '') continue
    const count = [...clean.matchAll(literalPattern(literal))].length
    if (count > 0) found.set(literal, count)
  }
  return {
    hard: Object.fromEntries([...hard.entries()].sort()),
    soft: Object.fromEntries([...soft.entries()].sort()),
    literals: Object.fromEntries([...found.entries()].sort()),
    userHomes: [...clean.matchAll(USER_HOME_PATTERN)].length,
    driveRoots: [...clean.matchAll(DRIVE_ROOT_PATTERN)].length,
  }
}

/**
 * Replace every hard hit, every workspace prefix and every literal.
 *
 * Order matters: the specific patterns run first (user home, then the
 * workspace prefixes), and the drive-root safety net only sees what is left.
 */
export function redactSensitive(text, options = {}) {
  const literals = Array.isArray(options.literals) ? options.literals : []
  const prefixes = Array.isArray(options.prefixes) ? options.prefixes : []
  const counts = new Map()
  const bump = id => counts.set(id, (counts.get(id) ?? 0) + 1)
  let out = typeof text === 'string' ? text : ''

  for (const { id, re } of SENSITIVE_PATTERNS.hard) {
    out = out.replace(re, () => {
      bump(id)
      return `${REDACTION_MARK}:${id}»`
    })
  }
  for (const prefix of prefixes) {
    const pattern = pathPrefixPattern(prefix)
    if (pattern === null) continue
    out = out.replace(pattern, () => {
      bump('workspace-prefix')
      return `${REDACTION_MARK}:workspace-prefix»`
    })
  }
  out = out.replace(DRIVE_ROOT_PATTERN, () => {
    bump('drive-root')
    return `${REDACTION_MARK}:drive-root»`
  })
  for (const literal of literals) {
    if (typeof literal !== 'string' || literal === '') continue
    out = out.replace(literalPattern(literal), () => {
      bump('machine-literal')
      return `${REDACTION_MARK}:machine-literal»`
    })
  }
  return { text: out, counts: Object.fromEntries([...counts.entries()].sort()) }
}

/** Parse a JSONL log; unparseable lines are counted, never guessed. */
export function parseJsonl(text) {
  const events = []
  let badLines = 0
  for (const line of String(text).split('\n')) {
    if (line.trim() === '') continue
    try {
      events.push(JSON.parse(line))
    } catch {
      badLines += 1
    }
  }
  return { events, badLines }
}

/** Read one fixture and return its events plus the raw text. */
export function readLog(file) {
  const text = readFileSync(file, 'utf8')
  const { events, badLines } = parseJsonl(text)
  return { file, text, events, badLines, bytes: Buffer.byteLength(text, 'utf8') }
}

/** Every committed fixture, sorted by name. */
export function listFixtures(dir = SESSIONS_DIR) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries
    .filter(name => name.endsWith('.jsonl'))
    .sort()
    .map(name => join(dir, name))
}

/**
 * Guard options used for every replay.
 *
 * Defaults come from `normalizeOptions({})`, so the baseline follows the
 * shipped defaults; a change to those defaults is exactly what the regression
 * is supposed to surface.
 */
export function guardOptions() {
  const base = normalizeOptions({})
  return {
    ...base,
    verification: {
      commands: [],
      probes: [],
      documentationSuffixes: base.documentationSuffixes,
      assumeOfficialShellSuccess: base.assumeOfficialShellSuccess,
    },
    // No live `workspaceChanges` service in a replay: see the module comment.
    observedMutations: [],
  }
}

/** The stable, JSON-friendly part of one turn decision. */
export function snapshotOf(analysis, outcomeCount) {
  return {
    rule: analysis.rule,
    outcomeCount,
    mutationCount: analysis.mutationCount,
    observedFileCount: analysis.observedFileCount,
    mutatedFiles: [...analysis.mutatedFiles],
    unprovenFiles: [...analysis.unprovenFiles],
    evidenceMissing: analysis.evidenceMissing,
    documentationOnly: analysis.documentationOnly,
    firstMutation: analysis.firstMutation,
    lastMutation: analysis.lastMutation,
    lastStrong: analysis.lastStrong,
    evidenceScope: analysis.evidenceScope,
    failureStreak: analysis.failureStreak,
    trailingFailures: analysis.trailingFailures,
    failureSignature: analysis.failureSignature,
    verifications: analysis.verifications.map(fact => ({
      command: fact.command,
      exitCode: fact.exitCode,
      reason: fact.reason,
    })),
  }
}

/** Every turn number a log attributes at least one event to, ascending. */
export function turnsOf(events) {
  const turns = new Set()
  for (const entry of attributeTurns(events)) {
    if (typeof entry.turn === 'number') turns.add(entry.turn)
  }
  return [...turns].sort((left, right) => left - right)
}

/** Replay one log: one decision snapshot per attributed turn. */
export function decisionsForLog(events, options = guardOptions()) {
  const decisions = []
  for (const turn of turnsOf(events)) {
    const turnEvents = turnEventsAttributed(events, turn)
    const outcomes = toolOutcomes(turnEvents)
    const analysis = evaluateTurn(outcomes, options)
    decisions.push({ turn, ...snapshotOf(analysis, outcomes.length) })
  }
  return decisions
}

/** Rule-level totals, so a baseline diff can be reviewed at a glance. */
export function aggregate(logDecisions) {
  const totals = {
    logs: Object.keys(logDecisions).length,
    turns: 0,
    rules: {},
    evidenceMissing: 0,
    documentationOnly: 0,
    turnsWithMutations: 0,
    mutations: 0,
    turnsWithVerifications: 0,
    verifications: 0,
    turnsWithFailures: 0,
    maxFailureStreak: 0,
    maxTrailingFailures: 0,
  }
  for (const decisions of Object.values(logDecisions)) {
    for (const decision of decisions) {
      totals.turns += 1
      totals.rules[decision.rule] = (totals.rules[decision.rule] ?? 0) + 1
      if (decision.evidenceMissing) totals.evidenceMissing += 1
      if (decision.documentationOnly) totals.documentationOnly += 1
      if (decision.mutationCount > 0) totals.turnsWithMutations += 1
      totals.mutations += decision.mutationCount
      if (decision.verifications.length > 0) totals.turnsWithVerifications += 1
      totals.verifications += decision.verifications.length
      if (decision.trailingFailures > 0) totals.turnsWithFailures += 1
      totals.maxFailureStreak = Math.max(totals.maxFailureStreak, decision.failureStreak)
      totals.maxTrailingFailures = Math.max(totals.maxTrailingFailures, decision.trailingFailures)
    }
  }
  totals.rules = Object.fromEntries(Object.entries(totals.rules).sort())
  return totals
}

/** Replay every fixture; returns `{ logs, totals }` keyed by file name. */
export function replayAll(files = listFixtures()) {
  const logs = {}
  for (const file of files) {
    const { events } = readLog(file)
    logs[file.split(/[\\/]/).pop()] = decisionsForLog(events)
  }
  return { logs, totals: aggregate(logs) }
}

/** Read a JSON file, returning `null` when it is missing or unparseable. */
export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Byte size of a file, or `null` when it does not exist. */
export function sizeOf(file) {
  try {
    return statSync(file).size
  } catch {
    return null
  }
}

export { isRecord, ROOT }

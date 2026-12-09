/**
 * Durable-event reading, normalization and incremental turn bookkeeping.
 *
 * Everything the guard knows comes from the session's own event log, so the
 * analysis is replayable and behaves the same in a resumed session. This
 * module is intentionally free of host imports: tests feed it plain fixtures.
 *
 * Two reading paths exist and must agree:
 *
 *  - the full scan (`snapshotSessionEvents` + `turnEventsAttributed`), used on
 *    the first turn of a mounted instance, after a log replacement, and
 *    whenever a host does not expose a log offset;
 *  - the incremental ledger (`createTurnLedger`), which asks the session only
 *    for the events appended since the last read.
 *
 * `outcomesForTurn` delegates to the same `toolOutcomes` correlator the full
 * scan uses, so the two paths cannot drift.
 */

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Read a session's durable events, tolerating the two shapes the host has
 * exposed across versions: `snapshotEvents()` and a plain `events` array.
 *
 * `fromSeq` is optional and only used when the host supports the ranged form
 * (`snapshotEvents(fromSeq, toSeqExclusive)`); an unsupported host ignores it
 * and returns the whole log, which is still correct, just not incremental.
 */
export function snapshotSessionEvents(session, fromSeq) {
  const ranged = typeof fromSeq === 'number' && Number.isFinite(fromSeq) && fromSeq > 0
  const events = typeof session?.snapshotEvents === 'function'
    ? (ranged ? session.snapshotEvents(fromSeq) : session.snapshotEvents())
    : session?.events
  if (!Array.isArray(events)) {
    throw new TypeError('workflow-turn-guard: session event history must be an array')
  }
  return events
}

/** Keep only the events that declare `data.turn === turn`. */
export function turnEvents(events, turn) {
  return events.filter(event => event?.data?.turn === turn)
}

/**
 * Attribute every event to a turn.
 *
 * Most event types carry `data.turn`, but surface events such as
 * `user/message` do not: they belong to the turn that was open when they were
 * appended. Events without a declared turn therefore inherit the last turn
 * seen before them, which is exactly how the host appends them inside a turn.
 *
 * One extra rule covers a host that closes a turn and then appends a
 * turn-less event without opening the next turn first: an event that follows
 * `turn/end` belongs to the next turn, not the closed one.
 *
 * @returns `Array<{ event, turn }>` in log order; `turn` may be `undefined`
 *   for events that precede the first `turn/start`.
 */
export function attributeTurns(events) {
  const attributed = []
  let current
  let closed = false
  for (const event of Array.isArray(events) ? events : []) {
    const declared = event?.data?.turn
    if (typeof declared === 'number') {
      current = declared
      closed = event?.type === 'turn/end'
    } else if (typeof current === 'number' && closed) {
      current += 1
      closed = false
    }
    attributed.push({ event, turn: current })
  }
  return attributed
}

/** Every event attributed to one turn, including the ones that carry no turn. */
export function turnEventsAttributed(events, turn) {
  return attributeTurns(events)
    .filter(entry => entry.turn === turn)
    .map(entry => entry.event)
}

/**
 * True when a human message opened this turn.
 *
 * Only `source.kind === 'user'` counts. A guard steer, a goal round, a
 * scheduled prompt or a subagent instruction all arrive as `user/message`
 * events with their own source kind, and none of them is the user coming back
 * — escalation state must survive them.
 */
export function freshUserTurn(events, turn) {
  return attributeTurns(events).some(entry => entry.turn === turn
    && entry.event?.type === 'user/message'
    && entry.event?.data?.source?.kind === 'user')
}

/** True when an event replaced earlier log nodes instead of appending. */
export function isReplacementEvent(event) {
  const op = event?.surfaceOp
  return isRecord(op) && op.op === 'replace'
}

/** Join the text blocks of a message; other block types are ignored. */
export function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

/** Parse a tool call's raw JSON arguments without ever throwing. */
export function parseToolArguments(raw) {
  if (isRecord(raw)) return raw
  if (typeof raw !== 'string' || raw.trim() === '') return {}
  try {
    const parsed = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Correlate `tool/call` events with their `tool/result` events and return one
 * ordered outcome per result. Fields the host might rename are read
 * defensively; missing values stay missing rather than being guessed.
 */
export function toolOutcomes(events) {
  const calls = new Map()
  const outcomes = []

  for (const event of events) {
    if (event?.type === 'tool/call') {
      const callId = event.data?.callId
      if (typeof callId === 'string') {
        calls.set(callId, {
          name: typeof event.data?.name === 'string' ? event.data.name : 'unknown',
          arguments: event.data?.arguments,
        })
      }
      continue
    }
    if (event?.type !== 'tool/result') continue

    const message = isRecord(event.data?.message) ? event.data.message : {}
    const callId = typeof message.toolCallId === 'string'
      ? message.toolCallId
      : typeof message.source?.callId === 'string'
        ? message.source.callId
        : undefined
    const call = callId === undefined ? undefined : calls.get(callId)
    const text = contentText(message.content)

    outcomes.push({
      callId,
      name: call?.name ?? 'unknown',
      arguments: call?.arguments,
      args: parseToolArguments(call?.arguments),
      isError: message.isError === true,
      message,
      meta: isRecord(event.data?.meta) ? event.data.meta : undefined,
      text,
      turn: event.data?.turn,
      step: event.data?.step,
    })
  }

  return outcomes
}

/** The bounded OPS outcome facts persisted as `event.data.meta.opsOutcome`. */
export function opsOutcomeOf(outcome) {
  const candidates = [
    outcome?.meta?.opsOutcome,
    outcome?.meta?.presentationMeta?.opsOutcome,
    outcome?.message?.meta?.opsOutcome,
  ]
  return candidates.find(isRecord) ?? null
}

/** The process facts OPS persists for `ops_bash` as `meta.opsShell`. */
export function opsShellOf(outcome) {
  return isRecord(outcome?.meta?.opsShell) ? outcome.meta.opsShell : null
}

/** Every path-like value a tool call named, deduplicated and in call order. */
export function pathsFromArguments(args) {
  if (!isRecord(args)) return []
  const found = []
  const push = value => {
    if (typeof value === 'string' && value.trim() !== '') found.push(value)
  }
  for (const key of ['file_path', 'filePath', 'path', 'file', 'target', 'destination', 'source']) {
    push(args[key])
  }
  for (const key of ['paths', 'file_paths', 'files']) {
    if (Array.isArray(args[key])) for (const value of args[key]) push(value)
  }
  if (Array.isArray(args.edits)) {
    for (const edit of args.edits) {
      if (isRecord(edit)) push(edit.path ?? edit.file_path ?? edit.filePath)
    }
  }
  return [...new Set(found)]
}

/**
 * Incremental per-turn event ledger.
 *
 * The guard used to re-read and re-parse the whole session log at every turn
 * close. Long sessions made that quadratic for no benefit: the log only grows
 * at the tail. This ledger asks the host for the events appended since the
 * previous read (`snapshotEvents(fromSeq)`), buckets them per turn, and keeps
 * a small window of recent turns.
 *
 * It falls back to a full rebuild when the host exposes no log offset, when
 * the offset moves backwards, or when an appended event replaced earlier log
 * nodes — a replaced `tool/result` would otherwise leave a stale outcome in
 * the bucket.
 *
 * @param options - `{ keepTurns?: number }`, default 4.
 */
export function createTurnLedger(options = {}) {
  const keepTurns = Number.isInteger(options.keepTurns) && options.keepTurns > 0 ? options.keepTurns : 4
  const byTurn = new Map()
  let offset = null
  let dirty = false
  let rebuilt = false

  const ingest = events => {
    for (const { event, turn } of attributeTurns(events)) {
      if (isReplacementEvent(event)) dirty = true
      if (typeof turn !== 'number') continue
      let bucket = byTurn.get(turn)
      if (bucket === undefined) {
        bucket = []
        byTurn.set(turn, bucket)
      }
      bucket.push(event)
    }
  }

  const rebuild = session => {
    byTurn.clear()
    dirty = false
    rebuilt = true
    ingest(snapshotSessionEvents(session))
  }

  return {
    /**
     * Pull the events appended since the previous read.
     * @returns false when the host exposes no usable log offset; the caller
     *   must then read the whole log itself.
     */
    advance(session) {
      const seq = typeof session?.seq === 'number' && Number.isFinite(session.seq) ? session.seq : undefined
      if (seq === undefined) return false
      if (offset === null || seq < offset) {
        rebuild(session)
      } else if (seq > offset) {
        ingest(snapshotSessionEvents(session, offset))
        if (dirty) rebuild(session)
      }
      offset = seq
      return true
    },
    /** Drop turns older than the window that ends at `turn`. */
    prune(turn) {
      if (typeof turn !== 'number') return
      for (const key of [...byTurn.keys()]) {
        if (key < turn - keepTurns + 1) byTurn.delete(key)
      }
    },
    hasTurn(turn) {
      return byTurn.has(turn)
    },
    eventsForTurn(turn) {
      return byTurn.get(turn) ?? []
    },
    /** Outcomes for one turn, produced by the shared correlator. */
    outcomesForTurn(turn) {
      return toolOutcomes(byTurn.get(turn) ?? [])
    },
    /** True when the last `advance` had to rebuild from the whole log. */
    didRebuild() {
      return rebuilt
    },
    reset() {
      byTurn.clear()
      offset = null
      dirty = false
      rebuilt = false
    },
  }
}

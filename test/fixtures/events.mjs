/**
 * Event fixtures: the exact shapes the guard consumes from a session log.
 * They mirror official `tool/call` and `tool/result` events (tool output plus
 * optional structured process `meta` such as `exitCode`).
 */
let seq = 0

export function resetSeq() {
  seq = 0
}

export function call(turn, callId, name, args = {}) {
  return {
    type: 'tool/call',
    seq: seq++,
    data: { turn, step: 1, callId, name, arguments: JSON.stringify(args) },
  }
}

export function result(turn, callId, options = {}) {
  const { isError = false, meta, text = '' } = options
  return {
    type: 'tool/result',
    seq: seq++,
    data: {
      turn,
      step: 1,
      message: {
        role: 'tool',
        toolCallId: callId,
        isError,
        content: text === '' ? [] : [{ type: 'text', text }],
      },
      ...(meta === undefined ? {} : { meta }),
    },
  }
}

/** An official `pwsh` result with structured process facts. */
export function officialShell(turn, callId, name, command, exitCode = 0) {
  return [
    call(turn, callId, name, { command, description: 'test' }),
    result(turn, callId, { meta: { exitCode } }),
  ]
}

/** Flatten a list of event groups in order. */
export function events(...groups) {
  return groups.flat()
}

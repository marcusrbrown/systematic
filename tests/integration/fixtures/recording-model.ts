// A scripted model for probing what a host does with an agent's tool calls: a
// session is probed by prompting it with `SCOPE-PROBE <who>`.

import {
  chatMessagesWithRole,
  chatToolNames,
  type ProgrammableModelServer,
  startProgrammableModelServer,
} from './opencode-host.js'

const PROBE_MARKER = /SCOPE-PROBE ([\w-]+)/

export interface ProbeCall {
  name: string
  arguments: Record<string, unknown>
}

export interface RecordingModel {
  model: ProgrammableModelServer
  /** The first tool list offered, per probe. */
  offered: Map<string, string[]>
  /** The tool results the model has been sent, per probe. */
  results: Map<string, string[]>
}

/**
 * Records the first tool list per probe, makes the calls `callsFor` names for
 * it, one a turn, keeps their results, then answers `OK`.
 */
export function startRecordingModel(
  callsFor: (who: string) => readonly ProbeCall[] = () => [],
): RecordingModel {
  const offered = new Map<string, string[]>()
  const results = new Map<string, string[]>()
  const model = startProgrammableModelServer((body) => {
    const who = PROBE_MARKER.exec(
      chatMessagesWithRole(body, 'user').join('\n'),
    )?.[1]
    const tools = chatToolNames(body)
    // A request that offers no tools is the session title.
    if (who === undefined || tools.length === 0) return { text: 'OK' }
    if (!offered.has(who)) offered.set(who, tools.sort())
    const answered = chatMessagesWithRole(body, 'tool')
    results.set(who, answered)
    const call = callsFor(who)[answered.length]
    return call === undefined
      ? { text: 'OK' }
      : { toolCalls: [{ id: `scope-${who}-${answered.length}`, ...call }] }
  })
  return { model, offered, results }
}

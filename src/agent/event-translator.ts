/**
 * Bidirectional Event Translator — KDM v4.0.0
 * ============================================
 * Translates bidirectionally between KDM's Python Council NDJSON event stream
 * and gemini-cli's AgentEvent / SubagentProgress protocol.
 *
 * Enforces:
 * - Robust parsing of chunked stdout streams with line buffering.
 * - Silent fail-safe handling of corrupt, partial, or non-JSON log lines.
 * - Complete compliance with PROJECT.md § Interface Contracts.
 */

import { StringDecoder } from 'node:string_decoder';
import type {
  NDJSONEvent,
  SubagentProgress,
  AgentEvent,
  AgentRole,
  ConsensusDiagnosis,
} from './types.js';

/** Returns current UTC ISO-8601 timestamp with 'Z' suffix. */
function utcIso(): string {
  return new Date().toISOString();
}

/**
 * Translates a single KDM Python Council NDJSON event into a SubagentProgress object.
 * Conforms to PROJECT.md § Interface Contracts.
 *
 * @param event Parsed NDJSONEvent object or raw line string.
 * @returns SubagentProgress object or null if event is non-subagent or unparseable.
 */
export function translateNDJSONToSubagentProgress(event: unknown): SubagentProgress | null {
  return translateProgress(readEvent(event));
}

type EventFields = Record<string, unknown>;
type ProgressTranslator = (event: EventFields) => SubagentProgress | null;

function asFields(value: unknown): EventFields | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as EventFields : undefined;
}

function startProgress(event: EventFields): SubagentProgress {
  return { agentName: String(event.role ?? 'council'), state: 'running', thought: String(event.message ?? '') };
}

function toolProgress(event: EventFields, toolCall: NonNullable<SubagentProgress['toolCall']>): SubagentProgress {
  return { agentName: String(event.role ?? 'council'), state: 'running', toolCall };
}

function completedDiagnosis(event: EventFields, fallback: string): SubagentProgress {
  const rootCause = asFields(event.consensus)?.rootCause;
  return { agentName: 'SynthesizerAgent', state: 'completed', result: String(rootCause ?? fallback) };
}

const councilProgress: Record<string, ProgressTranslator> = {
  agent_start: startProgress,
  agent_progress: startProgress,
  agent_tool_call: event => toolProgress(event, {
    name: String(event.tool ?? ''),
    args: asFields(event.args) ?? {},
    status: 'running',
  }),
  agent_tool_result: event => toolProgress(event, {
    name: String(event.tool ?? ''),
    args: {},
    status: 'success',
    output: `completed in ${event.durationMs}ms`,
  }),
  agent_complete: event => ({
    agentName: String(event.role ?? 'council'), state: 'completed', result: String(event.summary ?? ''),
  }),
  agent_failed: event => ({
    agentName: String(event.role ?? 'council'), state: 'error', result: String(event.error ?? ''),
  }),
  diagnosis_ready: event => completedDiagnosis(event, 'Consensus diagnosis formulated'),
  error: event => event.fatal === true
    ? { agentName: 'council', state: 'error', result: String(event.message ?? '') }
    : null,
};

const legacyProgress: Record<string, ProgressTranslator> = {
  progress: event => startProgress({ role: event.agent || event.role, message: event.message }),
  agent_completed: event => {
    const finding = asFields(event.finding);
    const agentName = String(event.agent || finding?.role || 'council');
    return { agentName, state: 'completed', result: String(finding?.summary || `${agentName} finished inspection`) };
  },
  complete: event => completedDiagnosis(event, 'Consensus complete'),
  error: event => ({ agentName: 'council', state: 'error', result: String(event.message || 'Unknown error') }),
};

function translateProgress(event: EventFields | undefined): SubagentProgress | null {
  if (!event) return null;
  const modern = typeof event.event === 'string';
  const label = modern ? event.event : event.type;
  const translators = modern ? councilProgress : legacyProgress;
  if (typeof label !== 'string' || !Object.hasOwn(translators, label)) return null;
  return translators[label](event);
}

function readEvent(event: unknown): EventFields | undefined {
  if (typeof event !== 'string') return asFields(event);
  try {
    return asFields(JSON.parse(event));
  } catch {
    return undefined;
  }
}

/** Translates a KDM NDJSON event into a gemini-cli AgentEvent. */
export function translateNDJSONToAgentEvent(input: unknown): AgentEvent | null {
  const event = readEvent(input);
  const progress = translateProgress(event);
  if (!event || !progress) return null;

  const common = { agentName: progress.agentName, timestamp: typeof event.timestamp === 'string' ? event.timestamp : utcIso() };
  const translated = progress.toolCall
    ? makeToolEvent(progress.toolCall, event)
    : makeAgentEvent(event, progress);
  return { ...common, ...translated };
}

function makeToolResultPayload(tool: NonNullable<SubagentProgress['toolCall']>, event?: EventFields) {
  const base = { tool: tool.name, output: tool.output };
  const durationMs = event && typeof event.durationMs === 'number' ? event.durationMs : undefined;
  return durationMs !== undefined ? { ...base, durationMs } : base;
}

function makeToolEvent(
  tool: NonNullable<SubagentProgress['toolCall']>,
  event?: EventFields
): Pick<AgentEvent, 'type' | 'payload'> {
  return tool.status === 'running'
    ? { type: 'tool_call', payload: { tool: tool.name, args: tool.args } }
    : { type: 'tool_result', payload: makeToolResultPayload(tool, event) };
}

function makeAgentEvent(event: EventFields, progress: SubagentProgress): Pick<AgentEvent, 'type' | 'payload'> {
  const { thought, result } = progress;
  if (event.event === 'agent_start') return { type: 'agent_start', payload: { message: thought } };
  if (event.event === 'diagnosis_ready') {
    return { type: 'diagnosis_ready', payload: { result, consensus: event.consensus as ConsensusDiagnosis } };
  }
  const states: Record<SubagentProgress['state'], Pick<AgentEvent, 'type' | 'payload'>> = {
    running: { type: 'thought', payload: { thought } },
    completed: { type: 'agent_complete', payload: { summary: result, result } },
    error: { type: 'agent_error', payload: { error: result } },
    cancelled: { type: 'agent_cancelled', payload: { message: result } },
  };
  return states[progress.state];
}

/**
 * Translates a KDM NDJSON event into a gemini-cli AgentEvent.
 */

/**
 * Translates a gemini-cli AgentEvent into a KDM NDJSONEvent.
 */
type AgentEventTranslator = (event: AgentEvent, timestamp: string) => NDJSONEvent | null;

const agentToCouncil: Partial<Record<AgentEvent['type'], AgentEventTranslator>> = {
  agent_start: ({ agentName, payload }, timestamp) => ({
    event: 'agent_start', role: agentName as AgentRole, message: payload.message || `Agent ${agentName} started`, timestamp,
  }),
  thought: ({ agentName, payload }, timestamp) => ({
    event: 'agent_progress', role: agentName, message: payload.thought || '', timestamp,
  }),
  tool_call: ({ agentName, payload }, timestamp) => ({
    event: 'agent_tool_call', role: agentName, tool: payload.tool || 'unknown_tool', args: payload.args || {}, timestamp,
  }),
  tool_result: ({ agentName, payload }, timestamp) => ({
    event: 'agent_tool_result', role: agentName, tool: payload.tool || 'unknown_tool', durationMs: payload.durationMs ?? 0, timestamp,
  }),
  agent_complete: ({ agentName, payload }, timestamp) => ({
    event: 'agent_complete', role: agentName, summary: payload.summary || payload.result || `Agent ${agentName} completed`, timestamp,
  }),
  agent_error: ({ agentName, payload }, timestamp) => ({
    event: 'agent_failed', role: agentName, error: payload.error || 'Agent failed', timestamp,
  }),
  diagnosis_ready: ({ payload }, timestamp) => payload.consensus
    ? { event: 'diagnosis_ready', consensus: payload.consensus, timestamp }
    : null,
};

export function translateAgentEventToNDJSON(agentEvent: AgentEvent): NDJSONEvent | null {
  if (!agentEvent || !Object.hasOwn(agentToCouncil, agentEvent.type)) return null;
  const translate = agentToCouncil[agentEvent.type];
  return translate?.(agentEvent, agentEvent.timestamp || utcIso()) ?? null;
}

function failedProgressEvent(progress: SubagentProgress): AgentEvent {
  const error = progress.result || progress.toolCall?.output || 'Agent failed';
  return { agentName: progress.agentName, type: 'agent_error', payload: { error } };
}

function progressPayload(progress: SubagentProgress): Pick<AgentEvent, 'type' | 'payload'> {
  if (progress.toolCall) return makeToolEvent(progress.toolCall);
  const fallback = progress.state === 'completed' ? 'Completed' : 'Failed';
  return makeAgentEvent({}, { ...progress, result: progress.result || fallback });
}

/** Translates SubagentProgress into a KDM council event. */
export function translateSubagentProgressToNDJSON(progress: SubagentProgress): NDJSONEvent | null {
  if (!progress) return null;
  if (progress.state === 'error' || progress.toolCall?.status === 'error') {
    return translateAgentEventToNDJSON(failedProgressEvent(progress));
  }
  return translateAgentEventToNDJSON({ ...progressPayload(progress), agentName: progress.agentName });
}

/**
 * Stateful stream event translator handling chunk boundaries, line reassembly,
 * and bidirectional conversion between NDJSON and SubagentProgress.
 */
export class EventTranslator {
  private buffer = '';
  private decoder = new StringDecoder('utf8');

  /**
   * Ingests a raw stdout or network chunk, reassembles lines split across chunk boundaries,
   * parses complete lines, and yields translated SubagentProgress items.
   *
   * @param chunk Raw string or Buffer chunk.
   * @returns Array of translated SubagentProgress objects.
   */
  public pushChunk(chunk: string | Buffer): SubagentProgress[] {
    const text = typeof chunk === 'string' ? this.decoder.end() + chunk : this.decoder.write(chunk);
    this.buffer += text;

    const lines = this.buffer.split(/\r?\n/);
    // Keep incomplete trailing fragment in buffer
    this.buffer = lines.pop() || '';

    const results: SubagentProgress[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const progress = this.translateLine(trimmed);
      if (progress) {
        results.push(progress);
      }
    }
    return results;
  }

  /**
   * Flushes and processes any remaining line in buffer when stream ends.
   */
  public flush(): SubagentProgress[] {
    const remaining = (this.buffer + this.decoder.end()).trim();
    this.buffer = '';
    if (!remaining) return [];
    const progress = this.translateLine(remaining);
    return progress ? [progress] : [];
  }

  /**
   * Translates a single line string to SubagentProgress, returning null on corrupt/invalid input.
   */
  public translateLine(line: string): SubagentProgress | null {
    return translateNDJSONToSubagentProgress(line);
  }

  /**
   * Serializes an event or SubagentProgress into a single NDJSON line with trailing newline.
   */
  public static serializeNDJSON(event: NDJSONEvent | AgentEvent | SubagentProgress): string {
    let ndjson: NDJSONEvent | null = null;
    if ('event' in event && typeof (event as any).event === 'string') {
      ndjson = event as NDJSONEvent;
    } else if ('type' in event && typeof (event as any).type === 'string') {
      ndjson = translateAgentEventToNDJSON(event as AgentEvent);
    } else if ('state' in event && typeof (event as any).state === 'string') {
      ndjson = translateSubagentProgressToNDJSON(event as SubagentProgress);
    }

    if (!ndjson) {
      return '';
    }

    return JSON.stringify(ndjson) + '\n';
  }
}

import type { ChildProcess } from 'node:child_process';
import { CouncilError } from './council-errors';
import { z } from 'zod';
import type { CouncilIncident } from './council-incident';
import { parseNDJSONLine } from './event-schema';
import type { ConsensusDiagnosis, NDJSONEvent } from './types';

const limit = 2 * 1024 * 1024;
const consensusSchema = z.object({
  rootCause: z.string().min(1), confidence: z.enum(['low', 'medium', 'high']),
  findings: z.array(z.object({
    role: z.enum(['runtime', 'config', 'resource', 'synthesizer']), agentName: z.string(), icon: z.string(),
    status: z.enum(['pending', 'running', 'completed', 'failed']), statusText: z.string(),
    summary: z.string().optional(), evidence: z.array(z.string()).optional(),
  })),
  bestSolution: z.object({ actionTitle: z.string(), steps: z.array(z.string()), commandToRun: z.string().nullable().optional(),
    riskLevel: z.enum(['low', 'medium', 'high']) }),
  evidenceCitations: z.array(z.string()),
});

export function councilStream(proc: ChildProcess, incident: CouncilIncident, model: string | undefined,
  baseUrl: string, timeoutMs: number, fail: (error: Error) => void, onEvent?: (event: NDJSONEvent) => void) {
  const { header, observations } = incident;
  // Short, incident-local IDs are easier for small models to cite exactly.
  const aliases = new Map(observations.map((item, i) => [item.id, 'obs-' + (i + 1)]));
  const records = new Map(observations.map(item => [aliases.get(item.id)!, item]));
  const wireHeader = {
    ...header, primary: header.primary && { ...header.primary, id: aliases.get(header.primary.id) },
    evidenceIds: [...records.keys()],
    findings: header.findings.map((f, i) => ({
      ...f, id: 'finding-' + (i + 1), evidenceIds: f.evidenceIds.map(id => aliases.get(id)),
    })),
  };
  const seen = new Set<string>();
  let partial = Buffer.alloc(0);
  let receivedFrames = 0;
  let complete: ConsensusDiagnosis | undefined;
  let failed = false;
  const correlation = { sessionId: header.sessionId, incidentId: header.incidentId };
  const send = (value: object) => {
    const line = JSON.stringify({ ...value, ...correlation });
    if (Buffer.byteLength(line) > limit) throw Error('Council frame exceeds byte limit');
    proc.stdin!.write(line + '\n');
  };
  const receive = (line: Buffer) => {
    if (++receivedFrames > 48) throw Error('Exceeded council response budget');
    const msg = JSON.parse(line.toString('utf8'));
    if (complete || msg.sessionId !== header.sessionId || msg.incidentId !== header.incidentId) throw Error('Unexpected council frame');
    if (msg.type === 'progress') {
      const event = parseNDJSONLine(JSON.stringify(msg.progress));
      if (!event || !['agent_start', 'agent_progress', 'agent_complete', 'agent_failed'].includes(event.event) ||
          !('role' in event) || !['runtime', 'config', 'resource', 'synthesizer'].includes(event.role)) throw Error('Invalid specialist event');
      onEvent?.(event);
      return;
    }
    if (msg.type === 'complete') {
      const value = consensusSchema.parse(msg.consensus);
      if (!value.evidenceCitations.length || [...value.evidenceCitations, ...value.findings.flatMap(f => f.evidence ?? [])].some(id => !records.has(id))) throw Error('Unknown council citation');
      const original = (id: string) => records.get(id)!.id;
      value.evidenceCitations = value.evidenceCitations.map(original);
      for (const finding of value.findings) finding.evidence = finding.evidence?.map(original);
      complete = { ...value, bestSolution: { ...value.bestSolution, commandToRun: value.bestSolution.commandToRun ?? undefined } };
      proc.stdin!.end();
      return;
    }
    if (msg.type === 'error') throw new CouncilError(msg.code);
    if (msg.type !== 'tool_request' || msg.tool !== 'read_evidence' || seen.size >= 8 ||
        typeof msg.callId !== 'string' || !msg.callId || seen.has(msg.callId) ||
        !Array.isArray(msg.ids) || msg.ids.length > records.size || msg.ids.some((id: string) => !records.has(id))) {
      throw Error('Invalid scoped council tool request');
    }
    seen.add(msg.callId);
    send({ type: 'tool_result', callId: msg.callId, observations: msg.ids.map((id: string) => ({ ...records.get(id), id })) });
  };
  proc.stdout!.on('data', (chunk: Buffer) => {
    if (failed) return;
    try {
      partial = Buffer.concat([partial, chunk]);
      let end: number;
      while ((end = partial.indexOf(10)) >= 0) {
        if (end > limit) throw Error('Council frame exceeds byte limit');
        receive(partial.subarray(0, end));
        partial = partial.subarray(end + 1);
      }
      if (partial.length > limit) throw Error('Council frame exceeds byte limit');
    } catch (error) {
      failed = true;
      fail(error instanceof CouncilError ? error : Error('Invalid or failed structured council response'));
    }
  });
  proc.stdin!.on('error', () => fail(Error('Council input closed')));
  send({ ...wireHeader, type: 'start', model, baseUrl, budgets: { timeoutMs, maxCalls: 8, maxTurns: 2 } });
  return () => partial.length || failed ? undefined : complete;
}

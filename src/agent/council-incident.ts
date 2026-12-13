import { randomUUID } from 'node:crypto';
import type { AnalysisOutput } from '../analysis/types';
import type { AnalyzerResult } from '../analyzers/types';
import { createIdentityMasker } from '../utils/text';

export function councilIncident(output: AnalysisOutput, result: AnalyzerResult, maskNames: boolean, identities: string[]) {
  const referenced = new Set(result.errors.flatMap(error => error.evidenceIds ?? []));
  const items = (output.evidence ?? []).filter(item => referenced.has(item.id));
  const containers = items.flatMap(item => {
    const statuses = item.value?.['status.containerStatuses'];
    return Array.isArray(statuses) ? statuses.flatMap(cs =>
      cs && typeof cs === 'object' && 'name' in cs && typeof cs.name === 'string' ? [cs.name] : []) : [];
  });
  const masker = createIdentityMasker([...identities, ...containers]);
  const mask = (s: string) => maskNames ? masker.mask(s) : s;
  const observations = items.map(item => ({
    id: item.id, outcome: item.outcome, source: item.source.fieldPath ?? item.source.collector, timestamp: item.finishedAt,
    kind: item.subject.runtime === 'kubernetes' ? item.subject.kind : 'Container',
    name: mask(item.subject.name),
    namespace: mask(item.subject.runtime === 'kubernetes' ? item.subject.namespace ?? '' : ''),
    value: JSON.parse(JSON.stringify(item.value ?? {}, (_, value) => typeof value === 'string' ? mask(value) : value)),
  }));
  const byId = new Map(output.findings?.map(f => [f.id, f]));
  const scope = output.scope;
  const header = {
    schemaVersion: 'kdm.council/v1', sessionId: output.analysisId ?? randomUUID(), incidentId: randomUUID(),
    target: { workload_kind: result.kind, workload_name: mask(result.name), namespace: mask(result.namespace ?? '') },
    coverage: output.coverage?.status ?? 'partial',
    scope: scope?.runtime === 'kubernetes' ? { runtime: scope.runtime, clusterId: scope.clusterId, namespace: mask(scope.namespace ?? '') } : { runtime: scope?.runtime },
    findings: result.errors.map(error => {
      const finding = error.findingId ? byId.get(error.findingId) : undefined;
      const subject = finding?.subject;
      return { id: error.findingId, code: finding?.check.code, text: mask(error.text),
        container: subject?.runtime === 'kubernetes' && subject.container ? mask(subject.container) : undefined,
        evidenceIds: error.evidenceIds ?? [] };
    }),
    evidenceIds: observations.map(item => item.id),
  };
  return { header, observations, mapping: Array.from(masker.seen, ([original, placeholder]) => ({ original, placeholder })) };
}
export type CouncilIncident = ReturnType<typeof councilIncident>;

import { podCause, type PodCause } from '../analysis/pod-cause';
import { relatedSymptoms } from '../analysis/workloads';
import { randomUUID } from 'node:crypto';
import type { AnalysisOutput, DiagnosticFinding } from '../analysis/types';
import type { AnalyzerResult } from '../analyzers/types';
import { createIdentityMasker } from '../utils/text';

const replicaShortfall = /^ReplicaSet has \d+\/\d+ ready replicas$/;

// Display examples are capped and deduplicated. Check all visible child findings
// before attributing a controller's availability problem to one container.
function explainsIncident(row: AnalyzerResult, cause: PodCause, findings: Map<string, DiagnosticFinding>) {
  const own = row.errors.map(error => findings.get(error.findingId ?? ''));
  const parent = own[0]?.subject;
  if (parent?.runtime !== 'kubernetes' || !parent.uid) return false;
  const matchesPod = (finding?: DiagnosticFinding) => {
    const ref = finding?.subject;
    if (!finding || ref?.runtime !== 'kubernetes' || ref.kind !== 'Pod' || ref.uid !== cause.uid ||
        (ref.container && ref.container !== cause.container)) return false;
    // A restart count on this same container is supporting evidence, not
    // a second root cause. Other container failures still require review.
    if (ref.container === cause.container && finding.check.code === 'Pod.diagnostic' &&
        /^Container \S+ restarted \d+ times$/.test(finding.text)) return true;
    return cause.fault === 'memory' ? /OOMKilled|CrashLoopBackOff|back-off restarting failed container/i.test(finding.text)
      : /ErrImagePull|ImagePullBackOff|back-off pulling image/i.test(finding.text);
  };
  if (row.kind === 'Pod') return own.every(matchesPod);
  if (row.kind === 'ReplicaSet') {
    if (!row.errors.every(e => replicaShortfall.test(e.text))) return false;
  } else if (row.kind !== 'Deployment' || !row.errors.every(e =>
    /^Deployment (has \d+\/\d+ available replicas?$|condition Available is False)/.test(e.text))) return false;

  let matched = false;
  for (const finding of findings.values()) {
    if (finding.suppression || finding.severity === 'info' ||
        !['Pod', 'ReplicaSet'].includes(finding.check.analyzerId)) continue;
    if (!finding.relatedResources.some(r => r.runtime === 'kubernetes' && r.clusterId === parent.clusterId &&
        r.namespace === parent.namespace && r.kind === parent.kind && r.uid === parent.uid)) continue;
    if (finding.check.analyzerId === 'ReplicaSet') {
      const rs = finding.subject;
      if (rs.runtime !== 'kubernetes' || !rs.uid || !replicaShortfall.test(finding.text) ||
          !cause.finding.relatedResources.some(r => r.runtime === 'kubernetes' && r.kind === 'ReplicaSet' &&
            r.clusterId === rs.clusterId && r.namespace === rs.namespace && r.uid === rs.uid)) return false;
    } else {
      if (!matchesPod(finding)) return false;
      matched = true;
    }
  }
  return matched;
}

export function councilIncident(output: AnalysisOutput, result: AnalyzerResult, maskNames: boolean, identities: string[]) {
  const byId = new Map(output.findings?.map(f => [f.id, f]));
  const symptoms = relatedSymptoms(result, byId);
  const errors = [...result.errors, ...symptoms.map(({ finding, text }) => ({
    text: 'Owned resource ' + text, findingId: finding.id, evidenceIds: finding.evidenceIds,
  }))];
  const referenced = new Set(errors.flatMap(error => error.evidenceIds ?? []));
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
  const scope = output.scope;
  // Only collapse a single verified failure and its direct availability symptoms.
  // Mixed incidents still go to the specialists with the complete manifest.
  const cause = podCause(output, result);
  const primary = cause && cause.fault !== 'readiness' && explainsIncident(result, cause, byId)
    ? { id: cause.observationId, container: mask(cause.container), fault: cause.fault } : undefined;
  const header = {
    primary,
    schemaVersion: 'kdm.council/v1', sessionId: output.analysisId ?? randomUUID(), incidentId: randomUUID(),
    target: { workload_kind: result.kind, workload_name: mask(result.name), namespace: mask(result.namespace ?? '') },
    coverage: output.coverage?.status ?? 'partial',
    scope: scope?.runtime === 'kubernetes' ? { runtime: scope.runtime, clusterId: scope.clusterId, namespace: mask(scope.namespace ?? '') } : { runtime: scope?.runtime },
    findings: errors.map(error => {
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

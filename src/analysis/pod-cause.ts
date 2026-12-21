import type { V1ContainerStatus } from '@kubernetes/client-node';
import type { AnalyzerResult, Failure } from '../analyzers/types';
import type { AnalysisOutput, DiagnosticFinding } from './types';

export type Fault = 'memory' | 'image' | 'readiness';

export function activeFault(status: V1ContainerStatus, probeFailed: boolean): Fault | undefined {
  if (status.ready) return;
  const waiting = status.state?.waiting?.reason;
  if (waiting === 'ImagePullBackOff' || waiting === 'ErrImagePull') return 'image';
  if (status.state?.terminated?.reason === 'OOMKilled' ||
      (waiting === 'CrashLoopBackOff' && status.lastState?.terminated?.reason === 'OOMKilled')) return 'memory';
  if (probeFailed && !waiting && !status.state?.terminated) return 'readiness';
}

export interface PodCause {
  fault: Fault;
  name: string;
  namespace: string;
  uid: string;
  container: string;
  summary: string;
  finding: DiagnosticFinding;
  observationId: string;
}

// A model suggestion, an event message or a workload name alone cannot authorize a patch.
export function podCause(output: AnalysisOutput, row: AnalyzerResult, selected?: Failure): PodCause | undefined {
  const scope = output.scope;
  if (scope?.runtime !== 'kubernetes' || !row.namespace || selected?.severity === 'info') return;
  const byId = new Map(output.findings?.map(f => [f.id, f]));
  const observations = new Map(output.evidence?.map(item => [item.id, item]));
  const parent = byId.get(row.errors[0]?.findingId ?? '')?.subject;
  if (parent?.runtime !== 'kubernetes' || !parent.uid || parent.name !== row.name ||
      parent.kind !== row.kind || parent.namespace !== row.namespace || parent.clusterId !== scope.clusterId) return;
  // Controller examples are truncated for display. Inspect all owned findings
  // so a second fault cannot silently select the first container's patch.
  const candidates = row.kind === 'Pod' ? row.errors.map(e => byId.get(e.findingId ?? '')) : byId.values();
  let cause: PodCause | undefined;
  for (const finding of candidates) {
    if (!finding || finding.suppression || finding.severity === 'info' || finding.check.analyzerId !== 'Pod') continue;
    const ref = finding.subject;
    if (ref.runtime !== 'kubernetes' || ref.clusterId !== scope.clusterId || ref.kind !== 'Pod' ||
        ref.namespace !== row.namespace || !ref.uid || !ref.container || (selected?.container && selected.container !== ref.container)) continue;
    if (row.kind === 'Pod') {
      if (row.name !== ref.name || parent.uid !== ref.uid) continue;
    } else if (!finding.relatedResources.some(r => r.runtime === 'kubernetes' && r.clusterId === parent.clusterId &&
        r.namespace === parent.namespace && r.kind === parent.kind && r.name === parent.name && r.uid === parent.uid)) continue;
    const pod = finding.evidenceIds.map(e => observations.get(e)).find(item =>
      item?.source.fieldPath === 'items' && item.outcome === 'available' && item.subject.runtime === 'kubernetes' &&
      item.subject.kind === 'Pod' && item.subject.uid === ref.uid && item.subject.name === ref.name &&
      item.subject.namespace === ref.namespace && item.subject.clusterId === scope.clusterId);
    const statuses = pod?.value?.['status.containerStatuses'];
    if (!pod || !Array.isArray(statuses)) continue;
    const status = statuses.find(s => s && typeof s === 'object' && 'name' in s && s.name === ref.container);
    if (!status) continue;
    const fault = activeFault(status as unknown as V1ContainerStatus, finding.check.code === 'Pod.readiness-probe');
    if (!fault) continue;
    if (cause) {
      if (cause.container !== ref.container || cause.fault !== fault) return;
      continue;
    }
    const reason = fault === 'memory' ? 'OOMKilled. The container ran out of memory. Check its limit and actual usage.'
      : fault === 'image' ? 'Image pull failed. Check the image reference, registry access and credentials.'
      : 'The readiness probe failed. Check the application and probe endpoint.';
    cause = { fault, observationId: pod.id, name: ref.name, uid: ref.uid, container: ref.container, namespace: ref.namespace,
      summary: 'Pod/' + ref.name + ' · ' + ref.container + ' · ' + reason, finding };
  }
  return cause;
}

import type { KubernetesObject } from '@kubernetes/client-node';
import type { AnalyzerResult } from '../analyzers/types';
import type { DiagnosticEvidence, DiagnosticFinding, DiagnosticResourceRef } from './contracts';
import { workloadChildren } from '../analyzers/ownership';

function key(ref: DiagnosticResourceRef) {
  if (ref.runtime !== 'kubernetes' || !ref.uid || !ref.namespace) return;
  return JSON.stringify([ref.clusterId, ref.namespace, ref.kind, ref.name, ref.uid]);
}

/** Per-scan index. Resolve after all workers finish so analyzer order does not matter. */
export class WorkloadIndex {
  private readonly objects = new Map<string, DiagnosticEvidence>();
  private readonly owners = new Map<string, { kind: string; key: string }>();

  get needsReplicaSets() {
    return [...this.owners.values()].some(owner => owner.kind === 'ReplicaSet' && !this.objects.has(owner.key));
  }

  observe(item: DiagnosticEvidence, metadata: KubernetesObject['metadata']) {
    const ref = item.subject;
    const id = key(ref);
    if (!id || ref.runtime !== 'kubernetes' || item.source.fieldPath !== 'items') return;
    if (workloadChildren.has(ref.kind)) {
      const current = this.objects.get(id);
      if (!current || item.id < current.id) this.objects.set(id, item);
    }
    const refs = metadata?.ownerReferences ?? [];
    if (!Array.isArray(refs)) return;
    const controllers = refs.filter(owner => owner?.controller === true);
    const owner = controllers.length === 1 ? controllers[0] : refs.length === 1 ? refs[0] : undefined;
    if (!owner?.uid || !owner.name || owner.controller === false || workloadChildren.get(owner.kind) !== ref.kind) return;
    const group = ['CronJob', 'Job'].includes(owner.kind) ? 'batch' : 'apps';
    if (owner.apiVersion && (typeof owner.apiVersion !== 'string' || !owner.apiVersion.startsWith(group + '/'))) return;
    this.owners.set(item.id, { kind: owner.kind, key: JSON.stringify([ref.clusterId, ref.namespace, owner.kind, owner.name, owner.uid]) });
  }

  // The longest supported path has two edges (e.g. Pod → Job → CronJob).
  chain(item: DiagnosticEvidence) {
    const chain: DiagnosticEvidence[] = [];
    for (let depth = 0; depth < 2; depth++) {
      const id = this.owners.get(item.id)?.key;
      const parent = id && this.objects.get(id);
      if (!parent) break;
      chain.push(parent);
      item = parent;
    }
    return chain;
  }
}

/** Attach representative symptoms only after exclusions. Keep counts and finding IDs intact. */
export function connectSymptoms(
  rows: AnalyzerResult[],
  byId: ReadonlyMap<string, DiagnosticFinding>,
  controllers: ReadonlyMap<string, DiagnosticEvidence[]>,
) {
  const parents = new Map<string, AnalyzerResult>();
  for (const row of rows) {
    const finding = byId.get(row.errors[0]?.findingId ?? '');
    if (!finding || !workloadChildren.has(row.kind) || finding.check.analyzerId !== row.kind) continue;
    const id = key(finding.subject);
    if (id) parents.set(id, row);
  }
  const symptoms = new Map<AnalyzerResult, Map<string, string>>();
  // Prefer concrete Pod symptoms over intermediate replica counts.
  const ordered = [...rows].sort((a, b) => Number(b.kind === 'Pod') - Number(a.kind === 'Pod'));
  for (const row of ordered) {
    const priority = (code?: string) => ['previous-termination', 'current-termination', 'readiness-probe'].includes(code ?? '') ? 0 : 1;
    for (const error of [...row.errors].sort((a, b) => priority(a.code) - priority(b.code))) {
      const finding = byId.get(error.findingId ?? '');
      if (!finding || finding.severity === 'info' || finding.check.analyzerId !== row.kind) continue;
      for (const { subject: ref } of controllers.get(finding.id) ?? []) {
        const parent = parents.get(key(ref) ?? '');
        if (!parent || parent === row) continue;
        const examples = symptoms.get(parent) ?? new Map<string, string>();
        const signature = JSON.stringify([row.kind, finding.check.code, finding.text]);
        if (examples.size < 3 && !examples.has(signature)) examples.set(signature, finding.id);
        symptoms.set(parent, examples);
      }
    }
  }
  for (const [row, examples] of symptoms) row.relatedFindingIds = [...examples.values()];
}

export function relatedSymptoms(row: AnalyzerResult, byId: ReadonlyMap<string, DiagnosticFinding>) {
  return (row.relatedFindingIds ?? []).flatMap(id => {
    const finding = byId.get(id);
    if (!finding || finding.suppression || finding.subject.runtime !== 'kubernetes') return [];
    const { kind, name } = finding.subject;
    return [{ finding, text: kind + '/' + name + ': ' + finding.text.slice(0, 240) }];
  });
}

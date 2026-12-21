import { z } from 'zod';
import type { AnalyzerContext, AnalyzerResult, Failure } from '../analyzers/types';
import { diagnosticFindingSchema, type DiagnosticEvidence, type DiagnosticFinding } from './contracts';
import { clean, compare, EvidenceStore, stableId } from './evidence';
import { subjectKind, targetApiVersion } from './targets';

const name = z.string().trim().min(1).max(512).regex(/^[^\s\x00-\x1f]+$/).refine(value => clean(value) === value);
const failure = z.object({
  code:name.optional(), severity:z.enum(['info','warning','error','critical']).optional(),
  container:name.optional(), previous:z.boolean().optional(),
  text: z.string().trim().min(1), kubernetesDoc: z.string().optional(),
  sensitive: z.array(z.object({ unmasked: z.string(), masked: z.string() })).optional(),
});
const result = z.object({
  kind: name, name, namespace: name.optional(), parentObject: name.optional(),
  details: z.string().optional(), errors: z.array(failure),
});

function masked(text: string, pairs: NonNullable<Failure['sensitive']>) {
  return clean([...pairs].sort((a, b) => b.unmasked.length - a.unmasked.length).reduce((s, pair) => pair.unmasked ? s.split(pair.unmasked).join('[REDACTED]') : s, text));
}

function safeFailure(error: Failure): Failure {
  const mask = (text: string) => masked(text, error.sensitive ?? []);
  return {
    text: mask(error.text),
    ...(error.kubernetesDoc && { kubernetesDoc: mask(error.kubernetesDoc) }),
    ...(error.code && { code: error.code }),
    ...(error.severity && { severity: error.severity }),
    ...(error.container && { container: mask(error.container) }),
    ...(error.previous !== undefined && { previous: error.previous }),
  };
}

export type Batch = {
  analyzerId: string; startedAt: string; finishedAt: string; raw: unknown;
  parents: DiagnosticEvidence[]; observations: Set<DiagnosticEvidence>; limitations: string[];
};

function indexObservations(observations: Set<DiagnosticEvidence>) {
  const index = new Map<string, DiagnosticEvidence[]>();
  for (const item of observations) {
    const ref = item.subject;
    if (ref.runtime !== 'kubernetes') continue;
    const key = JSON.stringify([ref.kind, ref.name, ref.namespace, ref.container]);
    const group = index.get(key) ?? [];
    group.push(item);
    index.set(key, group);
  }
  return (kind: string, name: string, namespace?: string, container?: string) =>
    index.get(JSON.stringify([kind, name, namespace, container])) ?? [];
}

function trace(batch: Batch, row: AnalyzerResult, original: AnalyzerResult, container: string | undefined, previous:boolean | undefined,
  context: AnalyzerContext, store: EvidenceStore, lookup: ReturnType<typeof indexObservations>) {
  const { analyzerId, observations } = batch;
  const kind = ['PersistentVolume','RoleBinding'].includes(row.kind) ? row.kind : analyzerId === 'Storage' && !row.namespace ? 'StorageClass' : subjectKind(analyzerId);
  const event = context.eventSources?.get(original);
  const matches = lookup(kind, row.name, row.namespace).filter(e => e.source.fieldPath === 'items');
  if (!event && matches.length > 1) throw new Error('Ambiguous subject observation');
  let primary = event ? store.forObject(event) : matches[0];
  if (!primary && !observations.size && !event && !store.truncated) {
    // Standalone extensions may have no Kubernetes client. Attribute only their own assertion.
    const reportedKind = kind === analyzerId ? row.kind : kind;
    const apiVersion = targetApiVersion(reportedKind);
    primary = store.record({ kind: reportedKind, apiVersion, name: row.name, namespace: row.namespace,
      collector: 'analyzer/' + analyzerId, fieldPath: 'errors' }, batch.startedAt, 'available',
      { analyzerReported: true }, undefined, batch.finishedAt);
  }
  if (!primary || primary.subject.runtime !== 'kubernetes') throw new Error('Missing subject evidence');
  let subject = primary.subject;
  const relatedResources: DiagnosticFinding['relatedResources'] = [];
  const ids = new Set([primary.id]);
  const chain = store.workloads.chain(primary);
  const root = chain.at(-1)?.subject;
  const controller = root?.runtime === 'kubernetes' ? root.kind + '/' + root.name : undefined;
  for (const parent of new Set([...batch.parents, ...store.ownersOf(primary.id), ...chain])) {
    relatedResources.push(parent.subject);
    ids.add(parent.id);
  }
  if (event?.involvedObject?.name && event.involvedObject.kind) {
    const ref = event.involvedObject;
    const parts = (ref.apiVersion ?? targetApiVersion(ref.kind!)).split('/');
    relatedResources.push(subject);
    subject = { runtime: 'kubernetes', clusterId: subject.clusterId, apiVersion: parts.pop()!, apiGroup: parts.join('/'),
      kind: ref.kind!, name: ref.name!, namespace: ref.namespace, uid: ref.uid };
  }
  if (container) {
    const log = lookup('Pod', subject.name, subject.namespace, container)
      .find(e => e.subject.runtime === 'kubernetes' && e.source.fieldPath === (previous ? 'pods/log.previous' : 'pods/log') && e.subject.uid === subject.uid && e.outcome === 'available');
    if (!log) throw new Error('Missing log evidence');
    ids.add(log.id);
    subject = { ...subject, container };
  }
  if (analyzerId === 'Service') {
    for (const item of lookup('Endpoints', row.name, row.namespace)) ids.add(item.id);
    for (const item of lookup('Pod', '*', context.namespace)) ids.add(item.id);
  }
  if (analyzerId === 'Storage' && row.namespace) {
    for (const item of lookup('StorageClass', '*')) ids.add(item.id);
  }
  return { chain, controller, subject, relatedResources, evidenceIds: [...ids].sort() };
}

export function normalize(batches: Batch[], context: AnalyzerContext, store: EvidenceStore) {
  const findings = new Map<string, DiagnosticFinding>();
  const controllers = new Map<string, DiagnosticEvidence[]>();
  const rows = new Map<string, AnalyzerResult>();
  for (const batch of batches) {
    const { analyzerId, raw, limitations } = batch;
    if (!Array.isArray(raw)) {
      limitations.push('Invalid analyzer response from ' + analyzerId);
      continue;
    }
    const lookup = indexObservations(batch.observations);
    // Resolve duplicate rows consistently even if an extension changes response order.
    const ordered = raw.map(original => ({ original, parsed: result.safeParse(original) }))
      .sort((a, b) => compare(JSON.stringify(a.parsed.data ?? null), JSON.stringify(b.parsed.data ?? null)));
    for (const { original, parsed } of ordered) {
      if (!parsed.success) {
        const message = 'Invalid analyzer result from ' + analyzerId;
        if (!limitations.includes(message)) limitations.push(message);
        continue;
      }
      const { errors, ...row } = parsed.data;
      if (row.details) row.details = masked(row.details, errors.flatMap(e => e.sensitive ?? []));
      for (const [index, error] of errors.entries()) {
        try {
          const container = context.containers?.get(original.errors[index]);
          const { chain, controller, ...refs } = trace(batch, parsed.data, original, container, error.previous, context, store, lookup);
          if (controller) row.parentObject = controller;
          if (error.container) refs.subject = {...refs.subject,container:error.container};
          refs.evidenceIds = [...new Set([...refs.evidenceIds,...(context.references?.get(original.errors[index]) ?? [])])].sort();
          const safe = safeFailure(error);
          const check = { analyzerId, analyzerVersion: '1', code: analyzerId + '.' + (error.code ?? 'diagnostic') };
          const id = stableId([check, refs.subject, safe.text]);
          const finding = diagnosticFindingSchema.parse({
            id, check, ...refs, text: safe.text, category: 'diagnostic', severity: error.severity ?? 'warning',
          });
          const existing = findings.get(id);
          if (existing) {
            existing.evidenceIds = [...new Set([...existing.evidenceIds, ...finding.evidenceIds])].sort();
            for (const related of finding.relatedResources) {
              if (!existing.relatedResources.some(r => JSON.stringify(r) === JSON.stringify(related))) {
                existing.relatedResources.push(related);
              }
            }
            continue;
          }
          findings.set(id, finding);
          if (chain.length) controllers.set(id, chain);
          const key = JSON.stringify([analyzerId, row.kind, row.namespace, row.name, row.parentObject, refs.subject.uid]);
          const entry = rows.get(key) ?? { ...row, errors: [] as Failure[] };
          entry.errors.push({ ...safe, findingId: id, evidenceIds: finding.evidenceIds });
          rows.set(key, entry);
        } catch (error) {
          const message = 'Invalid evidence for ' + analyzerId + ': ' + clean(String(error));
          if (!limitations.includes(message)) limitations.push(message);
        }
      }
    }
  }
  for (const finding of findings.values()) {
    finding.relatedResources.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
  }
  const results = [...rows].sort(([a], [b]) => compare(a, b)).map(([, row]) => ({
    ...row, errors: row.errors.sort((a, b) => compare(a.text, b.text)),
  }));
  return { results, controllers, findings: [...findings.values()].sort((a, b) => compare(a.id, b.id)) };
}

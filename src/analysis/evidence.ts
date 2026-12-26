import { WorkloadIndex } from './workloads';
import { createHash } from 'node:crypto';
import type { KubernetesObject } from '@kubernetes/client-node';
import { statusCode, UnsupportedApi } from '../kubernetes/discovery';
import { sanitizeAuditData } from '../utils/audit-exporter';
import { evidenceItemSchema, type DiagnosticEvidence, type DiagnosticResourceRef } from './contracts';

export type Subject = Extract<DiagnosticResourceRef, { runtime: 'kubernetes' }>;
export type ReadRef = {
  kind: string; apiVersion: string; namespace?: string; name?: string; container?: string; uid?: string;
  collector: string; fieldPath: string; query?: string;
};

export const stableId = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export function clean(text: string) {
  return sanitizeAuditData(text).slice(0, 4096);
}

export function failureOutcome(error: unknown): DiagnosticEvidence['outcome'] {
  const code = statusCode(error);
  if (error instanceof UnsupportedApi) return 'unsupported';
  if (Number(code) === 403 || Number(code) === 401) return 'forbidden';
  if (Number(code) === 404) return 'not_found';
  if (Number(code) === 408 || code === 'ETIMEDOUT' || (error as Error)?.name === 'TimeoutError') return 'timeout';
  if ((error as Error)?.name === 'AbortError') return 'cancelled';
  return 'error';
}

// The Kubernetes client puts the status line, body and every response header in
// its message. Keep only the reason the API server gave.
function apiMessage(error: unknown): string | undefined {
  let body = (error as { body?: unknown })?.body;
  const code = Number(statusCode(error));
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { /* Plain-text body. */ }
  }
  const message = typeof body === 'string' ? body : (body as { message?: unknown })?.message;
  if (typeof message !== 'string' || !message.trim()) return undefined;
  return (code ? 'HTTP ' + code + ': ' : '') + message.trim();
}

export function describeError(error: unknown): string {
  const code = statusCode(error);
  if (Number(code) === 403) return 'Forbidden (403)';
  if (Number(code) === 401) return 'Unauthorized (401)';
  if (Number(code) === 404) return 'NotFound (404)';
  if (failureOutcome(error) === 'timeout') return 'Timeout';
  return clean(apiMessage(error) || (error as Error)?.message || String(error)) || 'Collection failed';
}

// Never serialize arbitrary status messages, labels, ConfigMap data, environment or log bodies.
export function resourceFacts(object: KubernetesObject): DiagnosticEvidence['value'] {
  const resource = object as KubernetesObject & {
    spec?: { replicas?: number; containers?: unknown[] };
    status?: { containerStatuses?: import('@kubernetes/client-node').V1ContainerStatus[]; phase?: string; availableReplicas?: number; readyReplicas?: number; failed?: number; succeeded?: number };
    subsets?: { addresses?: unknown[] }[];
  };
  const { spec, status } = resource;
  const facts: NonNullable<DiagnosticEvidence['value']> = {};
  if (status?.phase && ['Pending', 'Running', 'Succeeded', 'Failed', 'Unknown', 'Bound', 'Lost'].includes(status.phase)) {
    facts['status.phase'] = status.phase;
  }
  if (status?.containerStatuses?.length) {
    facts['status.containerStatuses'] = status.containerStatuses.map(cs => {
      const phases = [cs.state, cs.lastState].map((state): NonNullable<DiagnosticEvidence['value']> => {
        if (state?.terminated) {
          const { exitCode, reason } = state.terminated;
          return { terminated: { ...(Number.isSafeInteger(exitCode) && { exitCode }), ...(reason === 'OOMKilled' && { reason }) } };
        }
        if (state?.waiting) return { waiting: { reason: ['ImagePullBackOff', 'ErrImagePull', 'CrashLoopBackOff'].includes(state.waiting.reason ?? '') ? state.waiting.reason! : 'Other' } };
        return {};
      });
      return { ...(typeof cs.name === 'string' && { name: cs.name }),
        ...(Number.isSafeInteger(cs.restartCount) && { restartCount: cs.restartCount }),
        ...(typeof cs.ready === 'boolean' && { ready: cs.ready }), state: phases[0], lastState: phases[1] };
    });
  }
  if (typeof spec?.replicas === 'number') facts['spec.replicas'] = spec.replicas;
  for (const key of ['availableReplicas', 'readyReplicas', 'failed', 'succeeded'] as const) {
    const value = status?.[key];
    if (typeof value === 'number') facts['status.' + key] = value;
  }
  if (Array.isArray(spec?.containers)) facts['spec.containers.length'] = spec.containers.length;
  if (Array.isArray(resource.subsets)) {
    facts.readyAddresses = resource.subsets.reduce((n, subset) => n + (subset.addresses?.length ?? 0), 0);
  }
  return Object.keys(facts).length ? facts : undefined;
}

// A definitive 404 answers the question that was asked. Callers that needed the
// object report the error themselves, so absence alone never reduces coverage.
export const isConclusive = (outcome: DiagnosticEvidence['outcome']) =>
  outcome === 'available' || outcome === 'empty' || outcome === 'not_found';

// Keep raw bodies in the bounded read cache only. Export allowlisted facts and identity.
export class EvidenceStore {
  readonly workloads = new WorkloadIndex();
  private readonly items = new Map<string, DiagnosticEvidence>();
  private readonly objects = new WeakMap<object, DiagnosticEvidence>();
  private readonly lineage = new Map<string, DiagnosticEvidence[]>();
  private used = 2;
  private cached = 0;
  truncated = false;

  constructor(private readonly cluster: () => string, private readonly limit: number,
    private readonly cacheLimit = limit) {}

  // Raw objects are far larger than the facts exported from them. They have their
  // own budget so a few hundred Pods cannot exhaust the report's evidence budget.
  reserveCache(bytes: number) {
    if (this.cached + bytes > this.cacheLimit) throw new Error('Evidence cache byte limit exceeded');
    this.cached += bytes;
  }

  linkOwners(object: object, owners: object[]) {
    const item = this.forObject(object);
    if (!item) return;
    const records = owners.flatMap(owner => {
      const record = this.forObject(owner);
      return record ? [record, ...this.ownersOf(record.id)] : [];
    });
    this.lineage.set(item.id, [...new Set(records)]);
  }

  ownersOf(id: string) { return this.lineage.get(id) ?? []; }
  forObject(object: object) { return this.objects.get(object); }
  values() { return [...this.items.values()].sort((a, b) => compare(a.id, b.id)); }

  record(ref: ReadRef, startedAt: string, outcome: DiagnosticEvidence['outcome'],
    value?: DiagnosticEvidence['value'], object?: KubernetesObject, finishedAt = new Date().toISOString()) {
    const parts = ref.apiVersion.split('/');
    const meta = object?.metadata;
    const subject: Subject = {
      runtime: 'kubernetes', clusterId: this.cluster(), kind: ref.kind,
      apiVersion: parts.pop()!, apiGroup: parts.join('/'),
      name: meta?.name ?? ref.name ?? '*', namespace: meta?.namespace ?? ref.namespace,
      uid: meta?.uid ?? ref.uid, container: ref.container,
    };
    const source = { collector: ref.collector, fieldPath: ref.fieldPath, resourceVersion: meta?.resourceVersion };
    value = sanitizeAuditData(value);
    const id = stableId([subject, source, ref.query, outcome, value]);
    let item = this.items.get(id);
    if (!item) {
      item = evidenceItemSchema.parse({
        id, subject, source, startedAt, finishedAt, outcome, redaction: 'sanitized', value,
        ...(!['available', 'empty'].includes(outcome) && {
          error: { code: outcome, message: ref.collector + ' returned ' + outcome },
        }),
      });
      const bytes = Buffer.byteLength(JSON.stringify(item)) + Number(this.items.size > 0);
      if (this.used + bytes > this.limit) {
        this.truncated = true;
        return undefined;
      }
      this.used += bytes;
      this.items.set(id, item);
    }
    if (object) {
      this.objects.set(object, item);
      this.workloads.observe(item, meta);
    }
    return item;
  }
}

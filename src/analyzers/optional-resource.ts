import type { KubernetesObject } from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, Failure } from './types';
import type { ResourceRequirement } from './descriptors';
import { listCustomResources } from '../kubernetes/resources';
import { inspect } from './inspect';

// CRD spec/status shapes vary by served version. Checks look only at fields they understand.
export interface CustomResource extends KubernetesObject {
  spec?: Record<string, any>;
  status?: Record<string, any>;
  results?: Array<{ result?: string; policy?: string; rule?: string }>;
}

export function api(kind: string, apiVersion: string, cluster = false, plural = kind.toLowerCase() + 's') {
  return { kind, apiVersion, scope: cluster ? 'cluster' as const : 'namespaced' as const, plural };
}

export function list(c: AnalyzerContext, subject: ReturnType<typeof api>): Promise<CustomResource[]> {
  const [group, version] = subject.apiVersion.split('/');
  return listCustomResources(c, subject.kind, group, version, subject.plural, subject.scope === 'cluster');
}

export function optional(subject: ReturnType<typeof api>,
  check: (object: CustomResource, context: AnalyzerContext, failures: Failure[], root: AnalyzerContext) => void | Promise<void>,
  dependencies: ResourceRequirement[] = [], profile: 'optional-crds' | 'integrations' = 'optional-crds'): Analyzer {
  return {
    name: subject.kind,
    descriptor: { name: subject.kind, aliases: [subject.plural], profiles: [profile], subject, dependencies,
      readTarget: c => list(c, subject) },
    async analyze(c) {
      return inspect(c, subject.kind, await list(c, subject), () => [],
        async (obj, dependencies, failures) => { await check(obj, dependencies, failures, c); });
    },
  };
}

export function conditions(obj: CustomResource): Array<{type: string; status: string; observedGeneration?: number; reason?: string; message?: string}> {
  return (obj.status?.conditions ?? []).filter((condition: {observedGeneration?: number}) =>
    !condition.observedGeneration || !obj.metadata?.generation || condition.observedGeneration >= obj.metadata.generation);
}

export function reportCondition(errors: Failure[], c: ReturnType<typeof conditions>[number], info = false) {
  errors.push({ code: 'condition-' + c.type, severity: info ? 'info' : 'warning',
    text: [c.type + '=' + c.status, c.reason, c.message].filter(Boolean).join(': ') });
}

export const legacyOlm = 'operators.coreos.com/v1alpha1';
export const modernOlm = 'olm.operatorframework.io/v1';

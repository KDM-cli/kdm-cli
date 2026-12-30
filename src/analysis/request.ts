import { randomUUID } from 'node:crypto';
import { registry } from '../analyzers';
import { getConfig } from '../config/store';
import type { ClusterIdentity } from '../kubernetes/client';
import { DIAGNOSTIC_SCHEMA_VERSION, diagnosticRequestSchema, type DiagnosticRequest } from './contracts';
import type { AnalysisOptions } from './types';

const MiB = 1024 * 1024;

export function canonicalFilter(input: string): string {
  return registry.canonical(input);
}

export function parseTarget(raw?: string) {
  if (!raw) return undefined;
  const parts = raw.trim().split('/');
  const name = parts.pop()!;
  if (parts.length > 1 || (parts.length && !parts[0]) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) {
    throw new Error('Expected a resource name or kind/name');
  }
  return { kind: parts.length ? canonicalFilter(parts[0]) : undefined, name };
}

export function usesCouncil(options: AnalysisOptions, configured?: boolean): boolean {
  return options.multiAgent ?? (!options.backend && (configured || /^(true|1)$/i.test(process.env.KDM_MULTI_AGENT ?? '')));
}

export function resolveRequest(options: AnalysisOptions) {
  const config = getConfig();
  const target = parseTarget(options.targetResource || options.resourceName);
  const chosen = options.filters?.length ? options.filters : target?.kind ? [target.kind]
    : options.profile ? registry.profile(options.profile)
    : config.activeFilters?.length ? config.activeFilters : registry.defaults();
  const filters = [...new Set([...chosen.map(canonicalFilter), ...(target?.kind ? [target.kind] : [])])];
  const explain = options.explain === true || options.multiAgent === true;
  if (options.followUp && (!options.explain || options.output === 'json')) {
    throw new Error('Interactive follow-up requires --explain and text output');
  }
  const council = usesCouncil(options, config.multi_agent);
  const mode: DiagnosticRequest['mode'] = explain
    ? { kind: 'explain', engine: council ? 'council' : 'provider', backend: options.backend, model: options.model, followUp: Boolean(options.followUp) }
    : { kind: 'scan', followUp: false };
  const limit = options.maxConcurrency ?? 10;
  const maxConcurrency = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
  const maxApiRequests = options.maxApiRequests ?? 1000;
  if (!Number.isSafeInteger(maxApiRequests) || maxApiRequests < 1) throw new Error('Invalid maxApiRequests');
  const limits = {
    readTimeoutMs: options.readTimeoutMs ?? 15000,
    maxEvidenceBytes: Math.min(options.maxEvidenceBytes ?? 16 * MiB, 64 * MiB),
    // An explicit evidence limit also bounds the raw read cache.
    maxCacheBytes: Math.min(options.maxEvidenceBytes ?? 256 * MiB, 256 * MiB),
    maxLogBytes: Math.min(options.maxLogBytes ?? 65536, 65536),
  };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) throw new Error('Invalid ' + key);
  }
  // An empty string asks for all namespaces, even when a default is configured.
  const namespace = (options.namespace ?? config.kubernetes?.namespace) || undefined;
  const kubeconfig = options.kubeconfig ?? config.kubernetes?.kubeconfig;
  const kubecontext = options.kubecontext ?? (options.kubeconfig ? undefined : config.kubernetes?.kubecontext);
  const analysisId = randomUUID();
  // Bind the wire identity only when a Kubernetes read actually resolves a client.
  // Custom analyzers can run without a kubeconfig.
  function bind(identity: ClusterIdentity) {
    if (options.expectedClusterId && identity.clusterId !== options.expectedClusterId) throw new Error('Cluster identity changed during diagnostic session');
    return diagnosticRequestSchema.parse({
      schemaVersion: DIAGNOSTIC_SCHEMA_VERSION, analysisId, filters, mode,
      output: options.output ?? 'text',
      scope: { runtime: 'kubernetes', ...identity, namespace, labelSelector: options.labelSelector },
      budgets: { maxConcurrency, timeoutMs: options.scanTimeoutMs ?? 120000,
        maxApiRequests, maxEvidenceBytes: limits.maxEvidenceBytes, maxLogBytes: limits.maxLogBytes },
    });
  }
  return { exclusions: options.exclusions ?? config.exclusions, analysisId, filters, target, mode, maxConcurrency, maxApiRequests, limits, bind,
    context: { namespace, kubeconfig, kubecontext, labelSelector: options.labelSelector, withDocs: options.withDocs } };
}

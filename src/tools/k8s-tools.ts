/**
 * Declarative Kubernetes Tools — KDM v4.0.0
 * =========================================
 * Cluster monitoring, inspection, diagnostic, and remediation tools
 * conforming to BaseDeclarativeTool with safety gating.
 */

import { z } from 'zod';
import { loadAllYaml } from '@kubernetes/client-node';
import { DeclarativeTool } from './declarative-tool';
import {
  listPods,
  listNodes,
  listServices,
  listDeployments,
  listStatefulSets,
  listDaemonSets,
  listJobs,
  listCronJobs,
  listIngresses,
  listPersistentVolumeClaims,
  listConfigMaps,
  listEvents,
  listHPAs,
  type KubernetesResourceOptions,
} from '../kubernetes/resources';
import { getK8sApi } from '../kubernetes/client';
import { executeRemediationCommand } from '../remediation/executor';

const resourceName = z.string().regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/, 'Expected a Kubernetes resource name');
const resourceKind = z.string().regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/i, 'Expected a Kubernetes resource kind');
const resourceReference = z.string().refine((reference) => {
  const parts = reference.split('/');
  if (parts.length !== 2) return false;
  return resourceKind.safeParse(parts[0]).success && resourceName.safeParse(parts[1]).success;
}, 'Expected a Kubernetes resource in kind/name format');

interface ListedResource {
  metadata?: { name?: string; namespace?: string; creationTimestamp?: Date };
  status?: unknown;
}

const RESOURCE_QUERIES: Record<string, (options: KubernetesResourceOptions) => Promise<ListedResource[]>> = {
  pod: (o) => listPods(o),
  node: (o) => listNodes(o),
  service: (o) => listServices(o),
  deployment: (o) => listDeployments(o),
  statefulset: (o) => listStatefulSets(o),
  daemonset: (o) => listDaemonSets(o),
  job: (o) => listJobs(o),
  cronjob: (o) => listCronJobs(o),
  ingress: (o) => listIngresses(o),
  pvc: (o) => listPersistentVolumeClaims(o),
  configmap: (o) => listConfigMaps(o),
  event: (o) => listEvents(o),
  hpa: (o) => listHPAs(o),
};

function summarizeResource({ item, namespace }: { item: ListedResource; namespace?: string }) {
  const metadata = item.metadata ?? {};
  const status = item.status;
  const hasPhase = status !== null && typeof status === 'object' && 'phase' in status;
  const phase = hasPhase ? (status as { phase?: unknown }).phase : undefined;
  return {
    name: metadata.name ?? 'unknown',
    namespace: metadata.namespace ?? namespace ?? 'default',
    status: phase ?? status ?? 'active',
    creationTimestamp: metadata.creationTimestamp,
    raw: item,
  };
}

function isValidDocumentEntry(doc: unknown): boolean {
  return doc !== null && typeof doc === 'object';
}

function assertValidManifestYaml({ manifest }: { manifest: string }): void {
  try {
    const documents = loadAllYaml(manifest);
    if (!documents.length) {
      throw new Error('Expected a manifest or patch object');
    }
    if (!documents.every(isValidDocumentEntry)) {
      throw new Error('Expected a manifest or patch object');
    }
  } catch (error) {
    throw new Error('YAML syntax error: invalid Kubernetes manifest or patch', { cause: error });
  }
}

function runManifestKubectl(params: {
  manifest: string;
  namespace: string;
  resource?: string;
  dryRun?: boolean;
}) {
  const dryRunArgs = params.dryRun ? ['--dry-run=server'] : [];
  if (params.resource) {
    return executeRemediationCommand([
      'kubectl', 'patch', resourceReference.parse(params.resource), '-n', params.namespace, '--patch', params.manifest, ...dryRunArgs,
    ]);
  }
  return executeRemediationCommand(['kubectl', 'apply', '-n', params.namespace, '-f', '-', ...dryRunArgs], {
    stdin: params.manifest,
  });
}

async function applyManifest(params: {
  manifest: string;
  namespace: string;
  resource?: string;
  dryRun?: boolean;
}) {
  assertValidManifestYaml({ manifest: params.manifest });
  const dryRun = params.dryRun ?? false;
  const result = await runManifestKubectl({ ...params, dryRun });
  const action = params.resource ? 'patch' : 'apply';
  if (!result.success) {
    throw new Error(`Failed to ${action} ${params.resource ?? 'manifest'}: ${result.stderr}`);
  }
  return {
    success: true,
    appliedTo: `${params.namespace}/${params.resource ?? 'manifest'}`,
    dryRun,
    status: params.resource ? 'Patched successfully' : 'Applied successfully',
    output: result.stdout,
  };
}

type ApiReader = (ctx: { api: ReturnType<typeof getK8sApi>; name: string; namespace: string }) => Promise<unknown>;

const API_READERS = new Map<string, ApiReader>([
  ['pod', ({ api, name, namespace }) => api.readNamespacedPod({ name, namespace })],
  ['pods', ({ api, name, namespace }) => api.readNamespacedPod({ name, namespace })],
  ['node', ({ api, name }) => api.readNode({ name })],
  ['nodes', ({ api, name }) => api.readNode({ name })],
  ['service', ({ api, name, namespace }) => api.readNamespacedService({ name, namespace })],
  ['services', ({ api, name, namespace }) => api.readNamespacedService({ name, namespace })],
]);

async function readResourceViaApi({ kind, name, ns }: { kind: string; name: string; ns: string }): Promise<any> {
  const reader = API_READERS.get(kind.toLowerCase());
  if (!reader) return null;
  try {
    return await reader({ api: getK8sApi(), name, namespace: ns });
  } catch {
    return null;
  }
}

async function describeResourceViaCli({ kind, name, ns }: { kind: string; name: string; ns: string }) {
  resourceKind.parse(kind);
  resourceName.parse(name);
  const cmdResult = await executeRemediationCommand(['kubectl', 'describe', kind.toLowerCase(), name, '-n', ns]);
  if (cmdResult.success) {
    return { kind, name, namespace: ns, found: true, description: cmdResult.stdout };
  }
  if (!/not\s*found/i.test(cmdResult.stderr)) {
    throw new Error(`Failed to describe ${kind}/${name}: ${cmdResult.stderr}`);
  }
  return null;
}

async function fetchRelatedEvents({ name, ns }: { name: string; ns: string }) {
  try {
    const events = await listEvents({ namespace: ns });
    return events
      .filter((e) => e.involvedObject?.name === name)
      .map((e) => ({
        type: e.type,
        reason: e.reason,
        message: e.message,
        lastTimestamp: e.lastTimestamp,
      }));
  } catch {
    return [];
  }
}

async function readPodLogsViaApi(params: {
  name: string;
  ns: string;
  container?: string;
  tailLines: number;
  previous: boolean;
}): Promise<string> {
  const res = await getK8sApi().readNamespacedPodLog({
    name: params.name,
    namespace: params.ns,
    container: params.container,
    tailLines: params.tailLines,
    previous: params.previous,
  });
  return typeof res === 'string' ? res : String(res ?? '');
}

async function readPodLogsViaCli(params: {
  name: string;
  ns: string;
  container?: string;
  tailLines: number;
  previous: boolean;
}): Promise<string> {
  resourceName.parse(params.name);
  const contArgs = params.container ? ['-c', resourceName.parse(params.container)] : [];
  const prevArgs = params.previous ? ['--previous'] : [];
  const cmdResult = await executeRemediationCommand([
    'kubectl', 'logs', params.name, '-n', params.ns, ...contArgs, ...prevArgs, `--tail=${params.tailLines}`,
  ]);
  if (!cmdResult.success) {
    throw new Error(`Failed to retrieve logs for ${params.ns}/${params.name}: ${cmdResult.stderr}`);
  }
  return cmdResult.stdout;
}

function eventTimestampMs(event: { lastTimestamp?: unknown; eventTime?: unknown }): number {
  const raw = (event.lastTimestamp ?? event.eventTime ?? 0) as string | number | Date;
  return new Date(raw).getTime();
}

function matchesEventFilters(ctx: { event: any; resourceNameFilter?: string; typeFilter?: string }): boolean {
  const { event, resourceNameFilter, typeFilter } = ctx;
  if (resourceNameFilter) {
    const involved = event.involvedObject;
    if (!involved || involved.name !== resourceNameFilter) return false;
  }
  if (typeFilter && typeFilter !== 'All') {
    return event.type === typeFilter;
  }
  return true;
}

function filterAndSortEvents(params: {
  rawEvents: any[];
  resourceNameFilter?: string;
  typeFilter?: string;
  limit?: number;
}) {
  const filtered = params.rawEvents.filter((event) =>
    matchesEventFilters({
      event,
      resourceNameFilter: params.resourceNameFilter,
      typeFilter: params.typeFilter,
    })
  );
  const sorted = [...filtered].sort((a, b) => eventTimestampMs(b) - eventTimestampMs(a));
  return params.limit && sorted.length > params.limit ? sorted.slice(0, params.limit) : sorted;
}

function formatClusterEvent({ event }: { event: any }) {
  const involved = event.involvedObject ?? {};
  const metadata = event.metadata ?? {};
  return {
    type: event.type,
    reason: event.reason,
    message: event.message,
    involvedResource: `${involved.kind}/${involved.name}`,
    namespace: metadata.namespace ?? 'default',
    count: event.count ?? 1,
    lastTimestamp: event.lastTimestamp,
  };
}

function assertDeletableResource({ kind, name }: { kind: string; name: string }): void {
  const baseKind = kind.split('.')[0];
  if (!['namespace', 'namespaces', 'ns'].includes(baseKind)) return;
  if (['kube-system', 'default', 'production'].includes(name)) {
    throw new Error(`Policy violation: deletion of protected namespace '${name}' is permanently blocked.`);
  }
}

function isNotFoundStatusError({ error }: { error: unknown }): boolean {
  if (!error || typeof error !== 'object') return false;
  if (!('code' in error)) return false;
  return (error as { code?: unknown }).code === 404;
}

function getTerminatedState(statusEntry: any) {
  const state = statusEntry ? statusEntry.state : undefined;
  if (state && state.terminated) return state.terminated;
  const lastState = statusEntry ? statusEntry.lastState : undefined;
  return lastState ? lastState.terminated : undefined;
}

function findTerminatedEntry(statuses: any[]) {
  return statuses.find((s) => Boolean(getTerminatedState(s)));
}

function findTargetContainer({ spec, targetName }: { spec: any; targetName?: string }) {
  const containers: any[] = spec && spec.containers ? spec.containers : [];
  return containers.find((item) => item.name === targetName) ?? containers[0];
}

function extractContainerMemoryLimit(container: any): unknown {
  const resources = container ? container.resources : undefined;
  const limits = resources ? resources.limits : undefined;
  return limits ? limits.memory : undefined;
}

function extractPodDiagnostics({ pod, name, namespace }: { pod: any; name: string; namespace: string }) {
  const statusObj = pod.status ?? {};
  const metadata = pod.metadata ?? {};
  const spec = pod.spec ?? {};
  const statuses: any[] = statusObj.containerStatuses ?? [];
  const terminated = findTerminatedEntry(statuses);
  const terminatedState = getTerminatedState(terminated);
  const container = findTargetContainer({ spec, targetName: terminated ? terminated.name : undefined });
  const restartCount = statuses.reduce((total: number, s: any) => total + s.restartCount, 0);

  return {
    pod: metadata.name ?? name,
    namespace: metadata.namespace ?? namespace,
    found: true,
    phase: statusObj.phase,
    exitCode: terminatedState ? terminatedState.exitCode : undefined,
    restartCount,
    node: spec.nodeName,
    memoryLimit: extractContainerMemoryLimit(container),
  };
}

function summarizeListedPod(pod: any) {
  const statusObj = pod.status ?? {};
  const metadata = pod.metadata ?? {};
  const statuses: any[] = statusObj.containerStatuses ?? [];
  return {
    name: metadata.name ?? 'unknown',
    status: statusObj.phase ?? 'Unknown',
    restarts: statuses.reduce((total: number, s: any) => total + s.restartCount, 0),
  };
}

async function fetchPodLogsWithFallback(query: {
  name: string;
  ns: string;
  container?: string;
  tailLines: number;
  previous: boolean;
}): Promise<string> {
  try {
    return await readPodLogsViaApi(query);
  } catch {
    return readPodLogsViaCli(query);
  }
}

function buildDeleteCommandArgs(params: {
  kind: string;
  name: string;
  namespace?: string;
  gracePeriodSeconds?: number;
  dryRun?: boolean;
}) {
  const graceArgs = params.gracePeriodSeconds !== undefined ? [`--grace-period=${params.gracePeriodSeconds}`] : [];
  const dryRunArgs = params.dryRun ? ['--dry-run=server'] : [];
  return ['kubectl', 'delete', params.kind, params.name, '-n', params.namespace ?? 'default', ...graceArgs, ...dryRunArgs] as const;
}

async function readPodSafe({ name, namespace }: { name: string; namespace: string }) {
  try {
    return await getK8sApi().readNamespacedPod({ name, namespace });
  } catch (error) {
    if (isNotFoundStatusError({ error })) return undefined;
    throw error;
  }
}

// ─── 1. k8s_get_resources ───────────────────────────────────────────────────

export const k8sGetResourcesTool = new DeclarativeTool({
  name: 'k8s_get_resources',
  description: 'Retrieve Kubernetes resources of a specified kind (pods, nodes, services, deployments, etc.) in a namespace with optional label selector filtering.',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    kind: z.enum([
      'pod', 'pods',
      'node', 'nodes',
      'service', 'services',
      'deployment', 'deployments',
      'statefulset', 'statefulsets',
      'daemonset', 'daemonsets',
      'job', 'jobs',
      'cronjob', 'cronjobs',
      'ingress', 'ingresses',
      'pvc', 'pvcs',
      'configmap', 'configmaps',
      'event', 'events',
      'hpa', 'hpas',
    ]).describe('Kubernetes resource kind to retrieve'),
    namespace: z.string().optional().describe('Target namespace (omit for all namespaces)'),
    labelSelector: z.string().optional().describe('Kubernetes label selector (e.g. app=frontend)'),
    limit: z.number().int().positive().optional().describe('Maximum number of items to return'),
  }),
  execute: async ({ kind, namespace, labelSelector, limit }) => {
    const normalized = kind === 'ingresses' ? 'ingress' : kind;
    const query = RESOURCE_QUERIES[normalized] ?? RESOURCE_QUERIES[normalized.replace(/s$/, '')];
    if (!query) throw new Error(`Unsupported resource kind: ${kind}`);
    const resources = await query({ namespace, labelSelector });
    const items = resources.slice(0, limit).map((item) => summarizeResource({ item, namespace }));
    return { kind, namespace: namespace ?? 'all', count: items.length, items };
  },
});

// ─── 2. k8s_describe_resource ───────────────────────────────────────────────

export const k8sDescribeResourceTool = new DeclarativeTool({
  name: 'k8s_describe_resource',
  description: 'Describe a specific Kubernetes resource in detail, including metadata, spec, status, and recent events.',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    kind: resourceKind.describe('Resource kind (e.g. pod, deployment, service, node)'),
    name: resourceName.describe('Name of the resource to describe'),
    namespace: z.string().optional().default('default').describe('Namespace of the resource (default: "default")'),
  }),
  execute: async ({ kind, name, namespace }) => {
    const ns = namespace ?? 'default';
    const resourceDetails = await readResourceViaApi({ kind, name, ns });
    if (!resourceDetails) {
      const cliResult = await describeResourceViaCli({ kind, name, ns });
      if (cliResult) return cliResult;
    }

    const events = await fetchRelatedEvents({ name, ns });
    if (!resourceDetails) {
      return {
        kind,
        name,
        namespace: ns,
        found: false,
        description: `Resource ${kind}/${name} in namespace ${ns} not found`,
        events: [],
      };
    }

    return { kind, name, namespace: ns, found: true, resource: resourceDetails, events };
  },
});

// ─── 3. k8s_get_logs ────────────────────────────────────────────────────────

export const k8sGetLogsTool = new DeclarativeTool({
  name: 'k8s_get_logs',
  description: 'Retrieve container logs from a Kubernetes pod with options for container selection, previous instance, and line limit.',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    name: z.string().min(1, 'Pod name is required').describe('Name of the pod'),
    namespace: z.string().default('default').describe('Namespace of the pod (default: "default")'),
    container: z.string().optional().describe('Specific container name if multi-container pod'),
    tailLines: z.number().int().positive().optional().default(100).describe('Number of lines to retrieve (default: 100)'),
    previous: z.boolean().optional().default(false).describe('Retrieve logs for previous terminated container'),
  }),
  execute: async ({ name, namespace, container, tailLines, previous }) => {
    const ns = namespace ?? 'default';
    const query = { name, ns, container, tailLines: tailLines ?? 100, previous: previous ?? false };
    const logs = await fetchPodLogsWithFallback(query);

    const lines = logs.split('\n').filter((l) => l.trim().length > 0);
    return { pod: name, namespace: ns, container, tailLines, previous, linesCount: lines.length, logs, lines };
  },
});

// ─── 4. k8s_get_events ──────────────────────────────────────────────────────

export const k8sGetEventsTool = new DeclarativeTool({
  name: 'k8s_get_events',
  description: 'Retrieve Kubernetes cluster events filtered by namespace, resource name, or type (Warning/Normal).',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    namespace: z.string().optional().describe('Namespace to query (omit for all namespaces)'),
    resourceName: z.string().optional().describe('Filter events by involved resource name'),
    type: z.enum(['Normal', 'Warning', 'All']).optional().default('All').describe('Filter by event type'),
    limit: z.number().int().positive().optional().default(50).describe('Maximum number of events to return'),
  }),
  execute: async ({ namespace, resourceName: targetName, type, limit }) => {
    const rawEvents = await listEvents({ namespace });
    const filtered = filterAndSortEvents({ rawEvents, resourceNameFilter: targetName, typeFilter: type, limit });
    return {
      namespace: namespace ?? 'all',
      count: filtered.length,
      events: filtered.map((event) => formatClusterEvent({ event })),
    };
  },
});

// ─── 5. k8s_apply_manifest (Mutating) ───────────────────────────────────────

export const k8sApplyManifestTool = new DeclarativeTool({
  name: 'k8s_apply_manifest',
  description: 'Apply or patch a Kubernetes manifest or configuration to the cluster. This is a mutating operation.',
  safety: 'mutating',
  riskLevel: 'high',
  parameters: z.object({
    manifest: z.string().min(1, 'Manifest YAML/JSON or patch payload is required').describe('Manifest content or patch payload'),
    namespace: z.string().optional().default('default').describe('Target namespace (default: "default")'),
    resource: z.string().optional().describe('Target resource identifier (e.g. "deployment/payment-service")'),
    dryRun: z.boolean().optional().default(false).describe('Perform server-side dry run without persisting changes'),
  }),
  execute: async ({ manifest, namespace, resource, dryRun }, context) =>
    applyManifest({
      manifest,
      namespace: namespace ?? 'default',
      resource,
      dryRun: Boolean(dryRun || context?.dryRun),
    }),
});

// ─── 6. k8s_delete_resource (Mutating) ───────────────────────────────────────

export const k8sDeleteResourceTool = new DeclarativeTool({
  name: 'k8s_delete_resource',
  description: 'Delete a Kubernetes resource by kind and name. This is a mutating operation that removes cluster state.',
  safety: 'mutating',
  riskLevel: 'high',
  parameters: z.object({
    kind: resourceKind.describe('Kubernetes resource kind (e.g. pod, deployment, service)'),
    name: resourceName.describe('Name of the resource to delete'),
    namespace: z.string().optional().default('default').describe('Namespace of the resource (default: "default")'),
    gracePeriodSeconds: z.number().int().min(0).optional().describe('Grace period in seconds'),
  }),
  execute: async ({ kind, name, namespace, gracePeriodSeconds }, context) => {
    const parsedKind = resourceKind.parse(kind).toLowerCase();
    resourceName.parse(name);
    assertDeletableResource({ kind: parsedKind, name });

    const dryRun = Boolean(context && context.dryRun);
    const cmd = buildDeleteCommandArgs({ kind: parsedKind, name, namespace, gracePeriodSeconds, dryRun });
    const result = await executeRemediationCommand(cmd);

    if (!result.success) {
      throw new Error(`Failed to delete ${kind}/${name}: ${result.stderr}`);
    }

    return {
      success: true,
      deleted: `${kind}/${name}`,
      namespace,
      status: dryRun ? 'Deletion validated by server' : 'Resource deleted successfully',
      output: result.stdout,
    };
  },
});

// ─── Compatibility Aliases (Directly matching E2E Harness) ───────────────────

export const k8sGetPodTool = new DeclarativeTool({
  name: 'k8s_get_pod',
  description: 'Inspect status, exit codes, and restart counts of a Kubernetes pod',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    name: z.string().min(1, 'Pod name is required'),
    namespace: z.string().default('default'),
  }),
  execute: async ({ name, namespace = 'default' }) => {
    const pod = await readPodSafe({ name, namespace });
    if (!pod) return { pod: name, namespace, found: false };
    return extractPodDiagnostics({ pod, name, namespace });
  },
});

export const k8sListPodsTool = new DeclarativeTool({
  name: 'k8s_list_pods',
  description: 'List pods in a specified namespace',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    namespace: z.string().default('default'),
  }),
  execute: async ({ namespace }) => {
    const pods = await listPods({ namespace });
    return {
      namespace,
      pods: pods.map(summarizeListedPod),
    };
  },
});

export const k8sApplyPatchTool = new DeclarativeTool({
  name: 'k8s_apply_patch',
  description: 'Apply an approved YAML manifest patch to a Kubernetes resource',
  safety: 'mutating',
  riskLevel: 'high',
  parameters: z.object({
    resource: z.string().min(1),
    namespace: z.string().default('default'),
    patch: z.string().min(1, 'Patch payload is required'),
  }),
  execute: async ({ resource, namespace, patch }, context) =>
    applyManifest({
      manifest: patch,
      namespace: namespace ?? 'default',
      resource,
      dryRun: Boolean(context && context.dryRun),
    }),
});

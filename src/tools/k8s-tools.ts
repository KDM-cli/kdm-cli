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
} from '../kubernetes/resources';
import { getK8sApi } from '../kubernetes/client';
import { executeRemediationCommand } from '../remediation/executor';

const resourceName = z.string().regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/, 'Expected a Kubernetes resource name');
const resourceKind = z.string().regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/i, 'Expected a Kubernetes resource kind');
const resourceReference = z.string().refine(reference => {
  const parts = reference.split('/');
  return parts.length === 2 && resourceKind.safeParse(parts[0]).success && resourceName.safeParse(parts[1]).success;
}, 'Expected a Kubernetes resource in kind/name format');

async function applyManifest(manifest: string, namespace: string, resource?: string, dryRun = false) {
  try {
    const documents = loadAllYaml(manifest);
    if (!documents.length || documents.some(doc => !doc || typeof doc !== 'object')) {
      throw new Error('Expected a manifest or patch object');
    }
  } catch (error) {
    throw new Error('YAML syntax error: invalid Kubernetes manifest or patch', { cause: error });
  }

  const dryRunArgs = dryRun ? ['--dry-run=server'] : [];
  const result = resource
    ? await executeRemediationCommand(['kubectl', 'patch', resourceReference.parse(resource), '-n', namespace, '--patch', manifest, ...dryRunArgs])
    : await executeRemediationCommand(['kubectl', 'apply', '-n', namespace, '-f', '-', ...dryRunArgs], { stdin: manifest });
  const action = resource ? 'patch' : 'apply';
  if (!result.success) {
    throw new Error(`Failed to ${action} ${resource ?? 'manifest'}: ${result.stderr}`);
  }
  return {
    success: true,
    appliedTo: `${namespace}/${resource ?? 'manifest'}`,
    dryRun,
    status: resource ? 'Patched successfully' : 'Applied successfully',
    output: result.stdout,
  };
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
    const k = kind.toLowerCase();
    let items: any[] = [];

    if (k.startsWith('pod')) {
      items = await listPods({ namespace, labelSelector });
    } else if (k.startsWith('node')) {
      items = await listNodes({ labelSelector });
    } else if (k.startsWith('service')) {
      items = await listServices({ namespace, labelSelector });
    } else if (k.startsWith('deployment')) {
      items = await listDeployments({ namespace, labelSelector });
    } else if (k.startsWith('statefulset')) {
      items = await listStatefulSets({ namespace, labelSelector });
    } else if (k.startsWith('daemonset')) {
      items = await listDaemonSets({ namespace, labelSelector });
    } else if (k.startsWith('job')) {
      items = await listJobs({ namespace, labelSelector });
    } else if (k.startsWith('cronjob')) {
      items = await listCronJobs({ namespace, labelSelector });
    } else if (k.startsWith('ingress')) {
      items = await listIngresses({ namespace, labelSelector });
    } else if (k.startsWith('pvc')) {
      items = await listPersistentVolumeClaims({ namespace, labelSelector });
    } else if (k.startsWith('configmap')) {
      items = await listConfigMaps({ namespace, labelSelector });
    } else if (k.startsWith('event')) {
      items = await listEvents({ namespace, labelSelector });
    } else if (k.startsWith('hpa')) {
      items = await listHPAs({ namespace, labelSelector });
    }

    if (limit && items.length > limit) {
      items = items.slice(0, limit);
    }

    return {
      kind,
      namespace: namespace ?? 'all',
      count: items.length,
      items: items.map((item) => ({
        name: item.metadata?.name ?? item.name ?? 'unknown',
        namespace: item.metadata?.namespace ?? namespace ?? 'default',
        status: item.status?.phase ?? item.status ?? 'active',
        creationTimestamp: item.metadata?.creationTimestamp,
        raw: item,
      })),
    };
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
    const k = kind.toLowerCase();
    const ns = namespace ?? 'default';
    let resourceDetails: any = null;

    try {
      const api = getK8sApi();
      if (k === 'pod' || k === 'pods') {
        const res = await api.readNamespacedPod({ name, namespace: ns });
        resourceDetails = res;
      } else if (k === 'node' || k === 'nodes') {
        const res = await api.readNode({ name });
        resourceDetails = res;
      } else if (k === 'service' || k === 'services') {
        const res = await api.readNamespacedService({ name, namespace: ns });
        resourceDetails = res;
      }
    } catch {
      // The CLI can supply details when the client lookup fails.
    }
    if (!resourceDetails) {
      resourceKind.parse(kind);
      resourceName.parse(name);
      const cmdResult = await executeRemediationCommand(
        ['kubectl', 'describe', k, name, '-n', ns]
      );
      if (cmdResult.success) {
        return {
          kind,
          name,
          namespace: ns,
          found: true,
          description: cmdResult.stdout,
        };
      }
      if (!/not\s*found/i.test(cmdResult.stderr)) {
        throw new Error(`Failed to describe ${kind}/${name}: ${cmdResult.stderr}`);
      }
    }

    // Retrieve related events
    let relatedEvents: any[] = [];
    try {
      const events = await listEvents({ namespace: ns });
      relatedEvents = events.filter((e) => e.involvedObject?.name === name);
    } catch {
      // ignore event retrieval failures
    }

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

    return {
      kind,
      name,
      namespace: ns,
      found: true,
      resource: resourceDetails,
      events: relatedEvents.map((e) => ({
        type: e.type,
        reason: e.reason,
        message: e.message,
        lastTimestamp: e.lastTimestamp,
      })),
    };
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
    let logs = '';
    const ns = namespace ?? 'default';
    try {
      const api = getK8sApi();
      const res = await api.readNamespacedPodLog({
        name,
        namespace: ns,
        container,
        tailLines: tailLines ?? 100,
        previous: previous ?? false,
      });
      logs = typeof res === 'string' ? res : String(res ?? '');
    } catch {
      // Fallback to kubectl logs
      resourceName.parse(name);
      const contArgs = container ? ['-c', resourceName.parse(container)] : [];
      const prevArgs = previous ? ['--previous'] : [];
      const cmdResult = await executeRemediationCommand(
        ['kubectl', 'logs', name, '-n', ns, ...contArgs, ...prevArgs, `--tail=${tailLines ?? 100}`]
      );
      if (!cmdResult.success) {
        throw new Error(`Failed to retrieve logs for ${ns}/${name}: ${cmdResult.stderr}`);
      }
      logs = cmdResult.stdout;
    }

    const lines = logs.split('\n').filter((l) => l.trim().length > 0);
    return {
      pod: name,
      namespace: ns,
      container,
      tailLines,
      previous,
      linesCount: lines.length,
      logs,
      lines,
    };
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
  execute: async ({ namespace, resourceName, type, limit }) => {
    const rawEvents = await listEvents({ namespace });
    let filtered = rawEvents;

    if (resourceName) {
      filtered = filtered.filter((e) => e.involvedObject?.name === resourceName);
    }
    if (type && type !== 'All') {
      filtered = filtered.filter((e) => e.type === type);
    }

    // Sort by timestamp descending
    filtered.sort((a, b) => {
      const tA = new Date(a.lastTimestamp ?? a.eventTime ?? 0).getTime();
      const tB = new Date(b.lastTimestamp ?? b.eventTime ?? 0).getTime();
      return tB - tA;
    });

    if (limit && filtered.length > limit) {
      filtered = filtered.slice(0, limit);
    }

    return {
      namespace: namespace ?? 'all',
      count: filtered.length,
      events: filtered.map((e) => ({
        type: e.type,
        reason: e.reason,
        message: e.message,
        involvedResource: `${e.involvedObject?.kind}/${e.involvedObject?.name}`,
        namespace: e.metadata?.namespace ?? 'default',
        count: e.count ?? 1,
        lastTimestamp: e.lastTimestamp,
      })),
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
    applyManifest(manifest, namespace ?? 'default', resource, dryRun || context?.dryRun),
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
    const k = resourceKind.parse(kind).toLowerCase();
    resourceName.parse(name);

    // Critical policy safety gate
    if (['namespace', 'namespaces', 'ns'].includes(k.split('.')[0]) && ['kube-system', 'default', 'production'].includes(name)) {
      throw new Error(`Policy violation: deletion of protected namespace '${name}' is permanently blocked.`);
    }

    const graceArgs = gracePeriodSeconds !== undefined ? [`--grace-period=${gracePeriodSeconds}`] : [];
    const dryRunArgs = context?.dryRun ? ['--dry-run=server'] : [];
    const cmd = ['kubectl', 'delete', k, name, '-n', namespace ?? 'default', ...graceArgs, ...dryRunArgs] as const;
    const result = await executeRemediationCommand(cmd);

    if (!result.success) {
      throw new Error(`Failed to delete ${kind}/${name}: ${result.stderr}`);
    }

    return {
      success: true,
      deleted: `${kind}/${name}`,
      namespace,
      status: context?.dryRun ? 'Deletion validated by server' : 'Resource deleted successfully',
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
    let pod;
    try {
      pod = await getK8sApi().readNamespacedPod({ name, namespace });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 404) {
        return { pod: name, namespace, found: false };
      }
      throw error;
    }
    if (!pod) return { pod: name, namespace, found: false };
    const statuses = pod.status?.containerStatuses ?? [];
    const terminated = statuses.find(status => status.state?.terminated || status.lastState?.terminated);
    const containers = pod.spec?.containers ?? [];
    const container = containers.find(item => item.name === terminated?.name) ?? containers[0];
    return {
      pod: pod.metadata?.name ?? name,
      namespace: pod.metadata?.namespace ?? namespace,
      found: true,
      phase: pod.status?.phase,
      exitCode: (terminated?.state?.terminated ?? terminated?.lastState?.terminated)?.exitCode,
      restartCount: statuses.reduce((total, status) => total + status.restartCount, 0),
      node: pod.spec?.nodeName,
      memoryLimit: container?.resources?.limits?.memory,
    };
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
      pods: pods.map(pod => ({
        name: pod.metadata?.name ?? 'unknown',
        status: pod.status?.phase ?? 'Unknown',
        restarts: pod.status?.containerStatuses?.reduce((total, status) => total + status.restartCount, 0) ?? 0,
      })),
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
    applyManifest(patch, namespace ?? 'default', resource, context?.dryRun),
});

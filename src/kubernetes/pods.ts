import { getBatchApi, getK8sApi, getCustomObjectsApi } from './client';
import { jobSucceeded } from '../analyzers/job';
import type * as k8s from '@kubernetes/client-node';
import { triggerAlert } from '../monitor/alerts';
import { logger } from '../utils/logger';
import { podRestarts, podStatus } from './pod-status';

const ALERT_REASONS = new Set(['CrashLoopBackOff', 'ImagePullBackOff', 'ErrImagePull', 'ErrImageNeverPull',
  'InvalidImageName', 'CreateContainerConfigError', 'CreateContainerError', 'RunContainerError']);

export interface PodData {
  name: string;
  namespace: string;
  status: string;
  restarts: number;
  node: string;
}

const owningJob = (pod: k8s.V1Pod): string | undefined => pod.status?.phase === 'Failed'
  ? pod.metadata?.ownerReferences?.find(ref => ref.kind === 'Job' && ref.controller)?.uid : undefined;

/** UIDs of the Jobs that succeeded after an attempt failed. Their failed Pods need no alert. */
async function recoveredJobs(pods: k8s.V1Pod[]): Promise<Set<string>> {
  if (!pods.some(owningJob)) return new Set();
  try {
    const jobs = (await getBatchApi().listJobForAllNamespaces()).items ?? [];
    return new Set(jobs.filter(jobSucceeded).flatMap(job => job.metadata?.uid ?? []));
  } catch {
    // Without access to Jobs, alert as before.
    return new Set();
  }
}

export const getRunningPods = async (options?: { forceAlert?: boolean }): Promise<PodData[]> => {
  const api = getK8sApi();
  try {
    const res = await api.listPodForAllNamespaces();
    const recovered = await recoveredJobs(res.items ?? []);
    return (res.items ?? []).map((pod: k8s.V1Pod) => {
      const name = pod.metadata?.name || 'Unknown';
      const phase = pod.status?.phase || 'Unknown';
      const namespace = pod.metadata?.namespace || 'default';
      const containerStatuses = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];

      // Check for failures
      let failureReason = '';
      if (recovered.has(owningJob(pod) ?? '')) {
        failureReason = '';
      } else if (phase === 'Failed') {
        failureReason = 'Pod phase is FAILED';
      } else {
        for (const status of containerStatuses) {
          if (status.state?.waiting) {
            const reason = status.state.waiting.reason;
            if (reason && ALERT_REASONS.has(reason)) {
              failureReason = `Container ${status.name} is in ${reason}`;
              break;
            }
          }
        }
      }

      if (failureReason) {
        triggerAlert({
          id: `pod:${namespace}/${name}:failure`,
          type: 'pod',
          severity: 'critical',
          message: `Pod ${name} in namespace ${namespace} failed: ${failureReason}`,
        }, { force: options?.forceAlert });
      }

      return {
        name,
        namespace,
        status: podStatus(pod),
        restarts: podRestarts(pod),
        node: pod.spec?.nodeName || 'Unknown',
      };
    });
  } catch (error) {
    throw error;
  }
};

export interface K8sClusterStats {
  /** The aggregated CPU usage/requests representation. */
  cpu: string;
  /** The aggregated memory usage/requests representation. */
  memory: string;
  /** The source of the statistics. */
  source: 'metrics-server' | 'requests' | 'N/A';
}

// Monitoring displays use floating point. Do not use these rounded values for quota enforcement.
const scales: Record<string,number> = {
  '':1,n:1e-9,u:1e-6,m:1e-3,k:1e3,M:1e6,G:1e9,T:1e12,P:1e15,E:1e18,
  Ki:2**10,Mi:2**20,Gi:2**30,Ti:2**40,Pi:2**50,Ei:2**60,
};

function quantity(q:string|number,unit:number) {
  const match=String(q).trim().match(/^([+]?(?:\d+(?:\.\d*)?|\.\d+))([eE][+-]?\d+|[a-zA-Z]*)$/);
  if (!match) return 0;
  const [,value,suffix]=match;
  // Scale subunits by integer division to preserve exact whole millicores.
  const divisor = ({ n: 1e9, u: 1e6, m: 1e3 } as Record<string, number>)[suffix];
  if (divisor) {
    const converted = Number(value) / (divisor / unit);
    return Number.isFinite(converted) ? converted : 0;
  }
  const result=/^[eE][+-]?\d+$/.test(suffix) ? Number(value+suffix)*unit : Number(value)*(scales[suffix]*unit);
  return Number.isFinite(result) ? result : 0;
}

export function parseK8sCpuQuantity(q:string|number) { return quantity(q,1000); }
export function parseK8sMemoryQuantity(q:string|number) { return quantity(q,1); }

/**
 * Formats a byte number to binary-scaled string (e.g. "2GiB").
 * @param bytes The raw number of bytes.
 * @returns Binary-formatted bytes string.
 */
export const formatK8sBytes = (bytes: number): string => {
  if (bytes <= 0) return '0B';
  const k = 1024;
  const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1));
  const num = bytes / Math.pow(k, i);
  return `${parseFloat(num.toFixed(1))}${sizes[i]}`;
};

/**
 * Sums up CPU and Memory usage from metrics-server node items.
 * @param items Node metrics items from custom API.
 * @returns Aggregated CPU in millicores and memory in bytes.
 */
const sumNodeMetrics = (items: any[]) => {
  let cpu = 0;
  let memory = 0;
  for (const item of items) {
    cpu += parseK8sCpuQuantity(item.usage?.cpu || '0');
    memory += parseK8sMemoryQuantity(item.usage?.memory || '0');
  }
  return { cpu, memory };
};

/**
 * Sums up CPU and Memory usage from metrics-server pod items.
 * @param items Pod metrics items from custom API.
 * @returns Aggregated CPU in millicores and memory in bytes.
 */
const sumPodMetrics = (items: any[]) => {
  let cpu = 0;
  let memory = 0;
  for (const item of items) {
    const containers = item.containers || [];
    for (const container of containers) {
      cpu += parseK8sCpuQuantity(container.usage?.cpu || '0');
      memory += parseK8sMemoryQuantity(container.usage?.memory || '0');
    }
  }
  return { cpu, memory };
};

/**
 * Checks if a pod's status phase should be considered for native requests fallback.
 * @param phase The pod phase status string.
 * @returns True if the pod is active, false otherwise.
 */
const isActivePodPhase = (phase?: string): boolean => {
  return phase === 'Running' || phase === 'Pending';
};

/**
 * Sums container requests for a single container.
 * @param container The Kubernetes container spec.
 * @returns Object with parsed CPU and Memory requests.
 */
const getContainerRequests = (container: any) => {
  const reqs = container.resources?.requests;
  return {
    cpu: reqs?.cpu ? parseK8sCpuQuantity(reqs.cpu) : 0,
    memory: reqs?.memory ? parseK8sMemoryQuantity(reqs.memory) : 0,
  };
};

/**
 * Sums up requests for a single pod's containers.
 * @param pod The Kubernetes pod object.
 * @returns Object with parsed CPU and Memory requests.
 */
const sumPodRequests = (pod: any) => {
  let cpu = 0;
  let memory = 0;
  const containers = pod.spec?.containers || [];
  
  for (const container of containers) {
    const req = getContainerRequests(container);
    cpu += req.cpu;
    memory += req.memory;
  }
  return { cpu, memory };
};

/**
 * Sums up resource requests from a list of pods.
 * @param pods List of pods to aggregate requests from.
 * @returns Aggregated CPU requests in millicores and memory requests in bytes.
 */
const sumAllPodsRequests = (pods: any[]) => {
  let cpu = 0;
  let memory = 0;
  for (const pod of pods) {
    if (isActivePodPhase(pod.status?.phase)) {
      const podReq = sumPodRequests(pod);
      cpu += podReq.cpu;
      memory += podReq.memory;
    }
  }
  return { cpu, memory };
};

/**
 * Fetches metrics-server node stats.
 * @returns Node metrics, or null if it fails or returns no nodes.
 */
const fetchNodeMetrics = async () => {
  try {
    const customApi = getCustomObjectsApi();
    const res = await customApi.listClusterCustomObject({
      group: 'metrics.k8s.io',
      version: 'v1beta1',
      plural: 'nodes',
    });
    const items = (res as any)?.items || [];
    return items.length > 0 ? sumNodeMetrics(items) : null;
  } catch {
    return null;
  }
};

/**
 * Fetches metrics-server pod stats.
 * @returns Pod metrics, or null if it fails or returns no pods.
 */
const fetchPodMetrics = async () => {
  try {
    const customApi = getCustomObjectsApi();
    const res = await customApi.listClusterCustomObject({
      group: 'metrics.k8s.io',
      version: 'v1beta1',
      plural: 'pods',
    });
    const items = (res as any)?.items || [];
    return items.length > 0 ? sumPodMetrics(items) : null;
  } catch {
    return null;
  }
};

/**
 * Fetches native pod resource requests sum.
 * @returns Native pod resource requests, or null if it fails or has no metrics.
 */
const fetchNativeRequests = async () => {
  try {
    const api = getK8sApi();
    const res = await api.listPodForAllNamespaces();
    const pods = res.items || [];
    const stats = sumAllPodsRequests(pods);
    return (stats.cpu > 0 || stats.memory > 0) ? stats : null;
  } catch {
    return null;
  }
};

/**
 * Fetches the aggregated CPU and Memory statistics for the Kubernetes cluster,
 * checking metrics-server node metrics, metrics-server pod metrics, or falling
 * back to native pod requests sum.
 * @returns Kubernetes cluster stats.
 */
export const getK8sClusterStats = async (): Promise<K8sClusterStats> => {
  const nodeStats = await fetchNodeMetrics();
  if (nodeStats) {
    return {
      cpu: `${Math.round(nodeStats.cpu)}m`,
      memory: formatK8sBytes(nodeStats.memory),
      source: 'metrics-server',
    };
  }

  const podStats = await fetchPodMetrics();
  if (podStats) {
    return {
      cpu: `${Math.round(podStats.cpu)}m`,
      memory: formatK8sBytes(podStats.memory),
      source: 'metrics-server',
    };
  }

  const nativeRequests = await fetchNativeRequests();
  if (nativeRequests) {
    return {
      cpu: `${Math.round(nativeRequests.cpu)}m`,
      memory: formatK8sBytes(nativeRequests.memory),
      source: 'requests',
    };
  }

  return {
    cpu: 'N/A',
    memory: 'N/A',
    source: 'N/A',
  };
};



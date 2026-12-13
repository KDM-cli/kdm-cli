import type * as k8s from '@kubernetes/client-node';
import {
  getAppsApi,
  getAutoscalingApi,
  getBatchApi,
  getCustomObjectsApi,
  getK8sApi,
  getNetworkingApi,
  getPolicyApi,
  getStorageApi,
  type KubernetesClientOptions,
} from './client';
import { listResources, readObject, type RequestReads } from './reads';
import type { ResourceRequirement } from '../analyzers/descriptors';
import type { DiagnosticEvidence } from '../analysis/contracts';
import type { EvidenceStore } from '../analysis/evidence';

export interface KubernetesResourceOptions extends KubernetesClientOptions {
  namespace?: string;
  authorizedNamespace?: string;
  labelSelector?: string;
  fieldSelector?: string;
  selected?: ReadonlyMap<string, k8s.KubernetesObject[]>;
  signal?: AbortSignal;
  reads?: RequestReads;
  evidence?: EvidenceStore;
  requirement?: (kind: string) => ResourceRequirement;
  onEvidence?: (item: DiagnosticEvidence) => void;
  podUid?: string;
  previous?: boolean;
  /** Negative matches and uniqueness require every page. */
  requireCompleteList?: boolean;
  reportReadError?: (source: string, error: unknown) => void;
  onList?: (kind: string, count: number) => void;
}

function selectors(options: KubernetesResourceOptions) {
  options.signal?.throwIfAborted();
  return { labelSelector: options.labelSelector, ...(options.fieldSelector && { fieldSelector: options.fieldSelector }) };
}

/**
 * Checks if the caught error matches a 404 NotFound HTTP status code.
 * @param error Caught exception object.
 * @returns True if code is 404, False otherwise.
 */
const isNotFoundError = (error: unknown): boolean => {
  if (error && typeof error === 'object') {
    const statusCode = (error as any).statusCode ?? (error as any).response?.statusCode ?? (error as any).code;
    return statusCode === 404;
  }
  return false;
};

// ─── Core V1 Resources ─────────────────────────────────────────────

/**
 * Queries the cluster to retrieve a list of Pods matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of Pod resources.
 */
export const listPods = async (options: KubernetesResourceOptions = {}): Promise<k8s.V1Pod[]> => {
  return listResources<k8s.V1Pod>(options, 'Pod', page => options.namespace
    ? getK8sApi(options).listNamespacedPod({ namespace: options.namespace, ...selectors(options), ...page })
    : getK8sApi(options).listPodForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of Services matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of Service resources.
 */
export const listServices = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1Service[]> => {
  return listResources<k8s.V1Service>(options, 'Service', page => options.namespace
    ? getK8sApi(options).listNamespacedService({ namespace: options.namespace, ...selectors(options), ...page })
    : getK8sApi(options).listServiceForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of PersistentVolumeClaims matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of PVC resources.
 */
export const listPersistentVolumeClaims = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1PersistentVolumeClaim[]> => {
  return listResources<k8s.V1PersistentVolumeClaim>(options, 'PersistentVolumeClaim', page => options.namespace
    ? getK8sApi(options).listNamespacedPersistentVolumeClaim({ namespace: options.namespace, ...selectors(options), ...page })
    : getK8sApi(options).listPersistentVolumeClaimForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of Nodes matching filters.
 * @param options Client configs and selectors.
 * @returns List of Node resources.
 */
export const listNodes = async (options: KubernetesResourceOptions = {}): Promise<k8s.V1Node[]> => {
  return listResources<k8s.V1Node>(options, 'Node', page => getK8sApi(options).listNode({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of ConfigMaps matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of ConfigMap resources.
 */
export const listConfigMaps = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1ConfigMap[]> => {
  return listResources<k8s.V1ConfigMap>(options, 'ConfigMap', page => options.namespace
    ? getK8sApi(options).listNamespacedConfigMap({ namespace: options.namespace, ...selectors(options), ...page })
    : getK8sApi(options).listConfigMapForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of Events matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of Event resources.
 */
export const listEvents = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.CoreV1Event[]> => {
  return listResources<k8s.CoreV1Event>(options, 'Event', page => options.namespace
    ? getK8sApi(options).listNamespacedEvent({ namespace: options.namespace, ...selectors(options), ...page })
    : getK8sApi(options).listEventForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Reads detailed Endpoint mapping configurations for a specific Service.
 * Suppresses NotFound (404) errors by returning undefined.
 * @param name Service name.
 * @param namespace Namespace name.
 * @param options Client config settings.
 * @returns Endpoints detail or undefined.
 */
export const readEndpoints = async (
  name: string,
  namespace: string,
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1Endpoints | undefined> => {
  const api = getK8sApi(options);
  try {
    return await readObject(options, { kind: 'Endpoints', apiVersion: 'v1', namespace, name,
      collector: 'get', fieldPath: 'subsets' }, () => api.readNamespacedEndpoints({ name, namespace }));
  } catch (error) {
    if (isNotFoundError(error)) {
      options.reportReadError?.('Endpoints ' + namespace + '/' + name, error);
      return undefined;
    }
    throw error;
  }
};

/**
 * Reads Pod logs for a specific container.
 * @param name Pod name.
 * @param namespace Namespace name.
 * @param container Container name.
 * @param options Client config settings.
 * @returns Log text. Failed reads propagate to coverage.
 */
export const readPodLog = async (
  name: string,
  namespace: string,
  container: string,
  options: KubernetesResourceOptions = {},
): Promise<string> => {
  const api = getK8sApi(options);
  options.signal?.throwIfAborted();
  const limit = options.reads?.maxLogBytes;
  return readObject(options, { kind: 'Pod', apiVersion: 'v1', namespace, name, container, uid: options.podUid,
    collector: 'log', fieldPath: options.previous ? 'pods/log.previous' : 'pods/log' }, () =>
    api.readNamespacedPodLog({ name, namespace, container, tailLines: 100, ...(options.previous && {previous:true}), ...(limit && { limitBytes: limit }) }));
};

// ─── Apps V1 Resources ──────────────────────────────────────────────

/**
 * Queries the cluster to retrieve a list of Deployments matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of Deployment resources.
 */
export const listDeployments = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1Deployment[]> => {
  return listResources<k8s.V1Deployment>(options, 'Deployment', page => options.namespace
    ? getAppsApi(options).listNamespacedDeployment({ namespace: options.namespace, ...selectors(options), ...page })
    : getAppsApi(options).listDeploymentForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of ReplicaSets matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of ReplicaSet resources.
 */
export const listReplicaSets = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1ReplicaSet[]> => {
  return listResources<k8s.V1ReplicaSet>(options, 'ReplicaSet', page => options.namespace
    ? getAppsApi(options).listNamespacedReplicaSet({ namespace: options.namespace, ...selectors(options), ...page })
    : getAppsApi(options).listReplicaSetForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of StatefulSets matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of StatefulSet resources.
 */
export const listStatefulSets = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1StatefulSet[]> => {
  return listResources<k8s.V1StatefulSet>(options, 'StatefulSet', page => options.namespace
    ? getAppsApi(options).listNamespacedStatefulSet({ namespace: options.namespace, ...selectors(options), ...page })
    : getAppsApi(options).listStatefulSetForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of DaemonSets matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of DaemonSet resources.
 */
export const listDaemonSets = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1DaemonSet[]> => {
  return listResources<k8s.V1DaemonSet>(options, 'DaemonSet', page => options.namespace
    ? getAppsApi(options).listNamespacedDaemonSet({ namespace: options.namespace, ...selectors(options), ...page })
    : getAppsApi(options).listDaemonSetForAllNamespaces({ ...selectors(options), ...page }));
};

// ─── Batch V1 Resources ─────────────────────────────────────────────

/**
 * Queries the cluster to retrieve a list of Jobs matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of Job resources.
 */
export const listJobs = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1Job[]> => {
  return listResources<k8s.V1Job>(options, 'Job', page => options.namespace
    ? getBatchApi(options).listNamespacedJob({ namespace: options.namespace, ...selectors(options), ...page })
    : getBatchApi(options).listJobForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of CronJobs matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of CronJob resources.
 */
export const listCronJobs = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1CronJob[]> => {
  return listResources<k8s.V1CronJob>(options, 'CronJob', page => options.namespace
    ? getBatchApi(options).listNamespacedCronJob({ namespace: options.namespace, ...selectors(options), ...page })
    : getBatchApi(options).listCronJobForAllNamespaces({ ...selectors(options), ...page }));
};

// ─── Networking V1 Resources ────────────────────────────────────────

/**
 * Queries the cluster to retrieve a list of Ingresses matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of Ingress resources.
 */
export const listIngresses = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1Ingress[]> => {
  return listResources<k8s.V1Ingress>(options, 'Ingress', page => options.namespace
    ? getNetworkingApi(options).listNamespacedIngress({ namespace: options.namespace, ...selectors(options), ...page })
    : getNetworkingApi(options).listIngressForAllNamespaces({ ...selectors(options), ...page }));
};

/**
 * Queries the cluster to retrieve a list of NetworkPolicies matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of NetworkPolicy resources.
 */
export const listNetworkPolicies = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1NetworkPolicy[]> => {
  return listResources<k8s.V1NetworkPolicy>(options, 'NetworkPolicy', page => options.namespace
    ? getNetworkingApi(options).listNamespacedNetworkPolicy({ namespace: options.namespace, ...selectors(options), ...page })
    : getNetworkingApi(options).listNetworkPolicyForAllNamespaces({ ...selectors(options), ...page }));
};

// ─── Autoscaling V2 Resources ───────────────────────────────────────

/**
 * Queries the cluster to retrieve a list of HPAs matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of HPA resources.
 */
export const listHPAs = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V2HorizontalPodAutoscaler[]> => {
  return listResources<k8s.V2HorizontalPodAutoscaler>(options, 'HorizontalPodAutoscaler', page => options.namespace
    ? getAutoscalingApi(options).listNamespacedHorizontalPodAutoscaler({ namespace: options.namespace, ...selectors(options), ...page })
    : getAutoscalingApi(options).listHorizontalPodAutoscalerForAllNamespaces({ ...selectors(options), ...page }));
};

// ─── Policy V1 Resources ────────────────────────────────────────────

/**
 * Queries the cluster to retrieve a list of PDBs matching filters and namespace.
 * @param options Target namespace, client configs, and selectors.
 * @returns List of PDB resources.
 */
export const listPDBs = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1PodDisruptionBudget[]> => {
  return listResources<k8s.V1PodDisruptionBudget>(options, 'PodDisruptionBudget', page => options.namespace
    ? getPolicyApi(options).listNamespacedPodDisruptionBudget({ namespace: options.namespace, ...selectors(options), ...page })
    : getPolicyApi(options).listPodDisruptionBudgetForAllNamespaces({ ...selectors(options), ...page }));
};

// ─── Storage V1 Resources ───────────────────────────────────────────

/**
 * Queries the cluster to retrieve a list of StorageClasses.
 * @param options Client configs and selectors.
 * @returns List of StorageClass resources.
 */
export const listStorageClasses = async (
  options: KubernetesResourceOptions = {},
): Promise<k8s.V1StorageClass[]> => {
  return listResources<k8s.V1StorageClass>(options, 'StorageClass', page => getStorageApi(options).listStorageClass({ ...selectors(options), ...page }));
};

// ─── Gateway API (Custom Resources) ────────────────────────────────

/** Gateway API group and version constants. */
const GATEWAY_API_GROUP = 'gateway.networking.k8s.io';
const GATEWAY_API_VERSION = 'v1';

export function listCustomResources(options: KubernetesResourceOptions, kind: string,
  group: string, version: string, plural: string, clusterScoped: boolean): Promise<any[]> {
  const scope = clusterScoped ? { ...options, namespace: undefined } : options;
  return listResources(scope, kind, (page, served) => {
    const api = getCustomObjectsApi(scope);
    const query = { group, version: served?.split('/').pop() ?? version, plural, ...selectors(scope), ...page };
    return scope.namespace
      ? api.listNamespacedCustomObject({ ...query, namespace: scope.namespace })
      : api.listClusterCustomObject(query);
  }, [group, version, plural].join('/'));
}

/**
 * Lists Gateway API custom resources of a specific kind.
 * @param plural The plural resource name (e.g. 'gatewayclasses').
 * @param options Resource query options.
 * @returns Array of custom resource objects.
 */
const listGatewayResources = async (
  plural: string,
  options: KubernetesResourceOptions = {},
  clusterScoped = false,
): Promise<any[]> => {
  const kind = ({ gatewayclasses: 'GatewayClass', gateways: 'Gateway', httproutes: 'HTTPRoute' } as Record<string, string>)[plural];
  try {
    return await listCustomResources(options, kind, GATEWAY_API_GROUP, GATEWAY_API_VERSION, plural, clusterScoped);
  } catch (error) {
    if (!options.requirement && isNotFoundError(error)) throw new Error('Unsupported API: ' + GATEWAY_API_GROUP + '/' + plural);
    throw error;
  }
};

/**
 * Queries the cluster for GatewayClass resources.
 * @param options Client configs and selectors.
 * @returns List of GatewayClass resources.
 */
export const listGatewayClasses = async (options: KubernetesResourceOptions = {}): Promise<any[]> =>
  listGatewayResources('gatewayclasses', options, true);

/**
 * Queries the cluster for Gateway resources.
 * @param options Client configs and selectors.
 * @returns List of Gateway resources.
 */
export const listGateways = async (options: KubernetesResourceOptions = {}): Promise<any[]> =>
  listGatewayResources('gateways', options);

/**
 * Queries the cluster for HTTPRoute resources.
 * @param options Client configs and selectors.
 * @returns List of HTTPRoute resources.
 */
export const listHTTPRoutes = async (options: KubernetesResourceOptions = {}): Promise<any[]> =>
  listGatewayResources('httproutes', options);

// ─── Utilities ──────────────────────────────────────────────────────

/**
 * Converts a simple key-value label map into a standard labelSelector string.
 * @param labels Key-value map.
 * @returns Formatted labelSelector selector.
 */
export const labelsToSelector = (labels: Record<string, string> = {}) =>
  Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join(',');

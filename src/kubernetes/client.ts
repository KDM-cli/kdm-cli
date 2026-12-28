import * as k8s from '@kubernetes/client-node';
import { transportSignal } from './deadline';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

export interface ClusterIdentity { context: string; clusterId: string }
export interface KubernetesClientOptions {
  kubeconfig?: string;
  kubecontext?: string;
  /** Shared only by reads within one analysis. */
  clientSession?: { signal?: AbortSignal; onResolve?: (identity: ClusterIdentity) => void };
}

type Clients = { key: string; config: k8s.KubeConfig; apis: Map<Function, unknown> };
/** Requests outside an analysis have no deadline of their own. A stalled API server must not hang a dashboard. */
const REQUEST_TIMEOUT_MS = 25000;

const sessions = new WeakMap<object, Clients>();
let last: Clients | undefined;

function clients(options: KubernetesClientOptions): Clients {
  const { kubeconfig, kubecontext, clientSession } = options;
  const key = JSON.stringify([kubeconfig ? path.resolve(kubeconfig) : null, kubecontext, process.env.KUBECONFIG]);
  const cached = clientSession ? sessions.get(clientSession) : last;
  if (cached?.key === key) return cached;
  if (clientSession && cached) throw new Error('Cannot change Kubernetes context during an analysis');

  const config = new k8s.KubeConfig();
  try {
    if (kubeconfig) {
      if (!fs.statSync(kubeconfig).isFile()) throw new Error('Kubeconfig path is not a file: ' + kubeconfig);
      config.loadFromFile(kubeconfig);
    } else config.loadFromDefault();
    if (kubecontext) config.setCurrentContext(kubecontext);
    const context = config.getCurrentContext();
    const cluster = config.getCurrentCluster();
    if (!cluster) throw new Error('Unknown or unconfigured Kubernetes context: ' + (context || '(current)'));
    const signal = clientSession?.signal;
    // The generated transport forwards RequestContext.getSignal() to fetch.
    const authenticate = config.applySecurityAuthentication.bind(config);
    config.applySecurityAuthentication = async request => {
      const active = transportSignal.getStore() ?? signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      active.throwIfAborted();
      request.setSignal(active);
      await authenticate(request);
      active.throwIfAborted();
    };
    if (clientSession?.onResolve) {
      const clusterId = createHash('sha256').update(JSON.stringify([cluster.server, cluster.name])).digest('hex');
      clientSession.onResolve({ context, clusterId });
    }
  } catch (error) {
    throw new Error('Failed to load kubeconfig: ' + (error instanceof Error ? error.message : String(error)));
  }
  // Publish only after loading and validating the requested context.
  const entry: Clients = { key, config, apis: new Map() };
  if (clientSession) sessions.set(clientSession, entry);
  else last = entry;
  return entry;
}

/** Drops the shared clients, so the next request reads the kubeconfig again. */
export const forgetKubeConfig = () => { last = undefined; };

export const getKubeConfig = (options: KubernetesClientOptions = {}) => clients(options).config;

function api<T extends Parameters<k8s.KubeConfig['makeApiClient']>[0]>(type: T, options: KubernetesClientOptions): InstanceType<T> {
  const entry = clients(options);
  if (!entry.apis.has(type)) entry.apis.set(type, entry.config.makeApiClient(type));
  return entry.apis.get(type) as InstanceType<T>;
}

export const getK8sApi = (options: KubernetesClientOptions = {}) => api(k8s.CoreV1Api, options);
export const getAppsApi = (options: KubernetesClientOptions = {}) => api(k8s.AppsV1Api, options);
export const getBatchApi = (options: KubernetesClientOptions = {}) => api(k8s.BatchV1Api, options);
export const getNetworkingApi = (options: KubernetesClientOptions = {}) => api(k8s.NetworkingV1Api, options);
export const getAutoscalingApi = (options: KubernetesClientOptions = {}) => api(k8s.AutoscalingV2Api, options);
export const getPolicyApi = (options: KubernetesClientOptions = {}) => api(k8s.PolicyV1Api, options);
export const getStorageApi = (options: KubernetesClientOptions = {}) => api(k8s.StorageV1Api, options);
export const getCustomObjectsApi = (options: KubernetesClientOptions = {}) => api(k8s.CustomObjectsApi, options);

export const checkK8sConnection = async (): Promise<{ connected: boolean; podCount: number | null }> => {
  try {
    const api = getK8sApi();
    const res = await api.listPodForAllNamespaces();
    const runningPods = (res.items ?? []).filter((pod: k8s.V1Pod) => pod.status?.phase === 'Running');
    return {
      connected: true,
      podCount: runningPods.length,
    };
  } catch (error) {
    // Cluster-wide pod listing requires a ClusterRole. A successful Kubernetes
    // version request still proves connectivity without requiring pod permissions.
    try {
      const config = getKubeConfig();
      await config.makeApiClient(k8s.VersionApi).getCode();
      return { connected: true, podCount: null };
    } catch {
      return { connected: false, podCount: null };
    }
  }
};


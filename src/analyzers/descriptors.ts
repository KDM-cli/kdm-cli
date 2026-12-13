import type { KubernetesObject } from '@kubernetes/client-node';
import * as resources from '../kubernetes/resources';
import { grouped } from '../kubernetes/related';
import type { AnalyzerContext } from './types';

export interface ResourceRequirement {
  kind: string;
  apiVersion: string;
  scope: 'cluster' | 'namespaced';
  subresource?: string;
}

export const analyzerProfiles = ['default', 'k8sgpt-core', 'optional-crds', 'integrations'] as const;
export type AnalyzerProfile = typeof analyzerProfiles[number];

export interface AnalyzerDescriptor {
  name: string;
  aliases: readonly string[];
  profiles: readonly AnalyzerProfile[];
  subject?: ResourceRequirement;
  dependencies: readonly ResourceRequirement[];
  ownedChild?: string;
  readTarget?: (context: AnalyzerContext) => Promise<KubernetesObject[]>;
}

function resource(kind: string, apiVersion = 'v1', scope: ResourceRequirement['scope'] = 'namespaced'): ResourceRequirement {
  return { kind, apiVersion, scope };
}

// Profile membership is independent of the five default filters.
const defaults = ['default', 'k8sgpt-core'] as const;
const core = ['k8sgpt-core'] as const;
const gateway = 'gateway.networking.k8s.io/v1';

function describe(name: string, subject: ResourceRequirement,
  options: Partial<Omit<AnalyzerDescriptor, 'name' | 'subject'>> = {}): AnalyzerDescriptor {
  return { name, subject, aliases: [], profiles: [], dependencies: [], ...options };
}

export const builtInDescriptors: readonly AnalyzerDescriptor[] = [
  describe('Pod', resource('Pod'), {
    aliases: ['po'],
    profiles: defaults,
    readTarget: c => resources.listPods(c),
  }),
  describe('Deployment', resource('Deployment', 'apps/v1'), {
    aliases: ['deploy'],
    profiles: defaults,
    readTarget: c => resources.listDeployments(c),
    ownedChild: 'ReplicaSet',
  }),
  describe('Service', resource('Service'), {
    aliases: ['svc'],
    profiles: defaults,
    readTarget: c => resources.listServices(c),
    dependencies: [resource('Pod'), resource('Endpoints')],
  }),
  describe('PersistentVolumeClaim', resource('PersistentVolumeClaim'), {
    aliases: ['pvc'],
    profiles: defaults,
    readTarget: c => resources.listPersistentVolumeClaims(c),
  }),
  describe('Node', resource('Node', 'v1', 'cluster'), {
    aliases: ['no'],
    profiles: defaults,
    readTarget: c => resources.listNodes(c),
  }),
  describe('ReplicaSet', resource('ReplicaSet', 'apps/v1'), {
    aliases: ['rs'],
    profiles: core,
    readTarget: c => resources.listReplicaSets(c),
    ownedChild: 'Pod',
  }),
  describe('StatefulSet', resource('StatefulSet', 'apps/v1'), {
    aliases: ['sts'],
    profiles: core,
    readTarget: c => resources.listStatefulSets(c),
    ownedChild: 'Pod',
  }),
  describe('DaemonSet', resource('DaemonSet', 'apps/v1'), {
    aliases: ['ds'],
    profiles: core,
    readTarget: c => resources.listDaemonSets(c),
    ownedChild: 'Pod',
  }),
  describe('Job', resource('Job', 'batch/v1'), {
    profiles: core,
    readTarget: c => resources.listJobs(c),
    ownedChild: 'Pod',
  }),
  describe('CronJob', resource('CronJob', 'batch/v1'), {
    aliases: ['cj'],
    profiles: core,
    readTarget: c => resources.listCronJobs(c),
    ownedChild: 'Job',
  }),
  describe('Ingress', resource('Ingress', 'networking.k8s.io/v1'), {
    aliases: ['ing', 'ingresses'],
    profiles: core,
    readTarget: c => resources.listIngresses(c),
  }),
  describe('ConfigMap', resource('ConfigMap'), {
    aliases: ['cm'],
    profiles: core,
    readTarget: c => resources.listConfigMaps(c),
  }),
  describe('HorizontalPodAutoscaler', resource('HorizontalPodAutoscaler', 'autoscaling/v2'), {
    aliases: ['hpa'],
    readTarget: c => resources.listHPAs(c),
  }),
  describe('PodDisruptionBudget', resource('PodDisruptionBudget', 'policy/v1'), {
    aliases: ['pdb'],
    readTarget: c => resources.listPDBs(c),
  }),
  describe('NetworkPolicy', resource('NetworkPolicy', 'networking.k8s.io/v1'), {
    aliases: ['netpol', 'networkpolicies'],
    readTarget: c => resources.listNetworkPolicies(c),
  }),
  describe('Events', resource('Event'), {
    aliases: ['event'],
  }),
  describe('Logs', resource('Pod'), {
    aliases: ['log'],
    dependencies: [{ ...resource('Pod'), subresource: 'log' }],
  }),
  describe('Security', resource('Pod')),
  describe('Storage', resource('PersistentVolumeClaim'), {
    dependencies: [resource('StorageClass', 'storage.k8s.io/v1', 'cluster')],
  }),
  describe('GatewayClass', resource('GatewayClass', gateway, 'cluster'), {
    aliases: ['gatewayclasses'],
    readTarget: c => resources.listGatewayClasses(c),
  }),
  describe('Gateway', resource('Gateway', gateway), {
    readTarget: c => resources.listGateways(c),
  }),
  describe('HTTPRoute', resource('HTTPRoute', gateway), {
    readTarget: c => resources.listHTTPRoutes(c),
  }),
  ...['ValidatingWebhookConfiguration','MutatingWebhookConfiguration'].map(kind =>
    describe(kind,resource(kind,'admissionregistration.k8s.io/v1','cluster'), {
      aliases:[kind.replace('Configuration','').toLowerCase()],profiles:core,
      readTarget:c=>grouped(c,kind,kind.toLowerCase()+'s'),
      dependencies:[resource('Service'),resource('Endpoints'),resource('EndpointSlice','discovery.k8s.io/v1')],
    })),
];

const extra: Record<string,ResourceRequirement[]> = {
  Pod:[resource('Event')], Job:[resource('Event')],
  Service:[resource('EndpointSlice','discovery.k8s.io/v1'),resource('Event')],
  StatefulSet:[resource('Service'),resource('StorageClass','storage.k8s.io/v1','cluster'),resource('Pod')],
  DaemonSet:[resource('Secret')],
  PersistentVolumeClaim:[resource('Event'),resource('StorageClass','storage.k8s.io/v1','cluster')],
  ConfigMap:[resource('Pod')], NetworkPolicy:[resource('Pod')], PodDisruptionBudget:[resource('Pod')],
  Ingress:[resource('Service'),resource('Secret'),resource('IngressClass','networking.k8s.io/v1','cluster')],
  HorizontalPodAutoscaler:['Deployment','ReplicaSet','StatefulSet'].map(k=>resource(k,'apps/v1')),
  Gateway:[resource('GatewayClass',gateway,'cluster')],
  HTTPRoute:[resource('Gateway',gateway),resource('Service'),resource('Namespace','v1','cluster'),
    resource('ReferenceGrant','gateway.networking.k8s.io/v1beta1')],
  Storage:[resource('PersistentVolume','v1','cluster')],
  Security:[resource('RoleBinding','rbac.authorization.k8s.io/v1'),resource('Role','rbac.authorization.k8s.io/v1'),
    resource('ClusterRole','rbac.authorization.k8s.io/v1','cluster')],
};
for (const descriptor of builtInDescriptors) {
  descriptor.dependencies = [...descriptor.dependencies,...(extra[descriptor.name] ?? [])];
}

import type * as k from '@kubernetes/client-node';
import type { AnalyzerContext, Failure } from './types';
import { attempt, warning } from './inspect';
import {
  listPods,
  listServices,
  listStorageClasses,
  listDeployments,
  listReplicaSets,
  listStatefulSets,
} from '../kubernetes/resources';
import { exists } from '../kubernetes/related';

export async function stateful(set: k.V1StatefulSet, c: AnalyzerContext, errors: Failure[]) {
  const spec = set.spec;
  if (!spec) return;
  if (spec.serviceName)
    await attempt(c, 'Governing Service', async () => {
      const services = await listServices({ ...c, fieldSelector: 'metadata.name=' + spec.serviceName });
      if (!services.some((s) => s.metadata?.name === spec.serviceName))
        errors.push({ text: 'Missing governing Service ' + spec.serviceName });
    });
  for (const claim of spec.volumeClaimTemplates ?? []) {
    const name = claim.spec?.storageClassName;
    if (name)
      await attempt(c, 'Claim template', async () => {
        if (!(await listStorageClasses(c)).some((s) => s.metadata?.name === name))
          errors.push({ text: 'Missing StorageClass ' + name });
      });
  }
  if (spec.ordinals?.start !== undefined && set.metadata?.uid) {
    const start = spec.ordinals.start;
    const pods = await listPods(c);
    const first = set.metadata.name + '-' + start;
    if (
      (spec.replicas ?? 1) > 0 &&
      !pods.some(
        (p) =>
          p.metadata?.name === first && p.metadata.ownerReferences?.some((r) => r.uid === set.metadata?.uid),
      )
    ) {
      errors.push({ severity: 'info', text: 'First configured ordinal is absent ' + first });
    }
    for (const pod of pods) {
      if (
        pod.metadata?.deletionTimestamp ||
        !pod.metadata?.ownerReferences?.some((r) => r.uid === set.metadata?.uid)
      )
        continue;
      const ordinal = Number(pod.metadata.name?.split('-').pop());
      if (ordinal < start || ordinal >= start + (spec.replicas ?? 1))
        errors.push({ severity: 'info', text: 'Pod outside configured ordinal range ' + pod.metadata.name });
    }
  }
}

export async function daemon(ds: k.V1DaemonSet, c: AnalyzerContext, errors: Failure[]) {
  for (const ref of ds.spec?.template.spec?.imagePullSecrets ?? []) {
    if (ref.name)
      await attempt(c, 'Pull Secret', async () => {
        if (!(await exists(c, 'Secret', ref.name!)))
          errors.push({ text: 'Missing image pull Secret ' + ref.name });
      });
  }
}

export function usesConfig(pod: k.V1Pod, name: string) {
  const spec = pod.spec;
  if (!spec) return false;
  return (
    (spec.volumes ?? []).some(
      (v) => v.configMap?.name === name || v.projected?.sources?.some((s) => s.configMap?.name === name),
    ) ||
    [...spec.containers, ...(spec.initContainers ?? []), ...(spec.ephemeralContainers ?? [])].some(
      (container) =>
        container.envFrom?.some((e) => e.configMapRef?.name === name) ||
        container.env?.some((e) => e.valueFrom?.configMapKeyRef?.name === name),
    )
  );
}

export async function configUsage(cm: k.V1ConfigMap, c: AnalyzerContext, errors: Failure[]) {
  const { name, labels = {}, annotations = {} } = cm.metadata ?? {};
  if (
    !name ||
    name === 'kube-root-ca.crt' ||
    annotations['k8sgpt.ai/skip-usage-check'] === 'true' ||
    labels['k8sgpt.ai/dynamically-loaded'] === 'true' ||
    ['grafana_dashboard', 'grafana_datasource', 'prometheus_rule', 'fluentd_config'].some((key) =>
      Object.hasOwn(labels, key),
    )
  )
    return;
  if (!(await listPods(c)).some((p) => usesConfig(p, name)))
    errors.push({
      severity: 'info',
      code: 'usage',
      text: 'No current Pod directly references this ConfigMap',
    });
}

export async function binding(pvc: k.V1PersistentVolumeClaim, c: AnalyzerContext, errors: Failure[]) {
  if (pvc.status?.phase !== 'Pending') return;
  const name = pvc.spec?.storageClassName;
  if (name)
    await attempt(c, 'Binding mode', async () => {
      const sc = (await listStorageClasses(c)).find((s) => s.metadata?.name === name);
      if (sc?.volumeBindingMode === 'WaitForFirstConsumer') {
        const index = errors.findIndex((e) => e.code === 'pending');
        if (index >= 0) errors.splice(index, 1);
      }
    });
  await warning('PersistentVolumeClaim', pvc, c, errors, [
    'ProvisioningFailed',
    'FailedBinding',
    'VolumeMismatch',
  ]);
}

export async function scaling(hpa: k.V2HorizontalPodAutoscaler, c: AnalyzerContext, errors: Failure[]) {
  const ref = hpa.spec?.scaleTargetRef;
  if (!ref) return;
  const reader = (
    { Deployment: listDeployments, ReplicaSet: listReplicaSets, StatefulSet: listStatefulSets } as const
  )[ref.kind as 'Deployment' | 'ReplicaSet' | 'StatefulSet'];
  if (
    !['Deployment', 'ReplicaSet', 'StatefulSet'].includes(ref.kind) ||
    (ref.apiVersion && ref.apiVersion !== 'apps/v1')
  )
    throw new Error('Unsupported scale target ' + ref.kind);
  const target = (await reader({ ...c, fieldSelector: 'metadata.name=' + ref.name })).find(
    (t) => t.metadata?.name === ref.name,
  );
  if (!target) return void errors.push({ text: 'Missing scale target ' + ref.name });
  const metrics = hpa.spec?.metrics?.length
    ? hpa.spec.metrics
    : [{ type: 'Resource', resource: { name: 'cpu', target: { type: 'Utilization' } } }];
  for (const metric of metrics) {
    const container = metric.type === 'ContainerResource' ? metric.containerResource : undefined;
    const resource = container ?? (metric.type === 'Resource' ? metric.resource : undefined);
    if (resource?.target.type !== 'Utilization') continue;
    for (const item of target.spec?.template?.spec?.containers ?? []) {
      if (container && item.name !== container.container) continue;
      if (!item.resources?.requests?.[resource.name] && !item.resources?.limits?.[resource.name]) {
        errors.push({
          code: 'utilization-request',
          text: 'No ' + resource.name + ' request in target template for ' + item.name,
        });
      }
    }
  }
}

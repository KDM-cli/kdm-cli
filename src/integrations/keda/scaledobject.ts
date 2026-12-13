// Checks adapted from K8sGPT pkg/integration/keda/scaledobject_analyzer.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, optional } from '../../analyzers/optional-resource';
import { listDeployments, listReplicaSets, listStatefulSets } from '../../kubernetes/resources';
import { checkTriggers, keda, kedaDependencies, scalerStatus } from './trigger-auth';
import { attempt } from '../../analyzers/inspect';
import { listResources } from '../../kubernetes/reads';
import { getK8sApi } from '../../kubernetes/client';
import type { AnalyzerContext } from '../../analyzers/types';

const targets = { Deployment: (c: AnalyzerContext) => listDeployments(c), StatefulSet: (c: AnalyzerContext) => listStatefulSets(c),
  ReplicaSet: (c: AnalyzerContext) => listReplicaSets(c),
  ReplicationController: (c: AnalyzerContext) => listResources(c, 'ReplicationController', page =>
    getK8sApi(c).listNamespacedReplicationController({ namespace: c.namespace!, fieldSelector: c.fieldSelector, ...page })) };

export const scaledObject = optional(api('ScaledObject', keda), async (obj, c, errors) => {
  const ref = obj.spec?.scaleTargetRef;
  const kind = ref?.kind ?? 'Deployment';
  await attempt(c, 'scaleTargetRef', async () => {
    if (!ref?.name) { errors.push({ code: 'missing-target', text: 'Scale target name is missing' }); return; }
    if (!Object.hasOwn(targets, kind) || ref.apiVersion && ref.apiVersion !== (kind === 'ReplicationController' ? 'v1' : 'apps/v1'))
      throw new Error('Scale target API outside supported checks');
    const items = await targets[kind as keyof typeof targets]({ ...c, fieldSelector: 'metadata.name=' + ref.name });
    const target = items.find(item => item.metadata?.name === ref.name);
    if (!target) { errors.push({ code: 'missing-target', text: 'Missing scale target ' + kind + '/' + ref.name }); return; }
    for (const trigger of obj.spec?.triggers ?? []) {
      if (['cpu', 'memory'].includes(trigger.type) && (trigger.metricType ?? 'Utilization') === 'Utilization' && !target.spec?.template?.spec?.containers.some(container => container.resources?.requests?.[trigger.type]))
        errors.push({ code: 'resource-request', text: 'No target container requests ' + trigger.type });
    }
  });
  await attempt(c, 'ScaledObject status', () => scalerStatus('ScaledObject', obj, c, errors));
  await checkTriggers(obj, c, errors);
}, [...kedaDependencies, api('ReplicationController', 'v1')], 'integrations');

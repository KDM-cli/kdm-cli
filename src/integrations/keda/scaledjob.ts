// Checks adapted from K8sGPT pkg/integration/keda/scaledjob_analyzer.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, optional } from '../../analyzers/optional-resource';
import { attempt } from '../../analyzers/inspect';
import { checkTriggers, keda, kedaDependencies, scalerStatus } from './trigger-auth';
export const scaledJob = optional(api('ScaledJob', keda), async (obj, c, errors) => {
  const pod = obj.spec?.jobTargetRef?.template?.spec;
  if (!pod?.containers?.length) errors.push({ code: 'job-template', text: 'Job target requires a pod template with containers' });
  for (const container of [...(pod?.initContainers ?? []), ...(pod?.containers ?? [])])
    if (!container.image) errors.push({ code: 'missing-image', text: 'Missing image for job container ' + container.name });
  if (pod?.restartPolicy && !['Never', 'OnFailure'].includes(pod.restartPolicy))
    errors.push({ code: 'restart-policy', text: 'Job restart policy must be Never or OnFailure' });
  await attempt(c, 'ScaledJob status', () => scalerStatus('ScaledJob', obj, c, errors, errors.length > 0));
  await checkTriggers(obj, c, errors);
}, kedaDependencies, 'integrations');

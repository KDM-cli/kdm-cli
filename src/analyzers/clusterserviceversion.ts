// Checks adapted from K8sGPT pkg/analyzer/clusterserviceversion.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, legacyOlm, optional } from './optional-resource';
export const clusterServiceVersion = optional(api('ClusterServiceVersion', legacyOlm), (obj, _, errors, root) => {
  const status = obj.status;
  if (!root.namespace && (status?.reason === 'Copied' || Object.hasOwn(obj.metadata?.labels ?? {}, 'olm.copiedFrom'))) return;
  if (status?.phase && status.phase !== 'Succeeded') errors.push({ code: 'csv-phase',
    severity: status.phase === 'Failed' ? 'error' : 'info', text: [status.phase, status.reason, status.message].filter(Boolean).join(': ') });
});

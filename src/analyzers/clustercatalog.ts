// Checks adapted from K8sGPT pkg/analyzer/clustercatalog.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, conditions, modernOlm, optional, reportCondition } from './optional-resource';
const imageRef = /^(?:[\w.-]+(?::\d+)?\/)?[a-z0-9]+(?:[._/-]+[a-z0-9]+)*(?::[\w][\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;
export const clusterCatalog = optional(api('ClusterCatalog', modernOlm, true), (obj, _, errors) => {
  if (!imageRef.test(obj.spec?.source?.image?.ref ?? '')) errors.push({ code: 'source-image', text: 'Invalid catalog source image reference' });
  if (obj.status?.resolvedSource && !/@sha256:[a-f0-9]{64}$/.test(obj.status.resolvedSource.image?.ref ?? ''))
    errors.push({ code: 'resolved-image', text: 'Resolved image is missing its SHA-256 digest' });
  for (const c of conditions(obj)) {
    if (c.type === 'Serving' && c.status !== 'True') reportCondition(errors, c);
    if (c.type === 'Progressing' && c.reason !== 'Succeeded') reportCondition(errors, c, c.status === 'True');
  }
});

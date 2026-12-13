// Checks adapted from K8sGPT pkg/analyzer/clusterextension.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, conditions, modernOlm, optional, reportCondition } from './optional-resource';
export const clusterExtension = optional(api('ClusterExtension', modernOlm, true), (obj, _, errors) => {
  const source = obj.spec?.source;
  if (source?.sourceType !== 'Catalog' || !source.catalog)
    errors.push({ code: 'catalog-source', text: 'ClusterExtension requires a Catalog source' });
  if (source?.catalog && !source.catalog.packageName)
    errors.push({ code: 'catalog-package', text: 'Catalog source is missing its package name' });
  const policy = source?.catalog?.upgradeConstraintPolicy;
  if (policy !== undefined && !['SelfCertified', 'CatalogProvided'].includes(policy))
    errors.push({ code: 'upgrade-policy', text: 'Unsupported upgrade constraint policy' });
  for (const c of conditions(obj)) {
    if (c.type === 'Installed' && c.status !== 'True') reportCondition(errors, c);
    if (c.type === 'Progressing' && c.reason !== 'Succeeded') reportCondition(errors, c, c.status === 'True');
  }
});

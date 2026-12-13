// Checks adapted from K8sGPT pkg/analyzer/catalogsource.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, legacyOlm, optional } from './optional-resource';
export const catalogSource = optional(api('CatalogSource', legacyOlm), (obj, _, errors) => {
  const connection = obj.status?.connectionState;
  if (connection?.lastObservedState && connection.lastObservedState !== 'READY')
    errors.push({ code: 'connection-state', text: 'Catalog connection ' + connection.lastObservedState + (connection.address ? ' at ' + connection.address : '') });
});

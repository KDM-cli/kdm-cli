// OLM CatalogSource analyzer.
import { api, legacyOlm, optional } from './optional-resource';
export const catalogSource = optional(api('CatalogSource', legacyOlm), (obj, _, errors) => {
  const connection = obj.status?.connectionState;
  if (connection?.lastObservedState && connection.lastObservedState !== 'READY')
    errors.push({ code: 'connection-state', text: 'Catalog connection ' + connection.lastObservedState + (connection.address ? ' at ' + connection.address : '') });
});

// Checks adapted from K8sGPT pkg/analyzer/subscription.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, conditions, legacyOlm, optional, reportCondition } from './optional-resource';
export const subscription = optional(api('Subscription', legacyOlm), (obj, _, errors) => {
  for (const c of conditions(obj)) if (c.status === 'True' && ['ResolutionFailed', 'InstallPlanFailed', 'CatalogSourcesUnhealthy'].includes(c.type))
    reportCondition(errors, c);
  const state = obj.status?.state;
  if (state === 'UpgradeFailed' || state === 'UpgradePending' || state === 'UpgradeAvailable')
    errors.push({ code: 'upgrade-state', severity: state === 'UpgradeFailed' ? 'error' : 'info', text: 'Subscription state: ' + state });
});

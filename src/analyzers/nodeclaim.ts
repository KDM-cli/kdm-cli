// Karpenter NodeClaim condition analyzer.
import { api, conditions, optional, reportCondition } from './optional-resource';
export const nodeClaim = optional(api('NodeClaim', 'karpenter.sh/v1', true), (obj, _, errors) => {
  for (const c of conditions(obj))
    if (['Launched', 'Registered', 'Initialized'].includes(c.type) && c.status === 'False') reportCondition(errors, c);
});

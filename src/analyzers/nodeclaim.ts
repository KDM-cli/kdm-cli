// Checks adapted from K8sGPT pkg/analyzer/nodeclaim.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, conditions, optional, reportCondition } from './optional-resource';
export const nodeClaim = optional(api('NodeClaim', 'karpenter.sh/v1', true), (obj, _, errors) => {
  for (const c of conditions(obj))
    if (['Launched', 'Registered', 'Initialized'].includes(c.type) && c.status === 'False') reportCondition(errors, c);
});

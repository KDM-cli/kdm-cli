// Checks adapted from K8sGPT pkg/analyzer/instalplan.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, conditions, legacyOlm, optional } from './optional-resource';
export const installPlan = optional(api('InstallPlan', legacyOlm), (obj, _, errors) => {
  const phase = obj.status?.phase;
  if (!phase || phase === 'Complete') return;
  const current = conditions(obj).find(c => c.status === 'False');
  const manual = phase === 'RequiresApproval' && obj.spec?.approval === 'Manual' && !obj.spec.approved;
  errors.push({ code: 'install-phase', severity: phase === 'Failed' || current ? 'error' : 'info',
    text: [manual ? 'Awaiting manual approval' : phase, current?.reason, current?.message || obj.status?.message].filter(Boolean).join(': ') });
});

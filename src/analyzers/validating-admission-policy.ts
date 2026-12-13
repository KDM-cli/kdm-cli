// Checks adapted from K8sGPT pkg/analyzer/validating_admission_policy.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, list, optional } from './optional-resource';
const policy = api('ValidatingAdmissionPolicy', 'admissionregistration.k8s.io/v1', true, 'validatingadmissionpolicies');

export const admissionPolicy = optional(policy, (obj, _, errors) => {
  if (obj.status?.observedGeneration && obj.metadata?.generation !== undefined && obj.status.observedGeneration < obj.metadata.generation) return;
  for (const warning of obj.status?.typeChecking?.expressionWarnings ?? []) {
    errors.push({ code: 'cel-warning', text: 'CEL type warning at ' + warning.fieldRef + ': ' + warning.warning });
  }
});

export const admissionBinding = optional(api('ValidatingAdmissionPolicyBinding', policy.apiVersion, true), async (obj, c, errors) => {
  const name = obj.spec?.policyName;
  if (!name || !(await list({ ...c, fieldSelector: 'metadata.name=' + name }, policy)).some(p => p.metadata?.name === name))
    errors.push({ code: 'missing-policy', text: 'Referenced admission policy is missing: ' + (name || '(unspecified)') });
}, [policy]);

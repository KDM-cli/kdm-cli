// Checks adapted from K8sGPT pkg/integration/kyverno/analyzer.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, optional } from '../../analyzers/optional-resource';
function report(cluster: boolean) {
  const kind = cluster ? 'ClusterPolicyReport' : 'PolicyReport';
  return optional(api(kind, 'wgpolicyk8s.io/v1alpha2', cluster), (obj, _, errors) => {
    for (const result of obj.results ?? []) if (result.result === 'fail' || result.result === 'error')
      errors.push({ code: 'policy-' + result.result, text: 'Policy ' + result.policy + ', rule ' + result.rule + ': ' + result.result });
  }, [], 'integrations');
}
export const policyReport = report(false);
export const clusterPolicyReport = report(true);

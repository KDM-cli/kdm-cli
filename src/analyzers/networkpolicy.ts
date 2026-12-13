import type { Analyzer, Failure } from './types';
import { listNetworkPolicies, listPods } from '../kubernetes/resources';
import { inspect, matches } from './inspect';

const allPeers = (peers?: object[]) => !peers?.length || peers.some((p) => !Object.keys(p).length);
export const NetworkPolicyAnalyzer: Analyzer = {
  name: 'NetworkPolicy',
  async analyze(context) {
    return inspect(
      context,
      'NetworkPolicy',
      await listNetworkPolicies(context),
      (policy) => {
        const spec = policy.spec;
        const errors: Failure[] = [];
        for (const direction of ['Ingress', 'Egress']) {
          if (spec?.policyTypes && !spec.policyTypes.includes(direction)) continue;
          const open =
            direction === 'Ingress'
              ? spec?.ingress?.some(
                  (r) => !r.ports?.length && allPeers(r._from ?? (r as { from?: object[] }).from),
                )
              : spec?.egress?.some(
                  (r) => !r.ports?.length && (!r.to?.length || r.to.some((p) => !Object.keys(p).length)),
                );
          if (open)
            errors.push({
              severity: 'info',
              code: 'unrestricted',
              text: direction + ' rule permits all peers and ports for selected Pods',
            });
        }
        return errors;
      },
      async (policy, c, errors) => {
        if (!errors.length || !c.reads) return;
        const pods = await listPods(c);
        const count = pods.filter((p) => matches(policy.spec?.podSelector, p.metadata?.labels)).length;
        for (const error of errors) error.text += ' (' + count + ' currently selected)';
      },
    );
  },
};

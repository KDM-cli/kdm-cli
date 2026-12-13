// Checks adapted from K8sGPT pkg/analyzer/operatorgroup.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, list, optional } from './optional-resource';
const subject = api('OperatorGroup', 'operators.coreos.com/v1');
export const operatorGroup = optional(subject, async (obj, c, errors) => {
  const peers = await list(c, subject);
  if (peers.some(p => p.metadata?.namespace === obj.metadata?.namespace && p.metadata?.name !== obj.metadata?.name))
    errors.push({ code: 'competing-groups', text: 'Multiple OperatorGroups in namespace ' + obj.metadata?.namespace });
});

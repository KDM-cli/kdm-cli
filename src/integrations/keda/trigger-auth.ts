// Checks adapted from K8sGPT pkg/integration/keda/trigger_auth.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, conditions, list, reportCondition, type CustomResource } from '../../analyzers/optional-resource';
import type { AnalyzerContext, Failure } from '../../analyzers/types';
import { listEvents } from '../../kubernetes/resources';
import { latestEvent } from '../../kubernetes/events';
import { mountedKey } from '../mounted-key';

export const keda = 'keda.sh/v1alpha1';
const auth = api('TriggerAuthentication', keda);
const clusterAuth = api('ClusterTriggerAuthentication', keda, true);
export const kedaDependencies = [auth, clusterAuth, api('Secret', 'v1'), api('Event', 'v1')];

export async function checkTriggers(obj: CustomResource, c: AnalyzerContext, errors: Failure[]) {
  const seen = new Set<string>();
  for (const trigger of obj.spec?.triggers ?? []) {
    const ref = trigger.authenticationRef;
    if (!ref) continue;
    const kind = ref.kind ?? auth.kind;
    if (!ref.name) { errors.push({ code: 'auth-name', text: 'Trigger authentication reference requires a name' }); continue; }
    const id = kind + '/' + ref.name;
    if (seen.has(id)) continue;
    seen.add(id);
    if (![auth.kind, clusterAuth.kind].includes(kind)) {
      errors.push({ code: 'auth-kind', text: 'Unsupported trigger authentication kind' });
      continue;
    }
    const source = kind === auth.kind ? auth : clusterAuth;
    const matches = await list({ ...c, fieldSelector: 'metadata.name=' + ref.name }, source);
    const resource = matches.find(r => r.metadata?.name === ref.name);
    if (!resource) {
      errors.push({ code: 'auth-missing', text: 'Missing ' + kind + ' ' + ref.name });
      continue;
    }
    // ClusterTriggerAuthentication Secret resolution depends on the operator's configured namespace.
    if (kind === clusterAuth.kind) continue;
    for (const secret of resource.spec?.secretTargetRef ?? []) {
      if (!secret.name || !secret.key) {
        errors.push({ code: 'auth-reference', text: 'Secret reference requires a name and key' });
        continue;
      }
      const read = await mountedKey(c, 'Secret', secret.name, secret.key, 'key-presence', () => true);
      if (!read.found || !read.hasKey) errors.push({ code: 'auth-secret', text: !read.found
        ? 'Missing Secret ' + secret.name : 'Missing key ' + secret.key + ' in Secret ' + secret.name });
    }
  }
}

export async function scalerStatus(kind: string, obj: CustomResource, c: AnalyzerContext, errors: Failure[], jobTemplateInvalid = false) {
  const conditionsNow = conditions(obj);
  for (const state of conditionsNow) {
    if (jobTemplateInvalid && state.reason === 'KEDAJobCreateFailed') continue;
    if (state.type === 'Ready' && state.status === 'False' || kind === 'ScaledObject' && state.type === 'Fallback' && state.status === 'True') reportCondition(errors, state);
  }
  if ((obj.spec?.minReplicaCount ?? 0) > (obj.spec?.maxReplicaCount ?? 100))
    errors.push({ code: 'replica-range', text: 'Minimum replica count exceeds maximum replica count' });
  if (!obj.metadata?.uid) return;
  const events = await listEvents({ ...c, fieldSelector: 'involvedObject.uid=' + obj.metadata.uid });
  const event = latestEvent(events.filter(e => e.type === 'Warning'), kind, obj);
  if (event?.message && !(jobTemplateInvalid && event.reason === 'KEDAJobCreateFailed') && !conditionsNow.some(s => s.message && (s.message.includes(event.message!) || event.message!.includes(s.message))))
    errors.push({ code: 'scaler-event', text: event.message });
}

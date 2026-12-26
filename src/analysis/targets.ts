import type { KubernetesObject, V1Pod } from '@kubernetes/client-node';
import type { AnalyzerContext } from '../analyzers/types';
import { registry } from '../analyzers';
import { ancestors, ownedResources } from './resource-graph';
import { matchesEvent, newestFirst } from '../kubernetes/events';
import * as resources from '../kubernetes/resources';

export function targetApiVersion(kind: string): string {
  return registry.describe(kind).subject?.apiVersion ?? 'v1';
}

export function subjectKind(filter: string) {
  return registry.describe(filter).subject?.kind ?? filter;
}

export async function selectTarget(
  target: { kind?: string; name: string }, filters: string[], context: AnalyzerContext, expectedUid?: string,
) {
  const candidates = [...new Set((target.kind ? [target.kind] : filters).map(subjectKind))];
  const matches: { kind: string; root: KubernetesObject }[] = [];
  for (const kind of candidates) {
    context.signal?.throwIfAborted();
    const read = registry.describe(kind).readTarget;
    if (!read) {
      if (target.kind || candidates.length === 1) throw new Error('Unsupported named target: ' + kind);
      continue;
    }
    const items = await read({ ...context, requireCompleteList: true, fieldSelector: 'metadata.name=' + target.name });
    for (const root of items) {
      if (root.metadata?.name === target.name && (!context.namespace || !root.metadata.namespace
          || root.metadata.namespace === context.namespace)) matches.push({ kind, root });
    }
  }
  if (!matches.length) throw new Error('NotFound: no matching target ' + target.name + ' in the requested scope');
  if (matches.length !== 1) throw new Error('Ambiguous target ' + target.name + '. Specify kind and namespace');
  const { kind, root } = matches[0];
  if (expectedUid && root.metadata?.uid !== expectedUid) throw new Error('Named target identity changed');
  const dependencies = { ...context, namespace: root.metadata?.namespace ?? context.namespace, labelSelector: undefined };
  const checks = new Set(target.kind ? filters : filters.filter(f => subjectKind(f) === kind));
  if (!checks.size) checks.add(kind);

  const selected = await ownedResources({ kind, object: root }, dependencies);
  for (const [child, items] of selected) {
    if (child !== kind && items.length) checks.add(child);
  }
  try {
    const parents = await ancestors({ kind, object: root }, dependencies);
    context.onParents?.(parents.map(p => p.object));
  } catch (error) {
    context.reportReadError?.('Owner dependencies', error);
  }

  // A Service can select an owned Pod even when the Service has different labels.
  if (checks.has('Service') && kind !== 'Service' && selected.has('Pod')) {
    try {
      const pods = selected.get('Pod') as V1Pod[];
      const services = pods.length ? await resources.listServices(dependencies) : [];
      selected.set('Service', services.filter(service => {
        const labels = Object.entries(service.spec?.selector ?? {});
        return labels.length > 0 && pods.some(pod => labels.every(([key, value]) => pod.metadata?.labels?.[key] === value));
      }));
    } catch (error) {
      context.reportReadError?.('Service dependencies', error);
    }
  }

  if (checks.has('Events')) {
    const subjects = [...selected].flatMap(([kind, items]) => items.map(object => ({ kind, object })));
    try {
      if (subjects.some(s => !s.object.metadata?.uid)) {
        context.reportReadError?.('Events', new Error('Missing target UID for event selection'));
      }
      const events = await resources.listEvents(dependencies);
      selected.set('Event', events.filter(event => subjects.some(s => matchesEvent(event, s.kind, s.object))).sort(newestFirst));
    } catch (error) {
      context.reportReadError?.('Events', error);
    }
  }
  const applicable = [...checks].filter(filter => {
    if (selected.has(subjectKind(filter))) return true;
    context.reportReadError?.(filter, new Error('Unsupported check for named ' + kind));
    return false;
  });
  return { kind, root, filters: applicable, context: { ...dependencies, selected } };
}

// Kubernetes Event timestamp ordering and identity matching with stable ties.
import type { CoreV1Event, KubernetesObject } from '@kubernetes/client-node';

export function eventTime(event: CoreV1Event): number {
  for (const value of [event.series?.lastObservedTime, event.lastTimestamp, event.eventTime, event.firstTimestamp]) {
    if (!value) continue;
    const ms = new Date(value).getTime();
    if (Number.isFinite(ms) && ms > -62135596800000) return ms;
  }
  return 0;
}

export function matchesEvent(event: CoreV1Event, kind: string, object: KubernetesObject) {
  const ref = event.involvedObject;
  const meta = object.metadata;
  return !!meta?.uid && ref?.uid === meta.uid && ref.kind === kind && ref.name === meta.name
    && ref.namespace === meta.namespace && (!meta.namespace || event.metadata?.namespace === meta.namespace);
}

function tie(event: CoreV1Event) {
  return JSON.stringify([event.metadata?.namespace, event.metadata?.name, event.metadata?.uid,
    event.metadata?.resourceVersion, event.reason, event.message]);
}

export function newestFirst(a: CoreV1Event, b: CoreV1Event) {
  return eventTime(b) - eventTime(a) || tie(a).localeCompare(tie(b), 'en');
}

export function latestEvent(events: readonly CoreV1Event[], kind: string, object: KubernetesObject) {
  return events.filter(event => matchesEvent(event, kind, object)).sort(newestFirst)[0];
}

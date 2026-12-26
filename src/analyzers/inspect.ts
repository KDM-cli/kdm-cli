import type { KubernetesObject, V1LabelSelector, V1Pod } from '@kubernetes/client-node';
import type { AnalyzerContext, Failure } from './types';
import type { DiagnosticEvidence } from '../analysis/contracts';
import { listEvents, listCustomResources, readEndpoints } from '../kubernetes/resources';
import { latestEvent, eventTime } from '../kubernetes/events';
import { discover, UnsupportedApi, statusCode } from '../kubernetes/discovery';

export function matches(selector: V1LabelSelector | undefined, labels: Record<string, string> = {}) {
  return (
    !!selector &&
    Object.entries(selector.matchLabels ?? {}).every(([k, v]) => labels[k] === v) &&
    (selector.matchExpressions ?? []).every(({ key, operator, values }) => {
      const present = Object.hasOwn(labels, key);
      switch (operator) {
        case 'Exists':
          return present;
        case 'DoesNotExist':
          return !present;
        case 'In':
          return present && !!values?.includes(labels[key]);
        case 'NotIn':
          return !present || !values?.includes(labels[key]);
        default:
          return false;
      }
    })
  );
}

export function dependencies(context: AnalyzerContext, namespace?: string): AnalyzerContext {
  return {
    ...context,
    namespace,
    selected: undefined,
    labelSelector: undefined,
    fieldSelector: undefined,
    requireCompleteList: true,
    onList: undefined,
  };
}

export async function attempt<T>(c: AnalyzerContext, source: string, read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (!c.reportReadError) throw error;
    c.reportReadError(source, error);
    return undefined;
  }
}

export async function inspect<T extends KubernetesObject>(
  context: AnalyzerContext,
  kind: string,
  items: T[],
  local: (item: T) => Failure[],
  extra: (item: T, c: AnalyzerContext, errors: Failure[]) => Promise<void>,
) {
  const rows = [];
  for (const item of items) {
    context.signal?.throwIfAborted();
    const errors = local(item);
    const original = new Set(errors);
    const ids = new Set<string>();
    const c = dependencies(context, item.metadata?.namespace);
    c.onEvidence = (e: DiagnosticEvidence) => {
      if (
        e.subject.name === '*' ||
        e.source.collector !== 'list' ||
        [
          'Gateway',
          'Service',
          'EndpointSlice',
          'Deployment',
          'ReplicaSet',
          'StatefulSet',
          'ReferenceGrant',
        ].includes(e.subject.kind)
      )
        ids.add(e.id);
    };
    await attempt(c, kind + '/' + item.metadata?.name, () => extra(item, c, errors));
    if (!errors.length) continue;
    for (const error of errors)
      if (!original.has(error))
        context.references?.set(error, [...ids, ...(context.references.get(error) ?? [])]);
    rows.push({ kind, name: item.metadata?.name ?? 'unknown', namespace: item.metadata?.namespace, errors });
  }
  return rows;
}

export async function warning(
  kind: string,
  item: KubernetesObject,
  c: AnalyzerContext,
  errors: Failure[],
  reasons?: string[],
) {
  if (!item.metadata?.uid) return;
  const events = await listEvents({ ...c, fieldSelector: 'involvedObject.uid=' + item.metadata.uid });
  if (kind === 'Pod') {
    const status = (item as V1Pod).status;
    for (const container of [
      ...(status?.initContainerStatuses ?? []),
      ...(status?.containerStatuses ?? []),
    ]) {
      const last = container.lastState?.terminated;
      if (
        !container.restartCount ||
        !last ||
        last.reason === 'OOMKilled' ||
        ![137, 143].includes(last.exitCode)
      )
        continue;
      const finished = last.finishedAt && new Date(last.finishedAt).getTime();
      const probe = latestEvent(
        events.filter(
          (e) =>
            e.reason === 'Unhealthy' &&
            e.type === 'Warning' &&
            /^(liveness|startup) probe failed/i.test(e.message ?? '') &&
            e.involvedObject?.fieldPath?.endsWith('{' + container.name + '}') &&
            (!finished || (eventTime(e) > 0 && eventTime(e) <= finished)),
        ),
        kind,
        item,
      );
      if (probe) {
        const finding: Failure = {
          code: 'probe-before-restart',
          container: container.name,
          text: 'Probe failure observed before restart of ' + container.name + ' — ' + probe.message,
        };
        const record = c.evidence?.forObject(probe);
        if (record) c.references?.set(finding, [record.id]);
        errors.push(finding);
      }
    }
  }
  const event = latestEvent(
    events.filter((e) => e.type === 'Warning' && (!reasons || reasons.includes(e.reason ?? ''))),
    kind,
    item,
  );
  if (!event) return;
  const time = eventTime(event);
  if (kind === 'Pod' && time) {
    // Kubernetes keeps events for an hour. One from before the Pod became Ready describes a problem that has cleared.
    const ready = (item as V1Pod).status?.conditions?.find((c) => c.type === 'Ready' && c.status === 'True');
    if (ready?.lastTransitionTime && time <= new Date(ready.lastTransitionTime).getTime()) return;
  }
  const probe = kind === 'Pod' && event.reason === 'Unhealthy' && /^Readiness probe failed/i.test(event.message ?? '')
    ? /^spec\.containers\{([a-z0-9-]+)\}$/.exec(event.involvedObject?.fieldPath ?? '')?.[1] : undefined;
  const failure = {
    code: probe ? 'readiness-probe' : 'warning-event',
    ...(probe && { container: probe }),
    text:
      (event.reason ?? 'Warning') +
      (time ? ' at ' + new Date(time).toISOString() : '') +
      ' ' +
      (event.message ?? ''),
  };
  const evidence = c.evidence?.forObject(event);
  if (evidence) c.references?.set(failure, [evidence.id]);
  errors.push(failure);
}

export async function receivers(c: AnalyzerContext, name: string, namespace: string): Promise<Failure[]> {
  if (c.reads) {
    try {
      await discover(c, c.requirement!('EndpointSlice'), 'endpointslices');
      const slices = await listCustomResources(
        { ...c, namespace, labelSelector: 'kubernetes.io/service-name=' + name },
        'EndpointSlice',
        'discovery.k8s.io',
        'v1',
        'endpointslices',
        false,
      );
      if (slices.length) {
        const endpoints = slices.flatMap((s) => s.endpoints ?? []);
        const failures: Failure[] = endpoints
          .filter((e) => e.conditions?.ready === false && !e.conditions?.terminating && e.targetRef?.name)
          .map((e) => ({ text: 'Unready endpoint ' + e.targetRef.name }));
        if (
          !endpoints.some(
            (e) => e.addresses?.length && e.conditions?.ready !== false && !e.conditions?.terminating,
          )
        ) {
          failures.push({ text: 'Service has no ready endpoints' });
        }
        return failures;
      }
    } catch (error) {
      if (!(error instanceof UnsupportedApi) && Number(statusCode(error)) !== 404)
        c.reportReadError?.('EndpointSlice', error);
    }
  }
  const endpoints = await readEndpoints(name, namespace, c);
  const failures: Failure[] = [];
  if (endpoints?.metadata?.annotations?.['control-plane.alpha.kubernetes.io/leader'] !== undefined) return [];
  if (!endpoints?.subsets?.some((s) => s.addresses?.length))
    failures.push({ text: 'Service has no ready endpoints' });
  for (const subset of endpoints?.subsets ?? [])
    for (const address of subset.notReadyAddresses ?? []) {
      if (address.targetRef?.name) failures.push({ text: 'Unready endpoint ' + address.targetRef.name });
    }
  return failures;
}

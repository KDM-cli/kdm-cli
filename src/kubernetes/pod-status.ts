import type * as k8s from '@kubernetes/client-node';

const terminatedReason = (state: k8s.V1ContainerStateTerminated) =>
  state.reason || (state.signal ? 'Signal:' + state.signal : 'ExitCode:' + state.exitCode);

/**
 * Status text for a Pod, following the STATUS column of `kubectl get pods`.
 * The phase alone reads "Running" for a crash loop and "Pending" for a failed image pull.
 * There is no READY column here, so a running Pod with an unready container reads "NotReady".
 */
export function podStatus(pod: k8s.V1Pod): string {
  const { spec, status } = pod;
  const phase = status?.phase || 'Unknown';
  if (pod.metadata?.deletionTimestamp && phase !== 'Succeeded' && phase !== 'Failed') {
    return status?.reason === 'NodeLost' ? 'Unknown' : 'Terminating';
  }

  const initContainers = spec?.initContainers ?? [];
  const sidecars = new Set(initContainers.filter((c) => c.restartPolicy === 'Always').map((c) => c.name));
  const initStatuses = status?.initContainerStatuses ?? [];
  for (const [index, container] of initStatuses.entries()) {
    const { terminated, waiting } = container.state ?? {};
    if (terminated?.exitCode === 0) continue;
    if (sidecars.has(container.name) && container.started) continue;
    if (terminated) return 'Init:' + terminatedReason(terminated);
    if (waiting?.reason && waiting.reason !== 'PodInitializing') return 'Init:' + waiting.reason;
    return `Init:${index}/${initContainers.length || initStatuses.length}`;
  }

  const containers = status?.containerStatuses ?? [];
  const waiting = containers.find((c) => c.state?.waiting?.reason)?.state?.waiting?.reason;
  if (waiting) return waiting;
  const stopped = containers.flatMap((c) => c.state?.terminated ?? []);
  const failed = stopped.find((state) => state.exitCode !== 0);
  if (phase !== 'Succeeded' && failed) return terminatedReason(failed);
  if (status?.reason) return status.reason;
  if (phase === 'Succeeded') return 'Completed';
  if (phase === 'Running' && containers.some((c) => c.ready === false && !c.state?.terminated)) return 'NotReady';
  if (phase === 'Pending') {
    const gated = status?.conditions?.some((c) => c.type === 'PodScheduled' && c.reason === 'SchedulingGated');
    if (gated) return 'SchedulingGated';
  }
  return phase;
}

/** Restarts across init, sidecar and app containers. */
export const podRestarts = (pod: k8s.V1Pod): number =>
  [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])]
    .reduce((sum, container) => sum + (container.restartCount ?? 0), 0);

const PROGRESSING = new Set(['pending', 'containercreating', 'podinitializing', 'notready', 'terminating',
  'schedulinggated', 'restarting', 'waiting']);

/** Groups Pod and container statuses for display. Anything unrecognised is treated as failing. */
export function statusTone(status: string): 'healthy' | 'pending' | 'failing' {
  const value = status.toLowerCase();
  if (['running', 'succeeded', 'completed'].includes(value)) return 'healthy';
  return PROGRESSING.has(value) || /^init:\d+\/\d+$/.test(value) ? 'pending' : 'failing';
}

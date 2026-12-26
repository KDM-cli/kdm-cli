import { attempt, inspect, warning } from './inspect';
import { jobSucceeded } from './job';
import type * as k8s from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { listJobs, listPods } from '../kubernetes/resources';

const RESTART_WARNING_THRESHOLD = 3;
const INIT_WARNING_MINUTES = 5;
const WAITING_FAILURE_REASONS = new Set([
  'CrashLoopBackOff',
  'ImagePullBackOff',
  'ErrImagePull',
  'PreCreateHookError',
  'PreStartHookError',
  'ImageInspectError',
  'InvalidImageName',
  'CreateContainerError',
  'RunContainerError',
  'ErrImageNeverPull',
  'ContainerCannotRun',
  'CreateContainerConfigError',
]);

/**
 * Validates the Pod's overall phase, flagging it as a failure if phase is Failed.
 * @param pod The Pod object to validate.
 * @returns Array of failures found.
 */
const checkPodPhase = (pod: k8s.V1Pod): Failure[] => {
  if (pod.status?.reason === 'Evicted') {
    const message = pod.status.message?.trim();
    return [{
      code: 'evicted',
      severity: 'error',
      text: message ? 'Pod evicted: ' + message : 'Pod evicted. Kubernetes supplied no eviction message.',
    }];
  }
  if (pod.status?.phase === 'Failed') {
    return [{ text: `Pod phase is Failed${pod.status?.reason ? `: ${pod.status.reason}` : ''}` }];
  }
  return [];
};

/**
 * Checks for scheduling bottlenecks in Pending pods by inspecting the PodScheduled condition.
 * @param pod The Pod object.
 * @returns Failures relating to scheduling issues.
 */
const checkPodScheduling = (pod: k8s.V1Pod): Failure[] => {
  if (pod.status?.phase !== 'Pending') return [];
  const scheduled = pod.status?.conditions?.find((condition) => condition.type === 'PodScheduled');
  if (scheduled?.reason === 'SchedulingGated' && scheduled.status !== 'True') {
    const gates = pod.spec?.schedulingGates?.map(gate => gate.name).join(', ');
    const detail = scheduled.message?.trim() || (gates ? 'Waiting for gates: ' + gates : 'Waiting for scheduling gates to be cleared.');
    return [{ code: 'scheduling-gated', severity: 'info', text: 'SchedulingGated: ' + detail }];
  }
  if (scheduled?.status === 'False') {
    return [
      {
        text: `Pod is pending and unschedulable${scheduled.reason ? `: ${scheduled.reason}` : ''}${scheduled.message ? ` - ${scheduled.message}` : ''}`,
      },
    ];
  }
  return [];
};

/**
 * Validates the state of a single container status, checking for waiting failures,
 * readiness, and restart count threshold breaches.
 * @param status The container status object.
 * @param runsToCompletion True for an init container that is expected to exit.
 * @returns Array of failures found.
 */
const checkSingleContainerState = (status: k8s.V1ContainerStatus, runsToCompletion = false): Failure[] => {
  const failures: Failure[] = [];
  const waiting = status.state?.waiting;
  if (waiting?.reason && WAITING_FAILURE_REASONS.has(waiting.reason)) {
    failures.push({
      text: `Container ${status.name} is waiting in ${waiting.reason}${waiting.message ? `: ${waiting.message}` : ''}`,
    });
  }

  const terminated = status.state?.terminated;
  for (const [when, state] of [
    ['current', terminated],
    ['previous', status.lastState?.terminated],
  ] as const) {
    if (!state || (state.exitCode === 0 && state.reason !== 'OOMKilled')) continue;
    failures.push({
      code: when + '-termination',
      severity: when === 'current' || (state.reason === 'OOMKilled' && !status.ready && waiting?.reason === 'CrashLoopBackOff')
        ? 'error' : 'info',
      text:
        'Container ' +
        status.name +
        ' ' +
        when +
        ' termination, exit ' +
        state.exitCode +
        ' ' +
        (state.reason ?? '') +
        (state.finishedAt ? ' at ' + new Date(state.finishedAt).toISOString() : ''),
    });
  }
  const startedAt = status.state?.running?.startedAt;
  if (runsToCompletion && status.state?.running) {
    // An init container is never ready while it works. Report it only when it looks stuck.
    const minutes = startedAt ? Math.floor((Date.now() - new Date(startedAt).getTime()) / 60000) : 0;
    if (minutes >= INIT_WARNING_MINUTES) {
      failures.push({ code: 'init-running', severity: 'warning',
        text: `Init container ${status.name} has not finished after ${minutes} minutes` });
    }
  } else if (!status.ready && !terminated && !failures.length && waiting?.reason !== 'PodInitializing') {
    // PodInitializing only means an init container is still being handled. That one is checked separately.
    failures.push({ text: `Container ${status.name} is not ready` });
  }

  if ((status.restartCount ?? 0) > RESTART_WARNING_THRESHOLD) {
    failures.push({ text: `Container ${status.name} restarted ${status.restartCount} times` });
  }
  return failures.map((f) => ({ ...f, container: status.name }));
};

/**
 * Validates states of containers inside a pod, assessing waiting statuses, readiness,
 * and high restart counts.
 * @param pod The Pod object.
 * @returns Array of container validation failures.
 */
const checkContainerStates = (pod: k8s.V1Pod): Failure[] => {
  if (pod.status?.phase === 'Succeeded') return [];
  const sidecars = new Set(
    (pod.spec?.initContainers ?? []).filter((c) => c.restartPolicy === 'Always').map((c) => c.name),
  );
  return [
    ...(pod.status?.initContainerStatuses ?? []).flatMap((s) => checkSingleContainerState(s, !sidecars.has(s.name))),
    ...(pod.status?.containerStatuses ?? []).flatMap((s) => checkSingleContainerState(s)),
  ];
};

/**
 * Aggregates all Pod related validation checks: phase, scheduling, and container states.
 * @param pod The Pod object.
 * @returns Array of aggregated failures.
 */
const getPodFailures = (pod: k8s.V1Pod): Failure[] => [
  ...checkPodPhase(pod),
  ...checkPodScheduling(pod),
  ...checkContainerStates(pod),
];

/**
 * A Job keeps the Pods of failed attempts after a retry succeeds. Those are history, not a current problem.
 * When the Job cannot be read, the Pod failure is still reported.
 */
async function isSupersededAttempt(pod: k8s.V1Pod, context: AnalyzerContext): Promise<boolean> {
  if (pod.status?.phase !== 'Failed') return false;
  const owner = pod.metadata?.ownerReferences?.find((ref) => ref.kind === 'Job' && ref.controller);
  if (!owner) return false;
  const jobs = await attempt(context, 'Job/' + owner.name, () => listJobs(context));
  return Boolean(jobs?.some((job) => job.metadata?.uid === owner.uid && jobSucceeded(job)));
}

/**
 * Analyzer implementation focused on Kubernetes Pods.
 */
export const PodAnalyzer: Analyzer = {
  name: 'Pod',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    const pods = await listPods(context);
    return inspect(
      context,
      'Pod',
      pods,
      (pod) => getPodFailures(pod),
      async (p, c, e) => {
        if (await isSupersededAttempt(p, c)) {
          e.length = 0;
          return;
        }
        if (p.status?.phase !== 'Succeeded' && (e.length || p.status?.phase === 'Pending') && c.reads) {
          await warning('Pod', p, c, e);
        }
      },
    );
  },
};

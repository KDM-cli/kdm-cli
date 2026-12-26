import type { AnalyzerResult, Failure } from '../analyzers/types';
import type { AnalysisOptions } from './types';

export interface DiagnosticStep {
  action: string;
  command: string;
  verify: string;
}

const resourceName = /^[a-z0-9](?:[-.a-z0-9]*[a-z0-9])?$/;
const controllers = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob']);

function shellArg(value: string): string {
  return /^[\w./:@=-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

/** Derive copyable, read-only checks locally from the selected failure. */
export function findingCommands(
  resource: Pick<AnalyzerResult, 'kind' | 'name' | 'namespace'>,
  failure: Failure,
  scope: Pick<AnalysisOptions, 'kubeconfig' | 'kubecontext'> = {},
): DiagnosticStep[] {
  const { kind, name, namespace } = resource;
  if (!namespace || !resourceName.test(namespace) || !resourceName.test(name)) return [];
  if (kind !== 'Pod' && kind !== 'PersistentVolumeClaim' && kind !== 'Service' && !controllers.has(kind)) return [];
  const flags = [scope.kubeconfig && '--kubeconfig=' + scope.kubeconfig, scope.kubecontext && '--context=' + scope.kubecontext];
  if (flags.some(value => value && /[\x00-\x1f\x7f]/.test(value))) return [];
  const cli = ['kubectl', ...flags.filter((value): value is string => Boolean(value)).map(shellArg), '-n', namespace].join(' ');
  const target = kind.toLowerCase() + '/' + name;
  const step = (action: string, args: string, verify: string): DiagnosticStep => ({ action, command: cli + ' ' + args, verify });
  const describe = step('Inspect ' + target, 'describe ' + target,
    kind === 'Pod' ? 'Check container states, conditions, and recent events.' : 'Check conditions, replica counts, and controller events.');
  const events = step('Read events for this resource', 'get events --field-selector involvedObject.kind=' + kind + ',involvedObject.name=' + name + ' --sort-by=.metadata.creationTimestamp',
    'Match the event time and reason to this finding.');
  if (kind === 'PersistentVolumeClaim') {
    return [step('Inspect binding and provisioning', 'describe ' + target, 'Check the storage class, volume binding, and provisioning events.'), events];
  }
  if (kind === 'Service') {
    return [step('Inspect the Service selector and ports', 'describe ' + target, 'Check the selector, target ports, and listed endpoints.'),
      step('Inspect EndpointSlices for this Service', 'get endpointslices -l kubernetes.io/service-name=' + name + ' -o wide',
        'Check whether any backend addresses exist for the advertised ports.')];
  }
  if (kind === 'Job' && failure.code === 'suspended') {
    return [step('Check whether the Job is paused', 'get ' + target + ' -o jsonpath={.spec.suspend}',
      'Confirm whether the suspension is intentional before changing the Job.'), describe];
  }
  if (kind === 'Pod' && failure.code === 'scheduling-gated') {
    return [step('List the remaining scheduling gates', 'get ' + target + " -o jsonpath='{.spec.schedulingGates[*].name}'",
      'Check which controller owns each gate and whether its prerequisites are met.'), describe];
  }
  if (kind === 'Pod' && failure.code === 'evicted') {
    return [step('Check the eviction message', 'get ' + target + ' -o jsonpath={.status.message}',
      'Look for the eviction reason and any resource thresholds reported by the kubelet.'), events];
  }
  if (kind !== 'Pod') {
    if (['Deployment', 'DaemonSet', 'StatefulSet'].includes(kind)) {
      return [describe, step('Check rollout progress', 'rollout status ' + target + ' --watch=false', 'Check whether the rollout has converged.')];
    }
    return [describe, events];
  }
  if (/OOMKilled/i.test(failure.text) && failure.container && resourceName.test(failure.container)) {
    const filter = '[?(@.name=="' + failure.container + '")]';
    const limits = ['initContainers', 'containers'].map(group => '{range .spec.' + group + filter + '}{.name}{" memory limit="}{.resources.limits.memory}{"\\n"}{end}').join('');
    return [step('Check the memory limit for ' + failure.container, 'get ' + target + ' -o jsonpath=' + shellArg(limits),
      'Compare the configured memory limit with the termination reason. An empty limit means none is set on the container.'), describe];
  }
  if (/ImagePullBackOff|ErrImagePull|InvalidImageName|ErrImageNeverPull/i.test(failure.text)) {
    return [step('Inspect image references', 'get ' + target + ' -o jsonpath=' +
      shellArg('{range .spec.initContainers[*]}{.name}{"="}{.image}{"\\n"}{end}{range .spec.containers[*]}{.name}{"="}{.image}{"\\n"}{end}'),
      'Compare the failing container’s image name and tag with the registry error.'), events];
  }
  if (/unschedulable|FailedScheduling|FailedMount|FailedAttachVolume/i.test(failure.text)) return [events, describe];
  const previous = failure.previous || failure.code === 'previous-termination' || failure.code === 'probe-before-restart'
    || /CrashLoopBackOff|restarted \d+ times/i.test(failure.text);
  if (failure.container && resourceName.test(failure.container) && (previous || /termination|OOMKilled|not ready|probe failed/i.test(failure.text))) {
    return [describe, step('Read ' + (previous ? 'previous ' : '') + 'logs for ' + failure.container,
      'logs ' + target + ' -c ' + failure.container + (previous ? ' --previous' : '') + ' --tail=100',
      'Compare the final log entries with the reported container state.')];
  }
  return [describe, events];
}

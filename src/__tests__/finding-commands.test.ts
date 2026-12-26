import { describe, expect, it } from 'vitest';
import { findingCommands } from '../analysis/finding-commands';

const pod = { kind: 'Pod', name: 'api-6cd7', namespace: 'payments' };
describe('commands for the selected finding', () => {
  it('distinguishes previous and current container logs on the same Pod', () => {
    const commands = (code: string) => findingCommands(pod, { code, container: 'worker', text: 'worker termination' }).map(s => s.command);
    expect(commands('previous-termination')).toContain('kubectl -n payments logs pod/api-6cd7 -c worker --previous --tail=100');
    expect(commands('current-termination')).toContain('kubectl -n payments logs pod/api-6cd7 -c worker --tail=100');
  });
  it('requests images for pull failures and scheduling events for pending Pods', () => {
    expect(findingCommands(pod, { text: 'ImagePullBackOff' })[0].command).toContain('.image');
    expect(findingCommands(pod, { text: 'Pod is pending and unschedulable' })[0].command).toContain('involvedObject.kind=Pod,involvedObject.name=api-6cd7');
  });
  it('targets the observed Deployment and quotes context and kubeconfig arguments', () => {
    const steps = findingCommands({ ...pod, kind: 'Deployment' }, { text: '0 available replicas' }, { kubecontext: 'east coast', kubeconfig: '/tmp/dev config' });
    expect(steps[1].command).toBe("kubectl '--kubeconfig=/tmp/dev config' '--context=east coast' -n payments rollout status deployment/api-6cd7 --watch=false");
  });
  it('uses the failing container for OOM limits and the Service name for endpoint discovery', () => {
    const oom = findingCommands(pod, { text: 'previous termination, exit 137 OOMKilled', container: 'worker' })[0];
    expect(oom.command).toContain('get pod/api-6cd7');
    expect(oom.command).toContain('.spec.containers[?(@.name=="worker")]');
    expect(oom.command).toContain('.resources.limits.memory');
    const endpoints = findingCommands({ kind: 'Service', name: 'payments', namespace: 'demo' }, { text: 'No endpoints' })[1];
    expect(endpoints.command).toBe('kubectl -n demo get endpointslices -l kubernetes.io/service-name=payments -o wide');
  });
  it('does not guess a container or interpolate an untrusted name', () => {
    expect(findingCommands(pod, { text: 'CrashLoopBackOff' }).some(s => s.command.includes(' logs '))).toBe(false);
    expect(findingCommands({ ...pod, name: 'api; echo' }, { text: 'Pending' })).toEqual([]);
  });
});

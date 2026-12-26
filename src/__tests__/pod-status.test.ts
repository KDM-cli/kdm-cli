import { describe, expect, it } from 'vitest';
import { podRestarts, podStatus, statusTone } from '../kubernetes/pod-status';

const pod = (status: object, spec: object = {}, metadata: object = {}) => ({ metadata, spec, status }) as never;
const running = { running: {} };

describe('podStatus', () => {
  it.each([
    ['CrashLoopBackOff', { phase: 'Running', containerStatuses: [{ name: 'a', state: { waiting: { reason: 'CrashLoopBackOff' } } }] }],
    ['ImagePullBackOff', { phase: 'Pending', containerStatuses: [{ name: 'a', state: { waiting: { reason: 'ImagePullBackOff' } } }] }],
    ['Error', { phase: 'Running', containerStatuses: [{ name: 'a', state: { terminated: { exitCode: 1, reason: 'Error' } } }] }],
    ['ExitCode:3', { phase: 'Failed', containerStatuses: [{ name: 'a', state: { terminated: { exitCode: 3 } } }] }],
    ['Evicted', { phase: 'Failed', reason: 'Evicted' }],
    ['Completed', { phase: 'Succeeded', containerStatuses: [{ name: 'a', state: { terminated: { exitCode: 0, reason: 'Completed' } } }] }],
    ['NotReady', { phase: 'Running', containerStatuses: [{ name: 'a', ready: false, state: running }] }],
    ['Running', { phase: 'Running', containerStatuses: [{ name: 'a', ready: true, state: running }] }],
    ['SchedulingGated', { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'SchedulingGated' }] }],
    ['Pending', { phase: 'Pending' }],
    ['Unknown', {}],
  ])('reports %s', (expected, status) => expect(podStatus(pod(status))).toBe(expected));

  it('reports init container progress and failures', () => {
    const spec = { initContainers: [{ name: 'proxy', restartPolicy: 'Always' }, { name: 'migrate' }] };
    const status = (state: object) => ({ phase: 'Pending', initContainerStatuses: [
      { name: 'proxy', started: true, restartCount: 1, state: running }, { name: 'migrate', restartCount: 2, state },
    ], containerStatuses: [{ name: 'app', restartCount: 0, state: { waiting: { reason: 'PodInitializing' } } }] });
    expect(podStatus(pod(status(running), spec))).toBe('Init:1/2');
    expect(podStatus(pod(status({ waiting: { reason: 'CrashLoopBackOff' } }), spec))).toBe('Init:CrashLoopBackOff');
    expect(podStatus(pod(status({ terminated: { exitCode: 1, reason: 'Error' } }), spec))).toBe('Init:Error');
    expect(podRestarts(pod(status(running), spec))).toBe(3);
  });

  it('reports deletion', () => {
    expect(podStatus(pod({ phase: 'Running' }, {}, { deletionTimestamp: new Date() }))).toBe('Terminating');
  });

  it('groups statuses for display', () => {
    expect(['Running', 'Completed', 'Init:0/1', 'NotReady', 'Init:Error', 'OOMKilled'].map(statusTone))
      .toEqual(['healthy', 'healthy', 'pending', 'pending', 'failing', 'failing']);
  });
});

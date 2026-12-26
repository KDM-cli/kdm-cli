import { beforeEach, expect, it, vi } from 'vitest';
import { PodAnalyzer } from '../analyzers/pod';
import { getRunningPods } from '../kubernetes/pods';
import { triggerAlert } from '../monitor/alerts';

const pod = {
  metadata: { name: 'etl-x', namespace: 'demo', uid: 'p1', ownerReferences: [{ kind: 'Job', name: 'etl', uid: 'j1', controller: true, apiVersion: 'batch/v1' }] },
  status: { phase: 'Failed', containerStatuses: [{ name: 'main', state: { terminated: { exitCode: 1, reason: 'Error' } } }] },
};
const jobs = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../kubernetes/resources', async original => ({
  ...await original<object>(), listPods: async () => [pod], listJobs: jobs.read,
}));
vi.mock('../kubernetes/client', async original => ({
  ...await original<object>(),
  getK8sApi: () => ({ listPodForAllNamespaces: async () => ({ items: [pod] }) }),
  getBatchApi: () => ({ listJobForAllNamespaces: async () => ({ items: await jobs.read() }) }),
}));
vi.mock('../monitor/alerts', () => ({ triggerAlert: vi.fn() }));

const job = (type: string) => ({ metadata: { name: 'etl', uid: 'j1' }, status: { conditions: [{ type, status: 'True' }] } });
beforeEach(() => vi.clearAllMocks());

it('ignores the failed attempt of a Job that later succeeded', async () => {
  jobs.read.mockResolvedValue([job('Complete')]);
  expect(await PodAnalyzer.analyze({ namespace: 'demo' })).toEqual([]);
  await getRunningPods();
  expect(triggerAlert).not.toHaveBeenCalled();
});

it.each([
  ['the Job failed', () => jobs.read.mockResolvedValue([job('Failed')])],
  ['the Job cannot be read', () => jobs.read.mockRejectedValue(new Error('forbidden'))],
])('still reports the Pod when %s', async (_, arrange) => {
  arrange();
  const reportReadError = vi.fn();
  expect(await PodAnalyzer.analyze({ namespace: 'demo', reportReadError })).toHaveLength(1);
  await getRunningPods();
  expect(triggerAlert).toHaveBeenCalledOnce();
});

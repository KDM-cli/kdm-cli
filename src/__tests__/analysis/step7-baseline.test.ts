import { setTimeout as delay } from 'node:timers/promises';
import { KubeConfig } from '@kubernetes/client-node';
import { afterEach, expect, it, vi } from 'vitest';
import { scan } from '../../analysis/scan';
import { resolveRequest } from '../../analysis/request';
import { registry } from '../../analyzers';
import { transportSignal } from '../../kubernetes/deadline';

vi.mock('../../config/store', () => ({ getConfig: () => ({ activeFilters: ['Job'] }) }));
afterEach(() => vi.restoreAllMocks());

it('opts into the 14 core checks without replacing persisted or explicit selection', () => {
  expect(resolveRequest({}).filters).toEqual(['Job']);
  const core = resolveRequest({ profile: 'k8sgpt-core' }).filters;
  expect(core).toHaveLength(14);
  expect(core).toContain('MutatingWebhookConfiguration');
  expect(resolveRequest({ profile: 'default' }).filters).toEqual(registry.defaults());
  expect(resolveRequest({ profile: 'k8sgpt-core', filters: ['Pod'] }).filters).toEqual(['Pod']);
  expect(resolveRequest({ profile: 'k8sgpt-core', targetResource: 'pod/test' }).filters).toEqual(['Pod']);
  expect(resolveRequest({}).filters).toEqual(['Job']);
});

it('measures bounded collection and transport cleanup on a deterministic SDK fixture', async () => {
  vi.spyOn(KubeConfig.prototype, 'loadFromDefault').mockImplementation(function (this: KubeConfig) {
    this.loadFromOptions({ clusters: [{ name: 'test', server: 'https://fixture.invalid' }], users: [{ name: 'test' }],
      contexts: [{ name: 'test', cluster: 'test', user: 'test' }], currentContext: 'test' });
  });
  const pod = { metadata: { name: 'worker', uid: 'p', namespace: 'ns' }, spec: { containers: [{ name: 'app' }] },
    status: { phase: 'Failed' } };
  const controller = new AbortController();
  let active = 0, peak = 0, requests = 0;
  let cancelNext = false;
  const wire = async <T>(value: T) => {
    requests++;
    peak = Math.max(peak, ++active);
    if (cancelNext) queueMicrotask(() => controller.abort());
    try {
      await delay(4, undefined, { signal: transportSignal.getStore() });
      return value;
    } finally { active--; }
  };
  const readLog = vi.fn(() => wire('x'.repeat(1024) + ' ERROR fixture'));
  vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockReturnValue({
    getAPIResources: () => wire({ groupVersion: 'v1', resources: [
      { kind: 'Pod', name: 'pods', namespaced: true }, { kind: 'Pod', name: 'pods/log', namespaced: true },
      { kind: 'Event', name: 'events', namespaced: true },
    ] }),
    listNamespacedPod: () => wire({ items: [pod] }), listNamespacedEvent: () => wire({ items: [] }),
    readNamespacedPodLog: readLog,
  } as never);
  const options = { filters: ['Pod', 'Events', 'Logs'], namespace: 'ns', maxConcurrency: 2,
    maxApiRequests: 10, maxLogBytes: 128, maxEvidenceBytes: 16384, signal: controller.signal };
  const start = performance.now();
  const { output } = await scan(options);
  const elapsedMs = performance.now() - start;
  const evidenceBytes = Buffer.byteLength(JSON.stringify(output.evidence));
  expect(output.coverage?.status).toBe('partial');
  expect(readLog).toHaveBeenCalledWith(expect.objectContaining({ limitBytes: 128 }));
  expect(output.evidence?.find(item => item.source.collector === 'log')?.value?.bytes).toBe(128);
  expect(peak).toBeLessThanOrEqual(2);
  expect(requests).toBeLessThanOrEqual(10);
  expect(evidenceBytes).toBeLessThanOrEqual(options.maxEvidenceBytes);
  const completedRequests = requests;
  cancelNext = true;
  const cancelStart = performance.now();
  const cancelled = await scan(options);
  await delay(0);
  expect(cancelled.output.coverage?.status).toBe('cancelled');
  expect(active).toBe(0);
  console.info('Step 7 fixture:', { requests: completedRequests, peak, evidenceBytes, logBytes: 128,
    elapsedMs: Math.round(elapsedMs), cancellationMs: Math.round(performance.now() - cancelStart),
    cancelledRequests: requests - completedRequests, activeAfterCancel: active });
});

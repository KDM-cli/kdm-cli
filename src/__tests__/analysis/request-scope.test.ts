import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Command } from 'commander';
import { KubeConfig } from '@kubernetes/client-node';
import { runAnalysis } from '../../analysis/analysis';
import { scan } from '../../analysis/scan';
import { executeFix } from '../../analysis/fix';
import { canonicalFilter } from '../../analysis/request';
import { registry } from '../../analyzers';
import { createCustomAnalyzer } from '../../analyzers/custom';
import { KEDAAnalyzer } from '../../integrations/integrations';
import { getK8sApi } from '../../kubernetes/client';
import { registerAnalyzeCommand } from '../../commands/analyze';
import { handleAnalyze } from '../../server/server';
import { createMCPTools } from '../../server/mcp';

const settings = vi.hoisted(() => ({ kubernetes: { kubeconfig: '', namespace: 'demo' as string | undefined }, multi_agent: true }));
vi.mock('../../config/store', async original => ({
  ...await original(), getConfig: () => settings,
  getAIConfig: () => { throw new Error('Unexpected provider lookup'); },
}));
vi.mock('../../analysis/probes', () => ({
  checkCouncilDependencies: vi.fn(() => { throw new Error('Unexpected council probe'); }),
  resolveOllamaBaseUrl: vi.fn(() => { throw new Error('Unexpected Ollama lookup'); }),
  isOllamaAvailable: vi.fn(),
}));

const dir = mkdtempSync(join(tmpdir(), 'kdm-scope-'));
function config(file: string) {
  const path = join(dir, file);
  const names = ['east', 'west'];
  writeFileSync(path, JSON.stringify({
    apiVersion: 'v1', kind: 'Config', 'current-context': 'east',
    clusters: names.map(name => ({ name, cluster: { server: 'https://' + file + '-' + name + '.invalid' } })),
    contexts: names.map(name => ({ name, context: { cluster: name, user: 'test' } })),
    users: [{ name: 'test', user: {} }],
  }));
  return path;
}
const first = config('one');
const second = config('two');
const pod = (name: string) => ({
  metadata: { name, namespace: 'demo', uid: name }, status: { phase: 'Failed' },
});
const root = {
  apiVersion: 'apps/v1', metadata: { name: 'checkout', namespace: 'demo', uid: 'new' },
  spec: { replicas: 2 }, status: { availableReplicas: 0 },
};
const calls: string[] = [];
const discovery = ({ group, version }: { group?: string; version?: string } = {}) => ({
  groupVersion: group ? group + '/' + version : 'v1',
  resources: Object.entries({ pods: 'Pod', 'pods/log': 'Pod', deployments: 'Deployment', replicasets: 'ReplicaSet',
    services: 'Service', endpoints: 'Endpoints', namespaces: 'Namespace', persistentvolumeclaims: 'PersistentVolumeClaim',
    storageclasses: 'StorageClass', scaledobjects: 'ScaledObject', nodes: 'Node', events: 'Event', rolebindings:'RoleBinding',
  }).map(([name, kind]) => ({ name, kind, namespaced: !['Namespace', 'Node', 'StorageClass'].includes(kind) })),
});
const api = {
  getAPIResources: vi.fn(), listNamespacedEvent: vi.fn(),
  listPodForAllNamespaces: vi.fn(), listNamespacedDeployment: vi.fn(), listNamespacedReplicaSet: vi.fn(), listNamespacedPod: vi.fn(),
  listNamespacedCustomObject: vi.fn(), readNamespacedPodLog: vi.fn(), readNamespace: vi.fn(),
  deleteNamespacedPod: vi.fn(), listNamespacedService: vi.fn(), readNamespacedEndpoints: vi.fn(),
  listNamespacedPersistentVolumeClaim: vi.fn(), listStorageClass: vi.fn(),
};
const options = { filters: ['Pod'] };
beforeEach(() => {
  settings.kubernetes.namespace = 'demo';
  settings.kubernetes.kubeconfig = first;
  calls.length = 0;
  vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockImplementation(function (this: KubeConfig) {
    const server = this.getCurrentCluster()!.server;
    calls.push(server);
    return { ...api, server } as never;
  });
  api.getAPIResources.mockImplementation(discovery);
  api.listNamespacedEvent.mockResolvedValue({items:[]});
  api.listNamespacedCustomObject.mockResolvedValue({items:[]});
  api.listNamespacedDeployment.mockResolvedValue({ items: [root] });
  api.listNamespacedReplicaSet.mockResolvedValue({ items: [] });
  api.listNamespacedPod.mockResolvedValue({ items: [pod('worker')] });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  process.exitCode = undefined;
});
afterAll(() => {
  registry.unregister(KEDAAnalyzer.name);
  rmSync(dir, { recursive: true, force: true });
});

describe('step 2 live analysis boundaries', () => {
  it('rejects ambiguous target matches', async () => {
    settings.kubernetes.namespace = undefined;
    api.listPodForAllNamespaces.mockResolvedValue({ items: ['a', 'b'].map(namespace => ({
      metadata: { name: 'worker', namespace },
    })) });
    const result = await runAnalysis({ targetResource: 'pod/worker' });
    expect(result.errors.join()).toContain('Ambiguous');
  });

  it('isolates concurrent contexts and separate files with the same context name', async () => {
    const runs = await Promise.all([
      scan(options), scan({ ...options, kubecontext: 'west' }), scan({ ...options, kubeconfig: second }),
    ]);
    expect(new Set(runs.map(r => r.request?.scope.clusterId)).size).toBe(3);
    expect(calls.sort()).toEqual(['https://one-east.invalid', 'https://one-west.invalid', 'https://two-east.invalid']);
    expect(runs.every(r => r.output.coverage?.status === 'complete')).toBe(true);
  });

  it('rechecks cached getter options and recovers from an invalid context', () => {
    const east = getK8sApi({ kubeconfig: first });
    const west = getK8sApi({ kubeconfig: first, kubecontext: 'west' });
    expect(west).not.toBe(east);
    expect(() => getK8sApi({ kubeconfig: first, kubecontext: 'absent' })).toThrow('context');
    expect(getK8sApi({ kubeconfig: first, kubecontext: 'west' })).toBe(west);
    expect(getK8sApi({ kubeconfig: second, kubecontext: 'west' })).not.toBe(west);
  });

  it.each([['sts', 'StatefulSet'], ['statefulsets', 'StatefulSet'], ['hpa', 'HorizontalPodAutoscaler'],
    ['Log', 'Logs'], ['HTTPRoute', 'HTTPRoute']])('resolves %s', (alias, kind) => {
    expect(canonicalFilter(alias)).toBe(kind);
  });

  it('pushes the root selector down once and follows only the matching UID chain', async () => {
    const rs = (uid: string, owner: string) => ({ metadata: { name: uid, namespace: 'demo', uid,
      ownerReferences: [{ kind: 'Deployment', uid: owner }] } });
    api.listNamespacedReplicaSet.mockResolvedValue({ items: [rs('live', 'new'), rs('stale', 'old')] });
    api.listNamespacedPod.mockResolvedValue({ items: ['live', 'stale'].map(uid => ({
      ...pod(uid), metadata: { ...pod(uid).metadata, ownerReferences: [{ kind: 'ReplicaSet', uid }] },
    })) });
    const { output, request } = await scan({ targetResource: 'deploy/checkout', labelSelector: 'app=api' });
    expect(request?.target?.uid).toBe('new');
    expect(api.listNamespacedDeployment).toHaveBeenCalledExactlyOnceWith({
      limit: 500, namespace: 'demo', fieldSelector: 'metadata.name=checkout', labelSelector: 'app=api',
    });
    expect(api.listNamespacedPod).toHaveBeenCalledExactlyOnceWith({ limit: 500, namespace: 'demo', labelSelector: undefined });
    expect(output.results.map(r => r.name)).toContain('live');
    expect(output.results.map(r => r.name)).not.toContain('stale');
    const child = output.findings!.find(f => f.subject.kind === 'Pod')!;
    expect(child.relatedResources.map(ref => ref.kind).sort()).toEqual(['Deployment', 'ReplicaSet']);
    expect(output.coverage?.status).toBe('complete');
  });

  it('keeps the root identity when a list omits item apiVersion and reads Service dependencies separately', async () => {
    api.listNamespacedService.mockResolvedValue({ items: [{
      metadata: { namespace: 'demo', name: 'api' }, spec: { selector: { component: 'worker' } },
    }] });
    api.readNamespacedEndpoints.mockRejectedValue({ code: 403 });
    const result = await runAnalysis({ targetResource: 'svc/api', labelSelector: 'tier=frontend' });
    expect(result.target).toMatchObject({ kind: 'Service', apiVersion: 'v1', name: 'api' });
    expect(api.listNamespacedPod).toHaveBeenCalledWith({ limit: 500, namespace: 'demo', labelSelector: undefined });
    expect(result.coverage?.status).toBe('partial');
    expect(result.errors.join()).toContain('Forbidden');
    expect(result.results[0].name).toBe('api');
  });

  it('does not apply a PVC selector to its referenced StorageClass', async () => {
    api.listNamespacedPersistentVolumeClaim.mockResolvedValue({ items: [{
      metadata: { name: 'data', namespace: 'demo' }, spec: { storageClassName: 'fast' },
    }] });
    api.listStorageClass.mockResolvedValue({ items: [{ metadata: { name: 'fast' }, provisioner: 'fixture' }] });
    const result = await runAnalysis({ filters: ['Storage'], labelSelector: 'app=db' });
    expect(api.listStorageClass).toHaveBeenCalledWith({ limit: 500, labelSelector: undefined });
    expect(result.status).toBe('OK');
  });

  it('classifies a failed custom analyzer as a scan error without inventing a workload failure', async () => {
    const name = 'UnconfiguredFixture';
    registry.register(createCustomAnalyzer({ name }));
    try {
      const result = await runAnalysis({ filters: [name] });
      expect(result).toMatchObject({ problems: 0, coverage: { status: 'failed' } });
    } finally {
      registry.unregister(name);
    }
  });

  it('keeps root findings when descendant reads are forbidden', async () => {
    api.listNamespacedReplicaSet.mockRejectedValue({ code: 403 });
    const result = await runAnalysis({ targetResource: 'deploy/checkout' });
    expect(result.results[0].name).toBe('checkout');
    expect(result.coverage?.status).toBe('partial');
    expect(result.errors.join()).toContain('Forbidden');
  });

  it('stops before dependency reads for a missing target', async () => {
    const result = await runAnalysis({ targetResource: 'deployment/missing' });
    expect(result.coverage?.status).toBe('failed');
    expect(result.errors.join()).toContain('NotFound');
    expect(api.listNamespacedReplicaSet).not.toHaveBeenCalled();
  });

  it('distinguishes an empty existing namespace from a missing one', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [] });
    api.readNamespace.mockRejectedValueOnce({ code: 404 }).mockResolvedValueOnce({});
    expect((await runAnalysis(options)).coverage?.status).toBe('failed');
    expect((await runAnalysis(options)).status).toBe('OK');
  });

  it('retains successful logs when a second container and an integration are forbidden', async () => {
    registry.register(KEDAAnalyzer);
    api.listNamespacedPod.mockResolvedValue({ items: [{ ...pod('worker'), spec: {
      containers: [{ name: 'one' }, { name: 'two' }],
    } }] });
    api.readNamespacedPodLog.mockResolvedValueOnce('ERROR connection lost').mockRejectedValueOnce({ code: 403 });
    api.listNamespacedCustomObject.mockRejectedValue({ code: 403 });
    const result = await runAnalysis({ filters: ['log', 'KEDA'] });
    expect(result.results[0].errors[0].text).toContain('connection lost');
    expect(result.coverage?.status).toBe('partial');
    expect(result.errors.filter(e => e.includes('Forbidden'))).toHaveLength(2);
  });

  it('cancels a pending read and skips queued checks without reporting health', async () => {
    const controller = new AbortController();
    api.listNamespacedPod.mockImplementation(() => {
      controller.abort();
      return new Promise(() => {});
    });
    const result = await runAnalysis({ filters: ['Pod', 'Deployment'], maxConcurrency: 1, signal: controller.signal });
    expect(result.coverage?.status).toBe('cancelled');
    expect(result.evidence?.some(e => e.outcome === 'cancelled')).toBe(true);
    expect(result.status).toBe('ProblemDetected');
    expect(api.listNamespacedDeployment).not.toHaveBeenCalled();
  });

  it('returns a failed scan on deadline instead of waiting indefinitely', async () => {
    api.listNamespacedPod.mockImplementation(() => new Promise(() => {}));
    const result = await runAnalysis({ ...options, scanTimeoutMs: 30 });
    expect(result.coverage?.status).toBe('failed');
    expect(result.errors).toContain('Scan timed out');
  });

  it('runs Commander through the service and emits one incomplete JSON report with nonzero exit', async () => {
    api.listNamespacedPod.mockRejectedValue({ code: 403 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const program = new Command();
    registerAnalyzeCommand(program);
    await program.parseAsync(['node', 'kdm', 'analyze', '-f', 'po', '-o', 'json']);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      mode: 'scan', problems: 0, status: 'ProblemDetected', coverage: { status: 'failed' },
    });
    expect(process.exitCode).toBe(1);
  });

  it('propagates coverage through the HTTP handler and MCP health without opening sockets', async () => {
    api.listNamespacedPod.mockRejectedValue({ code: 403 });
    const response = { writeHead: vi.fn(), end: vi.fn() };
    await handleAnalyze(Readable.from([JSON.stringify(options)]), response, { port: 0 });
    expect(JSON.parse(response.end.mock.calls[0][0]).coverage.status).toBe('failed');
    const health = createMCPTools().find(t => t.name === 'get_cluster_health')!;
    const result = await health.handler({});
    expect(result).toMatchObject({ status: 'ProblemDetected', coverage: { status: 'partial' } });
  });

  it('cannot translate a generic Pod suggestion into a deletion', async () => {
    const result = await executeFix({ id: 'example', kind: 'Pod', resourceName: 'worker',
      title: 'Increase memory', description: 'Review limits' });
    expect(result.success).toBe(false);
    expect(api.deleteNamespacedPod).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});

describe('step 3 shared scan reads', () => {
  it('shares paginated Pods across checks, counts both consumers and starts fresh on the next scan', async () => {
    api.listNamespacedPod.mockImplementation(({ _continue }) => _continue
      ? { items: [pod('second')] }
      : { items: [pod('first')], metadata: { _continue: 'next' } });
    const { output, request } = await scan({ filters: ['po', 'Security'], maxApiRequests: 7 });
    expect(request?.budgets.maxApiRequests).toBe(7);
    expect(output.coverage?.status).toBe('complete');
    expect(output.coverage?.checks.map(c => c.checkedResources)).toEqual([2, 2]);
    expect(api.listNamespacedPod).toHaveBeenCalledTimes(2);
    expect(api.listNamespacedPod.mock.calls[1][0]).toMatchObject({ limit: 500, _continue: 'next' });
    await scan(options);
    expect(api.listNamespacedPod).toHaveBeenCalledTimes(4);
  });

  it('retains earlier findings and marks each consumer limited when the page budget runs out', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [pod('first')], metadata: { _continue: 'more' } });
    const { output } = await scan({ filters: ['Pod', 'Security'], maxApiRequests: 2 });
    expect(output.results.map(r => r.name)).toContain('first');
    expect(output.coverage?.status).toBe('partial');
    expect(output.coverage?.checks.map(c => c.limitations.join())).toEqual([
      expect.stringContaining('budget exhausted'), expect.stringContaining('budget exhausted'),
    ]);
    expect(api.listNamespacedPod).toHaveBeenCalledTimes(1);
  });

  it('refuses to resolve a named target from an incomplete list', async () => {
    api.listNamespacedPod.mockResolvedValueOnce({ items: [pod('first')], metadata: { _continue: 'more' } })
      .mockRejectedValueOnce({ code: 403 });
    const { output } = await scan({ targetResource: 'pod/first' });
    expect(output.target).toBeUndefined();
    expect(output.coverage?.status).toBe('failed');
    expect(output.errors.join()).toContain('Forbidden');
  });

  it('follows raw custom object continuations even after an empty page', async () => {
    registry.register(KEDAAnalyzer);
    api.listNamespacedCustomObject.mockResolvedValueOnce({ items: [], metadata: { continue: 'next' } })
      .mockResolvedValueOnce({ items: [{ metadata: { name: 'sample' } }] });
    const { output } = await scan({ filters: ['KEDA'] });
    expect(api.listNamespacedCustomObject.mock.calls[1][0]).toMatchObject({ _continue: 'next', plural: 'scaledobjects' });
    expect(output.coverage?.checks[0].checkedResources).toBe(1);
    expect(output.coverage?.status).toBe('complete');
  });

  it('charges empty namespace verification to the same budget', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [] });
    const { output } = await scan({ ...options, maxApiRequests: 2 });
    expect(api.readNamespace).not.toHaveBeenCalled();
    expect(output.errors.join()).toContain('budget exhausted');
    expect(output.status).toBe('ProblemDetected');
  });

  it('does not diagnose an orphaned claim when StorageClass pages are missing', async () => {
    api.listNamespacedPersistentVolumeClaim.mockResolvedValue({ items: [{
      metadata: { name: 'data' }, spec: { storageClassName: 'later' },
    }] });
    api.listStorageClass.mockResolvedValueOnce({ items: [{ metadata: { name: 'other' } }], metadata: { _continue: 'next' } })
      .mockRejectedValueOnce({ code: 403 });
    const { output } = await scan({ filters: ['Storage'] });
    expect(output.results).toEqual([]);
    expect(output.errors.join()).toContain('Forbidden');
  });
});

describe('step 3 collection and attribution', () => {
  it.each([[403, 'forbidden'], [404, 'unsupported']])('distinguishes discovery HTTP %i', async (code, outcome) => {
    api.getAPIResources.mockRejectedValue({ code });
    const { output, report } = await scan(options);
    expect(output.coverage?.status).toBe('failed');
    expect(report?.evidence[0].outcome).toBe(outcome);
    expect(api.listNamespacedPod).not.toHaveBeenCalled();
  });

  it('rejects incompatible scope and unavailable versions before reading data', async () => {
    api.getAPIResources.mockResolvedValue({ groupVersion: 'v1', resources: [{ kind: 'Pod', name: 'pods', namespaced: false }] });
    expect((await scan(options)).output.coverage?.checks[0].outcome).toBe('unsupported');
    api.getAPIResources.mockResolvedValue({ groupVersion: 'v1', resources: [] });
    expect((await scan(options)).output.coverage?.checks[0].outcome).toBe('unsupported');
    expect(api.listNamespacedPod).not.toHaveBeenCalled();
  });

  it('uses a compatible served Gateway version and records it even without item type metadata', async () => {
    api.getAPIResources.mockRejectedValueOnce({ code: 404 }).mockResolvedValueOnce({
      groupVersion: 'gateway.networking.k8s.io/v1beta1',
      resources: [{ kind: 'Gateway', name: 'gateways', namespaced: true, verbs: ['list'] }],
    });
    api.listNamespacedCustomObject.mockResolvedValue({ items: [{ metadata: { name: 'gateway', namespace: 'demo' } }] });
    const { report } = await scan({ targetResource: 'gateway/gateway' });
    expect(api.listNamespacedCustomObject.mock.calls[0][0].version).toBe('v1beta1');
    expect(report?.request.target?.apiVersion).toBe('v1beta1');
    expect(report?.findings[0].subject).toMatchObject({ apiVersion: 'v1beta1', apiGroup: 'gateway.networking.k8s.io' });
  });

  it('charges discovery once and shares the original object observation across checks', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [{ ...pod('worker'),
      metadata: { ...pod('worker').metadata, resourceVersion: '74', annotations: { token: 'PRIVATE' } },
      spec: { containers: [{ name: 'app', env: [{ name: 'PASSWORD', value: 'PRIVATE' }] }] },
    }] });
    const { report } = await scan({ filters: ['Pod', 'Security'], labelSelector:'app=test', maxApiRequests: 3 });
    expect(api.getAPIResources).toHaveBeenCalledTimes(1);
    expect(report?.coverage.status).toBe('complete');
    const item = report!.evidence.find(e => e.subject.name === 'worker')!;
    expect(item).toMatchObject({ source: { resourceVersion: '74' }, value: { 'status.phase': 'Failed' },
      subject: { kind: 'Pod', uid: 'worker', namespace: 'demo', clusterId: report!.request.scope.clusterId } });
    expect(new Set(report!.findings.map(f => f.check.analyzerId))).toEqual(new Set(['Pod', 'Security']));
    expect(report!.findings.every(f => f.evidenceIds.includes(item.id))).toBe(true);
    expect(JSON.stringify(report)).not.toContain('PRIVATE');
  });

  it('distinguishes a verified empty list from a missing object', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [] });
    api.readNamespace.mockRejectedValue({ code: 404 });
    const { report } = await scan(options);
    expect(report?.evidence.map(e => e.outcome).sort()).toEqual(['empty', 'not_found']);
    expect(report?.coverage.status).toBe('failed');
  });

  it('releases the read slot after a timeout and preserves a successful check', async () => {
    api.listNamespacedPod.mockImplementation(() => new Promise(() => {}));
    const { report } = await scan({ filters: ['Pod', 'Deployment'], maxConcurrency: 1, readTimeoutMs: 20 });
    expect(report?.coverage.status).toBe('partial');
    expect(report?.evidence.some(e => e.outcome === 'timeout')).toBe(true);
    expect(report?.findings[0].subject.name).toBe('checkout');
  });

  it('bounds UTF-8 log tails, reports truncation and traces the actual Pod and container', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [{ ...pod('worker'), spec: { containers: [{ name: 'api' }] } }] });
    api.readNamespacedPodLog.mockResolvedValue('private prefix' + '🙂'.repeat(20) + '\nERROR token=PRIVATE');
    const { output, report } = await scan({ filters: ['Logs'], maxLogBytes: 32 });
    expect(api.readNamespacedPodLog.mock.calls[0][0]).toMatchObject({ limitBytes: 32, tailLines: 100 });
    expect(output.coverage?.status).toBe('partial');
    const log = report!.evidence.find(e => e.source.collector === 'log')!;
    expect(log.value?.bytes).toBeLessThanOrEqual(32);
    expect(log.value?.truncated).toBe(true);
    expect(report!.findings[0].subject).toMatchObject({ kind: 'Pod', uid: 'worker', container: 'api' });
    expect(report!.findings[0].evidenceIds).toContain(log.id);
    expect(JSON.stringify(output)).not.toContain('PRIVATE');
  });

  it('preserves earlier objects on cache exhaustion and never emits dangling references', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [pod('first'), { ...pod('huge'), extra: 'x'.repeat(6000) }] });
    const { report } = await scan({ ...options, maxEvidenceBytes: 4096 });
    expect(report?.coverage.status).toBe('partial');
    expect(report?.findings.map(f => f.subject.name)).toEqual(['first']);
    expect(report?.evidence.some(e => e.outcome === 'error')).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(report?.evidence))).toBeLessThanOrEqual(4096);
  });

  it('keeps the root when a parent is forbidden and never follows a replacement with the same name', async () => {
    api.listNamespacedPod.mockResolvedValue({ items: [{ ...pod('worker'), metadata: { ...pod('worker').metadata,
      ownerReferences: [{ kind: 'Deployment', name: 'checkout', uid: 'old' }] } }] });
    api.listNamespacedDeployment.mockRejectedValueOnce({ code: 403 });
    for (const expected of ['Forbidden', 'replaced']) {
      const { report } = await scan({ targetResource: 'pod/worker', labelSelector: 'app=worker' });
      expect(report?.coverage.status).toBe('partial');
      expect(report?.coverage.limitations.join()).toContain(expected);
      expect(report?.findings[0].relatedResources).toEqual([]);
    }
    expect(api.listNamespacedDeployment.mock.calls[0][0]).toMatchObject({
      namespace: 'demo', fieldSelector: 'metadata.name=checkout', labelSelector: undefined,
    });
  });

  it('excludes stale events and attributes warnings to the involved UID', async () => {
    api.listNamespacedEvent.mockResolvedValue({ items: ['worker', 'old'].map(uid => ({
      metadata: { name: 'event-' + uid, namespace: 'demo', uid: 'event-' + uid }, type: 'Warning', reason: uid,
      involvedObject: { kind: 'Pod', name: 'worker', namespace: 'demo', uid, apiVersion: 'v1' },
    })) });
    const { report } = await scan({ targetResource: 'pod/worker', filters: ['Events'] });
    const warnings = report!.findings.filter(f => f.check.analyzerId === 'Events');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].subject).toMatchObject({ kind: 'Pod', uid: 'worker' });
    expect(warnings[0].relatedResources[0]).toMatchObject({ kind: 'Event', uid: 'event-worker' });
  });
});

describe('step 3 incomplete dependencies', () => {
  it('keeps an independent Endpoints finding when Pod matching is denied', async () => {
    api.listNamespacedService.mockResolvedValue({ items: [{ metadata: { name: 'api', namespace: 'demo' },
      spec: { selector: { app: 'worker' } } }] });
    api.listNamespacedPod.mockRejectedValue({ code: 403 });
    api.readNamespacedEndpoints.mockResolvedValue({ metadata: { name: 'api', namespace: 'demo' }, subsets: [] });
    const { report } = await scan({ filters: ['Service'] });
    expect(report?.coverage.status).toBe('partial');
    expect(report?.findings.map(f => f.text)).toEqual(['Service has no ready endpoints']);
    const endpoint = report!.evidence.find(e => e.subject.kind === 'Endpoints')!;
    expect(report?.findings[0].evidenceIds).toContain(endpoint.id);
  });

  it('does not lose the original observation on a failed continuation', async () => {
    api.listNamespacedPod.mockResolvedValueOnce({ items: [pod('first')], metadata: { continue: 'next' } })
      .mockRejectedValueOnce({ code: 403 });
    const { report } = await scan(options);
    expect(report?.coverage.status).toBe('partial');
    expect(report?.evidence.filter(e=>e.subject.kind==='Pod').map(e => e.outcome).sort()).toEqual(['available', 'forbidden']);
    expect(report?.findings[0].evidenceIds).toContain(report!.evidence.find(e => e.outcome === 'available')!.id);
  });

  it('reports a missing log subresource without querying it', async () => {
    api.getAPIResources.mockResolvedValue({ groupVersion: 'v1', resources: [{ name: 'pods', kind: 'Pod', namespaced: true }] });
    api.listNamespacedPod.mockResolvedValue({ items: [{ ...pod('worker'), spec: { containers: [{ name: 'web' }] } }] });
    const { report } = await scan({ filters: ['Logs'] });
    expect(report?.coverage.status).toBe('partial');
    expect(report?.evidence.some(e => e.outcome === 'unsupported')).toBe(true);
    expect(api.readNamespacedPodLog).not.toHaveBeenCalled();
  });

  it('does not publish healthy coverage or invent evidence when the report budget is exhausted', async () => {
    api.getAPIResources.mockResolvedValue({ groupVersion: 'v1', resources: [{ name: 'pods', kind: 'Pod', namespaced: true }] });
    const { output } = await scan({ ...options, maxEvidenceBytes: 200 });
    expect(output.status).toBe('ProblemDetected');
    expect(output.errors.join()).toContain('byte limit');
    expect(output.findings).toEqual([]);
    expect(Buffer.byteLength(JSON.stringify(output.evidence))).toBeLessThanOrEqual(200);
  });
});

describe('Step 6 diagnostic sessions', () => {
  it('grounds restart questions in termination and event evidence without scanning until explicitly refreshed', async () => {
    const { DiagnosticSession } = await import('../../analysis/diagnostic-session');
    const factory = await import('../../ai/factory');
    api.listNamespacedPod.mockResolvedValue({ items: [{ ...pod('worker'), status: { phase: 'Running',
      containerStatuses: [{ name: 'app', ready: true, restartCount: 4, lastState: { terminated: { reason: 'OOMKilled', exitCode: 137 } } }] } }] });
    api.listNamespacedEvent.mockResolvedValue({ items: [{ metadata: { name: 'warning', namespace: 'demo', uid: 'event' },
      type: 'Warning', reason: 'BackOff', message: 'Restarting worker', involvedObject: { kind: 'Pod', name: 'worker', namespace: 'demo', uid: 'worker' } }] });
    const opts = { targetResource: 'Pod/worker', filters: ['Pod', 'Events'], anonymize: true, backend: 'noop' };
    const first = await runAnalysis(opts);
    const event = first.findings!.find(f => f.check.analyzerId === 'Events')!;
    const termination = first.findings!.find(f => f.text.includes('OOMKilled'))!;
    expect(event).toBeDefined();
    expect(termination).toBeDefined();
    const completion = vi.fn().mockResolvedValue('OOMKilled [' + termination.evidenceIds[0] + ']. BackOff [' + event.evidenceIds[0] + '].');
    vi.spyOn(factory, 'createAIClient').mockResolvedValue({ getCompletion: completion } as never);
    const session = new DiagnosticSession(first, opts);
    const reads = api.listNamespacedPod.mock.calls.length;
    const answer = await session.ask('Why did worker restart?', new AbortController().signal);
    expect(answer).toContain(termination.evidenceIds[0]);
    expect(answer).toContain(event.evidenceIds[0]);
    expect(completion.mock.calls[0][0]).not.toContain('worker');
    expect(completion.mock.calls[0][0]).toContain('OOMKilled');
    expect(api.listNamespacedPod).toHaveBeenCalledTimes(reads);
    const refreshed = await session.tool(true).execute({});
    expect(refreshed.version).toBe(2);
    expect(refreshed.analysisId).not.toBe(first.analysisId);
    expect(api.listNamespacedPod.mock.calls.length).toBeGreaterThan(reads);
    expect(completion).toHaveBeenCalledTimes(1);
  });

  it('rejects scope, custom filters, mutation, mode and budget overrides before any reads', async () => {
    const { DiagnosticSession } = await import('../../analysis/diagnostic-session');
    const opts = { targetResource: 'Pod/worker', filters: ['Pod'] };
    const session = new DiagnosticSession(await runAnalysis(opts), opts);
    const reads = api.getAPIResources.mock.calls.length;
    for (const args of [{ namespace: 'other' }, { kubecontext: 'west' }, { filters: ['Custom'] }, { targetResource: 'Pod/other' },
      { command: 'delete' }, { explain: true }, { maxApiRequests: 1000 }]) {
      await expect(session.tool(true).execute(args as never)).rejects.toThrow();
    }
    expect(api.getAPIResources).toHaveBeenCalledTimes(reads);
    expect(session.version).toBe(1);
  });

  it('blocks changed cluster identity before issuing a Kubernetes request', async () => {
    const { DiagnosticSession } = await import('../../analysis/diagnostic-session');
    const configPath = config('pinned');
    const opts = { ...options, kubeconfig: configPath };
    const session = new DiagnosticSession(await runAnalysis(opts), opts);
    const reads = api.getAPIResources.mock.calls.length;
    const { readFileSync } = await import('node:fs');
    writeFileSync(configPath, readFileSync(configPath, 'utf8').replace('pinned-east.invalid', 'replacement.invalid'));
    await expect(session.tool(true).execute({})).rejects.toThrow('original cluster');
    expect(api.getAPIResources).toHaveBeenCalledTimes(reads);
    expect(session.version).toBe(1);
  });

  it('returns equivalent named findings and coverage through HTTP and MCP', async () => {
    const opts = { targetResource: 'Pod/worker', namespace: 'demo', filters: ['Pod'] };
    const expected = await runAnalysis(opts);
    const response = { writeHead: vi.fn(), end: vi.fn() };
    await handleAnalyze(Readable.from([JSON.stringify(opts)]), response, { port: 0 });
    const mcp = await createMCPTools().find(tool => tool.name === 'analyze_cluster')!.handler(opts);
    for (const report of [JSON.parse(response.end.mock.calls[0][0]), mcp]) {
      expect(report.findings).toEqual(expected.findings);
      expect(report.coverage.status).toBe(expected.coverage?.status);
      expect(report.target).toEqual(expected.target);
    }
  });
});

it('allows native diagnostic tools to retrieve observations without refreshing or invoking another provider', async () => {
  const { DiagnosticSession } = await import('../../analysis/diagnostic-session');
  const factory = await import('../../ai/factory');
  const opts = { ...options, backend: 'noop' };
  const first = await runAnalysis(opts);
  const session = new DiagnosticSession(first, opts);
  const count = api.listNamespacedPod.mock.calls.length;
  const createSession = vi.fn(config => ({
    async sendMessage() {
      expect(config.tools[0].functionDeclarations.map((tool: any) => tool.name)).toEqual(['run_analyzers']);
      await expect(config.toolHandler('run_analyzers', { refresh: true })).rejects.toThrow();
      const response = await config.toolHandler('run_analyzers', { filters: ['Pod'] });
      const data = JSON.parse(response.report);
      return { text: 'Observed failure [' + data.evidence[0].id + ']' };
    },
  }));
  const create = vi.spyOn(factory, 'createAIClient').mockResolvedValue({ createSession } as never);
  const answer = await session.ask('What failed?', new AbortController().signal);
  expect(answer).toContain(first.findings![0].evidenceIds[0]);
  expect(create).toHaveBeenCalledTimes(1);
  expect(api.listNamespacedPod).toHaveBeenCalledTimes(count);
});

it('rejects interactive JSON and non-TTY sessions before invoking Kubernetes', async () => {
  const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
  try {
    for (const args of [['--output', 'json', '--explain'], [], ['--explain']]) {
      const program = new Command();
      registerAnalyzeCommand(program);
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await program.parseAsync(['node', 'kdm', 'analyze', '--interactive', ...args]);
      expect(process.exitCode).toBe(1);
      expect(api.getAPIResources).not.toHaveBeenCalled();
    }
  } finally {
    if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
  }
});

it('cancels a pending follow-up and closes the provider without issuing new scans', async () => {
  const { DiagnosticSession } = await import('../../analysis/diagnostic-session');
  const factory = await import('../../ai/factory');
  const session = new DiagnosticSession(await runAnalysis(options), options);
  const controller = new AbortController();
  const close = vi.fn();
  const getCompletion = vi.fn(() => new Promise<string>(() => controller.abort()));
  vi.spyOn(factory, 'createAIClient').mockResolvedValue({ getCompletion, close } as never);
  const reads = api.listNamespacedPod.mock.calls.length;
  await expect(session.ask('Why?', controller.signal)).rejects.toThrow();
  expect(close).toHaveBeenCalledOnce();
  expect(api.listNamespacedPod).toHaveBeenCalledTimes(reads);
});

it('cancels a Copilot rescan mid-read and keeps the previous report', async () => {
  const { answerPrompt } = await import('../../agent/copilot');
  const { DiagnosticSession } = await import('../../analysis/diagnostic-session');
  const report = await runAnalysis(options);
  const session = new DiagnosticSession(report, options);
  const controller = new AbortController();
  api.listNamespacedPod.mockImplementationOnce(() => {
    controller.abort();
    return { items: [pod('replacement')] };
  });
  const context = { prompt: '/rescan', args: [], backend: 'ollama', options, retained: { current: session },
    signal: controller.signal, progress: vi.fn() };
  await expect(answerPrompt({ command: '/rescan', context })).rejects.toThrow(/abort/i);
  expect(session.report).toBe(report);
  await session.tool(true).execute({});
  expect(session.version).toBe(2);
});

it('enforces the per-scan request limit and the total explicit rescan allowance', async () => {
  const { DiagnosticSession } = await import('../../analysis/diagnostic-session');
  const session = new DiagnosticSession(await runAnalysis(options), { ...options, maxApiRequests: 1 });
  const reads = api.listNamespacedPod.mock.calls.length;
  for (let attempt = 0; attempt < 8; attempt++) {
    const next = await session.tool(true).execute({});
    expect(next.coverage).toBe('failed');
    expect(next.limitations.join()).toContain('budget');
  }
  await expect(session.tool(true).execute({})).rejects.toThrow('budget');
  expect(api.listNamespacedPod).toHaveBeenCalledTimes(reads);
});

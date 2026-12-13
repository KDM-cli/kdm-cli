import { describe, expect, it, vi } from 'vitest';
import { registry } from '../../analyzers';
import { builtInDescriptors } from '../../analyzers/descriptors';
import { KyvernoAnalyzer } from '../../integrations/integrations';
import { listResources, readOnce, RequestReads } from '../../kubernetes/reads';

describe('analyzer metadata', () => {
  it('covers every built-in and preserves default and optional selection', () => {
    const descriptors = registry.list().filter(a => registry.isBuiltIn(a.name)).map(a => registry.describe(a.name));
    expect(descriptors.map(d => d.name)).toEqual([...builtInDescriptors.map(d => d.name), ...registry.profile('optional-crds'), ...registry.profile('integrations')]);
    expect(registry.defaults()).toEqual(['Pod', 'Deployment', 'Service', 'PersistentVolumeClaim', 'Node']);
    expect(builtInDescriptors.filter(d => d.profiles.includes('k8sgpt-core'))).toHaveLength(14);
    for (const d of descriptors) {
      expect(d.subject?.apiVersion).toBeTruthy();
      for (const alias of d.aliases) expect(registry.canonical(alias.toUpperCase())).toBe(d.name);
      if (d.ownedChild) expect(registry.describe(d.ownedChild).readTarget).toBeTypeOf('function');
    }
    expect(registry.describe('Logs').dependencies[0]).toMatchObject({ kind: 'Pod', subresource: 'log' });
    expect(registry.describe('GatewayClass').subject?.scope).toBe('cluster');
    expect(KyvernoAnalyzer.descriptor?.subject).toEqual({ kind: 'ClusterPolicy', apiVersion: 'kyverno.io/v1', scope: 'cluster' });
    expect(registry.describe('UserCheck').subject).toBeUndefined();
  });
});

describe('request-local Kubernetes reads', () => {
  it('separates context, namespace and selectors while caching successful identical queries', async () => {
    const reads = new RequestReads(2, 6, new AbortController().signal);
    const load = vi.fn(async () => ({ items: [] }));
    for (const scope of [{}, {}, { kubecontext: 'other' }, { namespace: 'demo' },
      { labelSelector: 'app=test' }, { fieldSelector: 'metadata.name=test' }, { kubeconfig: 'other' }]) {
      await listResources({ reads, ...scope }, 'Pod', load);
    }
    expect(load).toHaveBeenCalledTimes(6);
  });

  it('rejects malformed or looping lists and permits retries', async () => {
    const reads = new RequestReads(1, 4, new AbortController().signal);
    const load = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ items: [], metadata: { continue: 'same' } })
      .mockResolvedValueOnce({ items: [], metadata: { continue: 'same' } }).mockResolvedValueOnce({ items: [] });
    await expect(listResources({ reads }, 'Pod', load)).rejects.toThrow('Invalid list');
    await expect(listResources({ reads }, 'Pod', load)).rejects.toThrow('Repeated continuation');
    await expect(listResources({ reads }, 'Pod', load)).resolves.toEqual([]);
  });

  it('shares individual reads and transfers one slot at a time', async () => {
    const reads = new RequestReads(1, 2, new AbortController().signal);
    let release!: () => void;
    const first = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const second = vi.fn(async () => 'second');
    const pending = [readOnce({ reads }, ['log', 'a'], first), readOnce({ reads }, ['log', 'a'], first),
      readOnce({ reads }, ['log', 'b'], second)];
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    release();
    await expect(Promise.all(pending)).resolves.toEqual([undefined, undefined, 'second']);
  });

  it('cancels queued reads immediately and discards late responses', async () => {
    const controller = new AbortController();
    const reads = new RequestReads(1, 2, controller.signal);
    let release!: () => void;
    const first = reads.issue(() => new Promise<void>(resolve => { release = resolve; }));
    const load = vi.fn(async () => 1);
    const queued = reads.issue(load);
    controller.abort(new Error('stop'));
    await expect(queued).rejects.toThrow('stop');
    release();
    await expect(first).rejects.toThrow('stop');
    expect(load).not.toHaveBeenCalled();
  });
});

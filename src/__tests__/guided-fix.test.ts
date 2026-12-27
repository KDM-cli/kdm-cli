import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KubernetesObjectApi } from '@kubernetes/client-node';
import { applyGuidedFix, fieldPatch, prepareGuidedFix, previewGuidedFix } from '../remediation/guided-fix';
import * as client from '../kubernetes/client';
import * as workload from '../remediation/workload-fix';

const service = () => ({ apiVersion: 'v1', kind: 'Service', metadata: { name: 'web', namespace: 'demo', uid: 'u1', resourceVersion: '5' },
  spec: { selector: { app: 'old' } } });
const pod = () => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name: 'web', namespace: 'demo', uid: 'u1', resourceVersion: '5' },
  spec: { containers: [{ name: 'app', image: 'a:1', env: [{ name: 'P', valueFrom: { secretKeyRef: { name: 'db', key: 'password' } } }] }] },
  status: { phase: 'Pending', containerStatuses: [{ name: 'app', ready: false, state: { waiting: { reason: 'CreateContainerConfigError' } } }] } });

describe('field patches', () => {
  it('changes only the named field', () => {
    expect(fieldPatch(service(), 'spec.selector.app=web')).toMatchObject({ body: { spec: { selector: { app: 'web' } } }, old: 'old', value: 'web' });
    const target = { apiVersion: 'apps/v1', kind: 'Deployment', spec: { template: { spec: { containers: [{ name: 'app', image: 'a:1' }] } } } };
    expect(fieldPatch(target, 'spec.template.spec.containers[app].image=a:2')).toMatchObject({
      body: { spec: { template: { spec: { containers: [{ name: 'app', image: 'a:2' }] } } } }, old: 'a:1' });
    expect(fieldPatch(service(), 'metadata.labels["app.kubernetes.io/name"]=1')).toMatchObject({ body: { metadata: { labels: { 'app.kubernetes.io/name': '1' } } } });
  });
  it.each(['junk', 'spec=1', 'status.phase=Running', 'metadata.name=x', 'metadata.ownerReferences=null', 'spec.__proto__.x=1',
    'spec..x=1', 'spec.selector.app=old', 'spec.ports[web]=1'])('refuses %s', input => {
    expect(() => fieldPatch(service(), input)).toThrow(workload.FixError);
  });
  it('refuses list items on custom resources, where a merge would replace the list', () => {
    expect(() => fieldPatch({ apiVersion: 'gateway.networking.k8s.io/v1', kind: 'Gateway', spec: {} }, 'spec.listeners[web].port=80')).toThrow(/List items/);
  });
});

describe('guided fix review', () => {
  let live: any;
  const api = { read: vi.fn(), patch: vi.fn(), create: vi.fn() };
  const options = {};
  async function draftFor(object: any) {
    live = object;
    const subject = { runtime: 'kubernetes', clusterId: 'c', apiGroup: '', apiVersion: 'v1', kind: object.kind, name: 'web', namespace: 'demo', uid: 'u1' };
    const output = { scope: { runtime: 'kubernetes', clusterId: 'c', context: 'local' }, findings: [{ id: 'f', subject }] } as never;
    return prepareGuidedFix(output, options, { findingId: 'f', text: 'Broken' }, AbortSignal.timeout(5000));
  }
  beforeEach(() => {
    vi.spyOn(workload, 'fixClient').mockReturnValue({ client: { clientSession: { signal: AbortSignal.timeout(5000) } }, config: {} } as never);
    vi.spyOn(KubernetesObjectApi, 'makeApiClient').mockReturnValue(api as never);
    api.read.mockImplementation(async ({ kind }) => { if (kind === 'Secret') throw { code: 404 }; return structuredClone(live); });
    api.patch.mockImplementation(async body => ({ ...structuredClone(live), spec: body.spec }));
    api.create.mockImplementation(async body => body);
  });
  afterEach(() => { vi.restoreAllMocks(); Object.values(api).forEach(m => m.mockReset()); });

  it('writes nothing until the exact previewed input is applied', async () => {
    const draft = await draftFor(service());
    await expect(applyGuidedFix(draft, 'spec.selector.app=web', vi.fn())).rejects.toThrow(/Preview/);
    await previewGuidedFix(draft, 'spec.selector.app=web');
    expect(api.patch.mock.calls[0][2]).toBe('All');
    await expect(applyGuidedFix(draft, 'spec.selector.app=other', vi.fn())).rejects.toThrow(/Preview/);
    expect(api.patch).toHaveBeenCalledTimes(1);
    await previewGuidedFix(draft, 'spec.selector.app=web');
    expect((await applyGuidedFix(draft, 'spec.selector.app=web', vi.fn())).verified).toBe(true);
    expect(api.patch.mock.calls[2][2]).toBeUndefined();
    expect(api.patch.mock.calls[2][0].metadata).toMatchObject({ uid: 'u1', resourceVersion: '5' });
  });

  it('refuses a resource that changed or was replaced after the preview', async () => {
    const draft = await draftFor(service());
    await previewGuidedFix(draft, 'spec.selector.app=web');
    live.spec.selector.app = 'someone-else';
    await expect(applyGuidedFix(draft, 'spec.selector.app=web', vi.fn())).rejects.toThrow(/changed/);
    live = { ...service(), metadata: { ...service().metadata, uid: 'u2' } };
    await expect(previewGuidedFix(draft, 'spec.selector.app=web')).rejects.toThrow(/replaced/);
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it('names the likely cause when the app exits, but not when Kubernetes already knows it', async () => {
    const read = vi.fn().mockResolvedValue('starting\nError: connect ECONNREFUSED 10.0.0.5:5432\n');
    vi.spyOn(client, 'getK8sApi').mockReturnValue({ readNamespacedPodLog: read } as never);
    const crashed = (terminated: object) => {
      const object: any = pod();
      // A missing Secret would be reported first.
      delete object.spec.containers[0].env;
      object.status.containerStatuses[0] = { name: 'app', ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated } };
      return draftFor(object);
    };
    const draft = await crashed({ reason: 'Error', exitCode: 1 });
    expect(draft.likely).toMatchObject({ label: 'dependency_unreachable' });
    expect(draft.suggested).toBe('');
    expect((await crashed({ reason: 'OOMKilled', exitCode: 137 })).likely).toBeUndefined();
    read.mockResolvedValue('bye\n');
    expect((await crashed({ reason: 'Error', exitCode: 1 })).likely).toBeUndefined();
  });

  it('refuses a dry run that Kubernetes accepted without changing anything', async () => {
    const draft = await draftFor(service());
    api.patch.mockImplementation(async () => structuredClone(live));
    await expect(previewGuidedFix(draft, 'spec.selectorz=1')).rejects.toThrow(/nothing would change/);
  });

  it('creates a missing Secret without showing its value', async () => {
    const draft = await draftFor(pod());
    expect(draft).toMatchObject({ secret: true, target: { kind: 'Pod' }, summary: expect.stringContaining('Secret/db') });
    const review = await previewGuidedFix(draft, 'hunter2');
    expect(review.value).not.toContain('hunter2');
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'Secret', stringData: { password: 'hunter2' } }), undefined, 'All');
    api.create.mockRejectedValue({ code: 422, body: { message: 'bad hunter2' } });
    const error = await previewGuidedFix(draft, 'hunter2').catch(e => e);
    expect(workload.fixMessage(error)).not.toContain('hunter2');
  });

  it('warns before recreating a standalone Pod and validates the copy first', async () => {
    const broken: any = pod();
    broken.spec = { nodeName: 'n1', containers: [{ name: 'app', image: 'a:1', resources: { limits: { memory: '32Mi' } } }] };
    broken.status.containerStatuses[0] = { name: 'app', ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { reason: 'OOMKilled', exitCode: 137 } } };
    const draft = await draftFor(broken);
    expect(draft).toMatchObject({ suggested: '64Mi', warning: expect.stringContaining('DELETE') });
    expect(await previewGuidedFix(draft, '64Mi')).toMatchObject({ destructive: true });
    const [copy, , dryRun] = api.create.mock.calls[0];
    expect(dryRun).toBe('All');
    expect(copy.spec.nodeName).toBeUndefined();
    expect(copy.spec.containers[0].resources.limits.memory).toBe('64Mi');
  });
});

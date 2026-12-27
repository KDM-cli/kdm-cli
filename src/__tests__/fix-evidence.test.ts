import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../kubernetes/client';
import { crashLogs, raisedFrom, rememberLimit } from '../remediation/evidence';

afterEach(() => vi.restoreAllMocks());
const pod = { name: 'web', namespace: 'demo' };
const container = (memory?: string, image = 'app:1') => ({ name: 'app', image, resources: { limits: memory ? { memory } : {} } });

describe('crash logs', () => {
  const read = vi.fn();
  const logs = (text: string, status: object = { name: 'app', state: { waiting: {} }, lastState: { terminated: { exitCode: 1 } } }) => {
    read.mockReset().mockResolvedValue(text);
    vi.spyOn(client, 'getK8sApi').mockReturnValue({ readNamespacedPodLog: read } as never);
    return crashLogs({}, pod, status as never);
  };
  it('reads the run that crashed', async () => {
    expect(await logs('one\n\ntwo\n')).toEqual({ logs: ['one', 'two'], lines: ['one', 'two'] });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ container: 'app', previous: true, tailLines: 100 }));
    await logs('x', { name: 'app', state: { terminated: { exitCode: 1 } } });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ previous: false }));
  });
  it('shows only the end but keeps earlier lines for finding the cause', async () => {
    const { logs: shown, lines } = await logs(Array.from({ length: 60 }, (_, i) => 'line ' + i).join('\n'));
    expect(shown).toEqual(['line 55', 'line 56', 'line 57', 'line 58', 'line 59']);
    expect(lines).toHaveLength(60);
  });
  it('removes terminal control sequences and shortens long lines', async () => {
    const { logs: [first, second] } = await logs('\x1b[31mred\x1b[0m\x1b]0;title\x07\x1b[2J end\r\n' + 'a'.repeat(500));
    expect(first).toBe('red end');
    expect(second).toHaveLength(201);
  });
  it('reads nothing for a container that never ran and tolerates a refused read', async () => {
    expect(await logs('x', { name: 'app', state: { waiting: {} } })).toEqual({ logs: [], lines: [] });
    expect(read).not.toHaveBeenCalled();
    vi.spyOn(client, 'getK8sApi').mockReturnValue({ readNamespacedPodLog: vi.fn().mockRejectedValue({ code: 403 }) } as never);
    expect(await crashLogs({}, pod, { name: 'app', state: { terminated: {} } } as never)).toEqual({ logs: [], lines: [] });
  });
});

describe('earlier memory limits', () => {
  const deployment = { kind: 'Deployment', metadata: { ...pod, uid: 'd1' } };
  const history = (...sets: [string, string, string?][]) => vi.spyOn(client, 'getAppsApi').mockReturnValue({
    listNamespacedReplicaSet: async () => ({ items: sets.map(([uid, memory, image]) => ({
      metadata: { ownerReferences: [{ uid, controller: true }] }, spec: { template: { spec: { containers: [container(memory, image)] } } } })) }),
  } as never);
  it('finds the closest lower limit in the history of the Deployment', async () => {
    history(['d1', '32Mi'], ['d1', '64Mi'], ['d1', '128Mi'], ['other', '100Mi']);
    expect(await raisedFrom({}, deployment, container('128Mi'))).toBe('64Mi');
  });
  it('ignores a lowered limit and a different image', async () => {
    history(['d1', '256Mi'], ['d1', '64Mi', 'app:0']);
    expect(await raisedFrom({}, deployment, container('128Mi'))).toBeUndefined();
  });
  it('carries the replaced limit on a recreated Pod', async () => {
    const metadata = { ...pod };
    rememberLimit(metadata, container('32Mi'));
    expect(await raisedFrom({}, { kind: 'Pod', metadata }, container('64Mi'))).toBe('32Mi');
    expect(await raisedFrom({}, { kind: 'Pod', metadata }, container('64Mi', 'app:2'))).toBeUndefined();
  });
  it.each(['junk', '[]', '{"app":{"image":"app:1","memory":"\\u001b[2J"}}', 'null'])('ignores the annotation %s', async value => {
    const metadata = { ...pod, annotations: { 'kdm-cli/previous-memory-limits': value } };
    expect(await raisedFrom({}, { kind: 'Pod', metadata }, container('64Mi'))).toBeUndefined();
  });
});

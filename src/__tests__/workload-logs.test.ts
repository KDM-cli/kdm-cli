import { beforeEach, expect, it, vi } from 'vitest';
import { decodeDockerLogs, readPodLogs } from '../ui/workload-logs';

const api = vi.hoisted(() => ({ readNamespacedPodLog: vi.fn(), readNamespacedPod: vi.fn() }));
vi.mock('../kubernetes/client', () => ({ getK8sApi: () => api }));
beforeEach(() => vi.resetAllMocks());

const frame = (stream: number, text: string) => {
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(Buffer.byteLength(text), 4);
  return Buffer.concat([header, Buffer.from(text)]);
};

it('removes Docker stream headers and leaves TTY output alone', () => {
  // A 300-byte payload puts non-zero bytes in the length field.
  const long = 'é'.repeat(150);
  expect(decodeDockerLogs(Buffer.concat([frame(1, 'one\n'), frame(2, long)]))).toBe('one\n' + long);
  expect(decodeDockerLogs(Buffer.from('plain tty output'))).toBe('plain tty output');
  expect(decodeDockerLogs('text')).toBe('text');
});

it('reads every container of a multi-container Pod in time order', async () => {
  api.readNamespacedPodLog.mockImplementation(async ({ container }) => {
    if (!container) throw { code: 400 };
    if (container === 'waiting') throw { code: 400 };
    return container === 'web' ? '2026-01-01T00:00:01Z first\n2026-01-01T00:00:03Z third\n' : '2026-01-01T00:00:02Z second\n';
  });
  api.readNamespacedPod.mockResolvedValue({ spec: { containers: [{ name: 'web' }, { name: 'side' }, { name: 'waiting' }] } });
  expect(await readPodLogs('p', 'ns', { tail: 10 })).toBe('[web] first\n[side] second\n[web] third');
  expect(await readPodLogs('p', 'ns', { tail: 1, timestamps: true })).toBe('2026-01-01T00:00:03Z [web] third');
});

it('keeps the original reason for a single container that has not started', async () => {
  const error = { code: 400, body: { message: 'container "app" is waiting to start' } };
  api.readNamespacedPodLog.mockRejectedValue(error);
  api.readNamespacedPod.mockResolvedValue({ spec: { containers: [{ name: 'app' }] } });
  await expect(readPodLogs('p', 'ns', { tail: 10 })).rejects.toBe(error);
});

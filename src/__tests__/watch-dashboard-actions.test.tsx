import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'ink';
import { Readable, Writable } from 'node:stream';
import { WatchDashboard } from '../ui/WatchDashboard';

const k8sApiMock = vi.hoisted(() => ({
  deleteNamespacedPod: vi.fn(async () => undefined),
  readNamespacedPodLog: vi.fn(async () => 'sample log'),
}));
const inspectDocker = vi.hoisted(() => vi.fn(async () => ({
  Name: '/redis', State: { Status: 'exited', ExitCode: 42 },
})));
const getCompletion = vi.hoisted(() => vi.fn(async () => 'Container exited with code 42'));
vi.mock('../ai/factory', () => ({ createAIClient: vi.fn(async () => ({ getCompletion })) }));
vi.mock('../docker/client', () => ({
  getDockerClient: () => ({ getContainer: () => ({ inspect: inspectDocker }) }),
}));

vi.mock('../kubernetes/pods', () => ({
  getRunningPods: vi.fn(async () => [{ name: 'api-pod', namespace: 'default', status: 'Running', restarts: 0, node: 'node-1' }]),
  getK8sClusterStats: vi.fn(async () => null),
}));
vi.mock('../docker/containers', () => ({
  getRunningContainers: vi.fn(async () => [{ id: 'abcdef', name: 'redis', image: 'redis', state: 'exited', status: 'Exited (42)' }]),
  getDockerSystemStats: vi.fn(async () => null),
  formatDockerBytes: vi.fn(() => '0 B'),
}));
vi.mock('../kubernetes/client', () => ({
  getK8sApi: vi.fn(() => k8sApiMock),
}));

class TestStdout extends Writable {
  output = '';
  isTTY = true;
  columns = 100;
  rows = 30;
  _write(chunk: any, _encoding: string, callback: (error?: Error | null) => void) {
    this.output += chunk.toString();
    callback();
  }
}
class TestStdin extends Readable {
  isTTY = true;
  setRawMode = vi.fn();
  setEncoding = vi.fn();
  ref = vi.fn();
  unref = vi.fn();
  _read() {}
  send(value: string) { this.push(Buffer.from(value)); }
}
const wait = () => new Promise((resolve) => setTimeout(resolve, 80));

describe('WatchDashboard actions', () => {
  let app: ReturnType<typeof render> | undefined;
  let stdin: TestStdin | undefined;

  afterEach(() => {
    app?.unmount();
    stdin?.push(null);
    app = undefined;
    stdin = undefined;
    vi.clearAllMocks();
  });

  it('confirms Pod deletion and lets b close the log snapshot', async () => {
    const stdout = new TestStdout();
    stdin = new TestStdin();
    k8sApiMock.deleteNamespacedPod.mockClear();
    k8sApiMock.readNamespacedPodLog.mockClear();
    app = render(<WatchDashboard />, { stdin: stdin as any, stdout: stdout as any, debug: true });
    await wait();

    stdin.send('r');
    await wait();
    expect(stdout.output).toContain('Press Y to confirm');
    expect(k8sApiMock.deleteNamespacedPod).not.toHaveBeenCalled();
    stdin.send('n');
    await wait();
    expect(k8sApiMock.deleteNamespacedPod).not.toHaveBeenCalled();

    stdin.send('r');
    await wait();
    stdin.send('y');
    await wait();
    expect(k8sApiMock.deleteNamespacedPod).toHaveBeenCalledWith({ name: 'api-pod', namespace: 'default' });

    stdin.send('l');
    await wait();
    expect(stdout.output).toContain('[SNAPSHOT]');
    expect(stdout.output).toContain('sample log');
    stdin.send('b');
    await wait();
    expect(stdout.output).toContain('KDM Split-Pane Monitoring Dashboard');

  });

  it('keeps Docker troubleshooting in Copilot and inspects the selected container', async () => {
    const stdout = new TestStdout();
    stdin = new TestStdin();
    app = render(<WatchDashboard />, { stdin: stdin as any, stdout: stdout as any, debug: true });
    await wait();
    stdin.send('\t');
    await wait();
    stdin.send('t');
    await wait();
    stdout.output = '';
    stdin.send('b');
    await wait();
    expect(stdout.output).toContain('KDM Copilot Shell');
    expect(stdout.output).not.toContain('KDM Split-Pane Monitoring Dashboard');
    // Clear the composer before invoking a diagnostic.
    stdin.send('\x7f');
    await wait();
    stdin.send('/analyze ');
    await wait();
    stdin.send('\r');
    await wait();
    expect(inspectDocker).toHaveBeenCalledOnce();
    expect(getCompletion).toHaveBeenCalledWith(expect.stringContaining('"exitCode":42'));
    expect(stdout.output).toContain('Container exited with code 42');
  });
});

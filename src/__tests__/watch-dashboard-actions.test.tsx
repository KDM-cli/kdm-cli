import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'ink';
import { Readable, Writable } from 'node:stream';
import { WatchDashboard } from '../ui/WatchDashboard';
import { CopilotShell } from '../ui/CopilotShell';
import { checkDockerConnection } from '../docker/client';
import { checkK8sConnection } from '../kubernetes/client';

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
  checkDockerConnection: vi.fn(async () => ({ connected: true, containerCount: 2 })),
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
  checkK8sConnection: vi.fn(async () => ({ connected: false, podCount: null })),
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

  it('keeps exit-code questions inside follow-up and exits on the exact command', async () => {
    const { DiagnosticFollowUp } = await import('../ui/DiagnosticFollowUp');
    const ask = vi.fn(async () => 'Observed exit code 137');
    const close = vi.fn();
    const stdout = new TestStdout();
    stdin = new TestStdin();
    app = render(<DiagnosticFollowUp session={{ version: 1, ask } as never} onExit={close}
      signal={new AbortController().signal} />, { stdin: stdin as never, stdout: stdout as never, debug: true });
    await wait();
    stdin.send('What was the exit code?');
    await wait();
    stdin.send('\r');
    await wait();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    stdin.send('/exit');
    await wait();
    stdin.send('\r');
    await wait();
    expect(close).toHaveBeenCalledOnce();
  });

  it('routes a named Copilot diagnostic through the scan service and reuses it for /ask', async () => {
    const analysis = await import('../analysis/analysis');
    const scan = vi.spyOn(analysis, 'runAnalysis').mockResolvedValue({
      errors: [], results: [], findings: [], status: 'OK', problems: 0,
      scope: { runtime: 'kubernetes', clusterId: 'test', context: 'current', namespace: 'demo' },
    });
    const stdout = new TestStdout();
    stdin = new TestStdin();
    try {
      app = render(<CopilotShell targetResource="Pod/api" analysisOptions={{ namespace: 'demo', backend: 'noop' }} />,
        { stdin: stdin as never, stdout: stdout as never, debug: true });
      await wait();
      stdin.send('/analyze');
      await wait();
      stdin.send('\r');
      await wait();
      expect(scan).toHaveBeenCalledWith(expect.objectContaining({ targetResource: 'Pod/api', namespace: 'demo', backend: 'noop' }));
      expect(getCompletion).not.toHaveBeenCalled();
      stdin.send('/ask What did we observe?');
      await wait();
      stdin.send('\r');
      await wait();
      expect(scan).toHaveBeenCalledTimes(1);
      expect(getCompletion).toHaveBeenCalledWith(expect.stringContaining('retained diagnostic report'));
    } finally { scan.mockRestore(); }
  });

  it('runs watch analysis against the selected Pod and namespace', async () => {
    const analysis = await import('../analysis/analysis');
    const scan = vi.spyOn(analysis, 'runAnalysis').mockResolvedValue({ errors: [], results: [], status: 'OK', problems: 0 });
    const stdout = new TestStdout();
    stdin = new TestStdin();
    try {
      app = render(<WatchDashboard />, { stdin: stdin as never, stdout: stdout as never, debug: true });
      await wait();
      stdin.send('a');
      await wait();
      expect(scan).toHaveBeenCalledWith({ targetResource: 'Pod/api-pod', namespace: 'default', explain: true });
      expect(stdout.output).toContain('No problems detected');
    } finally { scan.mockRestore(); }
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
    expect(stdout.output).toContain('KDM Watch');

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
    expect(stdout.output).not.toContain('KDM Watch');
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

  it.each([
    ['/pods -n default', 'default/api-pod'],
    ['/pods -n missing', 'No matching pods.'],
    ['/containers', 'redis  Exited (42)'],
    ['/help', 'Inspect Kubernetes pods'],
  ])('renders the result of %s in the Copilot composer', async (command, result) => {
    const stdout = new TestStdout();
    stdin = new TestStdin();
    app = render(<CopilotShell />, { stdin: stdin as any, stdout: stdout as any, debug: true });
    await wait();
    stdin.send(command + ' ');
    await wait();
    stdin.send('\r');
    await wait();
    expect(stdout.output).toContain(result);
  });

  it.each([
    [true, 2, false, null, '2', 'unavailable'],
    [false, 0, true, null, 'unavailable', 'unavailable'],
    [true, 0, true, 0, '0', '0'],
    [true, 1, true, 7, '1', '7'],
  ] as const)('reports /health with Docker %s (%s) and Kubernetes %s (%s)', async (docker, containerCount, kube, podCount, containers, pods) => {
    vi.mocked(checkDockerConnection).mockResolvedValueOnce({ connected: docker, containerCount });
    vi.mocked(checkK8sConnection).mockResolvedValueOnce({ connected: kube, podCount });
    const stdout = new TestStdout();
    stdin = new TestStdin();
    app = render(<CopilotShell initialPrompt="/health" />, { stdin: stdin as never, stdout: stdout as never, debug: true });
    await vi.waitFor(() => {
      expect(stdout.output).toContain(`Docker connected: ${docker} · Running containers: ${containers}`);
      expect(stdout.output).toContain(`Kubernetes connected: ${kube} · Running pods: ${pods}`);
    });
    expect(stdout.output).not.toContain('[object Object]');
  });

  it('supports /exit shortcut and preserves unsent Composer draft across tab switches', async () => {
    const onExit = vi.fn();
    const stdout = new TestStdout();
    stdin = new TestStdin();
    app = render(<CopilotShell onExit={onExit} />, { stdin: stdin as any, stdout: stdout as any, debug: true });
    await wait();
    stdin.send('unsent query');
    await wait();
    stdin.send('\x1b2');
    await wait();
    expect(stdout.output).toContain('Specialist Agents');
    stdin.send('\x1b1');
    await wait();
    expect(stdout.output).toContain('unsent query');
    stdin.send('\r');
    await wait();
    stdin.send('/exit ');
    await wait();
    stdin.send('\r');
    await wait();
    expect(onExit).toHaveBeenCalledOnce();
  });
});

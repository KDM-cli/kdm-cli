import React from 'react';
import { Readable, Writable } from 'node:stream';
import { render } from 'ink';
import { expect, it, vi } from 'vitest';
import { HealthDashboard } from '../ui/HealthDashboard';
import { getRunningPods } from '../kubernetes/pods';

vi.mock('../kubernetes/pods', () => ({ getRunningPods: vi.fn(), getK8sClusterStats: vi.fn(async () => null) }));
vi.mock('../docker/containers', () => ({ getRunningContainers: vi.fn(async () => []), getDockerSystemStats: vi.fn(async () => null), formatDockerBytes: String }));

it('shows a refresh that takes longer than the interval instead of discarding it', async () => {
  let active = 0, peak = 0;
  vi.mocked(getRunningPods).mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 1500));
    active--;
    return [{ name: 'slow-pod', namespace: 'demo', status: 'CrashLoopBackOff', restarts: 4, node: 'n' }];
  });
  let output = '';
  const stdout = Object.assign(new Writable({ write(chunk, _, done) { output += chunk; done(); } }), { isTTY: true, columns: 100, rows: 30 });
  const stdin = Object.assign(new Readable({ read() {} }), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const app = render(<HealthDashboard initialTarget="pods" initialWatch initialInterval={1} />, { stdout, stdin, debug: true } as never);
  try {
    await vi.waitFor(() => expect(output).toContain('slow-pod'), { timeout: 4000 });
    expect(output).toContain('CrashLoopBackOff');
    expect(peak).toBe(1);
  } finally { app.unmount(); }
});

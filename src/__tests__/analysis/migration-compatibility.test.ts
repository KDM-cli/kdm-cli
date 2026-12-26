import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { registry } from '../../analyzers';
import { runAnalysis } from '../../analysis/analysis';
import { formatJsonOutput, formatTextOutput } from '../../analysis/output';
import { clearConfig, getConfig, updateConfig } from '../../config/store';
import { getRunningContainers } from '../../docker/containers';
import { getDockerClient } from '../../docker/client';
import { runAgentCouncilProcess } from '../../agent/python-bridge';
import type { KDMConfig } from '../../config/schema';
import type { AnalysisOutput } from '../../analysis/types';
import fixture from './fixtures/migration-compatibility.json';

vi.mock('conf', () => ({
  default: class {
    store: Record<string, unknown> = {};
    set(key: string, value: unknown) { this.store[key] = value; }
    get(key: string) { return this.store[key]; }
    clear() { this.store = {}; }
  },
}));
vi.mock('../../docker/client', () => ({ getDockerClient: vi.fn() }));
vi.mock('../../monitor/alerts', () => ({ triggerAlert: vi.fn() }));
vi.mock('../../utils/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

const originalAnalyzers = registry.list();

describe('migration compatibility boundary', () => {
  beforeEach(() => {
    clearConfig();
    vi.stubEnv('KDM_MULTI_AGENT', 'false');
  });
  afterEach(() => {
    registry.clear();
    originalAnalyzers.forEach(analyzer => registry.register(analyzer));
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('retains all 22 existing analyzer names', () => {
    expect(registry.list().map(analyzer => analyzer.name)).toEqual([...fixture.builtInNames,'ValidatingWebhookConfiguration','MutatingWebhookConfiguration', ...registry.profile('optional-crds'), ...registry.profile('integrations')]);
  });

  it('retains five defaults, stored active filters and explicit-filter precedence', async () => {
    registry.clear();
    const runs = new Map<string, ReturnType<typeof vi.fn>>();
    for (const name of fixture.builtInNames) {
      const analyze = vi.fn(async () => []);
      runs.set(name, analyze);
      registry.register({ name, analyze });
    }
    await runAnalysis({});
    expect([...runs].filter(([, fn]) => fn.mock.calls.length).map(([name]) => name)).toEqual(fixture.defaultFilters);
    runs.forEach(fn => fn.mockClear());
    updateConfig(fixture.storedConfig as KDMConfig);
    expect(getConfig()).toMatchObject(fixture.storedConfig);
    await runAnalysis({});
    expect([...runs].filter(([, fn]) => fn.mock.calls.length).map(([name]) => name)).toEqual(fixture.storedConfig.activeFilters);
    runs.forEach(fn => fn.mockClear());
    await runAnalysis({ filters: ['Service'] });
    expect([...runs].filter(([, fn]) => fn.mock.calls.length).map(([name]) => name)).toEqual(['Service']);
  });

  it('keeps the existing JSON shape and text observations available', () => {
    const legacy = fixture.legacyReport as AnalysisOutput;
    expect(JSON.parse(formatJsonOutput(legacy))).toEqual(fixture.legacyReport);
    expect(formatTextOutput(legacy)).toContain('CrashLoopBackOff');
    expect(formatTextOutput(legacy)).toContain('payment-api-abc');
  });

  it('retains Docker container mapping without connecting to Kubernetes', async () => {
    const listContainers = vi.fn().mockResolvedValue([fixture.docker.input]);
    vi.mocked(getDockerClient).mockReturnValue({ listContainers } as never);
    expect(await getRunningContainers()).toEqual([fixture.docker.expected]);
    expect(listContainers).toHaveBeenCalledWith({ all: true });
  });

  it('retains the actual legacy Python stdin payload and response without spawning Python', async () => {
    const proc = new EventEmitter() as any;
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.stdin = { write: vi.fn(), end: vi.fn() };
    proc.kill = vi.fn();
    const spawnFn = vi.fn(() => proc);
    const result = runAgentCouncilProcess({ ...fixture.bridge.request, spawnFn: spawnFn as never });
    const payload = JSON.parse(proc.stdin.write.mock.calls[0][0]);
    expect(payload).toEqual(fixture.bridge.request);
    expect(spawnFn.mock.calls[0][0]).toBe('python3');
    proc.stdout.end(JSON.stringify({ type: 'complete', consensus: fixture.bridge.consensus }) + '\n');
    expect(await result).toEqual(fixture.bridge.consensus);
    proc.emit('close', 0);
  });
});

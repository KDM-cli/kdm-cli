import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerAnalyzeCommand } from '../commands/analyze';
import { createSpinner } from '../ui/spinner';
import { runAnalysis } from '../analysis/analysis';
import { getInstalledVersion } from '../utils/version-check';
import migrationFixture from './analysis/fixtures/migration-compatibility.json';

vi.mock('../analysis/analysis', () => ({
  runAnalysis: vi.fn(async () => ({
    errors: [],
    status: 'OK',
    problems: 0,
    results: [],
  })),
}));

vi.mock('ink', async original => ({
  ...await original<typeof import('ink')>(),
  render: vi.fn(() => ({ waitUntilExit: vi.fn() })),
}));

vi.mock('../ui/spinner', () => ({
  createSpinner: vi.fn(() => ({
    start: vi.fn(function (this: any) { return this; }),
    stop: vi.fn(),
    warn: vi.fn(),
    fail: vi.fn(),
  })),
}));

vi.mock('../utils/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    success: vi.fn(),
    dim: vi.fn(),
    newline: vi.fn(),
  },
}));

vi.mock('../utils/audit-exporter', async original => ({
  ...await original<typeof import('../utils/audit-exporter')>(),
  exportIncidentAudit: vi.fn(async () => ({})),
}));

describe('analyze command', () => {
  let program: Command;
  let logSpy: any;
  let errorSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    program = new Command();
    registerAnalyzeCommand(program);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  it.each([
    ['failed', 'fail', 1, 'Analysis failed'],
    ['partial', 'warn', 1, 'Analysis incomplete'],
    ['cancelled', 'fail', 130, 'Analysis cancelled'],
    ['complete', 'stop', 0, 'Analysis complete'],
  ] as const)('reports %s coverage in the interactive spinner', async (status, method, code, message) => {
    const { stdin, stdout } = process;
    const input = vi.spyOn(process, 'stdin', 'get').mockReturnValue(Object.create(stdin, { isTTY: { value: true } }));
    const output = vi.spyOn(process, 'stdout', 'get').mockReturnValue(Object.create(stdout, { isTTY: { value: true } }));
    try {
      vi.mocked(runAnalysis).mockResolvedValueOnce({
        results: [], errors: [], problems: 0, status: 'OK', coverage: { status, checks: [], limitations: [] },
      });
      await program.parseAsync(['node', 'test', 'analyze']);
      const spinner = vi.mocked(createSpinner).mock.results[0].value;
      expect(spinner[method]).toHaveBeenCalledWith(expect.stringContaining(message));
      if (code) expect(spinner.stop).not.toHaveBeenCalled();
      expect(process.exitCode ?? 0).toBe(code);
    } finally {
      input.mockRestore();
      output.mockRestore();
    }
  });

  it('passes Kubernetes analysis options to runAnalysis', async () => {
    await program.parseAsync([
      'node',
      'test',
      'analyze',
      '--namespace',
      'default',
      '--selector',
      'app=api',
      '--filter',
      'Pod',
      '--filter',
      'Deployment',
      '--output',
      'json',
      '--max-concurrency',
      '3',
      '--with-stat',
      '--with-doc',
      '--kubeconfig',
      '/tmp/kubeconfig',
      '--kubecontext',
      'minikube',
    ]);

    expect(runAnalysis).toHaveBeenCalledWith(expect.objectContaining({
      filters: ['Pod', 'Deployment'],
      namespace: 'default',
      labelSelector: 'app=api',
      output: 'json',
      maxConcurrency: 3,
      withStats: true,
      withDocs: true,
      kubeconfig: '/tmp/kubeconfig',
      kubecontext: 'minikube',
    }));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('"status": "OK"'));
  });

  it('preserves the migration CLI target, selectors, filters and JSON boundary', async () => {
    await program.parseAsync(['node', 'test', ...migrationFixture.cli.argv]);
    expect(runAnalysis).toHaveBeenCalledWith(expect.objectContaining(migrationFixture.cli.expected));
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(() => JSON.parse(logSpy.mock.calls[0][0])).not.toThrow();
  });

  it('reports invalid output formats', async () => {
    const { logger } = await import('../utils/logger');
    await program.parseAsync(['node', 'test', 'analyze', '--output', 'yaml']);

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Output format must be either'));
    expect(process.exitCode).toBe(1);
  });

  it('handles runAnalysis failures gracefully', async () => {
    vi.mocked(runAnalysis).mockRejectedValueOnce(new Error('K8s connection failed'));
    await program.parseAsync(['node', 'test', 'analyze']);

    expect(process.exitCode).toBe(1);
  });

  it('handles ProblemDetected status output', async () => {
    vi.mocked(runAnalysis).mockResolvedValueOnce({
      errors: [],
      status: 'ProblemDetected',
      problems: 2,
      results: [
        {
          kind: 'Pod',
          name: 'broken-pod',
          namespace: 'default',
          errors: [{ text: 'CrashLoopBackOff' }, { text: 'Container not ready' }],
        },
      ],
    });
    await program.parseAsync(['node', 'test', 'analyze', '--output', 'json']);

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('"status": "ProblemDetected"'));
  });

  it('runs with default options when no flags provided', async () => {
    await program.parseAsync(['node', 'test', 'analyze']);

    expect(runAnalysis).toHaveBeenCalledWith(expect.objectContaining({
      filters: undefined,
      namespace: undefined,
      output: 'text',
      maxConcurrency: 10,
      withStats: false,
      withDocs: false,
    }));
  });

  it('keeps json output machine readable', async () => {
    await program.parseAsync(['node', 'test', 'analyze', '--output', 'json']);
    expect(logSpy).toHaveBeenCalled();
  });

  it('exports incident audit when --export-audit flag is provided', async () => {
    const { exportIncidentAudit } = await import('../utils/audit-exporter');
    vi.mocked(runAnalysis).mockResolvedValueOnce({
      analysisId: 'scan-42', status: 'ProblemDetected', problems: 1, errors: [], results: [],
    });
    await program.parseAsync([
      'node',
      'test',
      'analyze',
      '--output',
      'json',
      '--export-audit',
      'incident.json',
    ]);
    expect(exportIncidentAudit).toHaveBeenCalledWith(
      'incident.json',
      expect.objectContaining({
        cliVersion: getInstalledVersion(),
        sessionId: 'scan-42',
        consensus: expect.objectContaining({ confidence: 'low' }),
        target: expect.any(Object),
      })
    );
  });

  it.each(['healthy', 'child only', 'child first'])('exports the named target when findings are %s', async scenario => {
    const { exportIncidentAudit } = await import('../utils/audit-exporter');
    const target = { kind: 'ReplicaSet', name: 'web-1', namespace: 'demo', uid: 'owner', clusterId: 'cluster' };
    const results = scenario === 'healthy' ? [] : [
      { kind: 'Pod', name: 'web-1-a', namespace: 'demo', errors: [{ text: 'ImagePullBackOff' }] },
    ];
    if (scenario === 'child first') results.push({ ...target, errors: [{ text: 'Unavailable' }] });
    vi.mocked(runAnalysis).mockResolvedValueOnce({
      target: { ...target, runtime: 'kubernetes', apiGroup: 'apps', apiVersion: 'v1' },
      results, errors: [], problems: results.length, status: results.length ? 'ProblemDetected' : 'OK',
    });
    await program.parseAsync(['node', 'test', 'analyze', 'replicaset/web-1', '-o', 'json', '--export-audit', 'report.json']);
    expect(exportIncidentAudit).toHaveBeenCalledWith('report.json', expect.objectContaining({ target }));
  });

  it('passes --model option to runAnalysis for multi-model strategy', async () => {
    await program.parseAsync([
      'node',
      'test',
      'analyze',
      '--output',
      'json',
      '--model',
      'qwen2.5-coder',
    ]);

    expect(runAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'qwen2.5-coder',
      })
    );
  });

  it('passes --multi-agent option to runAnalysis', async () => {
    await program.parseAsync([
      'node',
      'test',
      'analyze',
      '--output',
      'json',
      '--multi-agent',
    ]);

    expect(runAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        multiAgent: true,
      })
    );
  });
});

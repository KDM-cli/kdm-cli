import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registry } from '../analyzers';
import { runAnalysis } from '../analysis/analysis';
import { registerAnalyzeCommand } from '../commands/analyze';
import { registerConfigCommand } from '../commands/config';
import * as pythonBridge from '../agent/python-bridge';
import * as probesModule from '../analysis/probes';
import { clearConfig, getConfig, setMultiAgentConfig } from '../config/store';
import { logger } from '../utils/logger';
import type { ConsensusDiagnosis } from '../agent/types';

const LEGACY_DEPRECATION_WARNING = 'Legacy single-prompt mode will be deprecated in v4.1.0';

const MOCK_CONSENSUS: ConsensusDiagnosis = {
  rootCause: 'Pod evicted due to node memory pressure',
  confidence: 'high',
  findings: [
    {
      role: 'resource',
      agentName: 'Resource Agent',
      icon: '🛡️',
      status: 'completed',
      statusText: 'Detected memory pressure condition',
      summary: 'Node memory exceeded 90%',
    },
  ],
  bestSolution: {
    actionTitle: 'Increase memory limits on the pod manifest',
    steps: ['Adjust resources.limits.memory to 512Mi', 'Apply updated manifest'],
    riskLevel: 'low',
  },
};

vi.mock('../agent/python-bridge', async importOriginal => ({
  ...await importOriginal<typeof import('../agent/python-bridge')>(),
  runAgentCouncilProcess: vi.fn(),
  runPythonAgentCouncil: vi.fn(),
  isPythonAgentAvailable: vi.fn(async () => true),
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

vi.mock('conf', () => {
  const store = new Map<string, any>();
  const instance = {
    get store() {
      return Object.fromEntries(store.entries());
    },
    set: vi.fn((key: string, val: any) => store.set(key, val)),
    get: vi.fn((key: string) => store.get(key)),
    delete: vi.fn((key: string) => store.delete(key)),
    clear: vi.fn(() => store.clear()),
  };
  return {
    default: class MockConf {
      constructor() {
        return instance;
      }
    },
  };
});

describe('Phase 23 - Feature Flags, Rollout Modes & Legacy Fallback (Issue #294)', () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    clearConfig();
    originalEnv = process.env.KDM_MULTI_AGENT;
    delete process.env.KDM_MULTI_AGENT;

    vi.mocked(pythonBridge.runAgentCouncilProcess).mockResolvedValue(MOCK_CONSENSUS);
    vi.spyOn(probesModule, 'checkCouncilDependencies').mockResolvedValue({
      pythonAvailable: true,
      ollamaAvailable: true,
      canRunCouncil: true,
    });
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.KDM_MULTI_AGENT = originalEnv;
    } else {
      delete process.env.KDM_MULTI_AGENT;
    }
  });

  describe('Flag & Config Routing in Analysis Engine', () => {
    beforeEach(() => {
      vi.spyOn(registry, 'get').mockImplementation(kind => kind === 'Pod' ? {
        name: 'Pod', analyze: async () => [{ kind, namespace: 'production', name: 'payment', errors: [{ text: 'Pod unhealthy' }] }],
      } : undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    it('skips council when analyzers report no failures', async () => {
      vi.mocked(registry.get).mockReturnValue({ name: 'Pod', analyze: async () => [] });
      const output = await runAnalysis({ filters: ['Pod'], multiAgent: true });
      expect(output.problems).toBe(0);
      expect(pythonBridge.runAgentCouncilProcess).not.toHaveBeenCalled();
    });

    it('asserts --multi-agent flag routes to multi-agent bridge', async () => {
      const output = await runAnalysis({
        multiAgent: true,
        namespace: 'production',
        labelSelector: 'app=payment',
      });

      expect(pythonBridge.runAgentCouncilProcess).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            namespace: 'production',
            name: 'payment',
          }),
        }),
      );
      expect(output.results[0]?.details).toContain('Root Cause (HIGH confidence):');
      expect(output.results[0]?.details).toContain('Increase memory limits on the pod manifest');
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining(LEGACY_DEPRECATION_WARNING),
      );
    });

    it('restores masked names in the local diagnosis and suggested fix', async () => {
      vi.mocked(registry.get).mockReturnValue({
        name: 'Pod',
        analyze: async () => [{
          kind: 'Pod', namespace: 'production', name: 'checkout-api', errors: [{ text: 'checkout-api failed' }],
        }],
      });
      vi.mocked(pythonBridge.runAgentCouncilProcess).mockResolvedValueOnce({
        ...MOCK_CONSENSUS,
        rootCause: 'MASKED_0 crashed',
        bestSolution: { ...MOCK_CONSENSUS.bestSolution, actionTitle: 'Inspect MASKED_0' },
      });
      const output = await runAnalysis({ filters: ['Pod'], multiAgent: true, anonymize: true, interactive: true });
      expect(pythonBridge.runAgentCouncilProcess).toHaveBeenCalledWith(expect.objectContaining({
        context: { kind: 'Pod' }, failureText: 'MASKED_0 failed',
      }));
      expect(output.results[0].consensus?.bestSolution.actionTitle).toBe('Inspect checkout-api');
      expect(output.results[0].details).toContain('checkout-api crashed');
    });

    it('shares one time budget across workload diagnoses', async () => {
      vi.mocked(registry.get).mockReturnValue({
        name: 'Pod',
        analyze: async () => ['api', 'db'].map(name => ({
          kind: 'Pod', namespace: 'default', name, errors: [{ text: 'OOMKilled' }],
        })),
      });
      vi.mocked(pythonBridge.runAgentCouncilProcess).mockImplementationOnce(async () => {
        vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 10_000);
        return MOCK_CONSENSUS;
      });
      const output = await runAnalysis({ filters: ['Pod'], multiAgent: true, councilTimeoutMs: 500 });
      expect(pythonBridge.runAgentCouncilProcess).toHaveBeenCalledTimes(1);
      expect(output.results[0].fallbackStep).toBe('council');
      expect(output.results[1].fallbackStep).toBeDefined();
    });

    it('asserts absence of flag routes to legacy pipeline and emits deprecation notice', async () => {
      const output = await runAnalysis({
        multiAgent: false,
        namespace: 'default',
      });

      expect(pythonBridge.runAgentCouncilProcess).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(LEGACY_DEPRECATION_WARNING),
      );
      expect(output.status).toBe('ProblemDetected');
    });

    it('routes to multi-agent bridge when KDM_MULTI_AGENT environment variable is true', async () => {
      process.env.KDM_MULTI_AGENT = 'true';

      await runAnalysis({ namespace: 'default' });

      expect(pythonBridge.runAgentCouncilProcess).toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining(LEGACY_DEPRECATION_WARNING),
      );
    });

    it('routes to multi-agent bridge when config store multi_agent is true', async () => {
      setMultiAgentConfig(true);
      expect(getConfig().multi_agent).toBe(true);

      await runAnalysis({ namespace: 'default' });

      expect(pythonBridge.runAgentCouncilProcess).toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining(LEGACY_DEPRECATION_WARNING),
      );
    });

    it('routes to legacy pipeline when config store multi_agent is false', async () => {
      setMultiAgentConfig(false);

      await runAnalysis({ namespace: 'default' });

      expect(pythonBridge.runAgentCouncilProcess).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(LEGACY_DEPRECATION_WARNING),
      );
    });

    it('gracefully degrades to explain fallback when multi-agent council bridge throws', async () => {
      vi.mocked(pythonBridge.runAgentCouncilProcess).mockRejectedValueOnce(
        new Error('Ollama process crashed'),
      );

      const output = await runAnalysis({
        multiAgent: true,
        namespace: 'default',
      });

      expect(pythonBridge.runAgentCouncilProcess).toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Multi-agent council bridge failed: Ollama process crashed'),
      );
      expect(output).toBeDefined();
    });
  });

  describe('CLI Command Flag Registration', () => {
    it('registers --multi-agent option on analyze command and passes to analysis options', () => {
      const program = new Command();
      registerAnalyzeCommand(program);

      const analyzeCmd = program.commands.find((c) => c.name() === 'analyze');
      const multiAgentOpt = analyzeCmd?.options.find((o) => o.name() === 'multi-agent');
      expect(multiAgentOpt).toBeDefined();
      expect(multiAgentOpt?.description).toContain('Enable experimental multi-agent SRE council');
    });
  });

  describe('Config Command Store (kdm config set multi_agent true/false)', () => {
    let program: Command;
    let consoleLogSpy: any;
    let consoleErrorSpy: any;

    beforeEach(() => {
      program = new Command();
      registerConfigCommand(program);
      consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('allows "kdm config set multi_agent true" to enable multi-agent mode', async () => {
      await program.parseAsync(['node', 'test', 'config', 'set', 'multi_agent', 'true']);

      expect(getConfig().multi_agent).toBe(true);
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('✓ Set multi_agent to true'));
    });

    it('allows "kdm config set multi_agent false" to disable multi-agent mode', async () => {
      setMultiAgentConfig(true);
      await program.parseAsync(['node', 'test', 'config', 'set', 'multi_agent', 'false']);

      expect(getConfig().multi_agent).toBe(false);
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('✓ Set multi_agent to false'));
    });

    it('rejects invalid boolean values for multi_agent with a helpful error message', async () => {
      await program.parseAsync(['node', 'test', 'config', 'set', 'multi_agent', 'not-a-bool']);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Invalid boolean value for "multi_agent". Expected "true" or "false".'),
      );
    });
  });
});

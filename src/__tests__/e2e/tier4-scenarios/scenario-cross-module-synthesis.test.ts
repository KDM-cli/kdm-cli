import { describe, it, expect, vi } from 'vitest';
import {
  MockPythonCouncil,
  translateNDJSONToSubagentProgress,
} from '../harness';
import { runAgentCouncilProcess, type CouncilBridgeOptions } from '../../../agent/python-bridge';

async function runCascadingCouncil(proc: ReturnType<typeof MockPythonCouncil.createMockProcess>) {
  const agents = new Set<string>();
  const finalConsensus = await runAgentCouncilProcess({
    failureText: 'Ingress reports 502',
    context: { kind: 'Deployment', name: 'checkout' },
    spawnFn: vi.fn(() => proc) as CouncilBridgeOptions['spawnFn'],
    onEvent: (event) => {
      const progress = translateNDJSONToSubagentProgress(event);
      if (progress?.state === 'completed') agents.add(progress.agentName);
    },
  });
  return { agents, finalConsensus };
}

describe('Tier 4: Scenario 5 — Multi-Agent Synthesis: Cross-Module Root Cause Analysis', () => {
  it('correlates multi-agent evidence across ingress, cgroups, and liveness probes to diagnose cascading 502 failure', async () => {
    const events = MockPythonCouncil.createCascadingFailureCouncilEvents();
    const proc = MockPythonCouncil.createMockProcess(events);

    const { agents, finalConsensus } = await runCascadingCouncil(proc);

    expect(agents).toEqual(new Set(['runtime', 'resource', 'config', 'SynthesizerAgent']));
    expect(finalConsensus).not.toBeNull();
    expect(finalConsensus.confidence).toBe('high');
    expect(finalConsensus.rootCause).toContain('Cascading failure');
    expect(finalConsensus.rootCause).toContain('CPU throttling');
    expect(finalConsensus.rootCause).toContain('liveness probe timeout');
    expect(finalConsensus.rootCause).toContain('502 Bad Gateway');

    expect(finalConsensus.bestSolution.steps).toContain('Increase liveness probe timeoutSeconds to 5');
    expect(finalConsensus.bestSolution.steps).toContain('Increase CPU limit to 1500m');
    expect(finalConsensus.bestSolution.commandToRun).toContain('resources":{"limits":{"cpu":"1500m"}}');
  });
});

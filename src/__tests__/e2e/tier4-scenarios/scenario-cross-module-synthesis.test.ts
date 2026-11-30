import { describe, it, expect, vi } from 'vitest';
import {
  MockPythonCouncil,
  translateNDJSONToSubagentProgress,
} from '../harness';
import { runAgentCouncilProcess, type CouncilBridgeOptions } from '../../../agent/python-bridge';

describe('Tier 4: Scenario 5 — Multi-Agent Synthesis: Cross-Module Root Cause Analysis', () => {
  it('correlates multi-agent evidence across ingress, cgroups, and liveness probes to diagnose cascading 502 failure', async () => {
    // 1. Generate realistic multi-agent cascading failure sequence
    const events = MockPythonCouncil.createCascadingFailureCouncilEvents();
    const proc = MockPythonCouncil.createMockProcess(events);

    const agents = new Set<string>();
    const finalConsensus = await runAgentCouncilProcess({
      failureText: 'Ingress reports 502',
      context: { kind: 'Deployment', name: 'checkout' },
      spawnFn: vi.fn(() => proc) as CouncilBridgeOptions['spawnFn'],
      onEvent: event => {
        const progress = translateNDJSONToSubagentProgress(event);
        if (progress?.state === 'completed') agents.add(progress.agentName);
      },
    });

    // 2. Verify all 3 specialist agents contributed findings
    expect(agents).toEqual(new Set(['runtime', 'resource', 'config', 'SynthesizerAgent']));

    // 3. Verify consensus diagnosis correlates all three tiers into root cause
    expect(finalConsensus).not.toBeNull();
    expect(finalConsensus.confidence).toBe('high');
    expect(finalConsensus.rootCause).toContain('Cascading failure');
    expect(finalConsensus.rootCause).toContain('CPU throttling');
    expect(finalConsensus.rootCause).toContain('liveness probe timeout');
    expect(finalConsensus.rootCause).toContain('502 Bad Gateway');

    // 4. Verify remediation plan fixes both probe timeout and CPU limits
    expect(finalConsensus.bestSolution.steps).toContain('Increase liveness probe timeoutSeconds to 5');
    expect(finalConsensus.bestSolution.steps).toContain('Increase CPU limit to 1500m');
    expect(finalConsensus.bestSolution.commandToRun).toContain('resources":{"limits":{"cpu":"1500m"}}');
  });
});

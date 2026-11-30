import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  renderTUI,
  MockClusterEnvironment,
  MockPythonCouncil,
  CodebaseInvestigatorAgent,
  DashboardWithTroubleshootTrigger,
  translateNDJSONToSubagentProgress,
} from '../harness';
import { getRunningPods } from '../../../kubernetes/pods';

function collectCouncilStream(proc: ReturnType<typeof MockPythonCouncil.createMockProcess>) {
  const rawStreamEvents: any[] = [];
  const translatedProgress: any[] = [];
  return new Promise<{ rawStreamEvents: any[]; translatedProgress: any[] }>((resolve, reject) => {
    proc.on('error', reject);
    proc.stdout.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().trim().split('\n')) {
        if (!line) continue;
        const parsed = JSON.parse(line);
        rawStreamEvents.push(parsed);
        const prog = translateNDJSONToSubagentProgress(parsed);
        if (prog) translatedProgress.push(prog);
      }
    });
    proc.on('close', () => resolve({ rawStreamEvents, translatedProgress }));
  });
}

describe('Tier 4: Scenario 1 — Incident Triage: OOMKilled Pod in Production', () => {
  let cluster: MockClusterEnvironment | null = null;

  afterEach(() => {
    if (cluster) {
      cluster.reset();
      cluster = null;
    }
    MockClusterEnvironment.resetActive();
    vi.restoreAllMocks();
  });

  it('executes complete 6-stage SRE triage workflow for OOMKilled payment-service pod', async () => {
    // Stage 1: Detection
    const podName = 'payment-service-8f4b-2x9p';
    const namespace = 'production';
    cluster = new MockClusterEnvironment().setOOMKilledScenario(podName, namespace).install();

    const failingPod = (await getRunningPods()).find((p) => p.name === podName);
    expect(failingPod?.status).toBe('OOMKilled');
    expect(failingPod?.restarts).toBe(5);

    // Stage 2: Trigger
    let triggeredPod = '';
    const { sendKey, wait, unmount, getLastFrame } = renderTUI(
      React.createElement(DashboardWithTroubleshootTrigger, {
        dashboardType: 'watch',
        targetResource: failingPod!.name,
        onTrigger: (res: string) => { triggeredPod = res; },
      })
    );
    expect(getLastFrame()).toContain(`Selected Resource: ${podName}`);
    sendKey('t');
    await wait(50);
    expect(getLastFrame()).toContain(`AI Troubleshooting Session: ${podName}`);
    expect(triggeredPod).toBe(podName);
    unmount();

    // Stage 3: Specialist Council Dispatch
    const proc = MockPythonCouncil.createMockProcess(MockPythonCouncil.createOOMKilledCouncilEvents(podName, namespace));
    const { rawStreamEvents, translatedProgress } = await collectCouncilStream(proc);
    expect(translatedProgress.length).toBeGreaterThan(0);

    // Stage 4: Codebase Investigation
    const valuesYaml = 'resources:\n  limits:\n    memory: 512Mi\nenv:\n  JAVA_OPTS: "-Xmx768m"\n';
    const codebaseReport = await CodebaseInvestigatorAgent.run({
      workspaceFiles: { 'charts/payment-service/values.yaml': valuesYaml },
      liveClusterState: { memoryLimit: '512Mi', podName },
    });
    expect(codebaseReport.driftDetected).toBe(true);
    expect(codebaseReport.findings[0].issue).toContain('-Xmx768m');
    expect(codebaseReport.findings[0].issue).toContain('512Mi');

    const healthyCheck = await CodebaseInvestigatorAgent.run({
      workspaceFiles: { 'charts/payment-service/values.yaml': valuesYaml.replace('512Mi', '2048Mi') },
    });
    expect(healthyCheck.driftDetected).toBe(false);

    // Stage 5 & 6: Consensus Synthesis & Remediation Proposal
    const synthProgress = translatedProgress.find((p) => p.agentName === 'SynthesizerAgent' && p.state === 'completed');
    expect(synthProgress?.result).toContain('misaligned JVM heap (-Xmx768m)');
    const diagnosisEvent = rawStreamEvents.find((e) => e.event === 'diagnosis_ready');
    expect(diagnosisEvent.consensus.confidence).toBe('high');
    expect(diagnosisEvent.consensus.bestSolution.actionTitle).toContain('Align JVM heap');

    const patch = codebaseReport.findings[0].patch;
    expect(patch).toContain('memory: 512Mi');
    expect(patch).toContain('memory: 1024Mi');
  });
});

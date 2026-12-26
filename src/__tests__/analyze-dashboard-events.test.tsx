import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from 'ink';
import { Writable, Readable } from 'node:stream';
import { Console } from 'node:console';
import { AnalyzeDashboard } from '../ui/AnalyzeDashboard';
import { trackCouncil } from '../analysis/council-progress';
import { CouncilLiveView, CouncilSession } from '../ui/components/CouncilLiveView';
import { AgentCard } from '../ui/components/AgentCard';
import { ActiveToolPanel } from '../ui/components/ActiveToolPanel';
import { ConsensusDiagnosisView } from '../ui/components/ConsensusDiagnosisView';
import {
  councilEventReducer,
  createInitialCouncilState,
  formatToolArgs,
  formatToolInvocation,
  getAgentDisplayName,
  getAgentIcon,
} from '../ui/council-state';
import * as causeModule from '../analysis/pod-cause';
import * as guidedModule from '../remediation/guided-fix';
import * as fixModule from '../remediation/workload-fix';
import * as analysisModule from '../analysis/analysis';
import type { AnalysisOutput } from '../analysis/types';
import type { ConsensusDiagnosis } from '../agent/types';

if (!(console as any).Console) {
  (console as any).Console = Console;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class MockStdout extends Writable {
  frames: string[] = [];
  isTTY = true;
  columns = 120;
  rows = 40;
  _write(chunk: any, encoding: any, callback: (error?: Error | null) => void) {
    this.frames.push(chunk.toString());
    callback();
  }
}

class MockStdin extends Readable {
  _read() {}
  isTTY = true;
  setRawMode = vi.fn();
  setEncoding = vi.fn();
  ref = vi.fn();
  unref = vi.fn();
  write(data: any) {
    this.push(Buffer.from(data));
  }
  sendChar(char: string) {
    this.write(char);
  }
}

const waitForFrame = async (mockStdout: MockStdout, substring: string, timeout = 2500) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const output = mockStdout.frames.join('\n');
    if (output.includes(substring)) {
      return;
    }
    await sleep(20);
  }
  const lastOutput = mockStdout.frames.join('\n');
  throw new Error(`Timed out waiting for "${substring}" in stdout frames. Output was:\n${lastOutput}`);
};

describe('Phase 13: Live NDJSON Streaming UI Components', () => {
  let mockStdout: MockStdout;
  let mockStdin: MockStdin;

  const mockProblemResult: AnalysisOutput = {
    status: 'ProblemDetected',
    problems: 1,
    errors: [],
    suggestedFixes: [
      {
        id: 'pod-0-0',
        title: 'Adjust memory limit',
        description: 'Increase memory limits in container spec',
        kind: 'Pod',
        resourceName: 'checkout-api',
        namespace: 'default',
      },
    ],
    results: [
      {
        kind: 'Pod',
        name: 'checkout-api',
        namespace: 'default',
        errors: [{ text: 'OOMKilled: container terminated with exit code 137' }],
      },
    ],
  };

  const mockConsensus: ConsensusDiagnosis = {
    rootCause: 'Detected Exit Code 137 (OOMKilled) due to insufficient container memory limits',
    confidence: 'high',
    findings: [
      {
        role: 'runtime',
        agentName: 'Runtime Agent',
        icon: '🔍',
        status: 'completed',
        statusText: 'Exit Code 137 identified',
        summary: 'Detected Exit Code 137 (OOMKilled)',
      },
      {
        role: 'config',
        agentName: 'Config Agent',
        icon: '⚙️',
        status: 'completed',
        statusText: 'Memory limit too low',
        summary: 'Container spec memory limit is set to 256Mi',
      },
    ],
    bestSolution: {
      actionTitle: 'Increase container memory limit to 512Mi',
      steps: [
        'Open deployment manifest for checkout-api',
        'Update resources.limits.memory from 256Mi to 512Mi',
        'Apply changes with kubectl apply',
      ],
      commandToRun: 'kubectl set resources deployment checkout-api --limits=memory=512Mi -n default',
      riskLevel: 'low',
    },
    evidenceCitations: ['pod-exit-code-137', 'memory-limit-256Mi'],
  };

  beforeEach(() => {
    mockStdout = new MockStdout();
    mockStdin = new MockStdin();
    vi.clearAllMocks();
  });

  it.each(['cancel', 'healthy', 'partial', 'regressed', 'replaced', 'unverified'])('reviews a real-cluster change and refreshes only after confirmation (%s)', async outcome => {
    const scope = { runtime: 'kubernetes', context: 'local', clusterId: 'fixture', namespace: 'default' } as const;
    const target = { kind: 'Deployment', name: 'checkout', namespace: 'default', uid: 'uid-1' };
    const cause = vi.spyOn(causeModule, 'podCause').mockReturnValue({
      summary: 'Memory pressure', container: 'app', fault: 'memory',
    } as never);
    const prepare = vi.spyOn(fixModule, 'prepareFix').mockResolvedValue({
      target, session: { context: scope.context }, current: '64Mi', suggested: '128Mi', prompt: 'New limit',
    } as never);
    const preview = vi.spyOn(fixModule, 'previewFix').mockResolvedValue({
      input: '128Mi', old: '64Mi', value: '128Mi', field: 'resources/limits/memory',
    });
    const apply = vi.spyOn(fixModule, 'applyAndVerify').mockResolvedValue(outcome !== 'unverified');
    const named = outcome === 'replaced' ? { ...target, runtime: 'kubernetes' as const, clusterId: 'fixture',
      apiGroup: 'apps', apiVersion: 'v1' } : undefined;
    const refresh = vi.spyOn(analysisModule, 'runAnalysis').mockResolvedValue({
      scope, status: 'OK', errors: [], results: [], problems: 0,
      target: named && { ...named, uid: 'replacement' },
      coverage: { status: outcome === 'partial' ? 'partial' : 'complete', checks: [], limitations: [] },
      findings: outcome === 'regressed' ? [{ subject: { ...target, runtime: 'kubernetes' }, relatedResources: [], severity: 'error' }] : [],
    } as AnalysisOutput);
    const app = render(<AnalyzeDashboard initialOptions={{ namespace: 'default', targetResource: named && 'Deployment/checkout' }}
      initialResult={{ ...mockProblemResult, scope, target: named }} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true });
    try {
      await waitForFrame(mockStdout, '[a] Apply fix');
      mockStdin.sendChar('a');
      await waitForFrame(mockStdout, 'New limit');
      // Ink can print the prompt before TextInput subscribes to keyboard events.
      await app.waitUntilRenderFlush();
      mockStdin.sendChar('\r');
      await waitForFrame(mockStdout, 'Server dry run passed');
      expect(mockStdout.frames.at(-1)).toContain('Deployment/checkout');
      expect(preview).toHaveBeenCalledWith(expect.anything(), '128Mi');
      expect(apply).not.toHaveBeenCalled();
      mockStdout.frames = [];
      mockStdin.sendChar(outcome === 'cancel' ? 'n' : 'y');
      if (outcome === 'cancel') {
        await waitForFrame(mockStdout, '[a] Apply fix');
        expect(apply).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
      } else {
        await waitForFrame(mockStdout, outcome === 'healthy' ? 'Resolved' :
          outcome === 'regressed' ? 'still reports a workload issue' :
          outcome === 'unverified' ? 'has not passed verification' : 'Resolution unverified');
        expect(apply).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledWith(expect.objectContaining({
          namespace: 'default', expectedClusterId: 'fixture', kubecontext: 'local', multiAgent: false, explain: false,
        }));
        if (named) expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ expectedTargetUid: target.uid }));
        if (outcome !== 'healthy') expect(mockStdout.frames.join('')).not.toMatch(/Resolved|No problems detected/);
      }
    } finally {
      app.unmount();
      for (const mock of [cause, prepare, preview, apply, refresh]) mock.mockRestore();
    }
  });

  it('offers a guided fix without a known cause and applies it only after y', async () => {
    const target = { kind: 'Pod', name: 'web', namespace: 'default', uid: 'u1' };
    const prepare = vi.spyOn(guidedModule, 'prepareGuidedFix').mockResolvedValue({ target, context: 'local', summary: 'Secret/db does not exist',
      prompt: 'Value for key', note: '', warning: 'Creates a Secret', current: 'Not found', suggested: 'hunter2', secret: true });
    const preview = vi.spyOn(guidedModule, 'previewGuidedFix').mockResolvedValue({ input: 'hunter2', old: undefined, field: 'Secret/db', value: '••••••', destructive: false });
    const apply = vi.spyOn(guidedModule, 'applyGuidedFix').mockResolvedValue({ verified: false, target });
    const app = render(<AnalyzeDashboard initialOptions={{ namespace: 'default' }} initialResult={mockProblemResult} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true });
    try {
      await waitForFrame(mockStdout, '[a] Guided fix');
      mockStdin.sendChar('a');
      await waitForFrame(mockStdout, 'Value for key');
      await app.waitUntilRenderFlush();
      mockStdin.sendChar('\r');
      await waitForFrame(mockStdout, 'Server dry run passed');
      expect(apply).not.toHaveBeenCalled();
      mockStdin.sendChar('y');
      await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      expect(mockStdout.frames.join('')).not.toContain('hunter2');
    } finally {
      app.unmount();
      for (const mock of [prepare, preview, apply]) mock.mockRestore();
    }
  });

  it.each([40, 80, 96, 120])('shows concurrent reports at %i columns without exposing raw evidence', async columns => {
    mockStdout.columns = columns;
    const timestamp = new Date().toISOString();
    const state = createInitialCouncilState();
    state.agents.runtime.status = 'completed';
    state.agents.runtime.message = 'Report with citations';
    state.agents.config.status = 'running';
    state.agents.config.message = 'Checking configuration';
    state.agents.resource.status = 'failed';
    state.agents.resource.message = 'No supported report';
    const observed = councilEventReducer(state, { event: 'evidence_collected', count: 2, ids: ['private-1', 'private-2'], timestamp });
    const app = render(<CouncilLiveView state={observed} target="Deployment/checkout" />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true });
    try {
      await waitForFrame(mockStdout, 'Lead SRE');
      const frame = mockStdout.frames.find(f => f.includes('Lead SRE'))!;
      expect(frame).toContain('1/3 reports');
      expect(frame).toContain('Working');
      expect(frame).toContain('Failed');
      expect(frame).toContain('1 failed');
      expect(frame).toContain('Queued');
      expect(frame).not.toContain('private-');
      if (columns >= 96) expect(frame).toMatch(/Runtime Agent.*Config Agent.*Resource Agent/);
      else expect(frame).toContain('AI Council');
    } finally { app.unmount(); }
  });

  it('shows only completed reports moving to the lead when review actually starts', async () => {
    const timestamp = new Date().toISOString();
    let state = createInitialCouncilState();
    state = councilEventReducer(state, { event: 'agent_complete', role: 'runtime', summary: 'Ready', timestamp });
    state = councilEventReducer(state, { event: 'agent_failed', role: 'resource', error: 'Unavailable', timestamp });
    state = councilEventReducer(state, { event: 'agent_start', role: 'config', message: 'Reading probes', timestamp });
    const app = render(<CouncilLiveView state={state} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true });
    try {
      await waitForFrame(mockStdout, 'Waiting for Config');
      expect(mockStdout.frames.join('')).toContain('Runtime ready');
      expect(mockStdout.frames.join('')).not.toContain('→ Lead SRE');
      state = councilEventReducer(state, { event: 'agent_complete', role: 'config', summary: 'Ready', timestamp });
      state = councilEventReducer(state, { event: 'agent_start', role: 'synthesizer', message: 'Comparing reports', timestamp });
      app.rerender(<CouncilLiveView state={state} />);
      await waitForFrame(mockStdout, 'Runtime + Config → Lead SRE');
      expect(mockStdout.frames.join('')).toContain('Comparing reports');
      state = councilEventReducer(state, { event: 'diagnosis_ready', consensus: mockConsensus, timestamp });
      app.rerender(<CouncilLiveView state={state} />);
      await waitForFrame(mockStdout, 'Lead SRE → Diagnosis ready');
      expect(state.agents.resource.status).toBe('failed');
    } finally { app.unmount(); }
  });

  it('does not invent specialist reports when a rule resolves the issue', () => {
    const state = councilEventReducer(createInitialCouncilState(), {
      event: 'diagnosis_ready', consensus: { ...mockConsensus, findings: [] }, timestamp: new Date().toISOString(),
    });
    expect(Object.values(state.agents).every(agent => agent.status === 'pending')).toBe(true);
  });

  it('resets agent status, evidence count and active tool when the next resource starts', () => {
    const state = createInitialCouncilState();
    state.agents.runtime.status = 'failed';
    state.evidenceCount = 9;
    state.activeTool = { role: 'config', agentName: 'Config Agent', tool: 'read', args: {}, status: 'running' };
    const timestamp = new Date().toISOString();
    const late = councilEventReducer(state, { event: 'agent_progress', role: 'runtime', message: 'late', timestamp });
    expect(late.agents.runtime.status).toBe('failed');
    const fresh = councilEventReducer(late, { event: 'analysis_start', analysisId: 'next', timestamp });
    expect(fresh.agents.runtime.status).toBe('pending');
    expect(fresh.evidenceCount).toBeUndefined();
    expect(fresh.activeTool).toBeNull();
  });

  it('shows Deployment availability and the council outcome instead of the raw fallback heading', async () => {
    const result: AnalysisOutput = {
      status: 'ProblemDetected', problems: 2, errors: [], mode: 'council',
      results: [{
        name: 'buggy-oom-api', kind: 'Deployment', namespace: 'kdm-buggy',
        errors: [
          { text: 'Deployment does not have minimum availability.' },
          { text: 'Deployment has 0/1 available replica' },
        ],
        details: '[RAW KUBERNETES SUMMARY]\nZero AI available',
        fallbackStep: 'raw_summary', fallbackReason: 'Cannot reach Ollama.',
      }],
    };
    trackCouncil(result.results[0]);
    const app = render(<AnalyzeDashboard initialResult={result} initialOptions={{ multiAgent: true }} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true });
    try {
      await waitForFrame(mockStdout, 'c Retry council');
      const frame = mockStdout.frames.find(f => f.includes('c Retry council'))!;
      expect(frame).toContain('Council stopped before specialist review');
      expect(frame).toContain('Cannot reach Ollama');
      expect(frame).toContain('0/1 available replica');
      expect(frame).toContain('kubectl -n kdm-buggy describe deployment/buggy-oom-api');
      expect(frame).not.toContain('[RAW KUBERNETES SUMMARY]');
      mockStdin.sendChar('v');
      await waitForFrame(mockStdout, 'rollout status deployment/buggy-oom-api');
    } finally { app.unmount(); }
  });

  it('runs the local council on the selected resource with c', async () => {
    const explain = vi.spyOn(analysisModule, 'explainSingleResult').mockResolvedValueOnce(undefined);
    const report = { ...mockProblemResult, evidence: [{ id: 'obs' }] } as AnalysisOutput;
    const app = render(<AnalyzeDashboard initialOptions={{ backend: 'openai' }} initialResult={report} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, interactive: true });
    try {
      await waitForFrame(mockStdout, '[c] Council');
      mockStdin.sendChar('c');
      await vi.waitFor(() => expect(explain).toHaveBeenCalledWith(expect.objectContaining({
        result: report.results[0], useCouncil: true, report,
      })));
    } finally { app.unmount(); explain.mockRestore(); }
  });

  it('cancels a standalone council investigation with Esc', async () => {
    const cancel = vi.fn();
    const app = render(<CouncilSession state={createInitialCouncilState()} target="Pod/api" cancel={cancel} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, interactive: true });
    try {
      await waitForFrame(mockStdout, '[Esc] Cancel');
      mockStdin.sendChar('\x1b');
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    } finally { app.unmount(); }
  });

  describe('Task 13.1: AgentCard Component', () => {
    const cardCases: Array<{
      role: 'runtime' | 'config' | 'resource' | 'synthesizer';
      name: string;
      status: 'pending' | 'running' | 'completed' | 'failed';
      message: string;
      expectedIcon: string;
      expectedRoleIcon: string;
      desc: string;
    }> = [
      {
        role: 'config',
        name: 'Config Agent',
        status: 'running',
        message: 'Checking pod memory limits and container spec...',
        expectedIcon: '⠋',
        expectedRoleIcon: '⚙️',
        desc: 'working status with spinner icon and task message',
      },
      {
        role: 'runtime',
        name: 'Runtime Agent',
        status: 'completed',
        message: 'Detected Exit Code 137 (OOMKilled)',
        expectedIcon: '✔',
        expectedRoleIcon: '🔍',
        desc: 'completed status with green checkmark and summary',
      },
      {
        role: 'resource',
        name: 'Resource Agent',
        status: 'failed',
        message: 'Node metrics API unreachable',
        expectedIcon: '✖',
        expectedRoleIcon: '🛡️',
        desc: 'failed status with red cross and error message',
      },
      {
        role: 'synthesizer',
        name: 'Lead SRE',
        status: 'pending',
        message: 'Waiting to synthesize findings...',
        expectedIcon: '⏳',
        expectedRoleIcon: '🎯',
        desc: 'pending status with hourglass and waiting message',
      },
    ];

    it.each(cardCases)(
      'renders $desc',
      ({ role, name, status, message, expectedIcon, expectedRoleIcon }) => {
        const { unmount } = render(
          <AgentCard role={role} name={name} status={status} message={message} />,
          { stdout: mockStdout as any, interactive: true }
        );

        const output = mockStdout.frames.join('\n');
        expect(output).toContain(expectedIcon);
        expect(output).toContain(expectedRoleIcon);
        expect(output).toContain(`${name}:`);
        expect(output).toContain(message);
        unmount();
      }
    );
  });

  describe('Task 13.2: ActiveToolPanel Component', () => {
    it('returns null when no active tool is executing', () => {
      const { unmount } = render(<ActiveToolPanel tool={null} />, {
        stdout: mockStdout as any,
        interactive: false,
      });

      const output = mockStdout.frames.join('\n');
      expect(output).toBe('');
      unmount();
    });

    it('displays idle message when showIdle is enabled and tool is null', () => {
      const { unmount } = render(<ActiveToolPanel tool={null} showIdle={true} />, {
        stdout: mockStdout as any,
        interactive: true,
      });

      const output = mockStdout.frames.join('\n');
      expect(output).toContain('⚡ Active Tool: None (idle)');
      unmount();
    });

    it('displays running tool with agent badge, tool name, and arguments', () => {
      const { unmount } = render(
        <ActiveToolPanel
          tool={{
            role: 'config',
            agentName: 'Config Agent',
            tool: 'get_deployment_spec',
            args: { name: 'checkout-api' },
            status: 'running',
          }}
        />,
        { stdout: mockStdout as any, interactive: true }
      );

      const output = mockStdout.frames.join('\n');
      expect(output).toContain('⚡ Active Tool:');
      expect(output).toContain('[Config Agent]');
      expect(output).toContain('get_deployment_spec(checkout-api)');
      unmount();
    });

    it('displays elapsed duration when tool has completed', () => {
      const { unmount } = render(
        <ActiveToolPanel
          tool={{
            role: 'runtime',
            agentName: 'Runtime Agent',
            tool: 'get_container_logs',
            args: { pod: 'checkout-api', tail: 50 },
            durationMs: 42,
            status: 'completed',
          }}
        />,
        { stdout: mockStdout as any, interactive: true }
      );

      const output = mockStdout.frames.join('\n');
      expect(output).toContain('⚡ Active Tool:');
      expect(output).toContain('[Runtime Agent]');
      expect(output).toContain('get_container_logs(pod=checkout-api, tail=50)');
      expect(output).toContain('(42ms)');
      unmount();
    });
  });

  describe('Task 13.3 & Consensus: ConsensusDiagnosisView Component', () => {
    it('shows the compact cause once without repeating the model label', () => {
      const app = render(
        <ConsensusDiagnosisView compact consensus={{ ...mockConsensus, rootCause: 'Hypothesis: Memory pressure' }} />,
        { stdout: mockStdout as any, interactive: true },
      );
      try {
        const output = mockStdout.frames.join('\n');
        expect(output).toContain('Likely cause');
        expect(output).toContain('Memory pressure');
        expect(output).not.toContain('Hypothesis:');
      } finally { app.unmount(); }
    });

    it('renders structured consensus with root cause, confidence badge, findings, and fix command', () => {
      const { unmount } = render(
        <ConsensusDiagnosisView consensus={mockConsensus} />,
        { stdout: mockStdout as any, interactive: true }
      );

      const output = mockStdout.frames.join('\n');
      expect(output).toContain('Likely cause');
      expect(output).toContain('Confidence: high');
      expect(output).toContain('Detected Exit Code 137 (OOMKilled)');
      expect(output).toContain('Evidence');
      expect(output).toContain('Runtime Agent:');
      expect(output).toContain('Config Agent:');
      expect(output).toContain('Next steps');
      expect(output).toContain('Risk: low');
      expect(output).toContain('Increase container memory limit to 512Mi');
      expect(output).toContain('Command: kubectl set resources deployment checkout-api --limits=memory=512Mi -n default');
      expect(output).toContain('pod-exit-code-137');
      unmount();
    });

    it('orders legacy Markdown sections and keeps heading-like lines inside code examples', () => {
      const details = [
        '### ✅ Recommended Fix', 'Inspect the Pod.', '```yaml', 'Evidence: literal field', '```',
        '### 🔎 Error Analysis', '**Error:** No available replicas.', '**Evidence ID:** obs-123',
        '**Uncertainty:** Pod status unavailable.', '### 🧠 Root Cause (Most Likely)', 'Readiness is pending.',
      ].join('\n');
      const app = render(<ConsensusDiagnosisView details={details} />, { stdout: mockStdout as any, interactive: true });
      try {
        const output = mockStdout.frames.join('\n');
        expect(output).toMatch(/Finding[\s\S]*No available replicas[\s\S]*Evidence[\s\S]*obs-123[\s\S]*Likely cause[\s\S]*Readiness is pending[\s\S]*Uncertainty[\s\S]*Pod status unavailable[\s\S]*Next steps[\s\S]*Evidence: literal field/);
        expect(output).not.toContain('###');
      } finally {
        app.unmount();
      }
    });

    it('groups evidence into bullets and keeps commands and verification under their numbered action', () => {
      const details = [
        'Finding', '**Observed:** Zero available replicas.', 'Evidence', '- obs-1: Pod is Pending.',
        'Next steps', '- Inspect Pod events.', '  - **Command:** kubectl describe pod payment-api',
        '  - Verify: Check the scheduling reason.', '- Review the node conditions.',
      ].join('\n');
      const app = render(<ConsensusDiagnosisView details={details} />, { stdout: mockStdout as any, interactive: true });
      try {
        const output = mockStdout.frames.join('\n');
        expect(output).toContain('Observed: Zero available replicas.');
        expect(output).toContain('• obs-1: Pod is Pending.');
        expect(output).toMatch(/1\. Inspect Pod events\.[\s\S]*Command: kubectl describe pod payment-api[\s\S]*Verify: Check the scheduling reason\.[\s\S]*2\. Review the node conditions\./);
        expect(output).not.toContain('• Command:');
      } finally {
        app.unmount();
      }
    });

    it('renders string details fallback cleanly', () => {
      const detailsText = 'Root Cause (HIGH confidence):\n  Node pressure\nRecommended Remediation:\n  Scale up node pool';
      const { unmount } = render(
        <ConsensusDiagnosisView details={detailsText} />,
        { stdout: mockStdout as any, interactive: true }
      );

      const output = mockStdout.frames.join('\n');
      expect(output).toContain('Likely cause');
      expect(output).toContain('Node pressure');
      expect(output).toContain('Next steps');
      expect(output).toContain('Scale up node pool');
      unmount();
    });
  });

  describe('Council Event Reducer & Formatters', () => {
    it('formats tool arguments and invocations correctly', () => {
      expect(formatToolArgs({})).toBe('');
      expect(formatToolArgs({ name: 'checkout-api' })).toBe('checkout-api');
      expect(formatToolArgs({ pod: 'checkout-api', tail: 100 })).toBe('pod=checkout-api, tail=100');
      expect(formatToolInvocation('get_pod_events', { namespace: 'default' })).toBe('get_pod_events(default)');
      expect(getAgentDisplayName('runtime')).toBe('Runtime Agent');
      expect(getAgentDisplayName('config')).toBe('Config Agent');
      expect(getAgentIcon('resource')).toBe('🛡️');
      expect(getAgentIcon('synthesizer')).toBe('🎯');
    });

    it('processes lifecycle events and transitions state accurately', () => {
      let state = createInitialCouncilState();
      expect(state.agents.runtime.status).toBe('pending');

      state = councilEventReducer(state, {
        event: 'agent_start',
        role: 'runtime',
        message: 'Analyzing container logs & exit codes...',
        timestamp: '2026-10-15T00:00:00Z',
      });
      expect(state.agents.runtime.status).toBe('running');
      expect(state.agents.runtime.message).toBe('Analyzing container logs & exit codes...');

      state = councilEventReducer(state, {
        event: 'agent_tool_call',
        role: 'config',
        tool: 'get_deployment_spec',
        args: { name: 'checkout-api' },
        timestamp: '2026-10-15T00:00:01Z',
      });
      expect(state.activeTool).not.toBeNull();
      expect(state.activeTool?.tool).toBe('get_deployment_spec');
      expect(state.activeTool?.agentName).toBe('Config Agent');

      state = councilEventReducer(state, {
        event: 'agent_tool_result',
        role: 'config',
        tool: 'get_deployment_spec',
        durationMs: 38,
        timestamp: '2026-10-15T00:00:02Z',
      });
      expect(state.activeTool?.durationMs).toBe(38);
      expect(state.activeTool?.status).toBe('completed');

      state = councilEventReducer(state, {
        event: 'agent_complete',
        role: 'runtime',
        summary: 'Detected Exit Code 137 (OOMKilled)',
        timestamp: '2026-10-15T00:00:03Z',
      });
      expect(state.agents.runtime.status).toBe('completed');
      expect(state.agents.runtime.message).toBe('Detected Exit Code 137 (OOMKilled)');

      state = councilEventReducer(state, {
        event: 'diagnosis_ready',
        consensus: mockConsensus,
        timestamp: '2026-10-15T00:00:04Z',
      });
      expect(state.consensus).toEqual(mockConsensus);
      expect(state.activeTool).toBeNull();
      expect(state.agents.synthesizer.status).toBe('completed');
    });
  });

  describe('Task 13.4: Ink Live Streaming Event Integration in AnalyzeDashboard', () => {
    it('dispatches live streaming events and renders loaders, active tools, and consensus diagnosis', async () => {
      let allowCompletion: () => void;
      const completionBarrier = new Promise<void>((resolve) => {
        allowCompletion = resolve;
      });

      vi.spyOn(analysisModule, 'explainSingleResult').mockImplementation(async (params) => {
        // Step 1: Agent starts
        params.onEvent?.({
          event: 'agent_start',
          role: 'runtime',
          message: 'Analyzing exit code and logs...',
          timestamp: new Date().toISOString(),
        });
        await sleep(20);

        // Step 2: Tool call
        params.onEvent?.({
          event: 'agent_tool_call',
          role: 'config',
          tool: 'get_deployment_spec',
          args: { name: 'checkout-api' },
          timestamp: new Date().toISOString(),
        });

        // Hold until the test has asserted the live active tool panel
        await completionBarrier;

        // Step 3: Tool result
        params.onEvent?.({
          event: 'agent_tool_result',
          role: 'config',
          tool: 'get_deployment_spec',
          durationMs: 45,
          timestamp: new Date().toISOString(),
        });

        // Step 4: Agent complete
        params.onEvent?.({
          event: 'agent_complete',
          role: 'runtime',
          summary: 'Detected Exit Code 137 (OOMKilled)',
          timestamp: new Date().toISOString(),
        });

        // Step 5: Diagnosis ready
        params.onEvent?.({
          event: 'diagnosis_ready',
          consensus: mockConsensus,
          timestamp: new Date().toISOString(),
        });
        (params.result as any).consensus = mockConsensus;
      });

      const { unmount } = render(
        <AnalyzeDashboard
          initialOptions={{ namespace: 'default', output: 'text', backend: 'ollama' }}
          initialResult={mockProblemResult}
        />,
        { stdout: mockStdout as any, stdin: mockStdin as any, interactive: true }
      );

      await waitForFrame(mockStdout, 'checkout-api');
      mockStdin.sendChar('v');
      await waitForFrame(mockStdout, '[Esc] Back');
      mockStdin.sendChar('e');

      // Assert live multi-agent investigation panel renders
      await waitForFrame(mockStdout, 'KDM Multi-Agent SRE Investigation');
      await waitForFrame(mockStdout, 'get_deployment_spec(checkout-api)');

      // Verify active tool panel and duration
      const liveOutput = mockStdout.frames.join('\n');
      expect(liveOutput).toContain('⚡ Active Tool:');
      expect(liveOutput).toContain('[Config Agent]');
      expect(liveOutput).toContain('get_deployment_spec(checkout-api)');

      // Now allow the diagnosis to complete
      allowCompletion!();

      // Wait for consensus diagnosis completion view
      await waitForFrame(mockStdout, 'Likely cause');
      await waitForFrame(mockStdout, 'Confidence: high');
      await waitForFrame(mockStdout, 'kubectl -n default describe pod/checkout-api');

      const finalOutput = mockStdout.frames.join('\n');
      expect(finalOutput).toContain('Detected Exit Code 137 (OOMKilled)');
      expect(finalOutput).not.toContain('kubectl set resources deployment checkout-api');
      unmount();
    });
  });
});

import { recordUsage } from '../analysis/token-usage';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from 'ink';
import { Writable, Readable } from 'node:stream';
import { Console } from 'node:console';
import { AnalyzeDashboard } from '../ui/AnalyzeDashboard';
import * as analysisModule from '../analysis/analysis';
import * as fixModule from '../analysis/fix';
import type { AnalysisOutput } from '../analysis/types';

if (!(console as any).Console) {
  (console as any).Console = Console;
}

const namespaceTextInput = vi.hoisted(() => ({
  onChange: undefined as ((value: string) => void) | undefined,
  onSubmit: undefined as ((value: string) => void) | undefined,
}));

vi.mock('ink-text-input', async () => {
  const React = await import('react');
  const { Text } = await import('ink');

  return {
    default: ({
      value,
      onChange,
      onSubmit,
    }: {
      value: string;
      onChange: (value: string) => void;
      onSubmit?: (value: string) => void;
    }) => {
      namespaceTextInput.onChange = onChange;
      namespaceTextInput.onSubmit = onSubmit;
      return React.createElement(Text, null, value);
    },
  };
});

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
  sendKey(name: string) {
    const sequences: Record<string, string> = {
      up: '\u001b[A',
      down: '\u001b[B',
      return: '\r',
      enter: '\r',
      escape: '\u001b',
      backspace: '\u007f',
    };
    const seq = sequences[name];
    if (seq) {
      this.write(seq);
    }
  }
  sendChar(char: string) {
    this.write(char);
  }
  async sendStr(str: string) {
    for (const ch of str) {
      this.sendChar(ch);
      await sleep(10);
    }
  }
}

const waitForFrame = async (mockStdout: MockStdout, substring: string, timeout = 5000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const output = mockStdout.frames.join('\n');
    if (output.includes(substring)) {
      return;
    }
    await sleep(20);
  }
  throw new Error(`Timed out waiting for "${substring}" in stdout frames.`);
};

const waitFor = async (predicate: () => boolean, timeout = 2000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) {
      return;
    }
    await sleep(20);
  }
  throw new Error('Timed out waiting for the expected condition.');
};

describe('AnalyzeDashboard', () => {
  let mockStdout: MockStdout;
  let mockStdin: MockStdin;

  const mockHealthyResult: AnalysisOutput = {
    status: 'OK',
    problems: 0,
    errors: [],
    results: [],
  };

  const mockProblemResult: AnalysisOutput = {
    status: 'ProblemDetected',
    problems: 2,
    errors: [],
    suggestedFixes: [
      {
        id: 'pod-0-0',
        title: 'Restart crashed pod',
        description: 'Pod is in CrashLoopBackOff',
        kind: 'Pod',
        resourceName: 'web-pod',
        namespace: 'default',
      },
    ],
    results: [
      {
        kind: 'Pod',
        name: 'web-pod',
        namespace: 'default',
        errors: [{ text: 'CrashLoopBackOff: back-off 5m restarting failed container' }],
      },
      {
        kind: 'Deployment',
        name: 'api-dep',
        namespace: 'prod',
        errors: [{ text: 'Zero available replicas' }],
      },
    ],
  };

  beforeEach(() => {
    mockStdout = new MockStdout();
    mockStdin = new MockStdin();
    namespaceTextInput.onChange = undefined;
    namespaceTextInput.onSubmit = undefined;
    vi.clearAllMocks();
  });

  it('renders clean fallback state when zero problems are detected', async () => {
    vi.spyOn(analysisModule, 'runAnalysis').mockResolvedValue(mockHealthyResult);

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'test-ns', output: 'text' }}
        initialResult={mockHealthyResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'No problems detected');
    const output = mockStdout.frames.join('\n');
    expect(output).toContain('test-ns');
    expect(output).not.toContain('Error:');
    unmount();
  });

  it('shows numbered resources with an inline check for the selection', async () => {
    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, '1. Pod/web-pod');
    const output = mockStdout.frames.join('\n');
    expect(output).toContain('web-pod');
    expect(output).toContain('2. Deployment/api-dep');
    expect(output).toContain('Finding 1 of 2');
    expect(output).toContain('Inspect pod/web-pod');
    expect(output).toContain('kubectl -n default describe pod/web-pod');
    expect(output).not.toContain('Suggested Fix');
    unmount();
  });

  it('navigates through items with arrow keys', async () => {
    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendKey('down');
    await waitForFrame(mockStdout, 'Finding 2 of 2');

    const output = mockStdout.frames.join('\n');
    expect(output).toContain('Zero available replicas');
    unmount();
  });

  it('keeps long reports inside a small terminal and pages to the final explanation line', async () => {
    mockStdout.columns = 78;
    mockStdout.rows = 15;
    const results = Array.from({ length: 15 }, (_, index) => ({
      kind: 'Deployment', name: `payment-${index}`, namespace: 'demo',
      errors: [{ text: 'No available replicas' }],
      details: Array.from({ length: 24 }, (_, line) => `Evidence line ${line + 1}.`).join('\n'),
    }));
    const { unmount } = render(
      <AnalyzeDashboard initialOptions={{}} initialResult={{ ...mockProblemResult, results }} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );
    try {
      await waitForFrame(mockStdout, 'Finding 1 of 15');
      expect(mockStdout.frames.join('')).not.toContain('Evidence line 24.');
      mockStdin.sendKey('enter');
      await waitForFrame(mockStdout, '[Esc] Back');
      for (let page = 0; page < 12; page++) {
        mockStdin.write('\u001b[6~');
        await sleep(35);
      }
      await waitForFrame(mockStdout, 'Evidence line 24.');
      mockStdin.sendChar('v');
      await sleep(30);
      mockStdin.sendKey('down');
      await waitForFrame(mockStdout, 'Finding 2 of 15');
      const frames = mockStdout.frames.filter(frame => frame.includes('KDM Analyze'));
      expect(frames.at(-1)).toContain('Deployment/payment-1');
      expect(frames.every(frame => frame.trimEnd().split('\n').length < mockStdout.rows)).toBe(true);
      expect(frames.every(frame => /\[?q\]? Quit/.test(frame))).toBe(true);
    } finally {
      unmount();
    }
  });

  it('scrolls the expanded explanation with split and batched trackpad reports', async () => {
    vi.stubEnv('TERM', 'xterm-256color');
    mockStdout.columns = 80;
    mockStdout.rows = 16;
    const result = {
      ...mockProblemResult,
      results: mockProblemResult.results.map(item => ({
        ...item, details: 'Next steps\n' + Array.from({ length: 50 }, (_, i) => `Explanation row ${i + 1}.`).join('\n'),
      })),
    };
    const { unmount } = render(<AnalyzeDashboard initialOptions={{}} initialResult={result} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true });
    const lastView = () => mockStdout.frames.filter(frame => frame.includes('Finding 1 of 2')).at(-1) ?? '';
    try {
      await waitForFrame(mockStdout, 'Enter Details');
      mockStdin.sendChar('v');
      await waitForFrame(mockStdout, '\x1b[?1006h');
      await waitForFrame(mockStdout, '[Esc] Back');
      expect(lastView()).not.toContain('Explanation row 50.');
      mockStdin.write('\x1b[<65;');
      mockStdin.write('12;8M' + '\x1b[<65;12;8M'.repeat(50));
      await waitFor(() => lastView().includes('Explanation row 50.'));
      expect(lastView()).not.toContain('Pod/web-pod');
      mockStdin.write('\x1b[<64;12;8M'.repeat(50));
      await waitFor(() => lastView().includes('Pod/web-pod'));
      mockStdin.sendKey('down');
      await waitFor(() => !lastView().includes('Pod/web-pod'));
      mockStdin.sendKey('escape');
      await waitFor(() => lastView().includes('Enter Details'));
      mockStdin.sendKey('down');
      await waitForFrame(mockStdout, 'Finding 2 of 2');
    } finally {
      unmount();
      vi.unstubAllEnvs();
    }
    expect(mockStdout.frames.join('')).toContain('\x1b[?1000l');
  });

  it('cannot execute a displayed suggestion through the old keyboard shortcut', async () => {
    const fixSpy = vi.spyOn(fixModule, 'executeFix');
    const { unmount } = render(
      <AnalyzeDashboard initialOptions={{}} initialResult={mockProblemResult} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );
    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('f');
    mockStdin.sendChar('y');
    await sleep(50);
    expect(mockStdout.frames.join(' ')).not.toContain('Confirm Remediation');
    expect(mockStdout.frames.join(' ')).not.toContain('Press [f]');
    expect(fixSpy).not.toHaveBeenCalled();
    unmount();
  });

  it('shows denied reads instead of claiming a healthy empty scan', async () => {
    const { unmount } = render(
      <AnalyzeDashboard initialOptions={{}} initialResult={{
        ...mockHealthyResult, status: 'ProblemDetected', errors: ['Forbidden (403)'],
        coverage: { status: 'failed', checks: [], limitations: ['Forbidden (403)'] },
      }} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );
    await waitForFrame(mockStdout, 'Forbidden');
    expect(mockStdout.frames.join(' ')).not.toContain('No problems detected');
    unmount();
  });

  it('changes namespace on n modal and automatically re-analyzes', async () => {
    const reanalyzeSpy = vi.spyOn(analysisModule, 'runAnalysis').mockResolvedValue(mockHealthyResult);

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('n');
    await waitForFrame(mockStdout, 'Change Namespace');
    await waitFor(() => Boolean(namespaceTextInput.onChange && namespaceTextInput.onSubmit));

    const onChange = namespaceTextInput.onChange;
    const onSubmit = namespaceTextInput.onSubmit;
    if (!onChange || !onSubmit) {
      throw new Error('Namespace input handlers were not registered.');
    }
    onChange('kube-system');
    onSubmit('kube-system');

    await waitFor(() =>
      reanalyzeSpy.mock.calls.some(([args]) => args.namespace === 'kube-system')
    );
    expect(reanalyzeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace: 'kube-system',
      })
    );
    unmount();
  });

  it('switches backend on b modal and automatically re-analyzes', async () => {
    const reanalyzeSpy = vi.spyOn(analysisModule, 'runAnalysis').mockResolvedValue(mockHealthyResult);

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text', backend: 'openai' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('b');
    await waitForFrame(mockStdout, 'Select AI Backend Provider');

    // Navigate down and wait for frame with '> ollama'
    mockStdin.sendKey('down');
    await waitForFrame(mockStdout, '> ollama');
    mockStdin.sendKey('return');

    await sleep(100);
    expect(reanalyzeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: 'ollama',
      })
    );
    unmount();
  });

  it('opens the full explanation directly from the findings list', async () => {
    vi.spyOn(analysisModule, 'explainSingleResult').mockImplementation(async ({ result, onProgress }) => {
      onProgress?.('~120 input tokens (estimated)');
      await sleep(60);
      recordUsage(result, 'prompt', 'answer', { input: 128, output: 95 });
      result.details = [
        'Finding: The container keeps restarting.',
        'Evidence: The restart delay increased.',
        'Likely cause: The process may be exiting during startup.',
        'Uncertainty: The previous exit code is missing.',
        'Next steps: Review the previous logs.',
      ].join('\n');
    });
    const { unmount } = render(
      <AnalyzeDashboard initialOptions={{}} initialResult={structuredClone(mockProblemResult)} />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );
    try {
      await waitForFrame(mockStdout, 'web-pod');
      mockStdin.sendChar('e');
      await waitForFrame(mockStdout, '~120 input tokens (estimated)');
      await waitForFrame(mockStdout, 'The previous exit code is missing.');
      expect(mockStdout.frames.at(-1)).toContain('223 total');
      expect(mockStdout.frames.at(-1)).toContain('[Esc] Back');
    } finally {
      unmount();
    }
  });

  it('triggers on-demand explanation when e is pressed and handles failures gracefully', async () => {
    vi.spyOn(analysisModule, 'explainSingleResult').mockRejectedValue(new Error('AI Quota Exceeded'));

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('e');
    await waitForFrame(mockStdout, 'Explanation failed: AI Quota Exceeded');

    // Dashboard continues functioning without crash
    const output = mockStdout.frames.join('\n');
    expect(mockStdout.frames.at(-1)).toContain('kubectl -n default describe pod/web-pod');
    expect(output).toContain('AI Quota Exceeded');
    expect(output).toContain('web-pod');
    unmount();
  });

  it('triggers manual re-analysis when r is pressed', async () => {
    const reanalyzeSpy = vi.spyOn(analysisModule, 'runAnalysis').mockResolvedValue(mockHealthyResult);

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('r');

    await sleep(50);
    expect(reanalyzeSpy).toHaveBeenCalled();
    unmount();
  });

  it('displays agent loader message when multi-agent progress event is received', async () => {
    vi.spyOn(analysisModule, 'explainSingleResult').mockImplementation(async (params) => {
      params.onAgentProgress?.({
        agentName: 'RuntimeLogAgent',
        status: 'running',
        message: 'Runtime Log Agent is inspecting container logs...',
      });
      await sleep(500);
    });

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text', backend: 'ollama' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('e');
    await waitForFrame(mockStdout, 'Runtime Log Agent is inspecting container logs...');

    const output = mockStdout.frames.join('\n');
    expect(output).toContain('Runtime Log Agent is inspecting container logs...');
    unmount();
  });

  it('renders multi-agent council progress view with specialist agent statuses', async () => {
    vi.spyOn(analysisModule, 'explainSingleResult').mockImplementation(async (params) => {
      params.onAgentProgress?.({
        role: 'runtime',
        agentName: 'Runtime & Log Agent',
        status: 'running',
        message: 'Analyzing container logs & exit codes...',
      });
      await sleep(50);
      params.onAgentProgress?.({
        role: 'config',
        agentName: 'Config & Dependency Agent',
        status: 'running',
        message: 'Checking ConfigMaps, Secrets & probe thresholds...',
      });
      await sleep(50);
    });

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text', backend: 'ollama' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('v');
    await waitForFrame(mockStdout, '[Esc] Back');
    mockStdin.sendChar('e');
    await waitForFrame(mockStdout, 'Multi-Agent Council Triaging (Ollama)');
    await waitForFrame(mockStdout, 'Checking ConfigMaps, Secrets & probe thresholds...');

    const output = mockStdout.frames.join('\n');
    expect(output).toContain('Multi-Agent Council Triaging (Ollama)');
    expect(output).toContain('Runtime & Log Agent');
    expect(output).toContain('Config & Dependency Agent');
    expect(output).toContain('Cluster & Resource Agent');
    expect(output).toContain('Lead SRE Synthesizer');
    unmount();
  });

  it('preserves failed agent status in multi-agent council progress', async () => {
    vi.spyOn(analysisModule, 'explainSingleResult').mockImplementation(async (params) => {
      params.onAgentProgress?.({
        role: 'runtime',
        agentName: 'Runtime & Log Agent',
        status: 'failed',
        message: 'Log retrieval failed: container terminated without logs',
      });
      await sleep(50);
      params.onAgentProgress?.({
        role: 'config',
        agentName: 'Config & Dependency Agent',
        status: 'completed',
        message: 'Config verified',
      });
      await sleep(50);
    });

    const { unmount } = render(
      <AnalyzeDashboard
        initialOptions={{ namespace: 'default', output: 'text', backend: 'ollama' }}
        initialResult={mockProblemResult}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );

    await waitForFrame(mockStdout, 'web-pod');
    mockStdin.sendChar('v');
    await waitForFrame(mockStdout, '[Esc] Back');
    mockStdin.sendChar('e');
    await waitForFrame(mockStdout, '[Failed]');

    const output = mockStdout.frames.join('\n');
    expect(output).toContain('[Failed]');
    expect(output).toContain('Runtime & Log Agent');
    unmount();
  });
});

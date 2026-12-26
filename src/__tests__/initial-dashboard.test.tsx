import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, Text } from 'ink';
import { ScreenBoundary } from '../ui/components/ScreenBoundary';
import { Writable, Readable } from 'node:stream';
import { Console } from 'node:console';
import { InitialDashboard, SUB_SCREENS } from '../ui/InitialDashboard';
import { registry } from '../analyzers';
import * as configStore from '../config/store';
import * as dockerClient from '../docker/client';
import * as k8sClient from '../kubernetes/client';
import * as minikubeClient from '../minikube/client';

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
  sendKey(name: string) {
    const sequences: Record<string, string> = {
      up: '\u001b[A',
      down: '\u001b[B',
      return: '\r',
      enter: '\r',
      escape: '\u001b',
    };
    const seq = sequences[name];
    if (seq) {
      this.write(seq);
    }
  }
  sendChar(char: string) {
    this.write(char);
  }
}

const waitForFrame = async (mockStdout: MockStdout, substring: string, timeout = 2000) => {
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

describe('InitialDashboard', () => {
  let mockStdout: MockStdout;
  let mockStdin: MockStdin;

  const mockDockerConnected = { connected: true, containerCount: 5 };
  const mockK8sConnected = { connected: true, podCount: 12 };
  const mockMinikubeRunning = { installed: true, running: true };

  beforeEach(() => {
    mockStdout = new MockStdout();
    mockStdin = new MockStdin();
    vi.clearAllMocks();
  });

  const renderDashboard = (props: Partial<React.ComponentProps<typeof InitialDashboard>> = {}) => {
    return render(
      <InitialDashboard
        version="2.0.1"
        initialDocker={mockDockerConnected}
        initialK8s={mockK8sConnected}
        initialMinikube={mockMinikubeRunning}
        {...props}
      />,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true }
    );
  };

  it('recovers a failed screen without exiting the terminal app', async () => {
    let broken = true;
    function Child() {
      if (broken) throw new Error('render failure');
      return <Text>Recovered screen</Text>;
    }
    const app = render(<ScreenBoundary title="resources"><Child /></ScreenBoundary>,
      { stdout: mockStdout as any, stdin: mockStdin as any, debug: true });
    try {
      await waitForFrame(mockStdout, 'Could not display resources');
      broken = false;
      mockStdin.sendChar('r');
      await waitForFrame(mockStdout, 'Recovered screen');
    } finally { app.unmount(); }
  });

  it('keeps menus and complete shortcuts visible in a narrow terminal', async () => {
    mockStdout.columns = 40;
    mockStdout.rows = 14;
    const app = renderDashboard();
    try {
      await waitForFrame(mockStdout, 'Main actions');
      mockStdin.sendChar('t');
      await waitForFrame(mockStdout, 'More tools');
      await vi.waitFor(() => expect(mockStdout.frames.at(-1)).toContain('AI Cache Manager'));
      const frame = mockStdout.frames.at(-1)!;
      expect(frame).toContain('q Quit');
      expect(frame.trimEnd().split('\n').length).toBeLessThan(14);
    } finally {
      app.unmount();
    }
  });

  it.each(['y', 'n', 'enter'])('only installs a dashboard update after confirmation (%s)', async key => {
    const onUpdate = vi.fn();
    const app = renderDashboard({
      checkUpdate: async () => ({ version: '4.1.2', canInstall: true }),
      onUpdate,
    });
    try {
      await waitForFrame(mockStdout, 'v4.1.2 available');
      mockStdin.sendChar('i');
      await waitForFrame(mockStdout, 'Install and restart');
      expect(onUpdate).not.toHaveBeenCalled();
      if (key === 'enter') mockStdin.sendKey('enter');
      else mockStdin.sendChar(key);
      if (key === 'y') {
        await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith('4.1.2'));
      } else {
        await vi.waitFor(() => expect(mockStdout.frames.at(-1)).toContain('Main actions'));
        expect(mockStdout.frames.at(-1)).not.toContain('v4.1.2 available');
        expect(onUpdate).not.toHaveBeenCalled();
      }
    } finally {
      app.unmount();
    }
  });

  it('explains how to update a copy that KDM cannot replace', async () => {
    const onUpdate = vi.fn();
    const app = renderDashboard({ checkUpdate: async () => ({ version: '4.1.2', canInstall: false }), onUpdate });
    try {
      await waitForFrame(mockStdout, 'v4.1.2 available');
      mockStdin.sendChar('i');
      await waitForFrame(mockStdout, 'npx kdm-cli@4.1.2');
      mockStdin.sendChar('y');
      await sleep(50);
      mockStdin.sendKey('enter');
      await vi.waitFor(() => expect(mockStdout.frames.at(-1)).toContain('Main actions'));
      expect(onUpdate).not.toHaveBeenCalled();
    } finally {
      app.unmount();
    }
  });

  it('renders banner, version, connection status, and command list', async () => {
    const { unmount } = renderDashboard();

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor v2.0.1');
    const output = mockStdout.frames.join('\n');
    expect(output).toContain('Docker:');
    expect(output).toContain('5 containers');
    expect(output).toContain('Kubernetes:');
    expect(output).toContain('12 pods');
    expect(output).not.toContain('Minikube:');
    expect(output).not.toContain('AI Cache Manager');
    expect(output).toContain('Analyze Cluster');
    expect(output).toContain('Show Resources');
    unmount();
  });

  it('navigates through menu items with arrow keys and highlights the selected action', async () => {
    const { unmount } = renderDashboard();

    await waitForFrame(mockStdout, '> Analyze Cluster');
    mockStdin.sendKey('down');
    await waitForFrame(mockStdout, '> Show Resources');

    const output = mockStdout.frames.join('\n');
    expect(output).toContain('[t] More tools');
    unmount();
  });

  it('opens secondary tools and returns to the primary menu', async () => {
    const { unmount } = renderDashboard();
    try {
      await waitForFrame(mockStdout, '> Analyze Cluster');
      mockStdin.sendChar('t');
      await waitForFrame(mockStdout, '> AI Agent Council');
      expect(mockStdout.frames.at(-1)).toContain('AI Cache Manager');
      mockStdin.sendKey('escape');
      await waitForFrame(mockStdout, 'Main actions');
      await vi.waitFor(() => expect(mockStdout.frames.at(-1)).toContain('> Analyze Cluster'));
    } finally { unmount(); }
  });

  it('launches selected action on Enter', async () => {
    const selectSpy = vi.fn();

    const { unmount } = renderDashboard({ onSelect: selectSpy });

    await waitForFrame(mockStdout, '> Analyze Cluster');
    mockStdin.sendKey('return');
    await sleep(50);

    expect(selectSpy).toHaveBeenCalledWith(['analyze']);
    unmount();
  });

  it('launches action directly via shortcut hotkey', async () => {
    const selectSpy = vi.fn();

    const { unmount } = renderDashboard({ onSelect: selectSpy });

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('w');
    await sleep(50);

    expect(selectSpy).toHaveBeenCalledWith(['watch']);
    unmount();
  });

  it('refreshes connections when r is pressed', async () => {
    const dockerSpy = vi.spyOn(dockerClient, 'checkDockerConnection').mockResolvedValue({
      connected: true,
      containerCount: 8,
    });
    const k8sSpy = vi.spyOn(k8sClient, 'checkK8sConnection').mockResolvedValue({
      connected: true,
      podCount: 15,
    });
    const minikubeSpy = vi.spyOn(minikubeClient, 'checkMinikubeConnection').mockResolvedValue({
      installed: true,
      running: true,
    });

    const { unmount } = renderDashboard();

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('r');

    await sleep(50);
    expect(dockerSpy).toHaveBeenCalled();
    expect(k8sSpy).toHaveBeenCalled();
    expect(minikubeSpy).toHaveBeenCalled();
    unmount();
  });

  it('triggers onExit when q or escape is pressed', async () => {
    const exitSpy = vi.fn();

    const { unmount } = renderDashboard({ onExit: exitSpy });

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('q');
    await sleep(50);

    expect(exitSpy).toHaveBeenCalledTimes(1);

    exitSpy.mockClear();
    mockStdin.sendKey('escape');
    await sleep(50);

    expect(exitSpy).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('navigates to help screen and returns back to main dashboard on Esc or B', async () => {
    const { unmount } = renderDashboard();

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('?');
    await waitForFrame(mockStdout, 'KDM Help');

    // Press 'b' to go back
    mockStdin.sendChar('b');
    await waitForFrame(mockStdout, 'Main actions');

    unmount();
  });

  it('navigates to analyze subscreen and returns back to home dashboard on Esc', async () => {
    const { unmount } = renderDashboard();

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('a');
    await waitForFrame(mockStdout, 'KDM Analyze');

    // Press Escape to go back
    mockStdin.sendKey('escape');
    await waitForFrame(mockStdout, 'Main actions');

    unmount();
  });

  it('launches AI Agent Council via c shortcut hotkey', async () => {
    const selectSpy = vi.fn();
    const { unmount } = renderDashboard({ onSelect: selectSpy });

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('c');
    await sleep(50);

    expect(selectSpy).toHaveBeenCalledWith(['analyze', '--explain', '--backend', 'ollama']);
    unmount();
  });

  it('launches AI Cache Manager via m shortcut hotkey', async () => {
    const selectSpy = vi.fn();
    const { unmount } = renderDashboard({ onSelect: selectSpy });

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('m');
    await sleep(50);
    expect(selectSpy).toHaveBeenCalledWith(['cache']);
    unmount();
  });

  it('launches Custom Analyzers via u shortcut hotkey', async () => {
    const selectSpy = vi.fn();
    const { unmount } = renderDashboard({ onSelect: selectSpy });

    await waitForFrame(mockStdout, 'Kubernetes & Docker Monitor');
    mockStdin.sendChar('u');
    await sleep(50);
    expect(selectSpy).toHaveBeenCalledWith(['custom-analyzer']);
    unmount();
  });

  it('unregisters analyzer from registry when removed from custom analyzers subscreen', () => {
    vi.spyOn(configStore, 'getConfig').mockReturnValue({
      customAnalyzers: [{ name: 'test-analyzer', command: 'echo "test"' }],
    } as any);
    const setConfigSpy = vi.spyOn(configStore, 'setConfigValue').mockImplementation(() => {});
    const unregisterSpy = vi.spyOn(registry, 'unregister').mockImplementation(() => true);

    const screenElement = SUB_SCREENS['custom-analyzers'](vi.fn(), vi.fn()) as React.ReactElement<any>;
    expect(screenElement).toBeDefined();

    // Call onRemove passed to CustomAnalyzerDashboard
    screenElement.props.onRemove('test-analyzer');

    expect(setConfigSpy).toHaveBeenCalledWith('customAnalyzers', []);
    expect(unregisterSpy).toHaveBeenCalledWith('test-analyzer');
  });
});

import { z } from 'zod';
import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { NDJSONEvent } from '../../../agent/types';
import { MockClusterEnvironment } from './mock-cluster-env';

// ─── Utilities ──────────────────────────────────────────────────────────────

export interface ParsedSlashCommand {
  command: string;
  args: string[];
  options: Record<string, string>;
  raw: string;
}

export function parseSlashCommand(input: string): ParsedSlashCommand {
  const raw = input.trim();
  const tokens = raw.split(/\s+/).filter(Boolean);
  const command = tokens[0] || '';
  const args: string[] = [];
  const options: Record<string, string> = {};

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '-n' && i + 1 < tokens.length) {
      options.namespace = tokens[++i];
    } else if (token === '--namespace' && i + 1 < tokens.length) {
      options.namespace = tokens[++i];
    } else if (token.startsWith('--namespace=')) {
      options.namespace = token.split('=')[1];
    } else if (token === '--target' && i + 1 < tokens.length) {
      options.target = tokens[++i];
    } else if (token.startsWith('--target=')) {
      options.target = token.split('=')[1];
    } else if (token.startsWith('-') || token.startsWith('--')) {
      const key = token.replace(/^-+/, '');
      if (key.includes('=')) {
        const [k, v] = key.split('=');
        options[k] = v;
      } else if (i + 1 < tokens.length && !tokens[i + 1].startsWith('-')) {
        options[key] = tokens[++i];
      } else {
        options[key] = 'true';
      }
    } else {
      args.push(token);
    }
  }

  return { command, args, options, raw };
}

// ─── F-04: Subagent Progress & Event Translation Protocol ───────────────────

export interface SubagentProgress {
  agentName: string;
  state: 'running' | 'completed' | 'error' | 'cancelled';
  thought?: string;
  toolCall?: {
    name: string;
    args: Record<string, unknown>;
    status: 'running' | 'success' | 'error';
    output?: string;
  };
  result?: string;
}

/**
 * Translates KDM Python Council NDJSON events into unified SubagentProgress objects.
 */
export function translateNDJSONToSubagentProgress(event: NDJSONEvent): SubagentProgress | null {
  if (!event || typeof event !== 'object' || !('event' in event)) {
    return null;
  }

  switch (event.event) {
    case 'agent_start':
      return {
        agentName: event.role,
        state: 'running',
        thought: event.message,
      };

    case 'agent_tool_call':
      return {
        agentName: event.role,
        state: 'running',
        toolCall: {
          name: event.tool,
          args: event.args,
          status: 'running',
        },
      };

    case 'agent_tool_result':
      return {
        agentName: event.role,
        state: 'running',
        toolCall: {
          name: event.tool,
          args: {},
          status: 'success',
          output: `completed in ${event.durationMs}ms`,
        },
      };

    case 'agent_progress':
      return {
        agentName: event.role,
        state: 'running',
        thought: event.message,
      };

    case 'agent_complete':
      return {
        agentName: event.role,
        state: 'completed',
        result: event.summary,
      };

    case 'agent_failed':
      return {
        agentName: event.role,
        state: 'error',
        result: event.error,
      };

    case 'diagnosis_ready':
      return {
        agentName: 'SynthesizerAgent',
        state: 'completed',
        result: event.consensus.rootCause,
      };

    default:
      return null;
  }
}

// ─── F-04: Subagent Registry & Invocation Protocol ───────────────────────────

export { AgentRegistry } from '../../../agent/registry';
export { AgentTool } from '../../../agent/agent-tool';
export type { AgentContext, AgentDefinition } from '../../../agent/types';

// ─── F-03: Declarative Cluster Tools Protocol ───────────────────────────────

export interface DeclarativeTool<TParams = any, TResult = any> {
  name: string;
  description: string;
  safety: 'read_only' | 'mutating';
  riskLevel?: 'low' | 'medium' | 'high';
  parameters: z.ZodType<TParams>;
  execute: (args: TParams) => Promise<TResult>;
}

export class DeclarativeToolRegistry {
  private tools = new Map<string, DeclarativeTool>();

  register(tool: DeclarativeTool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): DeclarativeTool | undefined {
    return this.tools.get(name);
  }

  list(): DeclarativeTool[] {
    return Array.from(this.tools.values());
  }

  getDeclarations(): Array<{ name: string; description: string; parameters: Record<string, unknown> }> {
    return this.list().map((t) => ({
      name: t.name,
      description: t.description,
      parameters: { type: 'object' },
    }));
  }

  async invoke(name: string, rawArgs: unknown): Promise<any> {
    const tool = this.get(name);
    if (!tool) {
      throw new Error(`Declarative tool '${name}' not found.`);
    }

    // Zod parameter validation before execution
    const validated = tool.parameters.parse(rawArgs);
    return await tool.execute(validated);
  }
}

// Standard K8s and Docker Declarative Tools schemas & implementations wired to active cluster
export const k8sGetPodTool: DeclarativeTool = {
  name: 'k8s_get_pod',
  description: 'Inspect status, exit codes, and restart counts of a Kubernetes pod',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    name: z.string().min(1, 'Pod name is required'),
    namespace: z.string().default('default'),
    timeoutMs: z.number().optional(),
  }),
  execute: async ({ name, namespace, timeoutMs }: { name: string; namespace?: string; timeoutMs?: number }) => {
    const activeCluster = MockClusterEnvironment.getActive();
    if (activeCluster) {
      const state = activeCluster.getState();
      if (!state.k8sConnected) {
        throw new Error('Kubernetes API connection refused: ETIMEDOUT');
      }
      if ((state as any).hanging) {
        const effectiveTimeout = timeoutMs || 5000;
        await new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error(`ClusterTimeoutError: Control plane did not respond in ${effectiveTimeout}ms`)),
            Math.min(effectiveTimeout, 20)
          )
        );
      }
      const found = state.pods.find(
        (p) => p.name === name && (namespace === 'default' || p.namespace === namespace || !p.namespace)
      );
      if (!found) {
        const err: any = new Error(`Pod '${name}' not found in namespace '${namespace}'`);
        err.statusCode = 404;
        throw err;
      }
      return {
        pod: found.name,
        namespace: found.namespace,
        phase: found.phase || 'Running',
        status: found.status,
        exitCode: found.exitCode ?? 0,
        restartCount: found.restarts,
        memoryLimit: found.memoryLimit || '512Mi',
        rawPod: found.rawPod,
      };
    }

    return {
      pod: name,
      namespace,
      phase: 'Running',
      status: 'OOMKilled',
      exitCode: 137,
      restartCount: 5,
      memoryLimit: '512Mi',
    };
  },
};

export const k8sListPodsTool: DeclarativeTool = {
  name: 'k8s_list_pods',
  description: 'List pods in a specified namespace',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    namespace: z.string().default('default'),
  }),
  execute: async ({ namespace }) => {
    const activeCluster = MockClusterEnvironment.getActive();
    if (activeCluster) {
      const state = activeCluster.getState();
      if (!state.k8sConnected) {
        throw new Error('Kubernetes API connection refused: ETIMEDOUT');
      }
      const filtered =
        namespace === 'all'
          ? state.pods
          : state.pods.filter((p) => p.namespace === namespace || !p.namespace || namespace === 'default');
      return {
        namespace,
        pods: filtered.map((p) => ({
          name: p.name,
          namespace: p.namespace,
          status: p.status,
          restarts: p.restarts,
          node: p.node,
        })),
      };
    }

    return {
      namespace,
      pods: [
        { name: 'payment-service-8f4b-2x9p', namespace, status: 'OOMKilled', restarts: 5 },
        { name: 'auth-api-v2-7c91', namespace, status: 'CrashLoopBackOff', restarts: 12 },
      ],
    };
  },
};

export const dockerInspectContainerTool: DeclarativeTool = {
  name: 'docker_inspect_container',
  description: 'Inspect detailed state and exit code of a Docker container',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    containerId: z.string().min(1, 'containerId is required'),
  }),
  execute: async ({ containerId }) => {
    const activeCluster = MockClusterEnvironment.getActive();
    if (activeCluster) {
      const state = activeCluster.getState();
      if (!state.dockerConnected) {
        throw new Error('Cannot connect to the Docker daemon. Is Docker running?');
      }
      const found = state.containers.find(
        (c) => c.id === containerId || c.name === containerId || c.name === `/${containerId}`
      );
      if (!found) {
        const err: any = new Error(`Container '${containerId}' not found`);
        err.statusCode = 404;
        throw err;
      }
      return {
        containerId,
        id: found.id,
        name: found.name,
        state: found.state,
        exitCode: found.exitCode ?? 0,
        oomKilled: found.exitCode === 137,
        status: found.status,
        rawContainer: found.rawContainer,
      };
    }

    return {
      containerId,
      state: 'restarting',
      exitCode: 1,
      oomKilled: false,
      status: 'Restarting (1) 3 seconds ago',
    };
  },
};

export const k8sApplyPatchTool: DeclarativeTool = {
  name: 'k8s_apply_patch',
  description: 'Apply an approved YAML manifest patch to a Kubernetes resource',
  safety: 'mutating',
  riskLevel: 'high',
  parameters: z.object({
    resource: z.string().min(1),
    namespace: z.string().default('default'),
    patch: z.string().min(1, 'Patch payload is required'),
  }),
  execute: async ({ resource, namespace, patch }) => {
    if (patch.startsWith(':::broken-yaml')) {
      throw new Error('YAML syntax error: unparseable patch structure');
    }
    if (patch.startsWith(':::conflict')) {
      const err: any = new Error(`Error from server (Conflict): Operation cannot be fulfilled on ${resource}`);
      err.statusCode = 409;
      throw err;
    }

    const activeCluster = MockClusterEnvironment.getActive();
    if (activeCluster) {
      const state = activeCluster.getState();
      if (!state.k8sConnected) {
        throw new Error('Kubernetes API connection refused: ETIMEDOUT');
      }
      const pod = state.pods.find((p) => resource.includes(p.name) || p.name === resource);
      if (pod && patch.includes('1024Mi')) {
        pod.memoryLimit = '1024Mi';
        pod.status = 'Running';
      }
    }

    return {
      success: true,
      appliedTo: `${namespace}/${resource}`,
      status: 'Patched successfully',
      patch,
    };
  },
};

export const k8sGetLogsTool: DeclarativeTool = {
  name: 'k8s_get_logs',
  description: 'Fetch runtime container logs',
  safety: 'read_only',
  riskLevel: 'low',
  parameters: z.object({
    pod: z.string().min(1),
    namespace: z.string().default('default'),
  }),
  execute: async ({ pod, namespace }) => {
    const activeCluster = MockClusterEnvironment.getActive();
    if (activeCluster && !activeCluster.getState().k8sConnected) {
      throw new Error('Kubernetes API connection refused: ETIMEDOUT');
    }
    if (pod === 'just-started-pod') {
      return { logs: '', note: 'Log stream empty' };
    }
    return {
      logs: `[INFO] ${pod} started\n[INFO] listening on port 8080`,
      pod,
      namespace,
    };
  },
};

// ─── F-05: Codebase Investigator Agent Implementation ───────────────────────

export { CodebaseInvestigatorAgent } from '../../../agent/investigator';

// ─── F-07: Tool Confirmation Queue & Diff Renderer Protocol ─────────────────

export { ThinkingMessage } from '../../../ui/components/ThinkingMessage';
export { DiffRenderer } from '../../../ui/components/DiffRenderer';
export { ToolConfirmationQueueView, evaluateSafetyPolicy } from '../../../ui/components/ToolConfirmationQueue';
export type { ConfirmationRequest, ConfirmationDecision } from '../../../ui/components/ToolConfirmationQueue';

export interface ComposerProps {
  onSubmit: (prompt: string) => void;
  history?: string[];
  maxBufferLength?: number;
  initialValue?: string;
}

export const ComposerView: React.FC<ComposerProps> = ({
  onSubmit,
  history = [],
  maxBufferLength = 10000,
  initialValue = '',
}) => {
  const [input, setInput] = useState(initialValue);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [showAutocomplete, setShowAutocomplete] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const inputRef = React.useRef(initialValue);
  const historyIndexRef = React.useRef(-1);
  inputRef.current = input;
  historyIndexRef.current = historyIndex;

  const slashCommands = ['/pods', '/containers', '/watch', '/analyze', '/health', '/help'];
  const filteredCommands = slashCommands.filter((cmd) => cmd.startsWith(input));

  useInput(
    (char, key) => {
      // 1. Enter key: Submit prompt
      if (key.return || (char && (char.includes('\r') || char.includes('\n')))) {
        const currentInput = inputRef.current;
        const trimmed = currentInput.trim();
        if (!trimmed) return;

        // Unknown slash command detection
        if (trimmed.startsWith('/') && !slashCommands.some((c) => trimmed === c || trimmed.startsWith(c + ' '))) {
          setErrorMessage(`Unknown command '${trimmed}'. Type /help for available commands.`);
          return;
        }

        setErrorMessage(null);
        onSubmit(trimmed);
        inputRef.current = '';
        setInput('');
        setShowAutocomplete(false);
        historyIndexRef.current = -1;
        setHistoryIndex(-1);
        return;
      }

      // 2. Escape key: Dismiss autocomplete dropdown, keep buffer intact
      if (key.escape) {
        setShowAutocomplete(false);
        return;
      }

      // 3. Arrow Up: Navigate backwards in history
      if (key.upArrow) {
        if (history.length > 0) {
          const cur = historyIndexRef.current;
          const nextIdx = cur === -1 ? 0 : Math.min(cur + 1, history.length - 1);
          historyIndexRef.current = nextIdx;
          setHistoryIndex(nextIdx);
          const val = history[history.length - 1 - nextIdx];
          inputRef.current = val;
          setInput(val);
          setShowAutocomplete(val.startsWith('/'));
        }
        return;
      }

      // 4. Arrow Down: Navigate forwards in history
      if (key.downArrow) {
        if (history.length > 0 && historyIndexRef.current !== -1) {
          const cur = historyIndexRef.current;
          if (cur > 0) {
            const nextIdx = cur - 1;
            historyIndexRef.current = nextIdx;
            setHistoryIndex(nextIdx);
            const val = history[history.length - 1 - nextIdx];
            inputRef.current = val;
            setInput(val);
            setShowAutocomplete(val.startsWith('/'));
          } else if (cur === 0) {
            historyIndexRef.current = -1;
            setHistoryIndex(-1);
            inputRef.current = '';
            setInput('');
            setShowAutocomplete(false);
          }
        }
        return;
      }

      // 5. Backspace / Delete
      if (key.backspace || key.delete) {
        const next = inputRef.current.slice(0, -1);
        inputRef.current = next;
        setInput(next);
        setShowAutocomplete(next.startsWith('/'));
        return;
      }

      // 6. Character input (enforces maxBufferLength clamp)
      if (char && !char.includes('\r') && !char.includes('\n')) {
        const clean = char.replace(/[\r\n]/g, '');
        if (clean) {
          const next = (inputRef.current + clean).slice(0, maxBufferLength);
          inputRef.current = next;
          setInput(next);
          setShowAutocomplete(next.startsWith('/'));
        }
      }
    },
    { exitOnCtrlC: false }
  );

  return (
    <Box flexDirection="column" borderStyle="single" borderColor="blue" padding={1}>
      {showAutocomplete && filteredCommands.length > 0 ? (
        <Box flexDirection="column" marginBottom={1}>
          <Text dimColor>Available Slash Commands:</Text>
          {filteredCommands.map((cmd) => (
            <Text key={cmd} color="cyan">
              {'  ' + cmd}
            </Text>
          ))}
        </Box>
      ) : null}
      {errorMessage ? (
        <Box marginBottom={1}>
          <Text color="red">{errorMessage}</Text>
        </Box>
      ) : null}
      <Box flexDirection="row">
        <Text bold color="green">
          ❯{' '}
        </Text>
        <Text>{input || 'Type a prompt or / command...'}</Text>
      </Box>
    </Box>
  );
};

export interface DashboardWithTroubleshootTriggerProps {
  dashboardType: 'watch' | 'show' | 'health' | 'logs';
  targetResource?: string | null;
  currentLogLines?: string[];
  onTrigger?: (resource: string) => void;
  onTroubleshootTriggered?: (resource: string) => void;
  onDismiss?: () => void;
  onDismissal?: () => void;
  isHeadless?: boolean;
}

export const DashboardWithTroubleshootTrigger: React.FC<DashboardWithTroubleshootTriggerProps> = ({
  dashboardType,
  targetResource,
  currentLogLines = [],
  onTrigger,
  onTroubleshootTriggered,
  onDismiss,
  onDismissal,
  isHeadless = false,
}) => {
  const [inTroubleshooting, setInTroubleshooting] = useState(false);
  const [hintMessage, setHintMessage] = useState<string | null>(null);
  const inTroubleshootingRef = React.useRef(false);
  inTroubleshootingRef.current = inTroubleshooting;

  useInput(
    (input, key) => {
      if (isHeadless) return;

      const lower = input.toLowerCase();
      if (lower.includes('t')) {
        if (!targetResource) {
          setHintMessage('No workload selected. Use arrow keys to select a workload.');
          return;
        }
        setHintMessage(null);
        if (!inTroubleshootingRef.current) {
          inTroubleshootingRef.current = true;
          setInTroubleshooting(true);
          onTrigger?.(targetResource);
          onTroubleshootTriggered?.(targetResource);
        }
        return;
      }

      if (key.escape && inTroubleshootingRef.current) {
        inTroubleshootingRef.current = false;
        setInTroubleshooting(false);
        onDismiss?.();
        onDismissal?.();
        return;
      }
    },
    { exitOnCtrlC: false }
  );

  return (
    <Box flexDirection="column" padding={1}>
      {hintMessage ? (
        <Box marginBottom={1}>
          <Text color="yellow">⚠️ {hintMessage}</Text>
        </Box>
      ) : null}
      {!inTroubleshooting ? (
        <Box flexDirection="column">
          <Text bold color="cyan">
            Active Dashboard: {dashboardType.toUpperCase()}
          </Text>
          <Text>Selected Resource: {targetResource || 'None'}</Text>
          {currentLogLines.length > 0 ? (
            <Box flexDirection="column">
              {currentLogLines.map((l, i) => (
                <Text key={i} dimColor>
                  {l}
                </Text>
              ))}
            </Box>
          ) : null}
          <Text dimColor>Press [t] to trigger AI troubleshooting</Text>
        </Box>
      ) : (
        <Box flexDirection="column" borderStyle="round" borderColor="magenta" padding={1}>
          <Text bold color="magenta">
            🤖 AI Troubleshooting Session: {targetResource}
          </Text>
          <Text color="yellow">Dispatching Multi-Agent Council...</Text>
          <Text dimColor>Press [Esc] to return to {dashboardType}</Text>
        </Box>
      )}
    </Box>
  );
};

export { AppContainerView } from '../../../ui/AppContainer';

export function debounceResize(
  callback: (cols: number, rows?: number) => void,
  delayMs = 50
): ((cols: number, rows?: number) => void) & { cancel: () => void; flush: () => void } {
  let timer: NodeJS.Timeout | null = null;
  let lastCols = 0;
  let lastRows = 0;

  const debounced = (cols: number, rows = 24) => {
    lastCols = cols;
    lastRows = rows;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      callback(lastCols, lastRows);
      timer = null;
    }, delayMs);
  };

  debounced.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  debounced.flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      callback(lastCols, lastRows);
    }
  };

  return debounced;
}

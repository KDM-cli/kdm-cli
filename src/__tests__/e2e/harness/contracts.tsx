import { z } from 'zod';
import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { MockClusterEnvironment, type MockClusterState, type MockContainerState, type MockPodState } from './mock-cluster-env';

// ─── Utilities ──────────────────────────────────────────────────────────────

export { parseSlashCommand } from '../../../ui/components/Composer';

// ─── F-04: Subagent Progress & Event Translation Protocol ───────────────────

export { translateNDJSONToSubagentProgress } from '../../../agent/event-translator';
export type { SubagentProgress } from '../../../agent/types';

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
    const validated = tool.parameters.parse(rawArgs);
    return await tool.execute(validated);
  }
}

function requireK8sConnected(state: MockClusterState): void {
  if (!state.k8sConnected) {
    throw new Error('Kubernetes API connection refused: ETIMEDOUT');
  }
}

function requireDockerConnected(state: MockClusterState): void {
  if (!state.dockerConnected) {
    throw new Error('Cannot connect to the Docker daemon. Is Docker running?');
  }
}

async function waitForHangingCluster(state: MockClusterState, timeoutMs?: number): Promise<void> {
  if (!(state as any).hanging) return;
  const effectiveTimeout = timeoutMs || 5000;
  await new Promise((_, reject) =>
    setTimeout(
      () => reject(new Error(`ClusterTimeoutError: Control plane did not respond in ${effectiveTimeout}ms`)),
      Math.min(effectiveTimeout, 20)
    )
  );
}

function findMatchingPod(pods: MockPodState[], name: string, namespace: string): MockPodState {
  const found = pods.find(
    (p) => p.name === name && (namespace === 'default' || p.namespace === namespace || !p.namespace)
  );
  if (!found) {
    const err: any = new Error(`Pod '${name}' not found in namespace '${namespace}'`);
    err.statusCode = 404;
    throw err;
  }
  return found;
}

function formatPodDetail(found: MockPodState) {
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

function filterClusterPods(pods: MockPodState[], namespace: string): MockPodState[] {
  if (namespace === 'all') return pods;
  return pods.filter((p) => p.namespace === namespace || !p.namespace || namespace === 'default');
}

function findMatchingContainer(containers: MockContainerState[], containerId: string): MockContainerState {
  const found = containers.find(
    (c) => c.id === containerId || c.name === containerId || c.name === `/${containerId}`
  );
  if (!found) {
    const err: any = new Error(`Container '${containerId}' not found`);
    err.statusCode = 404;
    throw err;
  }
  return found;
}

function validatePatchPayload(resource: string, patch: string): void {
  if (patch.startsWith(':::broken-yaml')) {
    throw new Error('YAML syntax error: unparseable patch structure');
  }
  if (patch.startsWith(':::conflict')) {
    const err: any = new Error(`Error from server (Conflict): Operation cannot be fulfilled on ${resource}`);
    err.statusCode = 409;
    throw err;
  }
}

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
  execute: async ({ name, namespace = 'default', timeoutMs }: { name: string; namespace?: string; timeoutMs?: number }) => {
    const activeCluster = MockClusterEnvironment.getActive();
    if (!activeCluster) {
      return {
        pod: name,
        namespace,
        phase: 'Running',
        status: 'OOMKilled',
        exitCode: 137,
        restartCount: 5,
        memoryLimit: '512Mi',
      };
    }
    const state = activeCluster.getState();
    requireK8sConnected(state);
    await waitForHangingCluster(state, timeoutMs);
    return formatPodDetail(findMatchingPod(state.pods, name, namespace));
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
    if (!activeCluster) {
      return {
        namespace,
        pods: [
          { name: 'payment-service-8f4b-2x9p', namespace, status: 'OOMKilled', restarts: 5 },
          { name: 'auth-api-v2-7c91', namespace, status: 'CrashLoopBackOff', restarts: 12 },
        ],
      };
    }
    const state = activeCluster.getState();
    requireK8sConnected(state);
    const filtered = filterClusterPods(state.pods, namespace);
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
    if (!activeCluster) {
      return {
        containerId,
        state: 'restarting',
        exitCode: 1,
        oomKilled: false,
        status: 'Restarting (1) 3 seconds ago',
      };
    }
    const state = activeCluster.getState();
    requireDockerConnected(state);
    const found = findMatchingContainer(state.containers, containerId);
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
    validatePatchPayload(resource, patch);
    const activeCluster = MockClusterEnvironment.getActive();
    if (activeCluster) {
      const state = activeCluster.getState();
      requireK8sConnected(state);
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
    if (activeCluster) requireK8sConnected(activeCluster.getState());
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

export { Composer as ComposerView } from '../../../ui/components/Composer';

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

function DashboardOverviewView({ dashboardType, targetResource, currentLogLines }: {
  dashboardType: string;
  targetResource?: string | null;
  currentLogLines: string[];
}) {
  return (
    <Box flexDirection="column">
      <Text bold color="cyan">Active Dashboard: {dashboardType.toUpperCase()}</Text>
      <Text>Selected Resource: {targetResource || 'None'}</Text>
      {currentLogLines.map((l, i) => (
        <Text key={i} dimColor>{l}</Text>
      ))}
      <Text dimColor>Press [t] to trigger AI troubleshooting</Text>
    </Box>
  );
}

function TroubleshootingOverlayView({ dashboardType, targetResource }: {
  dashboardType: string;
  targetResource?: string | null;
}) {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="magenta" padding={1}>
      <Text bold color="magenta">🤖 AI Troubleshooting Session: {targetResource}</Text>
      <Text color="yellow">Dispatching Multi-Agent Council...</Text>
      <Text dimColor>Press [Esc] to return to {dashboardType}</Text>
    </Box>
  );
}

function applyTroubleshootStart(ctx: {
  targetResource?: string;
  inTroubleshootingRef: React.MutableRefObject<boolean>;
  setHintMessage: (msg: string | null) => void;
  setInTroubleshooting: (val: boolean) => void;
  onTrigger?: (resource: string) => void;
  onTroubleshootTriggered?: (resource: string) => void;
}) {
  if (!ctx.targetResource) {
    ctx.setHintMessage('No workload selected. Use arrow keys to select a workload.');
    return;
  }
  ctx.setHintMessage(null);
  if (ctx.inTroubleshootingRef.current) return;
  ctx.inTroubleshootingRef.current = true;
  ctx.setInTroubleshooting(true);
  ctx.onTrigger?.(ctx.targetResource);
  ctx.onTroubleshootTriggered?.(ctx.targetResource);
}

function applyTroubleshootDismiss(ctx: {
  inTroubleshootingRef: React.MutableRefObject<boolean>;
  setInTroubleshooting: (val: boolean) => void;
  onDismiss?: () => void;
  onDismissal?: () => void;
}) {
  if (!ctx.inTroubleshootingRef.current) return;
  ctx.inTroubleshootingRef.current = false;
  ctx.setInTroubleshooting(false);
  ctx.onDismiss?.();
  ctx.onDismissal?.();
}

function TroubleshootHintBanner({ hintMessage }: { hintMessage: string | null }) {
  if (!hintMessage) return null;
  return (
    <Box marginBottom={1}>
      <Text color="yellow">⚠️ {hintMessage}</Text>
    </Box>
  );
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
      if (input.toLowerCase().includes('t')) {
        applyTroubleshootStart({
          targetResource,
          inTroubleshootingRef,
          setHintMessage,
          setInTroubleshooting,
          onTrigger,
          onTroubleshootTriggered,
        });
        return;
      }
      if (key.escape) {
        applyTroubleshootDismiss({ inTroubleshootingRef, setInTroubleshooting, onDismiss, onDismissal });
      }
    },
    { exitOnCtrlC: false }
  );

  return (
    <Box flexDirection="column" padding={1}>
      <TroubleshootHintBanner hintMessage={hintMessage} />
      {inTroubleshooting ? (
        <TroubleshootingOverlayView dashboardType={dashboardType} targetResource={targetResource} />
      ) : (
        <DashboardOverviewView
          dashboardType={dashboardType}
          targetResource={targetResource}
          currentLogLines={currentLogLines}
        />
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
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };

  debounced.flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    callback(lastCols, lastRows);
  };

  return debounced;
}

import React, { useState, useRef, useEffect, type FC } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import { DiffRenderer } from './DiffRenderer.js';
import { formatToolArgs } from './SubagentProgressDisplay.js';

export interface ConfirmationRequest {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  diff?: string;
  riskLevel: 'low' | 'medium' | 'high';
  prompt: string;
  timestamp?: number;
}

export type ConfirmationDecision = 'ALLOW' | 'DENY' | 'EDIT';

export interface ToolConfirmationQueueProps {
  request?: ConfirmationRequest;
  requests?: ConfirmationRequest[];
  queue?: ConfirmationRequest[];
  currentIndex?: number;
  onDecision: (
    decision: ConfirmationDecision,
    request: ConfirmationRequest,
    editedArgs?: Record<string, unknown>
  ) => void;
  onResolve?: (id: string, decision: ConfirmationDecision) => void;
  onAbort?: () => void;
  interactive?: boolean;
  terminalWidth?: number;
  availableTerminalHeight?: number;
}

const DESTRUCTIVE_PATTERNS = [
  /\brm\s+(?:.*?\s+)?(-[a-z0-9]*r[a-z0-9]*f[a-z0-9]*|-[a-z0-9]*f[a-z0-9]*r[a-z0-9]*|-[a-z0-9]*r[a-z0-9]*\s+-[a-z0-9]*f[a-z0-9]*|-[a-z0-9]*f[a-z0-9]*\s+-[a-z0-9]*r[a-z0-9]*|--recursive\s+--force|--force\s+--recursive)(?:\s+.*?)*\s+\//i,
  /\bkubectl\s+delete\s+(namespaces?|ns)\s+(kube-system|default|production)\b/i,
  /mkfs/i,
  /dd\s+if=/i,
];

const RISK_COLORS: Record<ConfirmationRequest['riskLevel'], string> = {
  high: 'red',
  medium: 'yellow',
  low: 'green',
};

/**
 * Evaluates safety policy against dangerous or destructive cluster mutations.
 */
export function evaluateSafetyPolicy(command: string): { allowed: boolean; violation?: string } {
  for (const pattern of DESTRUCTIVE_PATTERNS) {
    if (pattern.test(command)) {
      return {
        allowed: false,
        violation: `Destructive command permanently blocked by safety policy: ${command}`,
      };
    }
  }
  return { allowed: true };
}

function extractCommandString(currentRequest?: ConfirmationRequest): string {
  if (!currentRequest) return '';
  const { args, toolName } = currentRequest;
  const candidates = [args.command, args.cmd, args.script, args.raw, toolName];
  return String(candidates.find(Boolean) ?? toolName);
}

function isDenyKey(lower: string, key: Key): boolean {
  if (lower === 'n') return true;
  return Boolean(key.escape || key.return);
}

function resolveSafeWidth(terminalWidth?: number): number | undefined {
  return terminalWidth ? Math.max(0, Math.floor(terminalWidth)) : undefined;
}

function resolveAllRequests({ queue, requests, request }: Pick<ToolConfirmationQueueProps, 'queue' | 'requests' | 'request'>) {
  if (queue) return queue;
  if (requests) return requests;
  return request ? [request] : [];
}

function dispatchAllowedKeyAction(ctx: {
  lower: string;
  currentRequest: ConfirmationRequest;
  onDecision: (target: ConfirmationRequest, decision: ConfirmationDecision) => void;
}) {
  if (ctx.lower === 'y') ctx.onDecision(ctx.currentRequest, 'ALLOW');
  if (ctx.lower === 'e') ctx.onDecision(ctx.currentRequest, 'EDIT');
}

function handleQueueKeyInput(ctx: {
  input: string;
  key: Key;
  policyAllowed: boolean;
  currentRequest: ConfirmationRequest;
  onAbort?: () => void;
  onDecision: (target: ConfirmationRequest, decision: ConfirmationDecision) => void;
}) {
  const lower = ctx.input.toLowerCase();
  if (ctx.key.ctrl && lower === 'c') {
    ctx.onAbort?.();
    ctx.onDecision(ctx.currentRequest, 'DENY');
    return;
  }
  if (isDenyKey(lower, ctx.key)) {
    ctx.onDecision(ctx.currentRequest, 'DENY');
    return;
  }
  if (ctx.policyAllowed) {
    dispatchAllowedKeyAction({ lower, currentRequest: ctx.currentRequest, onDecision: ctx.onDecision });
  }
}

function EmptyConfirmationCard({ width }: { width?: number }) {
  return (
    <Box padding={1} width={width}>
      <Text dimColor>No pending confirmations.</Text>
    </Box>
  );
}

function PolicyBlockedCard({ violation, width }: { violation?: string; width?: number }) {
  return (
    <Box flexDirection="column" borderStyle="double" borderColor="red" padding={1} width={width}>
      <Text bold color="red">⛔ POLICY VIOLATION: COMMAND BLOCKED</Text>
      <Text color="red">{violation}</Text>
      <Box marginTop={1}>
        <Text dimColor>
          Execution prohibited by automated safety gate. Press <Text color="red">[n]</Text>,{' '}
          <Text color="white">[Enter]</Text>, or <Text color="white">[Esc]</Text> to dismiss.
        </Text>
      </Box>
    </Box>
  );
}

function ConfirmationDiffSection({ diff, width }: { diff?: string; width?: number }) {
  if (!diff) return null;
  return (
    <Box marginBottom={1}>
      <DiffRenderer diff={diff} terminalWidth={width} />
    </Box>
  );
}

function ConfirmationCard({ request, index, total, width }: {
  request: ConfirmationRequest;
  index: number;
  total: number;
  width?: number;
}) {
  const riskColor = RISK_COLORS[request.riskLevel];
  const riskBadge = `[${request.riskLevel.toUpperCase()} RISK ACTION REQUIRED]`;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={riskColor} padding={1} width={width}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={riskColor}>{riskBadge}</Text>
        <Text dimColor>Queue: {index + 1} of {total} (ID: {request.id})</Text>
      </Box>

      <Box flexDirection="column" marginY={1}>
        <Box flexDirection="row">
          <Text bold>Tool: </Text>
          <Text color="cyan">{request.toolName}</Text>
        </Box>
        <Box flexDirection="row">
          <Text bold>Args: </Text>
          <Text color="white">{formatToolArgs(request.args)}</Text>
        </Box>
      </Box>

      <Box marginBottom={1}>
        <Text bold>{request.prompt}</Text>
      </Box>

      <ConfirmationDiffSection diff={request.diff} width={width} />

      <Box marginTop={1}>
        <Text bold>
          Press <Text color="green">[y]</Text> to Approve, <Text color="red">[n]</Text> to Deny,{' '}
          <Text color="yellow">[e]</Text> to Edit
        </Text>
      </Box>
    </Box>
  );
}

function nextQueueIndex(prev: number, decidingId: string, list: ConfirmationRequest[]): number {
  const next = list[prev]?.id === decidingId ? prev + 1 : prev;
  return Math.min(next, Math.max(0, list.length - 1));
}

function renderQueueView(ctx: {
  currentRequest?: ConfirmationRequest;
  policy: { allowed: boolean; violation?: string };
  internalIndex: number;
  total: number;
  width?: number;
}) {
  if (!ctx.currentRequest) return <EmptyConfirmationCard width={ctx.width} />;
  if (!ctx.policy.allowed) return <PolicyBlockedCard violation={ctx.policy.violation} width={ctx.width} />;
  return (
    <ConfirmationCard
      request={ctx.currentRequest}
      index={ctx.internalIndex}
      total={ctx.total}
      width={ctx.width}
    />
  );
}

/**
 * ToolConfirmationQueue component:
 * Interactive confirmation queue gating mutating/dangerous cluster operations with
 * risk safety badges (low, medium, high), safety policy checks, embedded diffs,
 * and keyboard approval ([y] Approve, [n] Deny, [e] Edit).
 */
export const ToolConfirmationQueue: FC<ToolConfirmationQueueProps> = ({
  request,
  requests,
  queue,
  currentIndex = 0,
  onDecision,
  onResolve,
  onAbort,
  interactive = true,
  terminalWidth,
}) => {
  const allRequests = resolveAllRequests({ queue, requests, request });
  const allRequestsRef = useRef(allRequests);
  allRequestsRef.current = allRequests;
  const [internalIndex, setInternalIndex] = useState(currentIndex);
  const currentRequest = allRequests[internalIndex];
  const handledRef = useRef(false);

  useEffect(() => {
    setInternalIndex((prev) => Math.min(prev, Math.max(0, allRequests.length - 1)));
  }, [allRequests.length]);

  useEffect(() => {
    handledRef.current = false;
  }, [currentRequest?.id]);

  const policy = evaluateSafetyPolicy(extractCommandString(currentRequest));

  const applyDecision = (target: ConfirmationRequest, decision: ConfirmationDecision) => {
    handledRef.current = true;
    onDecision(decision, target);
    onResolve?.(target.id, decision);

    if (internalIndex + 1 < allRequests.length) {
      setTimeout(() => {
        setInternalIndex((prev) => nextQueueIndex(prev, target.id, allRequestsRef.current));
        handledRef.current = false;
      }, 30);
    }
  };

  useInput((input, key) => {
    if (!interactive || handledRef.current) return;
    if (!currentRequest) return;
    handleQueueKeyInput({
      input,
      key,
      policyAllowed: policy.allowed,
      currentRequest,
      onAbort,
      onDecision: applyDecision,
    });
  });

  return renderQueueView({
    currentRequest,
    policy,
    internalIndex,
    total: allRequests.length,
    width: resolveSafeWidth(terminalWidth),
  });
};

export const ToolConfirmationQueueView = ToolConfirmationQueue;

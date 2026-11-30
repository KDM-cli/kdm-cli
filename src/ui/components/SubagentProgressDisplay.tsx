import React, { useState, type FC } from 'react';
import { Box, Text, useInput } from 'ink';
import { ThinkingMessage } from './ThinkingMessage.js';
import { InkSpinner } from './InkSpinner.js';
import { getAgentDisplayName, getAgentIcon } from '../council-state.js';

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

export interface SubagentActivityItem {
  id: string;
  type: 'thought' | 'tool_call';
  content?: string;
  displayName?: string;
  description?: string;
  args?: Record<string, unknown> | string;
  status?: 'running' | 'completed' | 'error' | 'cancelled';
}

export interface SubagentProgressDisplayProps {
  progress?: SubagentProgress;
  subagents?: SubagentProgress[];
  activeAgentName?: string;
  initiallyExpanded?: boolean;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  interactive?: boolean;
  borderStyle?: 'round' | 'single' | 'double';
  title?: string;
  terminalWidth?: number;
  availableTerminalHeight?: number;
  historyOverrides?: SubagentActivityItem[];
}

/**
 * Formats tool call arguments cleanly into key="val" pairs, truncated to max 60 chars.
 */
export function formatToolArgs(args: Record<string, unknown> | string | undefined): string {
  if (!args) return '';
  if (typeof args === 'string') {
    try {
      const parsed = JSON.parse(args);
      return formatToolArgs(parsed);
    } catch {
      return args.length > 60 ? args.slice(0, 60) + '...' : args;
    }
  }

  try {
    const entries = Object.entries(args);
    if (entries.length === 0) return '';

    const formatted = entries
      .map(([k, v]) => {
        if (typeof v === 'string') return `${k}="${v}"`;
        if (typeof v === 'bigint') return `${k}=${v.toString()}n`;
        try {
          return `${k}=${JSON.stringify(v)}`;
        } catch {
          return `${k}=[Complex]`;
        }
      })
      .join(', ');

    return formatted.length > 60 ? formatted.slice(0, 60) + '...' : formatted;
  } catch {
    return String(args).slice(0, 60);
  }
}

/**
 * SubagentProgressDisplay component:
 * Real-time multi-agent observability card rendering subagent status,
 * live streaming thoughts (💭), active tool calls with spinners, checkmarks,
 * cancelled alerts, duration/args formatting, and Ctrl+O expandable cards.
 */
const statusStyles = {
  running: { color: 'cyan', icon: <Text bold color="yellow"><InkSpinner /></Text> },
  completed: { color: 'green', icon: <Text bold color="green">✔</Text> },
  error: { color: 'red', icon: <Text bold color="red">✖</Text> },
  cancelled: { color: 'yellow', icon: <Text bold color="yellow">ℹ</Text> },
};

const statusMessages: Record<SubagentProgress['state'], (agent: SubagentProgress) => string> = {
  running: agent => agent.thought || `Running subagent ${agent.agentName}...`,
  completed: agent => agent.result || `Subagent ${agent.agentName} completed.`,
  error: agent => `Subagent ${agent.agentName} failed: ${agent.result || 'Unknown error'}`,
  cancelled: agent => `Subagent ${agent.agentName} was cancelled.`,
};

const toolIcons = {
  running: <Text color="yellow"><InkSpinner /> </Text>,
  success: <Text bold color="green">✔ </Text>,
  error: <Text bold color="red">✖ </Text>,
};

function ToolProgress({ tool, name, expanded, cancelled }: {
  tool: NonNullable<SubagentProgress['toolCall']>;
  name: string;
  expanded: boolean;
  cancelled: boolean;
}) {
  return (
    <Box paddingLeft={4} flexDirection="column" marginTop={expanded ? 1 : 0}>
      <Box flexDirection="row">
        <Text bold color="yellow">⚡ Active Tool: </Text>
        <Text color="cyan">[{name}] </Text>
        {toolIcons[tool.status]}
        <Text bold color="white" strikethrough={cancelled}>{tool.name}</Text>
        {tool.output && <Text dimColor> ({tool.output})</Text>}
      </Box>
      <Box paddingLeft={2}>
        <Text color="white">→ </Text>
        <Text color="green">{tool.name}({formatToolArgs(tool.args)})</Text>
      </Box>
      {expanded && tool.output && (
        <Box paddingLeft={4}>
          <Text dimColor italic wrap="wrap">Output: {tool.output}</Text>
        </Box>
      )}
    </Box>
  );
}

function AgentProgressCard({ agent, expanded, width }: { agent: SubagentProgress; expanded: boolean; width?: number }) {
  const displayName = getAgentDisplayName(agent.agentName) || agent.agentName;
  const style = statusStyles[agent.state];
  const cancelled = agent.state === 'cancelled';
  return (
    <Box flexDirection="column" borderStyle={expanded ? 'single' : undefined} borderColor={style.color} paddingX={expanded ? 1 : 0}>
      <Box flexDirection="row" alignItems="center">
        <Text>  </Text>
        {style.icon}
        <Text> {getAgentIcon(agent.agentName)} </Text>
        <Text bold color={style.color} strikethrough={cancelled}>{displayName}: </Text>
        <Text italic color={style.color} wrap="wrap">{statusMessages[agent.state](agent)}</Text>
      </Box>
      {agent.thought && (
        <Box paddingLeft={4} marginTop={expanded ? 1 : 0}>
          <ThinkingMessage thought={agent.thought} compact={!expanded} terminalWidth={width} />
        </Box>
      )}
      {agent.toolCall && <ToolProgress tool={agent.toolCall} name={displayName} expanded={expanded} cancelled={cancelled} />}
      {expanded && agent.result && agent.state !== 'error' && (
        <Box paddingLeft={4} marginTop={1}><Text color="green" wrap="wrap">Result: {agent.result}</Text></Box>
      )}
    </Box>
  );
}

function ActivityHistory({ entries }: { entries: SubagentActivityItem[] }) {
  return <>{entries.map(item => (
    <Box key={item.id} paddingLeft={2} flexDirection="row">
      <Text dimColor>[{item.type}] </Text>
      <Text color="cyan">{item.displayName || item.id}: </Text>
      <Text wrap="wrap">{item.content || formatToolArgs(item.args)}</Text>
    </Box>
  ))}</>;
}

function AgentProgressHeader({ agents, title, expanded }: { agents: SubagentProgress[]; title: string; expanded: boolean }) {
  const tally = { running: 0, completed: 0, error: 0, cancelled: 0 };
  for (const agent of agents) tally[agent.state]++;
  const failures = tally.error ? `, ${tally.error} failed` : '';
  const cancellations = tally.cancelled ? `, ${tally.cancelled} cancelled` : '';
  return (
    <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
      <Text bold color="cyan">
        {title} ({agents.length} agents: {tally.running} running, {tally.completed} completed{failures}{cancellations})
      </Text>
      <Text dimColor>(ctrl+o to {expanded ? 'collapse' : 'expand'})</Text>
    </Box>
  );
}

export const SubagentProgressDisplay: FC<SubagentProgressDisplayProps> = ({
  progress,
  subagents,
  initiallyExpanded = false,
  isExpanded: controlledExpanded,
  onToggleExpand,
  interactive = true,
  borderStyle = 'round',
  title = '🤖 Active Multi-Agent Observability',
  terminalWidth,
  historyOverrides = [],
}) => {
  const [internalExpanded, setInternalExpanded] = useState(initiallyExpanded);
  const expanded = controlledExpanded ?? internalExpanded;
  const toggleExpand = onToggleExpand ?? (() => setInternalExpanded(previous => !previous));

  useInput((input, key) => {
    if (key.ctrl && input.toLowerCase() === 'o') toggleExpand();
  }, { isActive: interactive });

  const agents = progress ? [progress] : subagents ?? [];
  if (!agents.length && !historyOverrides.length) return null;

  const width = terminalWidth ? Math.max(0, Math.floor(terminalWidth)) : undefined;
  const hasFailure = agents.some(agent => agent.state === 'error');
  return (
    <Box flexDirection="column" borderStyle={borderStyle} borderColor={hasFailure ? 'red' : 'cyan'} padding={1} width={width}>
      <AgentProgressHeader agents={agents} title={title} expanded={expanded} />
      <Box flexDirection="column" gap={1}>
        {agents.map(agent => <AgentProgressCard key={agent.agentName} agent={agent} expanded={expanded} width={width} />)}
        <ActivityHistory entries={historyOverrides} />
      </Box>
    </Box>
  );
};

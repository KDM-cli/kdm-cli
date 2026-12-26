import React, { useEffect, useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import { KeyHint } from './KeyHint';
import { InkSpinner } from './InkSpinner';
import { ActiveToolPanel } from './ActiveToolPanel';
import type { AgentState, CouncilDashboardState } from '../council-state';

const labels = {
  pending: ['gray', '○ Queued'],
  running: ['cyan', 'Working'],
  completed: ['green', '✓ Done'],
  failed: ['red', '× Failed'],
} as const;

const tasks = {
  runtime: 'Logs and exits',
  config: 'Settings and probes',
  resource: 'Capacity and limits',
  synthesizer: 'Waiting for specialist reports',
};

function Clock() {
  const [start] = useState(Date.now);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [start]);
  return <Text dimColor>{seconds}s</Text>;
}

function Agent({ agent, card = false, tiny = false }: { agent: AgentState; card?: boolean; tiny?: boolean }) {
  const [color, label] = labels[agent.status];
  const message = agent.status === 'pending' ? tasks[agent.role] : agent.message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
  const badge = <Text color={color}>{agent.status === 'running' && <><InkSpinner /> </>}{label}</Text>;
  if (!card) return (
    <Box gap={1}>
      <Box width={15}><Text bold={agent.status === 'running'}>{agent.name}</Text></Box>
      <Box width={10}>{badge}</Box>
      {!tiny && <Text dimColor wrap="truncate-end">{message}</Text>}
    </Box>
  );
  return (
    <Box flexDirection="column" flexGrow={1} flexBasis={0} minWidth={0} borderStyle="round" borderColor={color} paddingX={1}>
      <Box justifyContent="space-between"><Text bold>{agent.name}</Text>{badge}</Box>
      <Text dimColor wrap="truncate-end">{message}</Text>
    </Box>
  );
}

/** Reports are collected in parallel. The lead receives them only when review starts. */
function Handoff({ specialists, lead }: { specialists: AgentState[]; lead: AgentState }) {
  const names = (agents: AgentState[]) => agents.map(agent => agent.name.replace(/ Agent$/, '')).join(' + ');
  const ready = names(specialists.filter(a => a.status === 'completed'));
  const waiting = names(specialists.filter(a => a.status === 'pending' || a.status === 'running'));
  if (lead.status === 'failed') {
    return <Text color="red">Lead SRE · Review failed</Text>;
  }
  if (lead.status === 'completed') {
    return <Text bold color="green">✓ Lead SRE → Diagnosis ready</Text>;
  }
  if (lead.status === 'running') {
    return (
      <Box flexDirection="column">
        <Text bold color="cyan">{ready && ready + ' → '}Lead SRE</Text>
        <Text><InkSpinner /> Reviewing · {lead.message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')}</Text>
      </Box>
    );
  }
  if (!ready && !waiting) return <Text color="red">No reports available for Lead SRE</Text>;
  return (
    <Box flexDirection="column">
      {ready && <Text color="green">✓ {ready} ready</Text>}
      <Text><Text bold>Lead SRE</Text><Text dimColor>  ○ Queued{waiting && ' · Waiting for ' + waiting}</Text></Text>
    </Box>
  );
}

/** One incident at a time. Only observed events advance the stages and counters. */
export function CouncilLiveView({ state, target }: { state: CouncilDashboardState; target?: string }) {
  const { columns, rows } = useWindowSize();
  const wide = columns >= 96 && rows >= 22;
  const tiny = columns < 52;
  const { runtime, config, resource, synthesizer } = state.agents;
  const specialists = [runtime, config, resource];
  const done = specialists.filter(a => a.status === 'completed').length;
  const failed = specialists.filter(a => a.status === 'failed').length;
  const phase = state.error ? 'Interrupted' : state.consensus ? 'Diagnosis ready'
    : state.ruleMatched ? 'Rule matched' : synthesizer.status === 'failed' ? 'Review failed'
    : synthesizer.status === 'completed' ? 'Review complete' : synthesizer.status === 'running' ? 'Lead review'
    : specialists.some(a => a.status !== 'pending') ? 'Investigating' : 'Checking evidence';
  return (
    <Box flexDirection="column" paddingX={target ? 1 : 0}>
      {target && <Text bold wrap="truncate-end">{target.replace(/^Investigating /, '')}</Text>}
      <Box justifyContent="space-between">
        <Text bold color="cyan">{wide ? 'KDM Multi-Agent SRE Investigation' : 'AI Council'}</Text>
        <Clock key={state.analysisId} />
      </Box>
      <Text wrap="truncate-end">
        <Text color={state.error ? 'red' : 'cyan'}>{phase}</Text>
        <Text dimColor>{tiny ? ' · ' : '  ·  '}{done}/3 reports</Text>
        {!tiny && failed > 0 && <Text color="red">  ·  {failed} failed</Text>}
        {columns >= 70 && state.evidenceCount !== undefined && <Text dimColor>  ·  {state.evidenceCount} {state.evidenceCount === 1 ? 'observation' : 'observations'}</Text>}
      </Text>
      {tiny && failed > 0 && <Text color="red">{failed} failed</Text>}
      <Box flexDirection={wide ? 'row' : 'column'} columnGap={1}>
        {specialists.map(agent => <Agent key={agent.role} agent={agent} card={wide} tiny={tiny} />)}
      </Box>
      {!state.error && !state.ruleMatched && (
        <Handoff specialists={specialists} lead={synthesizer} />
      )}
      {state.activeTool && <ActiveToolPanel tool={state.activeTool} />}
      {state.error && <Text color="red" wrap="truncate-end">{state.error}</Text>}
    </Box>
  );
}

/** Only the standalone CLI session owns input. The dashboard has its own shortcuts. */
export function CouncilSession({ state, target, cancel }: {
  state: CouncilDashboardState;
  target: string;
  cancel: () => void;
}) {
  useInput((input, key) => {
    if (input === 'q' || key.escape || (key.ctrl && input === 'c')) cancel();
  });
  return (
    <Box flexDirection="column" marginTop={1}>
      <CouncilLiveView state={state} target={target} />
      <Box marginTop={1} paddingX={1}><KeyHint keys={[{ key: 'Esc', label: 'Cancel' }]} /></Box>
    </Box>
  );
}

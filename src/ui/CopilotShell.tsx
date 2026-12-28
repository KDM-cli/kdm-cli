import { ScrollViewport } from './components/ScrollViewport';
import { withScreenRecovery } from './components/ScreenBoundary';
import type { DiagnosticSession } from '../analysis/diagnostic-session';
import type { AnalysisOptions } from '../analysis/types';
import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { AppContainer } from './AppContainer.js';
import { Composer, DEFAULT_SLASH_COMMANDS } from './components/Composer.js';
import { ThinkingMessage } from './components/ThinkingMessage.js';
import { SubagentProgressDisplay, type SubagentProgress } from './components/SubagentProgressDisplay.js';
import { DiffRenderer } from './components/DiffRenderer.js';
import { answerPrompt, registerInvestigator, type TroubleshootTarget } from '../agent/copilot.js';
import { defaultAgentRegistry } from '../agent/registry.js';
import { WatchDashboard } from './WatchDashboard.js';
import { resolveBackend } from '../analysis/analysis.js';

export type { TroubleshootTarget };

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thought?: string;
  timestamp: Date;
}

export interface CopilotShellProps {
  onExit?: () => void;
  initialTab?: number;
  initialPrompt?: string;
  analysisOptions?: AnalysisOptions;
  targetResource?: string | TroubleshootTarget;
}

function buildMessage(entry: { role: ChatMessage['role']; content: string }): ChatMessage {
  return { id: `${Date.now()}-${entry.role}`, timestamp: new Date(), role: entry.role, content: entry.content };
}

function buildGreeting(props: { target?: string | TroubleshootTarget }): ChatMessage {
  const name = typeof props.target === 'string' ? props.target : props.target?.name;
  return buildMessage({
    role: 'system',
    content: name
      ? `SRE Copilot for ${name}. Type /help or press Alt+2 to see agent tasks.`
      : 'Welcome to KDM Copilot. Type /help or ask a Kubernetes or Docker troubleshooting question.',
  });
}

function useCopilotSession(props: CopilotShellProps) {
  const [messages, setMessages] = useState(() => [buildGreeting({ target: props.targetResource })]);
  const [progress, setProgress] = useState<SubagentProgress>();
  const [diff, setDiff] = useState<string>();
  const [draft, setDraft] = useState('');
  const running = useRef(false);
  const retained = useRef<DiagnosticSession | null>(null);
  const lifetime = useRef(new AbortController());

  const appendMessage = (entry: { role: ChatMessage['role']; content: string }) => {
    const next = buildMessage(entry);
    setMessages((previous) => [...previous, next]);
  };

  async function runPrompt(submission: { text: string }) {
    const prompt = submission.text.trim();
    if (!prompt || running.current) return;
    running.current = true;
    const [command, ...args] = prompt.split(/\s+/);
    let agentName = command.startsWith('/') ? command.slice(1) : 'Copilot';
    appendMessage({ role: 'user', content: prompt });
    try {
      const backend = resolveBackend(props.analysisOptions ?? {});
      if (!command.startsWith('/')) agentName = backend;
      setProgress({ agentName, state: 'running' });
      const response = await answerPrompt({ command, context: { args, prompt, backend, retained, progress: name => setProgress({ agentName: name, state: 'running' }), signal: lifetime.current.signal, options: props.analysisOptions ?? {}, target: props.targetResource } });
      appendMessage({ role: 'assistant', content: response.text });
      if (command === '/investigate') setDiff(response.diff);
      setProgress({ agentName, state: 'completed' });
    } catch (error) {
      const result = error instanceof Error ? error.message : String(error);
      appendMessage({ role: 'assistant', content: result });
      setProgress({ agentName, state: 'error', result });
    } finally {
      running.current = false;
    }
  }

  useEffect(registerInvestigator, []);

  useEffect(() => {
    retained.current = null;
    lifetime.current = new AbortController();
    setMessages([buildGreeting({ target: props.targetResource })]);
    return () => lifetime.current.abort();
  }, [props.targetResource]);

  const showHelp = () => {
    appendMessage({ role: 'user', content: '/help' });
    appendMessage({
      role: 'assistant',
      content: DEFAULT_SLASH_COMMANDS.map((item) => `${item.command}  ${item.description}`).join('\n'),
    });
  };

  return { messages, progress, diff, draft, setDraft, runPrompt, showHelp, clearMessages: () => { retained.current = null; setMessages([]); } };
}

const messageStyles = {
  user: { color: 'green', label: '❯ User:' },
  system: { color: 'yellow', label: 'ℹ System:' },
  assistant: { color: 'cyan', label: '🤖 Copilot:' },
};

function Conversation({ session, onSubmit }: {
  session: ReturnType<typeof useCopilotSession>;
  onSubmit: (input: string) => void;
}) {
  const { messages, progress } = session;
  const thinking = progress?.state === 'running';
  return (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} paddingX={1} overflow="hidden">
      <ScrollViewport expanded={false} followKey={messages.length}>
        {messages.slice(-50).map((entry) => (
          <Box key={entry.id} flexDirection="column" marginBottom={1} flexShrink={0}>
            <Text bold color={messageStyles[entry.role].color}>{messageStyles[entry.role].label}</Text>
            <Text>{entry.content}</Text>
          </Box>
        ))}
        {thinking && <ThinkingMessage thought={`Running ${progress.agentName}`} />}
      </ScrollViewport>
      <Composer
        initialValue={session.draft}
        onChange={session.setDraft}
        onSubmit={onSubmit}
        placeholder="Ask Copilot or type /help"
        disabled={thinking}
      />
    </Box>
  );
}

function buildTabPanels(ctx: {
  options?: AnalysisOptions;
  session: ReturnType<typeof useCopilotSession>;
  onSubmit: (input: string) => void;
}) {
  return [
    <Conversation session={ctx.session} onSubmit={ctx.onSubmit} />,
    <Box flexDirection="column" padding={1}>
      <Text bold color="cyan">Specialist Agents</Text>
      <SubagentProgressDisplay progress={ctx.session.progress} initiallyExpanded />
    </Box>,
    <Box flexDirection="column" padding={1}>
      <Text bold color="cyan">Manifest Diff</Text>
      <DiffRenderer diff={ctx.session.diff} />
    </Box>,
    <Box flexDirection="column" padding={1}>
      <Text bold color="cyan">AI Provider Configuration</Text>
      <Text>Chat provider: {resolveBackend(ctx.options ?? {})}</Text>
      <Text>Diagnostic mode: {ctx.options?.multiAgent ? 'council' : ctx.options?.explain ? 'explain' : 'scan'}</Text>
      <Text>Subagents Registered: {defaultAgentRegistry.list().length}</Text>
    </Box>,
  ];
}

const CopilotShellView: React.FC<CopilotShellProps> = (props) => {
  const [tab, setTab] = useState(props.initialTab ?? 1);
  const [watching, setWatching] = useState(false);
  const session = useCopilotSession(props);
  const handledInitialPrompt = useRef<string | undefined>(undefined);

  const shortcuts = new Map<string, () => void>([
    ['/quit', () => props.onExit?.()],
    ['/exit', () => props.onExit?.()],
    ['/clear', session.clearMessages],
    ['/help', session.showHelp],
    ['/watch', () => setWatching(true)],
    ['/diff', () => setTab(3)],
  ]);

  function submit(input: string) {
    const shortcut = shortcuts.get(input.trim());
    if (shortcut) return shortcut();
    void session.runPrompt({ text: input });
  }

  useEffect(() => {
    const initial = props.initialPrompt;
    if (initial && initial !== handledInitialPrompt.current) {
      handledInitialPrompt.current = initial;
      submit(initial);
    }
  }, [props.initialPrompt]);

  if (watching) {
    const closeWatch = () => setWatching(false);
    return <WatchDashboard onBack={closeWatch} onExit={closeWatch} />;
  }

  const panels = buildTabPanels({ session, onSubmit: submit, options: props.analysisOptions });
  return <AppContainer activeTab={tab} onTabChange={setTab} onExit={props.onExit}>{panels[tab - 1]}</AppContainer>;
};

export const CopilotShell = withScreenRecovery('Copilot', CopilotShellView);

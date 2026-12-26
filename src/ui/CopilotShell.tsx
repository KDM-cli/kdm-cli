import { ScrollViewport } from './components/ScrollViewport';
import { withScreenRecovery } from './components/ScreenBoundary';
import { DiagnosticSession } from '../analysis/diagnostic-session';
import type { AnalysisOptions } from '../analysis/types';
import { parseTarget } from '../analysis/request';
import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import { AppContainer } from './AppContainer.js';
import { Composer, DEFAULT_SLASH_COMMANDS } from './components/Composer.js';
import { ThinkingMessage } from './components/ThinkingMessage.js';
import { SubagentProgressDisplay, type SubagentProgress } from './components/SubagentProgressDisplay.js';
import { DiffRenderer } from './components/DiffRenderer.js';
import { defaultAgentRegistry } from '../agent/registry.js';
import { CodebaseInvestigatorAgent, CodebaseInvestigationReportSchema } from '../agent/investigator.js';
import { checkDockerConnection } from '../docker/client.js';
import { checkK8sConnection } from '../kubernetes/client.js';
import { WatchDashboard } from './WatchDashboard.js';
import { createAIClient } from '../ai/factory.js';
import { getRunningContainers } from '../docker/containers.js';
import { getRunningPods } from '../kubernetes/pods.js';
import { runAnalysis, resolveBackend } from '../analysis/analysis.js';
import { formatTextOutput } from '../analysis/output.js';
import { dockerInspectContainerTool } from '../tools/docker-tools.js';

export type TroubleshootTarget =
  | { kind: 'Pod'; name: string; namespace: string }
  | { kind: 'Container'; name: string; id: string };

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

interface WorkloadTarget {
  kind: string;
  name: string;
  namespace?: string;
  containerId?: string;
}

interface PromptContext {
  prompt: string;
  args: string[];
  backend: string;
  target?: string | TroubleshootTarget;
  options: AnalysisOptions;
  retained: { current: DiagnosticSession | null };
  signal: AbortSignal;
  progress: (name: string) => void;
}

interface PromptResponse {
  text: string;
  diff?: string;
}

async function complete(req: { backend: string; prompt: string; model?: string }): Promise<string> {
  const client = await createAIClient(req.backend, req.model);
  try {
    const reply = await client.getCompletion(req.prompt);
    if (!reply?.trim()) throw new Error('Provider returned an empty response');
    return reply;
  } finally {
    await client.close?.();
  }
}

function readTarget(props: { input?: string | TroubleshootTarget }): WorkloadTarget | undefined {
  const { input } = props;
  if (!input) return undefined;
  if (typeof input === 'object') {
    return input.kind === 'Container' ? { ...input, containerId: input.id } : input;
  }
  const parsed = parseTarget(input)!;
  return { kind: parsed.kind ?? 'Pod', name: parsed.name };
}

async function inspectContainer(req: { target: WorkloadTarget; backend: string }): Promise<string> {
  const containerId = req.target.containerId ?? req.target.name;
  const { state, exitCode, oomKilled, restarting } = await dockerInspectContainerTool.execute({ containerId });
  const diagnostic = JSON.stringify({ state, exitCode, oomKilled, restarting });
  return complete({
    backend: req.backend,
    prompt: `Explain these Docker container diagnostics and suggest next steps: ${diagnostic}`,
  });
}

async function analyzeTarget(context: PromptContext): Promise<string> {
  if (context.args.length > 1) throw new Error('Expected /analyze [kind/name]');
  const bound = readTarget({ input: context.target });
  const target = readTarget({ input: context.args[0] }) ?? bound;
  if (bound && (target?.name !== bound.name || target.kind.toLowerCase() !== bound.kind.toLowerCase())) {
    throw new Error('Target outside this Copilot session');
  }
  if (target?.kind.toLowerCase() === 'container') return inspectContainer({ target: bound ?? target, backend: context.backend });
  context.progress('Kubernetes analyzers');
  const requested = context.target || context.args[0];
  const options = { ...context.options, builtInsOnly: true, signal: context.signal,
    namespace: bound?.namespace ?? context.options.namespace,
    targetResource: typeof requested === 'string' ? requested : target && target.kind + '/' + target.name };
  const result = await runAnalysis(options);
  context.signal.throwIfAborted();
  context.retained.current = new DiagnosticSession(result, options);
  return formatTextOutput(result);
}

async function listPods(context: PromptContext): Promise<string> {
  const pods = await getRunningPods();
  const { args } = context;
  const matches = pods.filter((pod) => !args.length || (args[0] === '-n' && pod.namespace === args[1]));
  return matches.map((pod) => `${pod.namespace}/${pod.name}  ${pod.status}`).join('\n') || 'No matching pods.';
}

async function listContainers(): Promise<string> {
  const containers = await getRunningContainers();
  return containers.map((container) => `${container.name}  ${container.status}`).join('\n') || 'No containers.';
}

async function checkHealth(): Promise<string> {
  const [docker, kube] = await Promise.all([checkDockerConnection(), checkK8sConnection()]);
  const containers = docker.connected ? docker.containerCount : 'unavailable';
  const pods = kube.connected ? kube.podCount ?? 'unavailable' : 'unavailable';
  return `Docker connected: ${docker.connected} · Running containers: ${containers}\n` +
    `Kubernetes connected: ${kube.connected} · Running pods: ${pods}`;
}

async function investigate(context: PromptContext): Promise<PromptResponse> {
  const agent = defaultAgentRegistry.get(CodebaseInvestigatorAgent.NAME);
  if (!agent) throw new Error('Investigator unavailable');
  const raw = await agent.run({ objective: context.args.join(' ') || 'Inspect local manifests' });
  const result = CodebaseInvestigationReportSchema.parse(raw);
  return { text: JSON.stringify(result, null, 2), diff: result.findings.find((finding) => finding.patch)?.patch };
}

const diagnostics = new Map<string, (context: PromptContext) => Promise<string>>([
  ['/analyze', analyzeTarget],
  ['/pods', listPods],
  ['/containers', listContainers],
  ['/health', checkHealth],
]);

async function answerPrompt(req: { command: string; context: PromptContext }): Promise<PromptResponse> {
  if (req.command === '/investigate') return investigate(req.context);
  const diagnostic = diagnostics.get(req.command);
  if (diagnostic) return { text: await diagnostic(req.context) };
  const { retained, signal } = req.context;
  if (req.command === '/rescan') {
    if (req.context.args.length) throw new Error('Usage: /rescan');
    if (!retained.current) throw new Error('Run /analyze first');
    await retained.current.tool(true).execute({});
    return { text: formatTextOutput(retained.current.report) };
  }
  const workload = /\b(pods?|deployments?|services?|statefulsets?|containers?|kubernetes|cluster|workload)\b/i;
  const refersToReport = retained.current && /^(why|what (?:about|does that|caused|should)|how (?:can|should)|tell me more|explain (?:it|that))\b/i.test(req.context.prompt);
  const diagnosticQuestion = refersToReport || (retained.current || req.context.target || workload.test(req.context.prompt)) && /\b(diagnose|troubleshoot|crash(?:ing)?|restart(?:ed|ing|s)?|failed|pending|scan|finding|evidence|termination|oomkilled)\b/i.test(req.context.prompt);
  if (req.command === '/ask' || diagnosticQuestion) {
    const target = readTarget({ input: req.context.target });
    if (target?.kind.toLowerCase() === 'container') return { text: await inspectContainer({ target, backend: req.context.backend }) };
    if (!retained.current) {
      if (req.command === '/ask') throw new Error('Run /analyze first');
      const named = req.context.prompt.match(/\b(pod|deployment|statefulset|service|daemonset|job)\/([a-z0-9][.a-z0-9-]*)/i);
      await analyzeTarget({ ...req.context, args: named ? [named[0]] : [] });
    }
    req.context.progress('report follow-up');
    return { text: await retained.current!.ask(req.context.prompt, signal) };
  }
  const target = readTarget({ input: req.context.target });
  const prompt = target ? `Workload: ${target.name}\n${req.context.prompt}` : req.context.prompt;
  return { text: await complete({ backend: req.context.backend, model: req.context.options.model, prompt }) };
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

  useEffect(() => {
    if (!defaultAgentRegistry.has(CodebaseInvestigatorAgent.NAME)) {
      defaultAgentRegistry.register(CodebaseInvestigatorAgent.toDefinition());
    }
  }, []);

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

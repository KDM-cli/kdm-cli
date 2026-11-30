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
import { registry } from '../analyzers/index.js';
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
}

interface PromptResponse {
  text: string;
  diff?: string;
}

async function complete(backend: string, prompt: string): Promise<string> {
  const client = await createAIClient(backend);
  try {
    const reply = await client.getCompletion(prompt);
    if (!reply?.trim()) throw new Error('Provider returned an empty response');
    return reply;
  } finally {
    await client.close?.();
  }
}

function readTarget(input?: string | TroubleshootTarget): WorkloadTarget | undefined {
  if (!input) return undefined;
  if (typeof input === 'object') {
    return input.kind === 'Container' ? { ...input, containerId: input.id } : input;
  }
  const [prefix, name] = input.split('/', 2);
  return name ? { kind: prefix, name } : { kind: 'Pod', name: prefix };
}

async function inspectContainer(target: WorkloadTarget, backend: string): Promise<string> {
  const containerId = target.containerId ?? target.name;
  const { state, exitCode, oomKilled, restarting } = await dockerInspectContainerTool.execute({ containerId });
  const diagnostic = JSON.stringify({ state, exitCode, oomKilled, restarting });
  return complete(backend, `Explain these Docker container diagnostics and suggest next steps: ${diagnostic}`);
}

async function analyzeTarget(context: PromptContext): Promise<string> {
  const target = readTarget(context.args[0] || context.target);
  if (target?.kind.toLowerCase() === 'container') {
    return inspectContainer(target, context.backend);
  }
  const kind = target?.kind.toLowerCase();
  const filter = registry.list().find(analyzer => analyzer.name.toLowerCase() === kind);
  if (target && !filter) throw new Error(`Unknown workload kind: ${target.kind}`);
  const result = await runAnalysis({
    multiAgent: true,
    explain: true,
    resourceName: target?.name,
    namespace: target?.namespace,
    filters: filter ? [filter.name] : undefined,
  });
  return formatTextOutput(result);
}

async function listPods(args: string[]) {
  const pods = await getRunningPods();
  return pods.filter(pod => !args.length || (args[0] === '-n' && pod.namespace === args[1]))
    .map(pod => `${pod.namespace}/${pod.name}  ${pod.status}`).join('\n') || 'No matching pods.';
}

async function listContainers() {
  const containers = await getRunningContainers();
  return containers.map(container => `${container.name}  ${container.status}`).join('\n') || 'No containers.';
}

async function checkHealth() {
  const [docker, kube] = await Promise.all([checkDockerConnection(), checkK8sConnection()]);
  return `Docker connected: ${docker}\nKubernetes connected: ${kube}`;
}

async function investigate(args: string[]): Promise<PromptResponse> {
  const agent = defaultAgentRegistry.get(CodebaseInvestigatorAgent.NAME);
  if (!agent) throw new Error('Investigator unavailable');
  const result = CodebaseInvestigationReportSchema.parse(await agent.run({
    objective: args.join(' ') || 'Inspect local manifests',
  }));
  return { text: JSON.stringify(result, null, 2), diff: result.findings.find(finding => finding.patch)?.patch };
}

const diagnostics = new Map<string, (context: PromptContext) => Promise<string>>([
  ['/analyze', analyzeTarget],
  ['/pods', context => listPods(context.args)],
  ['/containers', listContainers],
  ['/health', checkHealth],
]);

async function answerPrompt(command: string, context: PromptContext): Promise<PromptResponse> {
  if (command === '/investigate') return investigate(context.args);
  const diagnostic = diagnostics.get(command);
  if (diagnostic) return { text: await diagnostic(context) };
  const target = readTarget(context.target);
  const prompt = target ? `Workload: ${target.name}\n${context.prompt}` : context.prompt;
  return { text: await complete(context.backend, prompt) };
}

function message(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: `${Date.now()}-${role}`, timestamp: new Date(), role, content };
}

function greeting(target?: string | TroubleshootTarget) {
  const name = typeof target === 'string' ? target : target?.name;
  return message('system', name
    ? `SRE Copilot for ${name}. Type /help or press Alt+2 to see agent tasks.`
    : 'Welcome to KDM Copilot. Type /help or ask a Kubernetes or Docker troubleshooting question.');
}

function useCopilotSession({ targetResource }: CopilotShellProps) {
  const [messages, setMessages] = useState(() => [greeting(targetResource)]);
  const [progress, setProgress] = useState<SubagentProgress>();
  const [diff, setDiff] = useState<string>();
  const running = useRef(false);

  function appendMessage(role: ChatMessage['role'], content: string) {
    const entry = message(role, content);
    setMessages(previous => [...previous, entry]);
  }

  async function submitPrompt(promptText: string) {
    const prompt = promptText.trim();
    if (!prompt || running.current) return;
    running.current = true;
    const [command, ...args] = prompt.split(/\s+/);
    const backend = resolveBackend({});
    const agentName = command.startsWith('/') ? command.slice(1) : backend;
    appendMessage('user', prompt);
    setProgress({ agentName, state: 'running' });
    try {
      const response = await answerPrompt(command, { args, prompt, backend, target: targetResource });
      appendMessage('assistant', response.text);
      if (command === '/investigate') setDiff(response.diff);
      setProgress({ agentName, state: 'completed' });
    } catch (error) {
      const result = error instanceof Error ? error.message : String(error);
      appendMessage('assistant', result);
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
    setMessages([greeting(targetResource)]);
  }, [targetResource]);

  function showHelp() {
    appendMessage('user', '/help');
    appendMessage('assistant', DEFAULT_SLASH_COMMANDS.map(item => `${item.command}  ${item.description}`).join('\n'));
  }

  return { messages, progress, diff, submitPrompt, showHelp, clearMessages: () => setMessages([]) };
}

const messageStyles = {
  user: { color: 'green', label: '❯ User:' },
  system: { color: 'yellow', label: 'ℹ System:' },
  assistant: { color: 'cyan', label: '🤖 Copilot:' },
};

function Conversation({ session, onSubmit }: { session: ReturnType<typeof useCopilotSession>; onSubmit: (input: string) => void }) {
  const { messages, progress } = session;
  const thinking = progress?.state === 'running';
  return (
    <Box flexDirection="column" flexGrow={1} padding={1}>
      <Box flexDirection="column" flexGrow={1} overflowY="hidden" marginBottom={1}>
        {messages.slice(-8).map(entry => (
          <Box key={entry.id} flexDirection="column" marginBottom={1}>
            <Text bold color={messageStyles[entry.role].color}>{messageStyles[entry.role].label}</Text>
            <Text>{entry.content}</Text>
          </Box>
        ))}
        {thinking && <ThinkingMessage thought={`Running ${progress.agentName}`} />}
      </Box>
      <Composer onSubmit={onSubmit} placeholder="Ask Copilot, type /pods, /analyze, or /help..." disabled={thinking} />
    </Box>
  );
}

export const CopilotShell: React.FC<CopilotShellProps> = (props) => {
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
    void session.submitPrompt(input);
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

  const panels = [
    <Conversation session={session} onSubmit={submit} />,
    <Box flexDirection="column" padding={1}>
      <Text bold color="cyan">Specialist Agents</Text>
      <SubagentProgressDisplay progress={session.progress} initiallyExpanded />
    </Box>,
    <Box flexDirection="column" padding={1}>
      <Text bold color="cyan">Manifest Diff</Text>
      <DiffRenderer diff={session.diff} />
    </Box>,
    <Box flexDirection="column" padding={1}>
      <Text bold color="cyan">AI Provider Configuration</Text>
      <Text>Chat provider: {resolveBackend({})}</Text>
      <Text>Analysis council: Ollama</Text>
      <Text>Subagents Registered: {defaultAgentRegistry.list().length}</Text>
    </Box>,
  ];

  return <AppContainer activeTab={tab} onTabChange={setTab} onExit={props.onExit}>{panels[tab - 1]}</AppContainer>;
};

import { runAnalysis } from '../analysis/analysis';
import { DiagnosticSession } from '../analysis/diagnostic-session';
import { formatTextOutput } from '../analysis/output';
import { parseTarget } from '../analysis/request';
import type { AnalysisOptions } from '../analysis/types';
import { createAIClient } from '../ai/factory';
import { checkDockerConnection } from '../docker/client';
import { getRunningContainers } from '../docker/containers';
import { checkK8sConnection } from '../kubernetes/client';
import { getRunningPods } from '../kubernetes/pods';
import { dockerInspectContainerTool } from '../tools/docker-tools';
import { CodebaseInvestigationReportSchema, CodebaseInvestigatorAgent } from './investigator';
import { defaultAgentRegistry } from './registry';

/** Workload that a Copilot session is limited to. */
export type TroubleshootTarget =
  | { kind: 'Pod'; name: string; namespace: string }
  | { kind: 'Container'; name: string; id: string };

interface WorkloadTarget {
  kind: string;
  name: string;
  namespace?: string;
  containerId?: string;
}

/** One prompt with the state of its session. */
export interface PromptContext {
  prompt: string;
  args: string[];
  backend: string;
  target?: string | TroubleshootTarget;
  options: AnalysisOptions;
  retained: { current: DiagnosticSession | null };
  signal: AbortSignal;
  progress: (name: string) => void;
}

/** Answer to a prompt. */
export interface PromptResponse {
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

/** Makes the manifest investigator available. */
export function registerInvestigator(): void {
  if (!defaultAgentRegistry.has(CodebaseInvestigatorAgent.NAME)) {
    defaultAgentRegistry.register(CodebaseInvestigatorAgent.toDefinition());
  }
}

/**
 * Answers one prompt or slash command. A finished scan stays in the session for follow-up questions.
 * @param req First word of the prompt, and its context.
 * @returns The answer, with a diff if manifests should change.
 */
export async function answerPrompt(req: { command: string; context: PromptContext }): Promise<PromptResponse> {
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


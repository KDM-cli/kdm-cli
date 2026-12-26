import { z } from 'zod';
import { BaseDeclarativeTool, type ToolExecutionContext } from '../tools/declarative-tool.js';
import { AgentRegistry, defaultAgentRegistry } from './registry.js';
import type { AgentContext, AgentDefinition } from './types.js';

export const DelegateToAgentInputSchema = z.object({
  agent_name: z
    .string()
    .min(1, 'Agent name is required')
    .describe(
      'The name of the registered specialist subagent to invoke (e.g. RuntimeLogAgent, ConfigDependencyAgent, ClusterResourceAgent, SynthesizerAgent, CodebaseInvestigatorAgent)'
    ),
  prompt: z
    .string()
    .describe('The diagnostic prompt, inspection goal, or query for the specialist agent'),
  depth: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .default(0)
    .describe('Current delegation recursion depth level'),
  input: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Optional structured input arguments passed directly to the subagent'),
  context: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Optional context parameters (e.g. namespace, clusterContext)'),
});

export type DelegateToAgentInput = z.infer<typeof DelegateToAgentInputSchema>;

function parseAgentInput(schema: z.ZodType, raw: unknown, prompt: string): unknown {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  for (const candidate of [{ prompt }, prompt]) {
    const fallback = schema.safeParse(candidate);
    if (fallback.success) return fallback.data;
  }
  throw result.error;
}

function resolveDelegationLimits(
  inputDepth: number | undefined,
  defaultMaxDepth: number,
  context?: ToolExecutionContext
): { depth: number; maxDepth: number } {
  const depth = typeof context?.depth === 'number' ? context.depth : (inputDepth ?? 0);
  const maxDepth = typeof context?.maxDepth === 'number'
    ? Math.min(context.maxDepth, defaultMaxDepth)
    : defaultMaxDepth;
  if (depth >= maxDepth) {
    throw new Error(`MaxDelegationDepthExceededError: Depth ${depth} exceeded max limit ${maxDepth}`);
  }
  return { depth, maxDepth };
}

function resolveAgentOrThrow(registry: AgentRegistry, agentName: string): AgentDefinition {
  const agent = registry.get(agentName);
  if (!agent) {
    const available = registry.list().map((a) => a.name).join(', ');
    throw new Error(`Agent '${agentName}' not found. Available: ${available || 'none'}`);
  }
  return agent;
}

function buildSubagentContext(params: {
  inputContext?: Record<string, unknown>;
  context?: ToolExecutionContext;
  registry: AgentRegistry;
  depth: number;
  maxDepth: number;
}): AgentContext {
  const ctx = params.context ?? {};
  const inputCtx = params.inputContext ?? {};
  return {
    cwd: (ctx as any).cwd ?? process.cwd(),
    namespace: ctx.namespace ?? (inputCtx.namespace as string | undefined),
    clusterContext: inputCtx.clusterContext as string | undefined,
    signal: ctx.signal,
    dryRun: ctx.dryRun,
    registry: params.registry,
    ...inputCtx,
    ...ctx,
    depth: params.depth + 1,
    maxDepth: params.maxDepth,
  };
}

/**
 * AgentTool (`delegate_to_agent`) — Declarative tool enabling orchestrators
 * and Gemini sessions to dispatch subtasks to specialized subagents.
 *
 * Conforms to BaseDeclarativeTool and PROJECT.md § Interface Contracts.
 */
export class AgentTool extends BaseDeclarativeTool<DelegateToAgentInput, any> {
  readonly name = 'delegate_to_agent';
  readonly description =
    'Delegates a specialized investigation, diagnostic, or remediating subtask to a registered specialist agent in the KDM multi-agent council (e.g. RuntimeLogAgent, ConfigDependencyAgent, ClusterResourceAgent, SynthesizerAgent, CodebaseInvestigatorAgent).';
  readonly safetyLevel = 'read_only' as const;
  readonly riskLevel = 'low' as const;
  readonly schema: z.ZodType<DelegateToAgentInput> = DelegateToAgentInputSchema as any;

  constructor(
    private registry: AgentRegistry = defaultAgentRegistry,
    private maxDepth: number = 2
  ) {
    super();
  }

  /**
   * Executes the agent delegation with recursion protection, parameter validation,
   * context propagation, and result schema validation.
   */
  async execute(input: DelegateToAgentInput, context?: ToolExecutionContext): Promise<any> {
    const { depth, maxDepth } = resolveDelegationLimits(input.depth, this.maxDepth, context);
    const agent = resolveAgentOrThrow(this.registry, input.agent_name);

    const { agent_name: _, depth: _d, input: directInput, context: directContext, prompt, ...rest } = input;
    const rawInput = directInput ?? { prompt, ...rest, ...directContext };
    const validatedInput = parseAgentInput(agent.inputSchema, rawInput, prompt);

    const agentContext = buildSubagentContext({
      inputContext: directContext,
      context,
      registry: this.registry,
      depth,
      maxDepth,
    });

    const rawOutput = await agent.run(validatedInput, agentContext);
    return agent.outputSchema.parse(rawOutput);
  }
}

import { z } from 'zod';
import { adapterSchema } from '../analysis/adapter';
import { describeError } from '../analysis/evidence';
import { redactSensitive } from '../analysis/output';
import { parseTarget, usesCouncil } from '../analysis/request';
import { tokenMeter } from '../analysis/token-usage';
import type { AnalysisOptions, AnalysisOutput } from '../analysis/types';
import { registry } from '../analyzers';
import { analyzerProfiles } from '../analyzers/descriptors';
import { getConfig } from '../config/store';
import { checkDockerConnection } from '../docker/client';
import { getDockerSystemStats, getRunningContainers } from '../docker/containers';
import { checkK8sConnection, forgetKubeConfig, getKubeConfig } from '../kubernetes/client';
import { getK8sClusterStats, getRunningPods } from '../kubernetes/pods';
import { checkMinikubeConnection } from '../minikube/client';
import { readContainerLogs, readPodLogs } from '../ui/workload-logs';
import { getInstalledVersion } from '../utils/version-check';
import { RequestError } from './web-request';

/** Data shown by the web app. The browser imports these types, so both sides stay in step. */
export type WebStatus = Awaited<ReturnType<typeof readStatus>>;
export type WebWorkloads = Awaited<ReturnType<typeof readWorkloads>>;
export type WebUsage = Awaited<ReturnType<typeof readUsage>>;
export type WebOptions = ReturnType<typeof readOptions>;
export type WebLogs = Awaited<ReturnType<typeof readLogs>>;

type MinikubeState = Awaited<ReturnType<typeof checkMinikubeConnection>>;
let minikubeCheck: Promise<MinikubeState> | undefined;

/** Shares one `minikube status` process between requests, since it can take several seconds. */
function readMinikube(): Promise<MinikubeState> {
  minikubeCheck ??= checkMinikubeConnection().finally(() => { minikubeCheck = undefined; });
  return minikubeCheck;
}

/** Name of the kubeconfig context in use, if there is one. */
function currentContext(): string | undefined {
  try {
    return getKubeConfig().getCurrentContext() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks each runtime.
 * @returns Connection state and the KDM version.
 */
export async function readStatus() {
  const [docker, kubernetes, minikube] = await Promise.all([checkDockerConnection(), checkK8sConnection(), readMinikube()]);
  // The server outlives a cluster restart. Read the kubeconfig again before the next attempt.
  if (!kubernetes.connected) forgetKubeConfig();
  const context = kubernetes.connected ? currentContext() : undefined;
  return { version: getInstalledVersion(), docker, kubernetes: { ...kubernetes, context }, minikube };
}

/** Turns one settled read into rows or an error, so one runtime cannot hide the other. */
function rows<T>(result: PromiseSettledResult<T[]>): { items: T[]; error?: string } {
  return result.status === 'fulfilled' ? { items: result.value } : { items: [], error: describeError(result.reason) };
}

/**
 * Lists Pods and containers.
 * @returns Rows for each runtime, or the reason they could not be read.
 */
export async function readWorkloads() {
  const [pods, containers] = await Promise.allSettled([getRunningPods(), getRunningContainers()]);
  return { pods: rows(pods), containers: rows(containers) };
}

/**
 * Reads total CPU and memory use.
 * @returns Usage for each runtime, or null when it is unavailable.
 */
export async function readUsage() {
  const [kubernetes, docker] = await Promise.all([getK8sClusterStats().catch(() => null), getDockerSystemStats({ requireComplete: true }).catch(() => null)]);
  return { kubernetes: kubernetes?.source === 'N/A' ? null : kubernetes, docker };
}

/**
 * Lists the choices for the Analyze form. Provider credentials never leave the server.
 * @returns Analyzer names, profiles and configured AI providers.
 */
export function readOptions() {
  const { ai, activeFilters, kubernetes, multi_agent } = getConfig();
  return {
    filters: registry.list().map(analyzer => analyzer.name),
    activeFilters: activeFilters ?? [],
    profiles: [...analyzerProfiles],
    providers: (ai?.providers ?? []).filter(({ name }) => name.toLowerCase() !== 'noop').map(({ name, model }) => ({ name, model })),
    defaultProvider: ai?.defaultProvider?.toLowerCase() === 'noop' ? undefined : ai?.defaultProvider,
    namespace: kubernetes?.namespace,
    multiAgent: Boolean(multi_agent),
  };
}

/** Name of a Kubernetes or Docker resource. It cannot contain a path. */
export const resourceName = z.string().regex(/^[a-zA-Z0-9][\w.-]*$/).max(253);
const tail = z.coerce.number().int().min(1).max(5000).default(200);
const logQuery = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pod'), name: resourceName, namespace: resourceName, tail }),
  z.object({ kind: z.literal('container'), name: resourceName, tail }),
]);

/**
 * Reads recent logs for one Pod or container.
 * @param query Request query: kind, name, namespace and tail.
 * @returns Log text.
 */
export async function readLogs(query: URLSearchParams) {
  const request = logQuery.parse(Object.fromEntries(query));
  const text = request.kind === 'pod'
    ? await readPodLogs(request.name, request.namespace, { tail: request.tail })
    : await readContainerLogs(request.name, { tail: request.tail });
  return { text: text ?? '' };
}

const analysisSchema = adapterSchema.omit({ output: true })
  .extend({
    // An empty namespace asks for all namespaces, even when a default is configured.
    namespace: z.string().trim().max(253).optional(),
    multiAgent: z.boolean().optional(), noCache: z.boolean().optional(),
  }).strict();

/**
 * Validates an Analyze request.
 * @param input Parsed JSON body.
 * @returns Options for the analysis engine.
 */
export function analysisRequest(input: unknown): AnalysisOptions {
  const request = analysisSchema.parse(input);
  if (request.explain) {
    const config = getConfig();
    if (!usesCouncil(request, config.multi_agent) && (request.backend ?? config.ai?.defaultProvider)?.toLowerCase() === 'noop') {
      throw new RequestError(400, 'Choose an AI provider in Settings to explain findings.');
    }
  }
  try {
    parseTarget(request.targetResource);
  } catch (error) {
    throw new RequestError(400, (error as Error).message);
  }
  return { ...request, output: 'json' };
}

/**
 * Prepares a report for the browser. Values marked sensitive are masked, as in the terminal.
 * @param output Report from the analysis engine.
 * @returns The report and the token usage of each explained result.
 */
export function presentReport(output: AnalysisOutput) {
  const results = output.results.map(row => ({
    ...row,
    errors: row.errors.map(({ sensitive, ...failure }) => ({
      ...failure,
      text: redactSensitive(failure.text, sensitive),
      kubernetesDoc: failure.kubernetesDoc && redactSensitive(failure.kubernetesDoc, sensitive),
    })),
  }));
  return { output: { ...output, results } as AnalysisOutput, tokens: output.results.map(row => tokenMeter(row) ?? '') };
}

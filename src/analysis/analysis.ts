import { CouncilError } from '../agent/council-errors';
import { clearCouncilProgress, trackCouncil } from './council-progress';
import { relatedSymptoms } from './workloads';
import type { TokenUsage } from '../ai/types';
import { estimateTokens, recordUsage, resetUsage } from './token-usage';
import { councilIncident } from '../agent/council-incident';
import { diagnosticReportSchema, type DiagnosticFinding } from './contracts';
import type { AnalysisOptions, AnalysisOutput, SuggestedFix } from './types';
import { clean } from './evidence';
import { sanitizeAuditData } from '../utils/audit-exporter';
import { scan } from './scan';
import { getAIConfig, getCacheConfig } from '../config/store';
import type { AnalyzerResult, Failure } from '../analyzers/types';
import { createAIClient, resolveAIProviderConfig } from '../ai/factory';
import { buildPrompt } from '../ai/prompts';
import { anonymize, deanonymize } from '../utils/text';
import { createCacheProvider } from '../cache';
import { logger } from '../utils/logger';
import {
  runPythonAgentCouncil,
  runAgentCouncilProcess,
  isPythonAgentAvailable,
  resolveCouncilTimeoutMs,
} from '../agent/python-bridge';
import type { ConsensusDiagnosis, AgentProgressEvent, NDJSONEvent } from '../agent/types';
import {
  checkCouncilDependencies,
  resolveOllamaBaseUrl,
} from './probes';
import {
  applyRuleEngineFallback,
  applyLegacyAiFallback,
  applyRawSummaryFallback,
  formatRawKubernetesSummary,
  type FallbackContext,
} from './fallback';

const RATE_LIMIT = 'AI rate limit reached. Using cached or local diagnostics for this scan';
const DEFAULT_LANGUAGE = 'english';
const DEFAULT_FALLBACK_BACKEND = 'openai';

/**
 * Resolves the AI backend name to use for explain mode.
 * Priority: explicit --backend flag > configured default provider > fallback to openai.
 * @param options The analysis options.
 * @returns The resolved backend name string.
 */
export function resolveBackend(options: AnalysisOptions): string {
  if (options.backend) return options.backend;
  try {
    const aiConfig = getAIConfig();
    if (aiConfig?.defaultProvider) return aiConfig.defaultProvider;
  } catch {
    return 'unavailable';
  }
  return DEFAULT_FALLBACK_BACKEND;
}

/** Options for building a cache key. */
interface CacheKeyParams {
  provider: string;
  model: string;
  language: string;
  failureText: string;
}

/**
 * Builds a deterministic cache key by hashing provider, model, language, and failure text.
 * @param params Parameters to include in the cache key.
 * @returns A hex-encoded SHA-256 hash string.
 */
async function buildCacheKey(params: CacheKeyParams): Promise<string> {
  const { createHash } = await import('node:crypto');
  const normalized = JSON.stringify(['explain-v1', 'mask-v1', params]);
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * Attempts to load a cached AI response for a given failure text.
 * Returns null and warns on errors without throwing.
 * @param cacheKey The cache key to look up.
 * @param noCache Whether caching is bypassed via --no-cache flag.
 * @returns Cached response string or null.
 */
async function tryLoadFromCache(cacheKey: string, noCache: boolean): Promise<string | null> {
  if (noCache) return null;
  try {
    const cacheConfig = getCacheConfig();
    if (!cacheConfig.enabled) return null;
    const cache = createCacheProvider(cacheConfig);
    const raw = await cache.load(cacheKey);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    return entry?.version === 1 && typeof entry.text === 'string' && entry.text.trim() ? sanitizeAuditData(entry.text) : null;
  } catch {
    logger.warn('Cache read failed, proceeding with AI call');
    return null;
  }
}

/**
 * Attempts to store an AI response in cache.
 * Warns on errors without throwing.
 * @param cacheKey The cache key to store under.
 * @param data The AI response text to cache.
 */
async function tryStoreToCache(cacheKey: string, data: string): Promise<void> {
  try {
    const cacheConfig = getCacheConfig();
    if (!cacheConfig.enabled) return;
    const cache = createCacheProvider(cacheConfig);
    await cache.store(cacheKey, JSON.stringify({ version: 1, text: data }));
  } catch {
    logger.warn('Cache write failed, continuing without caching');
  }
}

/** Parameters for explaining a single analyzer result via AI. */
export interface ExplainSingleParams {
  onProgress?: AnalysisOptions['onProgress'];
  useCouncil?: boolean;
  report?: AnalysisOutput;
  signal?: AbortSignal;
  identities?: string[];
  evidenceText?: string;
  findings?: ReadonlyMap<string, DiagnosticFinding>;
  providerState?: { rateLimited: boolean };
  observations?: ReadonlyMap<string, NonNullable<AnalysisOutput['evidence']>[number]>;
  result: AnalyzerResult;
  backend: string;
  model?: string;
  language: string;
  shouldAnonymize: boolean;
  noCache: boolean;
  customHeaders?: Record<string, string>;
  baseUrl?: string;
  timeoutMs?: number;
  onAgentProgress?: (event: AgentProgressEvent) => void;
  onEvent?: (event: NDJSONEvent) => void;
}

/**
 * Formats consensus diagnosis from the multi-agent council for terminal display.
 *
 * @param consensus The consensus diagnosis from the Python agent council.
 * @returns Human-readable multi-agent report string.
 */
export function formatConsensusExplanation(consensus: ConsensusDiagnosis): string {
  const lines: string[] = [
    `Root Cause (${consensus.confidence.toUpperCase()} confidence):`,
    `  ${consensus.rootCause}`,
    '',
    'Recommended Remediation:',
    `  ${consensus.bestSolution.actionTitle}`,
  ];

  for (const step of consensus.bestSolution.steps) {
    lines.push(`  - ${step}`);
  }

  if (consensus.bestSolution.commandToRun) {
    lines.push('');
    lines.push(`  Command: ${consensus.bestSolution.commandToRun}`);
  }

  lines.push('');
  lines.push('Specialist Agent Findings:');
  for (const finding of consensus.findings) {
    lines.push(`  - [${finding.agentName}]: ${finding.summary || finding.statusText}`);
  }

  return lines.join('\n');
}

/**
 * Runs the explicitly requested dashboard council with Ollama.
 */
async function tryRunAgentCouncil(
  params: ExplainSingleParams,
  promptText: string,
  model: string,
  baseUrl: string = resolveOllamaBaseUrl()
): Promise<string | null> {
  if (params.backend !== 'ollama') return null;

  const isAvailable = await isPythonAgentAvailable();
  if (!isAvailable) return null;

  try {
    const consensus = await runPythonAgentCouncil({
      failureText: promptText,
      context: {
        kind: params.result.kind,
        ...(!params.shouldAnonymize && { name: clean(params.result.name), namespace: params.result.namespace && clean(params.result.namespace) }),
      },
      model: params.model || model,
      baseUrl: params.baseUrl || baseUrl,
      timeoutMs: params.timeoutMs,
      onProgress: event => params.onAgentProgress?.(sanitizeAuditData(event)),
      onEvent: event => params.onEvent?.(sanitizeAuditData(event)),
    });
    params.result.consensus = sanitizeAuditData(consensus);
    params.result.fallbackStep = 'council';
    return formatConsensusExplanation(params.result.consensus);
  } catch {
    logger.warn('Multi-agent council failed');
    return null;
  }
}

interface PrimaryExecutionResult {
  success: boolean;
  response?: string;
  degradationReason?: string;
}

function preparePromptMapping(
  failureText: string,
  shouldAnonymize?: boolean, identities?: string[]
): { promptText: string; mapping: { original: string; placeholder: string }[] } {
  if (!shouldAnonymize) {
    return { promptText: failureText, mapping: [] };
  }
  const anonymized = anonymize(failureText, identities);
  return { promptText: anonymized.text, mapping: anonymized.mapping };
}

function applyAnonymization(
  text: string,
  mapping: { original: string; placeholder: string }[],
  shouldAnonymize?: boolean
): string {
  return shouldAnonymize ? deanonymize(text, mapping) : text;
}

function restoreConsensusNames(consensus: ConsensusDiagnosis, mapping: ReturnType<typeof preparePromptMapping>['mapping']): ConsensusDiagnosis {
  if (mapping.length === 0) return consensus;
  const restore = (text: string) => deanonymize(text, mapping);
  return {
    ...consensus,
    rootCause: restore(consensus.rootCause),
    findings: consensus.findings.map(finding => ({
      ...finding,
      statusText: restore(finding.statusText),
      summary: finding.summary && restore(finding.summary),
      evidence: finding.evidence?.map(restore),
    })),
    bestSolution: {
      ...consensus.bestSolution,
      actionTitle: restore(consensus.bestSolution.actionTitle),
      steps: consensus.bestSolution.steps.map(restore),
      commandToRun: consensus.bestSolution.commandToRun && restore(consensus.bestSolution.commandToRun),
    },
  };
}

async function attemptPrimaryCouncil(
  params: ExplainSingleParams,
  promptText: string,
  model: string
): Promise<PrimaryExecutionResult> {
  const baseUrl = resolveOllamaBaseUrl();
  const deps = await checkCouncilDependencies(baseUrl);
  if (!deps.canRunCouncil) {
    return { success: false, degradationReason: deps.degradationReason };
  }

  const agentResponse = await tryRunAgentCouncil(params, promptText, model, baseUrl);
  if (agentResponse) {
    return { success: true, response: agentResponse };
  }
  return { success: false, degradationReason: 'Multi-agent council execution failed' };
}

async function attemptPrimaryClient(
  params: ExplainSingleParams,
  prompt: string,
  client: Awaited<ReturnType<typeof createAIClient>>,
): Promise<PrimaryExecutionResult> {
  const { backend, result } = params;
  params.onProgress?.(`~${estimateTokens(prompt)} input tokens (estimated) · Explaining ${result.kind}/${result.name}`);
  let usage: TokenUsage | undefined;
  try {
    const rawResponse = await client.getCompletion(prompt, counts => { usage = counts; });
    if (backend !== 'noop' && (rawResponse || usage)) {
      recordUsage(result, prompt, rawResponse ?? '', usage);
    }
    if (rawResponse?.trim()) {
      return { success: true, response: rawResponse };
    }
    return { success: false, degradationReason: `Primary AI backend '${backend}' empty response` };
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 429) {
      if (params.providerState) params.providerState.rateLimited = true;
      params.onProgress?.(RATE_LIMIT);
      return { success: false, degradationReason: RATE_LIMIT };
    }
    logger.warn(`Primary AI backend '${backend}' failed`);
    return { success: false, degradationReason: `Primary AI backend '${backend}' failed` };
  }
}

async function executePrimaryStep(
  params: ExplainSingleParams,
  promptText: string,
  prompt: string,
  model: string,
  client: Awaited<ReturnType<typeof createAIClient>>,
): Promise<PrimaryExecutionResult> {
  if (params.useCouncil && params.backend.toLowerCase() === 'ollama') {
    return attemptPrimaryCouncil(params, promptText, model);
  }
  return attemptPrimaryClient(params, prompt, client);
}

/** Keep citations local to one request. Only the report and final answer need full IDs. */
function explanationData(params: ExplainSingleParams) {
  const { result, evidenceText } = params;
  const symptoms = relatedSymptoms(result, params.findings ?? new Map(params.report?.findings?.map(f => [f.id, f])));
  const ids = [...new Set([
    ...result.errors.flatMap(error => error.evidenceIds ?? []),
    ...symptoms.flatMap(({ finding }) => finding.evidenceIds),
  ])];
  const refs = new Map(ids.map((id, index) => [id, `[E${index + 1}]`]));
  const observations = params.observations ?? new Map(params.report?.evidence?.map(item => [item.id, item]));
  const failures = result.errors.map(error => {
    const citations = [...new Set(error.evidenceIds)].map(id => refs.get(id)).join('');
    return [citations, error.container && 'container=' + error.container, safeErrorText(error)].filter(Boolean).join(' ');
  });
  const related = symptoms.map(({ finding, text }) =>
    'Owned resource ' + finding.evidenceIds.map(id => refs.get(id)).join('') + ' ' + text);
  const facts: string[] = [];
  let remaining = 1600;
  if (!evidenceText) {
    for (const [id, ref] of refs) {
      const item = observations.get(id);
      if (!item || (item.outcome === 'available' && !item.value)) continue;
      const fact = [ref, item.outcome, JSON.stringify(item.value)].filter(Boolean).join(' ');
      if (fact.length > remaining) {
        facts.push('Additional evidence omitted.');
        break;
      }
      facts.push(fact);
      remaining -= fact.length;
    }
  }
  const target = result.kind + '/' + result.name + (result.namespace ? ' namespace=' + result.namespace : '');
  const text = [target, result.parentObject && 'Controller: ' + result.parentObject,
    ...new Set(failures), ...related, ...facts, evidenceText].filter(Boolean).join('\n');
  return { text, ids };
}

/**
 * Explains a single analyzer result by building a prompt, calling the AI provider,
 * and attaching the response to the result's details field.
 *
 * Uses the selected provider unless the caller explicitly requests council mode.
 * Existing fallback handling applies if the primary explanation fails.
 *
 * @param params Parameters for the explain operation.
 */
export async function explainSingleResult(params: ExplainSingleParams): Promise<void> {
  // Re-explaining can switch between a provider, a fallback and the council.
  delete params.result.consensus;
  delete params.result.fallbackBadge;
  delete params.result.fallbackStep;
  delete params.result.fallbackReason;
  delete params.result.ruleMatch;
  clearCouncilProgress(params.result);
  resetUsage(params.result);
  params.onProgress?.('Reviewing evidence…');
  if (params.useCouncil && params.report?.evidence) {
    await executeCouncilForResults({ ...params.report, results: [params.result] }, {
      onProgress: params.onProgress,
      model: params.model, anonymize: params.shouldAnonymize, signal: params.signal, councilTimeoutMs: params.timeoutMs,
    }, params.onEvent);
    return;
  }
  const resource = params.result;
  const containers = [...new Set(resource.errors.flatMap(error => error.container ? [error.container] : []))];
  const identities = [...(params.identities ?? (params.report ? reportIdentities(params.report) : [])),
    resource.name, resource.namespace ?? '', resource.parentObject?.split('/').pop() ?? '', ...containers];
  const { text, ids } = explanationData(params);
  const { promptText, mapping } = preparePromptMapping(text, params.shouldAnonymize, identities);
  const prompt = buildPrompt({
    failureText: promptText,
    language: params.language,
    analyzerName: params.result.kind,
  });

  const model = params.model || resolveAIProviderConfig(params.backend)?.model || '';

  const cacheKey = await buildCacheKey({
    provider: (params.useCouncil ? 'council/' : 'provider/') + params.backend,
    model,
    language: params.language,
    failureText: JSON.stringify([prompt, params.result.errors.map(e => [e.fingerprint, e.evidenceIds]), params.shouldAnonymize,
      ...(resource.relatedFindingIds?.length ? [ids] : [])]),
  });

  if (!params.noCache) params.onProgress?.('Checking explanation cache…');
  const cached = await tryLoadFromCache(cacheKey, params.noCache);
  if (cached) {
    resetUsage(params.result, true);
    params.result.details = applyAnonymization(cached, mapping, params.shouldAnonymize);
    return;
  }

  let primary: PrimaryExecutionResult;
  if (params.providerState?.rateLimited) {
    primary = { success: false, degradationReason: RATE_LIMIT };
  } else {
    try {
      const client = await createAIClient(params.backend, params.model, params.customHeaders, {
        maxTokens: 1024,
        temperature: 0.2,
      });
      primary = await executePrimaryStep(params, promptText, prompt, model, client);
    } catch {
      primary = { success: false, degradationReason: 'Selected provider unavailable' };
    }
  }
  if (primary.success && primary.response) {
    const response = sanitizeAuditData(primary.response.replace(/\[E(\d+)\]/g, (_, index) =>
      ids[Number(index) - 1] ? `[${ids[Number(index) - 1]}]` : '[unverified citation]'
    ));
    if (params.result.consensus) params.result.consensus = restoreConsensusNames(params.result.consensus, mapping);
    params.result.details = applyAnonymization(response, mapping, params.shouldAnonymize);
    if (!params.noCache) {
      await tryStoreToCache(cacheKey, response);
    }
    return;
  }

  const fallbackCtx: FallbackContext = {
    result: params.result,
    backend: params.backend,
    failureText: promptText,
    prompt,
    degradationReason: primary.degradationReason,
    customHeaders: params.customHeaders,
  };

  if (!applyRuleEngineFallback(fallbackCtx)) applyRawSummaryFallback(fallbackCtx);
}

/**
 * Constructs suggested fix models for each detected issue in the analyzer results.
 * @param results The analyzer results containing resource problems.
 * @returns Array of suggested fixes.
 */
export function buildSuggestedFixes(results: AnalyzerResult[]): SuggestedFix[] {
  return results.flatMap((result, index) =>
    result.errors.map((failure, failureIndex) => ({
      id: `${result.kind.toLowerCase()}-${index}-${failureIndex}`,
      title: (result as any).consensus?.bestSolution?.actionTitle || `Review ${result.kind} ${result.name}`,
      description: failure.text,
      namespace: result.namespace,
      kind: result.kind,
      resourceName: result.name,
    }))
  );
}

/**
 * Enriches analysis results with AI-powered explanations when explain mode is enabled.
 * Skips AI calls if no results exist. Resolves backend, builds prompts, and handles
 * anonymization and caching.
 * @param results The analyzer results to enrich.
 * @param options The analysis options.
 */
async function explainResults(output: AnalysisOutput, options: AnalysisOptions): Promise<string[]> {
  const explainedIds: string[] = [];
  const results = output.results;
  if (!options.explain || results.length === 0) return explainedIds;
  const providerState = { rateLimited: false };
  const findings = new Map(output.findings?.map(f => [f.id, f]));
  const observations = new Map(output.evidence?.map(item => [item.id, item]));

  const backend = resolveBackend(options);
  const language = options.language ?? DEFAULT_LANGUAGE;
  const shouldAnonymize = options.anonymize ?? false;
  const noCache = options.noCache ?? false;

  const identities = reportIdentities(output);
  for (const result of results) {
    if (options.signal?.aborted) break;
    if (!result.errors.length) continue;
    try {
      await explainSingleResult({
        result,
        identities,
        findings, providerState, observations,
        onProgress: options.onProgress,
        backend,
        model: options.model,
        language,
        shouldAnonymize,
        noCache,
        customHeaders: options.customHeaders,
        timeoutMs: options.councilTimeoutMs,
      });
      if (!result.fallbackStep && result.details) explainedIds.push(...result.errors.flatMap(error => error.findingId ?? []));
    } catch {
      applyRawSummaryFallback({ result, backend, failureText: safeFailureText(result), prompt: '', degradationReason: 'Explanation unavailable' });
    }
  }
  return explainedIds;
}

function safeErrorText(error: Failure) {
  let text = error.text;
  for (const pair of [...(error.sensitive ?? [])].sort((a, b) => b.unmasked.length - a.unmasked.length)) {
    if (pair.unmasked) text = text.split(pair.unmasked).join('[REDACTED]');
  }
  return clean(text);
}

function safeFailureText(result: AnalyzerResult) {
  return result.errors.map(safeErrorText).join('\n');
}

export function reportIdentities(output: AnalysisOutput) {
  const refs = (output.evidence ?? []).map(item => item.subject).concat((output.findings ?? []).flatMap(finding => [finding.subject, ...finding.relatedResources]));
  const containers = (output.evidence ?? []).flatMap(item => {
    const statuses = item.value?.['status.containerStatuses'];
    return Array.isArray(statuses) ? statuses.flatMap(cs =>
      cs && typeof cs === 'object' && 'name' in cs && typeof cs.name === 'string' ? [cs.name] : []) : [];
  });
  return [...new Set([...containers, ...refs.flatMap(ref => ref.runtime === 'kubernetes'
    ? [ref.name, ref.namespace ?? '', ref.container ?? ''] : [ref.name])])];
}

async function executeCouncilForResults(
  output: AnalysisOutput,
  options: AnalysisOptions,
  onEvent?: (event: NDJSONEvent) => void,
): Promise<void> {
  const emit = onEvent ?? options.onCouncilEvent;
  const results = output.results;
  const failures = results.filter(result => result.errors.length > 0);
  if (!failures.length || options.signal?.aborted) return;

  const baseUrl = resolveOllamaBaseUrl();
  const model = options.model || getAIConfig().providers.find(p => p.name.toLowerCase() === 'ollama')?.model;
  const deadline = performance.now() + resolveCouncilTimeoutMs(options.councilTimeoutMs);
  const pendingFallbacks: AnalyzerResult[] = [];
  const identities = reportIdentities(output);
  for (const [index, result] of failures.entries()) {
    if (options.signal?.aborted) return;
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 0) {
      pendingFallbacks.push(...failures.slice(index));
      break;
    }
    try {
      options.onProgress?.(`Investigating ${result.kind}/${result.name} · ${index + 1}/${failures.length}`);
      const incident = councilIncident(output, result, Boolean(options.anonymize), identities);
      emit?.({ event: 'analysis_start', analysisId: incident.header.incidentId, timestamp: new Date().toISOString() });
      emit?.({ event: 'evidence_collected', count: incident.observations.length, ids: incident.header.evidenceIds, timestamp: new Date().toISOString() });
      const consensus = await runAgentCouncilProcess({
        incident, signal: options.signal, onEvent: trackCouncil(result, emit), failureText: '', context: {},
        model, baseUrl, timeoutMs: remainingMs,
      });
      result.consensus = restoreConsensusNames(sanitizeAuditData(consensus), incident.mapping);
      result.details = formatConsensusExplanation(result.consensus);
      result.fallbackStep = 'council';
    } catch (error) {
      if (options.signal?.aborted) return;
      const reason = error instanceof CouncilError ? error.message : 'Council process unavailable';
      emit?.({ event: 'error', message: reason, fatal: false, timestamp: new Date().toISOString() });
      logger.warn('Multi-agent council bridge failed: ' + reason);
      result.fallbackReason = reason;
      pendingFallbacks.push(result);
    }
  }
  if (!options.signal?.aborted) {
    applyCouncilFallbacks(pendingFallbacks, 'Council time budget exhausted. Retry this resource separately');
  }
}

function applyCouncilFallbacks(results: AnalyzerResult[], reason: string) {
  for (const result of results) {
    const context = { result, backend: 'ollama', prompt: '', failureText: safeFailureText(result),
      degradationReason: result.fallbackReason ?? reason };
    if (result.errors.length !== 1 || !applyRuleEngineFallback(context)) applyRawSummaryFallback(context);
    else result.details = 'Heuristic explanation from the reported failure text.\n' + result.details;
  }
}

export async function runAnalysis(options: AnalysisOptions): Promise<AnalysisOutput> {
  const { output, stopped, report } = await scan(options);
  if (stopped || !output.problems || options.signal?.aborted) return output;
  let ids: string[] = [];
  if (output.mode === 'council') {
    output.provider = 'ollama';
    try {
      await executeCouncilForResults(output, options);
    } catch {
      applyCouncilFallbacks(output.results.filter(row => !row.fallbackStep), 'Council unavailable');
    }
    ids = output.results.filter(row => row.fallbackStep === 'council').flatMap(row => row.errors.flatMap(error => error.findingId ?? []));
  } else if (output.mode === 'provider') {
    output.provider = resolveBackend(options);
    ids = await explainResults(output, { ...options, explain: true });
  }
  if (output.mode !== 'scan' && output.explanation) {
    output.explanation = {
      status: options.signal?.aborted ? 'cancelled' : ids.length === output.problems ? 'completed' : ids.length ? 'partial' : 'failed',
      engine: output.mode, explainedFindingIds: ids,
      limitations: output.results.some(row => row.fallbackReason === RATE_LIMIT) ? [RATE_LIMIT]
        : ids.length < output.problems ? ['Explanation unavailable for some visible findings'] : [],
    };
  }
  if (report) diagnosticReportSchema.parse({ ...report, explanation: output.explanation });
  if (options.interactive) output.suggestedFixes = buildSuggestedFixes(output.results);
  return output;
}

export {
  isOllamaAvailable,
  checkCouncilDependencies,
  resolveOllamaBaseUrl,
} from './probes';
export { RuleEngine } from '../rules';
export type { RuleMatch } from '../rules/types';
export {
  applyRuleEngineFallback,
  applyLegacyAiFallback,
  applyRawSummaryFallback,
  formatRawKubernetesSummary,
};

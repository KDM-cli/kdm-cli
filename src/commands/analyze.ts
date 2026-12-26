import { analyzerProfiles } from '../analyzers/descriptors';
import { DiagnosticFollowUp } from '../ui/DiagnosticFollowUp';
import { DiagnosticSession } from '../analysis/diagnostic-session';
import { readFileSync } from 'node:fs';
import { Command, InvalidArgumentError, Option } from 'commander';
import chalk from 'chalk';
import { clean } from '../analysis/evidence';
import { runAnalysis } from '../analysis/analysis';
import { canonicalFilter } from '../analysis/request';
import { formatJsonOutput, formatTextOutput } from '../analysis/output';
import type { AnalysisOptions, AnalysisOutput } from '../analysis/types';
import { createSpinner } from '../ui/spinner';
import { logger } from '../utils/logger';
import { exportIncidentAudit, type IncidentAuditSession } from '../utils/audit-exporter';
import { getInstalledVersion } from '../utils/version-check';
import { CouncilSession } from '../ui/components/CouncilLiveView';
import { createInitialCouncilState, councilEventReducer } from '../ui/council-state';
import { AnalyzeDashboard } from '../ui/AnalyzeDashboard';
import { render } from 'ink';
import React from 'react';

/**
 * Helper to collect multiple filter flags from the CLI options into an array.
 * @param value The newly passed filter option.
 * @param previous Accumulator list of previously collected filters.
 * @returns Array containing all collected filters.
 */
const collectFilter = (value: string, previous: string[]) => [...previous, value];

/**
 * Validates and normalizes the output format choice.
 * @param output The user-selected output format string.
 * @returns The validated output format 'json' or 'text'.
 * @throws An Error if the format is invalid.
 */
const parseOutput = (output: string): AnalysisOptions['output'] => {
  if (output === 'json' || output === 'text') return output;
  throw new Error('Output format must be either "text" or "json"');
};

/**
 * Parses a custom headers string into a key-value record.
 * Expected format: "Key1:Value1,Key2:Value2".
 * @param value The raw custom headers string.
 * @param previous Previously accumulated headers.
 * @returns Headers record.
 */
const parseCustomHeaders = (
  value: string,
  previous: Record<string, string>,
): Record<string, string> => {
  const result = { ...previous };
  for (const pair of value.split(',')) {
    const idx = pair.indexOf(':');
    if (idx > 0) {
      result[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  }
  return result;
};

const positiveInteger = (message: string) => (value: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new InvalidArgumentError(message);
  return parsed;
};
const parseCouncilTimeout = positiveInteger('Council timeout must be a positive whole number of milliseconds');
const parseMaxConcurrency = positiveInteger('Max concurrency must be a positive whole number');

/**
 * Builds the analysis configuration options from the CLI raw options.
 * @param options CLI parsed options.
 * @param signal AbortSignal for cancellation.
 * @returns Configured AnalysisOptions.
 */
const buildAnalysisOptions = (options: any, signal: AbortSignal): AnalysisOptions => ({
  exclusions: options.exclusions ? JSON.parse(readFileSync(options.exclusions, 'utf8')) : undefined,
  followUp: Boolean(options.interactive),
  profile: options.profile,
  filters: options.filter?.length ? options.filter : undefined,
  namespace: options.namespace,
  labelSelector: options.selector,
  output: parseOutput(options.output),
  maxConcurrency: Number(options.maxConcurrency),
  withStats: Boolean(options.withStat),
  withDocs: Boolean(options.withDoc),
  kubeconfig: options.kubeconfig,
  kubecontext: options.kubecontext,
  signal,
  explain: Boolean(options.explain),
  backend: options.backend,
  model: options.model,
  language: options.language,
  anonymize: Boolean(options.anonymize),
  customHeaders: options.customHeaders,
  noCache: options.cache === false,
  councilTimeoutMs: options.councilTimeout,
  exportAudit: options.exportAudit,
  multiAgent: options.multiAgent ? Boolean(options.multiAgent) : undefined,
  targetResource: options.targetResource,
  resourceName: options.resourceName,
  interactive: options.interactive !== false && options.output !== 'json' && Boolean(process.stdout.isTTY && process.stdin.isTTY),
});

/**
 * Formats and prints the analysis result to standard output.
 * @param result The analysis result.
 * @param output Output format ('json' | 'text').
 */
const printAnalysisResult = (result: any, output: AnalysisOptions['output']): void => {
  if (output === 'json') {
    console.log(formatJsonOutput(result));
  } else {
    console.log(formatTextOutput(result));
  }
};

/**
 * Resolves target workload descriptor from primary analysis result or options.
 */
function resolveIncidentTarget(primaryResult: AnalysisOutput['results'][number] | undefined, runOpts: AnalysisOptions) {
  const kindFromResource = runOpts.targetResource?.includes('/')
    ? runOpts.targetResource.split('/')[0]
    : undefined;
  return {
    kind: primaryResult?.kind || kindFromResource || 'Workload',
    name: primaryResult?.name || runOpts.resourceName || runOpts.labelSelector || runOpts.namespace || 'all',
    namespace: primaryResult?.namespace || runOpts.namespace || 'default',
  };
}

/**
 * Resolves consensus diagnosis or fallback diagnostic problem summary.
 */
function resolveConsensus(primaryResult: any, problems: number) {
  if (primaryResult?.consensus) return primaryResult.consensus;
  if (problems > 0) {
    return {
      rootCause: primaryResult?.message || 'Workload problem detected. Root cause unverified.',
      confidence: 'low',
    };
  }
  return {
    rootCause: 'No problems detected',
    confidence: 'high',
  };
}

/**
 * Exports a structured, sanitized incident audit session file if requested.
 * @param exportPath Destination JSON file path.
 * @param runOpts Configured analysis options.
 * @param result Analysis output results.
 */
async function handleExportAudit(
  exportPath: string,
  runOpts: AnalysisOptions,
  result: AnalysisOutput & { toolCalls?: IncidentAuditSession['toolCalls'] },
): Promise<void> {
  // Child findings can sort before the requested controller, or be its only findings.
  const named = result.target?.runtime === 'kubernetes' ? result.target : undefined;
  const primaryResult = named ? result.results.find(row => row.kind === named.kind &&
    row.name === named.name && row.namespace === named.namespace) : result.results[0];
  const target = named
    ? { kind: named.kind, name: named.name, namespace: named.namespace, uid: named.uid, clusterId: named.clusterId }
    : resolveIncidentTarget(primaryResult, runOpts);
  const consensus = result.coverage && result.coverage.status !== 'complete'
    ? { rootCause: 'Scan ' + result.coverage.status + '. ' + result.errors.join(' '), confidence: 'low' as const }
    : result.counts?.suppressed && !result.counts.visible
      ? { rootCause: 'All detected findings are suppressed', confidence: 'high' as const }
      : resolveConsensus(primaryResult, result.problems || 0);

  const session: IncidentAuditSession = {
    sessionId: result.analysisId ?? `an-${Date.now()}`,
    cliVersion: getInstalledVersion(),
    target,
    evidence: { observations: result.evidence, findings: result.findings, counts: result.counts, coverage: result.coverage },
    toolCalls: result.toolCalls || [],
    consensus,
  };

  await exportIncidentAudit(exportPath, session);
  if (runOpts.output === 'json') {
    console.error(chalk.green(`✔ Incident audit exported to ${exportPath}`));
  } else {
    logger.success(`Incident audit exported to ${exportPath}`);
  }
}

/**
 * Handles errors occurred during the analysis run, logging them and setting process exit code.
 * @param error The thrown error.
 * @param output Output format ('json' | 'text').
 * @param spinner The spinner instance to fail.
 */
const handleAnalysisError = (
  error: unknown,
  output: AnalysisOptions['output'],
  spinner: ReturnType<typeof createSpinner> | null,
): void => {
  const errMsg = clean((error as Error).message || String(error));
  spinner?.fail(`Analysis failed: ${errMsg}`);
  if (output === 'json') {
    logger.error(errMsg);
    console.log(formatJsonOutput({ errors: [errMsg], status: 'ProblemDetected', problems: 0, results: [],
      coverage: { status: 'failed', checks: [], limitations: [errMsg] } }));
  } else {
    logger.error(chalk.red(`Analysis failed: ${errMsg}`));
  }
  process.exitCode = 1;
};

/**
 * Normalizes workload resource argument and filter options.
 */
function normalizeResourceOptions(resourceOrOptions: any, optionsOrCommand?: any): Record<string, any> {
  const isResource = typeof resourceOrOptions === 'string';
  const rawOptions = isResource
    ? { ...(optionsOrCommand || {}), resource: resourceOrOptions }
    : { ...(resourceOrOptions || optionsOrCommand || {}) };

  const res = rawOptions.resource;
  if (typeof res === 'string' && res.trim()) {
    const trimmed = res.trim();
    rawOptions.targetResource = trimmed;
    const parts = trimmed.split('/');
    if (parts.length === 2) {
      const rawKind = parts[0];
      const kind = canonicalFilter(rawKind);
      rawOptions.filter = rawOptions.filter || [];
      if (!rawOptions.filter.includes(kind)) {
        rawOptions.filter.push(kind);
      }
      rawOptions.resourceName = parts[1];
    } else {
      rawOptions.resourceName = trimmed;
    }
  }

  return rawOptions;
}

/**
 * Handler for the analyze CLI command execution.
 * @param resourceOrOptions CLI parsed resource argument or options configuration.
 * @param optionsOrCommand CLI options when resource argument is provided.
 */
async function handleAnalyze(resourceOrOptions: any, optionsOrCommand?: any): Promise<void> {
  let output: AnalysisOptions['output'] = 'text';
  let spinner: ReturnType<typeof createSpinner> | null = null;

  const abortController = new AbortController();
  const onSigint = () => {
    abortController.abort();
    spinner?.fail('Analysis cancelled');
    process.exitCode = 130;
  };
  process.on('SIGINT', onSigint);

  try {
    const options = normalizeResourceOptions(resourceOrOptions, optionsOrCommand);
    output = parseOutput(options.output);
    const runOpts = buildAnalysisOptions(options, abortController.signal);

    if (runOpts.followUp && (!runOpts.interactive || !runOpts.explain)) {
      throw new Error('--interactive requires --explain, text output and an interactive terminal');
    }
    if (!runOpts.interactive) {
      const result = await runAnalysis(runOpts);
      if (options.exportAudit) {
        await handleExportAudit(options.exportAudit, runOpts, result);
      }
      printAnalysisResult(result, output);
      if (result.coverage && result.coverage.status !== 'complete') {
        process.exitCode = result.coverage.status === 'cancelled' ? 130 : 1;
      }
      return;
    }

    spinner = createSpinner('Reading Kubernetes resources…').start();
    let panel: ReturnType<typeof render> | undefined;
    let state = createInitialCouncilState();
    let target = '';
    const result = await runAnalysis({
      ...runOpts,
      onProgress(message) {
        target = message;
        spinner?.update(message);
      },
      onCouncilEvent(event) {
        if (abortController.signal.aborted) return;
        state = councilEventReducer(state, event);
        const view = React.createElement(CouncilSession, { state, target, cancel: onSigint });
        if (panel) panel.rerender(view);
        else {
          spinner?.stop();
          spinner = null;
          panel = render(view, { alternateScreen: true, exitOnCtrlC: false });
        }
      },
    }).finally(async () => {
      if (!panel) return;
      panel.unmount();
      await panel.waitUntilExit();
    });
    if (abortController.signal.aborted) return;
    const coverage = result.coverage?.status;
    if (coverage && coverage !== 'complete') {
      process.exitCode = coverage === 'cancelled' ? 130 : 1;
      if (coverage === 'partial') spinner?.warn('Analysis incomplete. Some checks failed.');
      else spinner?.fail(coverage === 'cancelled' ? 'Analysis cancelled' : 'Analysis failed');
    } else if (result.explanation && ['partial', 'failed', 'cancelled'].includes(result.explanation.status)) {
      spinner?.warn('Scan complete. Explanations incomplete.');
    } else {
      spinner?.stop('Analysis complete');
    }

    if (options.exportAudit) {
      await handleExportAudit(options.exportAudit, runOpts, result);
    }

    if (runOpts.followUp) {
      printAnalysisResult(result, output);
      if (runOpts.signal?.aborted) return;
      const chat = render(React.createElement(DiagnosticFollowUp, {
        session: new DiagnosticSession(result, runOpts), signal: abortController.signal,
        onExit: () => { abortController.abort(); chat.unmount(); },
      }));
      await chat.waitUntilExit();
      return;
    }
    const app = render(React.createElement(AnalyzeDashboard, { initialOptions: runOpts, initialResult: result }), { alternateScreen: true });
    await app?.waitUntilExit?.();
  } catch (error) {
    handleAnalysisError(error, output, spinner);
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

/**
 * Registers the `analyze` command and its options on the Commander program.
 * @param program Commander program instance.
 */
export const registerAnalyzeCommand = (program: Command) => {
  program
    .command('analyze [resource]')
    .alias('analyse')
    .description('Analyze Kubernetes resources for common workload problems')
    .option('-n, --namespace <namespace>', 'Namespace to analyze')
    .option('-L, --selector <selector>', 'Label selector to filter Kubernetes resources')
    .addOption(new Option('--profile <name>', 'Select a built-in analyzer profile for this scan').choices([...analyzerProfiles]))
    .option('-f, --filter <filter>', 'Analyzer filter to run, such as Pod or Deployment', collectFilter, [])
    .option('-o, --output <format>', 'Output format: text or json', 'text')
    .option('-m, --max-concurrency <number>', 'Maximum number of analyzers to run concurrently', parseMaxConcurrency, 10)
    .option('-s, --with-stat', 'Print analyzer execution stats')
    .option('--exclusions <file>', 'JSON file of fingerprint, reason and optional expiresAt rules')
    .option('--with-doc', 'Include descriptions from the selected cluster OpenAPI schema')
    .option('--kubeconfig <path>', 'Path to kubeconfig file')
    .option('--kubecontext <context>', 'Kubernetes context to use')
    .option('-e, --explain', 'Enable AI-powered explanations for detected problems')
    .option('-b, --backend <backend>', 'AI backend provider to use (e.g. openai, ollama, noop)')
    .option('--model <model>', 'Target AI model name (e.g. llama3.1, qwen2.5-coder)')
    .option('-l, --language <lang>', 'Language for AI responses', 'english')
    .option('-a, --anonymize', 'Anonymize sensitive resource names in AI prompts')
    .option('-r, --custom-headers <headers>', 'Custom HTTP headers (Key:Value,Key2:Value2)', parseCustomHeaders, {})
    .option('-c, --no-cache', 'Skip cache for AI explanations')
    .option('--export-audit <path>', 'Export sanitized incident audit trail to a JSON file')
    .option('--interactive', 'Ask follow-up questions about the report (requires --explain and a TTY)')
    .option('--multi-agent', 'Enable experimental multi-agent SRE council')
    .option('--council-timeout <ms>', 'Maximum council runtime in milliseconds', parseCouncilTimeout)
    .action(handleAnalyze);
};

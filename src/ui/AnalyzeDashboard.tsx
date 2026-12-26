import type { FixDraft } from '../remediation/workload-fix';
import { KeyHint } from './components/KeyHint';
import { ApplyFix } from './components/ApplyFix';
import { podCause } from '../analysis/pod-cause';
import { ScrollViewport } from './components/ScrollViewport';
import { Shortcuts } from './components/ScreenChrome';
import { councilSummary } from '../analysis/council-progress';
import { tokenMeter } from '../analysis/token-usage';
import { withScreenRecovery } from './components/ScreenBoundary';
import React, { useState, useEffect, useCallback, useReducer } from 'react';
import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import TextInput from 'ink-text-input';
import { relatedSymptoms } from '../analysis/workloads';
import { runAnalysis, explainSingleResult, resolveBackend, reportIdentities } from '../analysis/analysis';
import type { AnalysisOptions, AnalysisOutput, SuggestedFix } from '../analysis/types';
import type { AnalyzerResult, Failure } from '../analyzers/types';
import type { AgentProgressEvent, ConsensusDiagnosis, NDJSONEvent } from '../agent/types';
import { InkSpinner } from './components/InkSpinner';
import { CouncilLiveView } from './components/CouncilLiveView';
import { findingCommands, type DiagnosticStep } from '../analysis/finding-commands';
import { ConsensusDiagnosisView, NextCheck } from './components/ConsensusDiagnosisView';
import {
  type CouncilDashboardState,
  createInitialCouncilState,
  councilEventReducer,
} from './council-state';


const AVAILABLE_BACKENDS = [
  'openai',
  'ollama',
  'anthropic',
  'google-gemini',
  'azure-openai',
  'cohere',
  'noop',
];

/** Status tracking for each specialist agent in the Multi-Agent Council. */
export interface CouncilAgentInfo {
  role: 'runtime' | 'config' | 'resource' | 'synthesizer';
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  message?: string;
}

export const DEFAULT_COUNCIL_AGENTS: CouncilAgentInfo[] = [
  { role: 'runtime', name: 'Runtime & Log Agent', status: 'pending' },
  { role: 'config', name: 'Config & Dependency Agent', status: 'pending' },
  { role: 'resource', name: 'Cluster & Resource Agent', status: 'pending' },
  { role: 'synthesizer', name: 'Lead SRE Synthesizer', status: 'pending' },
];

/** Matches agent progress event role or name to the corresponding council agent. */
export function matchCouncilRole(
  role?: string,
  name?: string
): 'runtime' | 'config' | 'resource' | 'synthesizer' | null {
  if (role === 'runtime' || role === 'config' || role === 'resource' || role === 'synthesizer') {
    return role;
  }
  const lower = (name || '').toLowerCase();
  if (lower.includes('runtime') || lower.includes('log')) return 'runtime';
  if (lower.includes('config') || lower.includes('depend')) return 'config';
  if (lower.includes('resource') || lower.includes('cluster')) return 'resource';
  if (lower.includes('synthes') || lower.includes('lead') || lower.includes('sre')) return 'synthesizer';
  return null;
}

/** Parallel agents advance independently. Late events cannot reopen a finished role. */
export function applyCouncilProgress(
  agents: CouncilAgentInfo[],
  event: AgentProgressEvent
): CouncilAgentInfo[] {
  const role = matchCouncilRole(event.role, event.agentName);
  return agents.map(agent => {
    if (agent.role !== role || agent.status === 'completed' || agent.status === 'failed') return agent;
    return { ...agent, status: event.status, message: event.message };
  });
}

/** Representation of an individual selectable problem item in the dashboard. */
export interface ProblemItem {
  id: string;
  resultIndex: number;
  failureIndex: number;
  kind: string;
  name: string;
  namespace?: string;
  failure: Failure;
  result: AnalyzerResult;
  fix?: SuggestedFix;
}

/** Props for the AnalyzeDashboard component. */
export interface AnalyzeDashboardProps {
  initialOptions: AnalysisOptions;
  initialResult?: AnalysisOutput;
  onExit?: () => void;
  onBack?: () => void;
}

/** Flatten analysis results into a flat list of selectable ProblemItems. */
export function buildProblemItems(output: AnalysisOutput | null): ProblemItem[] {
  if (!output?.results) return [];
  const fixes = output.suggestedFixes ?? [];

  return output.results.flatMap((result, rIdx) =>
    result.errors.map((failure, fIdx) => {
      const fixId = `${result.kind.toLowerCase()}-${rIdx}-${fIdx}`;
      const fix = fixes.find((f) => f.id === fixId);
      return {
        id: fixId,
        resultIndex: rIdx,
        failureIndex: fIdx,
        kind: result.kind,
        name: result.name,
        namespace: result.namespace,
        failure,
        result,
        fix,
      };
    })
  );
}

function FindingSummary({ item, number, selected = false }: {
  item: ProblemItem;
  number: number;
  selected?: boolean;
}) {
  return (
    <Box flexDirection="column">
      <Text bold={selected} color={selected ? 'cyan' : undefined} wrap={selected ? 'wrap' : 'truncate-end'}>
        {selected ? '› ' : '  '}{number}. {item.kind}/{item.name}
        {item.namespace && <Text dimColor>  [{item.namespace}]</Text>}
        {selected && item.result.parentObject && <Text dimColor>  · {item.result.parentObject}</Text>}
      </Text>
      <Box paddingLeft={2}>
        <Text wrap={selected ? 'wrap' : 'truncate-end'}>
          {item.failure.severity === 'info' ? <Text color="cyan">Info: </Text> : <Text color="red">Error: </Text>}
          {item.failure.text}
        </Text>
      </Box>
    </Box>
  );
}

/**
 * Dedicated real-time Council progress panel showing the 4 specialist agents,
 * their individual status badges, and active diagnostic messages.
 */
export const AgentCouncilProgressView: React.FC<{
  agents: CouncilAgentInfo[];
  activeMessage?: string | null;
  isMultiAgent: boolean;
  backend: string;
}> = ({ agents, activeMessage, isMultiAgent, backend }) => {
  if (!isMultiAgent) {
    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="magenta"
        paddingX={1}
        marginY={1}
      >
        <Box marginBottom={1}>
          <Text bold color="magenta">AI Workload Diagnosis</Text>
        </Box>
        <Box flexDirection="row" gap={1}>
          <Text color="yellow"><InkSpinner /></Text>
          <Text color="yellow">Querying AI backend ({backend})...</Text>
        </Box>
        {activeMessage && (
          <Box marginTop={1}>
            <Text dimColor>{activeMessage}</Text>
          </Box>
        )}
      </Box>
    );
  }

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="magenta"
      paddingX={1}
      marginY={1}
    >
      <Box justifyContent="space-between" marginBottom={1}>
        <Text bold color="magenta">Multi-Agent Council Triaging (Ollama)</Text>
        <Text color="yellow"><InkSpinner /> Active</Text>
      </Box>
      {agents.map((agent: CouncilAgentInfo) => {
        let badge = <Text dimColor>[ ] </Text>;
        let nameColor: string | undefined = undefined;
        let statusTag = <Text dimColor>[Pending]</Text>;

        if (agent.status === 'completed') {
          badge = <Text bold color="green">[✓] </Text>;
          nameColor = 'green';
          statusTag = <Text color="green">[Done]</Text>;
        } else if (agent.status === 'running') {
          badge = <Text bold color="yellow"><InkSpinner /> </Text>;
          nameColor = 'yellow';
          statusTag = <Text color="yellow">[Running]</Text>;
        } else if (agent.status === 'failed') {
          badge = <Text bold color="red">[x] </Text>;
          nameColor = 'red';
          statusTag = <Text color="red">[Failed]</Text>;
        }

        return (
          <Box key={agent.role} flexDirection="column" marginBottom={0}>
            <Box flexDirection="row" justifyContent="space-between">
              <Box flexDirection="row">
                {badge}
                <Text bold color={nameColor}>{agent.name}</Text>
              </Box>
              {statusTag}
            </Box>
            {agent.message && agent.status === 'running' && (
              <Box paddingLeft={4}>
                <Text dimColor wrap="wrap">{agent.message}</Text>
              </Box>
            )}
          </Box>
        );
      })}
      {activeMessage && (
        <Box marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
          <Text color="cyan">Active: </Text>
          <Text color="yellow" wrap="wrap">{activeMessage}</Text>
        </Box>
      )}
    </Box>
  );
};

/** Formats consensus diagnosis or single LLM output with structured visual hierarchy. */
export const DiagnosisDetailsView: React.FC<{
  details?: string;
  consensus?: ConsensusDiagnosis | null;
}> = ({ details, consensus }) => {
  return <ConsensusDiagnosisView consensus={consensus} details={details} />;
};

/** Details for the selected finding. */
const ProblemDetailsPane: React.FC<{
  item: ProblemItem;
  commands: DiagnosticStep[];
  expanded: boolean;
  isExplaining: boolean;
  explainError: string | null;
  agentProgressMessage?: string | null;
  councilAgents: CouncilAgentInfo[];
  councilState: CouncilDashboardState;
  isLiveNDJSON: boolean;
  backend: string;
}> = ({
  item,
  commands,
  expanded,
  isExplaining,
  explainError,
  agentProgressMessage,
  councilAgents,
  councilState,
  isLiveNDJSON,
  backend,
}) => {
  const consensusToDisplay = item.result.consensus;
  const summary = councilSummary(item.result);
  const raw = item.result.fallbackStep === 'raw_summary' || item.result.details?.startsWith('[RAW KUBERNETES SUMMARY]');
  const otherFindings = raw ? item.result.errors.filter(error => error !== item.failure) : [];
  const replicas = otherFindings.find(error => /^Deployment has \d+\/\d+ available replicas?$/.test(error.text));

  return (
    <Box flexDirection="column">
      {expanded && item.failure.kubernetesDoc && (
        <Text color="blue">Doc: {item.failure.kubernetesDoc}</Text>
      )}

      <Box flexDirection="column" marginTop={1}>
        {isExplaining && !expanded && !isLiveNDJSON && agentProgressMessage && (
          <Text color="cyan" wrap="truncate-end">{agentProgressMessage}</Text>
        )}
        {isExplaining && isLiveNDJSON && <CouncilLiveView state={councilState} />}
        {isExplaining && expanded && !isLiveNDJSON && agentProgressMessage && (
          <AgentCouncilProgressView
            agents={councilAgents}
            activeMessage={agentProgressMessage}
            isMultiAgent={backend === 'ollama'}
            backend={backend}
          />
        )}
        {explainError && (
          <Box marginTop={1}>
            <Text color="red">Explanation failed: {explainError}.</Text>
          </Box>
        )}
        {!isExplaining && !explainError && summary && <Text color="cyan">{summary}</Text>}
        {!isExplaining && !explainError && raw ? (
          <Box flexDirection="column">
            {replicas && !expanded && <Text>{replicas.text}</Text>}
            {expanded && otherFindings.map((error, i) => <Text key={i}>• {error.text}</Text>)}
            <Text color="yellow">{item.result.fallbackReason || 'Explanation unavailable.'}</Text>
            <Text dimColor>{summary ? 'c Retry council' : 'e Retry explanation'}</Text>
            {(expanded ? commands : commands.slice(0, 1)).map(step => (
              <Box key={step.command} flexDirection="column">
                <NextCheck step={step} />
                {expanded && <Text dimColor>{step.verify}</Text>}
              </Box>
            ))}
          </Box>
        ) : !isExplaining && !explainError && (consensusToDisplay || item.result.details) ? (
          <ConsensusDiagnosisView
            consensus={consensusToDisplay}
            details={item.result.details}
            observation={item.failure.text}
            commands={commands}
            compact={!expanded}
          />
        ) : !isExplaining && commands[0] && <NextCheck step={commands[0]} />}
      </Box>

      {expanded && item.fix && !item.fix.title.startsWith('Review ') && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color="green">
            Suggested Fix:
          </Text>
          <Text>{item.fix.title}</Text>
        </Box>
      )}
    </Box>
  );
};

/** Modal prompt for editing target namespace. */
const NamespaceModal: React.FC<{
  value: string;
  onChange: (val: string) => void;
  onSubmit: (val: string) => void;
}> = ({ value, onChange, onSubmit }) => (
  <Box
    borderStyle="round"
    borderColor="cyan"
    flexDirection="column"
    padding={1}
    marginTop={1}
  >
    <Text bold color="cyan">
      Change Namespace
    </Text>
    <Box flexDirection="row">
      <Text>Namespace (leave empty for all): </Text>
      <TextInput value={value} onChange={onChange} onSubmit={onSubmit} />
    </Box>
    <Text dimColor>[Enter] Apply & Re-analyze   [Esc] Back</Text>
  </Box>
);

/** Modal prompt for switching the AI provider backend. */
const BackendModal: React.FC<{
  selectedIndex: number;
}> = ({ selectedIndex }) => (
  <Box
    borderStyle="round"
    borderColor="magenta"
    flexDirection="column"
    padding={1}
    marginTop={1}
  >
    <Text bold color="magenta">
      Select AI Backend Provider
    </Text>
    {AVAILABLE_BACKENDS.map((b, idx) => {
      const isSelected = idx === selectedIndex;
      return (
        <Text key={b} bold={isSelected} color={isSelected ? 'yellow' : undefined}>
          {isSelected ? '> ' : '  '}
          {b}
        </Text>
      );
    })}
    <KeyHint keys={[{ key: '↑↓', label: 'Choose' }, { key: 'Enter', label: 'Select & Re-analyze' }, { key: 'Esc', label: 'Back' }]} />
  </Box>
);

/** Manages an on-demand AI explanation and the Council progress associated with it. */
function useCouncilExplanation(
  selectedItem: ProblemItem | null,
  backend: string,
  options: AnalysisOptions,
  refreshResult: () => void,
  report: AnalysisOutput | null
) {
  const [progress, setProgress] = useState('');
  const [isExplaining, setIsExplaining] = useState(false);
  const [isLiveNDJSON, setIsLiveNDJSON] = useState(false);
  const [councilState, dispatchCouncilEvent] = useReducer(
    councilEventReducer,
    undefined,
    createInitialCouncilState
  );
  const [councilAgents, setCouncilAgents] = useState<CouncilAgentInfo[]>(DEFAULT_COUNCIL_AGENTS);
  const [agentProgressMessage, setAgentProgressMessage] = useState<string | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const clearExplainError = useCallback(() => setExplainError(null), []);

  const activeExplanation = React.useRef<AbortController | null>(null);
  useEffect(() => () => activeExplanation.current?.abort(), []);

  const handleExplainCurrent = useCallback(async (targetItem?: ProblemItem | null, council = false) => {
    const itemToExplain = targetItem ?? selectedItem;
    if (!itemToExplain || isExplaining || activeExplanation.current) return;
    const useCouncil = council || (options.multiAgent ?? (report?.mode === 'council'));
    if (useCouncil && !report?.evidence?.length) {
      setExplainError('Council needs scan evidence. Press r to refresh');
      return;
    }
    const controller = new AbortController();
    activeExplanation.current = controller;
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;

    setProgress('Reviewing evidence…');
    setIsExplaining(true);
    setIsLiveNDJSON(false);
    dispatchCouncilEvent({ event: 'analysis_start', analysisId: itemToExplain.id, timestamp: new Date().toISOString() });
    setExplainError(null);
    setAgentProgressMessage(null);
    setCouncilAgents(DEFAULT_COUNCIL_AGENTS.map((agent) => ({ ...agent })));

    try {
      await explainSingleResult({
        result: itemToExplain.result,
        onProgress: setProgress,
        report: report ?? undefined, signal, timeoutMs: options.councilTimeoutMs,
        identities: report && report.findings ? reportIdentities(report) : undefined,
        model: options.model,
        useCouncil,
        backend: backend === 'On demand' ? resolveBackend(options) : backend,
        language: options.language ?? 'english',
        shouldAnonymize: Boolean(options.anonymize),
        noCache: Boolean(options.noCache),
        customHeaders: options.customHeaders,
        onEvent: (event: NDJSONEvent) => {
          setIsLiveNDJSON(true);
          dispatchCouncilEvent(event);
        },
        onAgentProgress: (event) => {
          setAgentProgressMessage(event.message);
          setCouncilAgents((agents) => applyCouncilProgress(agents, event));
        },
      });
      refreshResult();
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : String(err));
    } finally {
      activeExplanation.current = null;
      setIsExplaining(false);
      setAgentProgressMessage(null);
    }
  }, [selectedItem, isExplaining, backend, options, refreshResult, report]);

  return {
    progress,
    isExplaining,
    isLiveNDJSON,
    councilState,
    councilAgents,
    agentProgressMessage,
    explainError,
    clearExplainError,
    handleExplainCurrent,
  };
}

/**
 * Main Interactive Analyze Dashboard Component.
 * Owns navigation, modals, explanation fetching, and re-analysis triggers.
 */
function AnalyzeDashboardView({
  initialOptions,
  initialResult,
  onExit,
  onBack,
}: AnalyzeDashboardProps) {
  const { rows } = useWindowSize();
  const [expanded, setExpanded] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const { exit } = useApp();
  const [options, setOptions] = useState<AnalysisOptions>(() => ({
    ...initialOptions,
    interactive: true,
  }));
  const [result, setResult] = useState<AnalysisOutput | null>(initialResult ?? null);
  const [scanCouncil, setScanCouncil] = useState<CouncilDashboardState | null>(null);
  const [scanProgress, setScanProgress] = useState('Reading Kubernetes resources…');
  const [isLoading, setIsLoading] = useState(!initialResult);
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Status & modal states
  const [modalMode, setModalMode] = useState<'none' | 'namespace' | 'backend' | 'fix'>('none');
  const [namespaceInput, setNamespaceInput] = useState(options.namespace || '');
  // The scan may have used a configured default namespace. Show what was actually checked.
  const scannedNamespace = result?.scope?.runtime === 'kubernetes' ? result.scope.namespace : options.namespace;
  const [backendIndex, setBackendIndex] = useState(() => {
    const current = options.backend ?? '';
    const idx = AVAILABLE_BACKENDS.indexOf(current);
    return idx >= 0 ? idx : 0;
  });

  const [actionMessage, setActionMessage] = useState<{
    text: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);

  const items = buildProblemItems(result);
  const selectedItem = items[selectedIndex] ?? null;
  const findings = React.useMemo(() => new Map(result?.findings?.map(f => [f.id, f])), [result?.findings]);
  const cause = React.useMemo(() => selectedItem && result
    ? podCause(result, selectedItem.result, selectedItem.failure) : undefined, [result, selectedIndex]);
  const symptom = selectedItem && relatedSymptoms(selectedItem.result, findings)[0]?.text;
  const meter = selectedItem && tokenMeter(selectedItem.result);
  const currentBackend = result?.provider ?? options.backend ?? 'On demand';
  const refreshExplainedResult = useCallback(() => {
    setResult((previousResult) => (previousResult ? { ...previousResult } : null));
  }, []);
  const {
    progress,
    isExplaining,
    isLiveNDJSON,
    councilState,
    councilAgents,
    agentProgressMessage,
    explainError,
    clearExplainError,
    handleExplainCurrent,
  } = useCouncilExplanation(selectedItem, currentBackend, options, refreshExplainedResult, result);

  const triggerReanalysis = useCallback(async (opts: AnalysisOptions, preserveAction = false) => {
    setScanCouncil(null);
    setScanProgress('Reading Kubernetes resources…');
    setIsLoading(true);
    setResult(null);
    setExpanded(false);
    if (!preserveAction) {
      setActionMessage(null);
    }
    clearExplainError();
    try {
      const freshResult = await runAnalysis({
        ...opts, onProgress: setScanProgress,
        onCouncilEvent: event => setScanCouncil(state => councilEventReducer(state ?? createInitialCouncilState(), event)),
      });
      setResult(freshResult);
      setSelectedIndex(0);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setActionMessage({ text: `Analysis failed: ${errMsg}`, type: 'error' });
    } finally {
      setIsLoading(false);
    }
  }, [clearExplainError]);

  const firstOptions = React.useRef(options);
  useEffect(() => {
    if (!initialResult) {
      void triggerReanalysis(firstOptions.current);
    }
  }, [initialResult, triggerReanalysis]);

  const autoExplainedRef = React.useRef(false);
  const firstProblemItem = items[0];
  const shouldAutoExplain = Boolean(
    options.explain &&
    result &&
    !isLoading &&
    !isExplaining &&
    !autoExplainedRef.current &&
    firstProblemItem &&
    !firstProblemItem.result.details
  );
  useEffect(() => {
    if (!shouldAutoExplain || !firstProblemItem) return;
    autoExplainedRef.current = true;
    void handleExplainCurrent(firstProblemItem);
  }, [shouldAutoExplain, firstProblemItem, handleExplainCurrent]);

  const backendIndexRef = React.useRef(backendIndex);
  backendIndexRef.current = backendIndex;

  async function refreshAfterFix(verified: boolean, message: string, target: FixDraft['target']) {
    const scope = result?.scope;
    if (scope?.runtime !== 'kubernetes') return;
    setModalMode('none');
    autoExplainedRef.current = true;
    setActionMessage({ text: 'Refreshing cluster findings…', type: 'info' });
    setIsLoading(true);
    setExpanded(false);
    setScanCouncil(null);
    setResult(null);
    clearExplainError();
    try {
      // A rollout can replace the selected Pod or ReplicaSet. Follow its verified controller.
      const original = result?.target;
      const named = original?.runtime === 'kubernetes';
      const followOwner = named && original.uid !== target.uid &&
        (original.kind === 'Pod' || original.kind === 'ReplicaSet');
      const refreshedOptions = named ? { ...options, namespace: target.namespace, expectedTargetUid: target.uid,
        ...(followOwner && { targetResource: target.kind + '/' + target.name, resourceName: target.name, filters: [target.kind] }),
      } : options;
      if (named) setOptions(refreshedOptions);
      const fresh = await runAnalysis({
        ...refreshedOptions, kubecontext: scope.context, expectedClusterId: scope.clusterId,
        namespace: named ? target.namespace : scope.namespace ?? '', explain: false, multiAgent: false, followUp: false,
        onProgress: setScanProgress,
      });
      setResult(fresh);
      setSelectedIndex(0);
      const complete = fresh.coverage?.status === 'complete' && fresh.scope?.runtime === 'kubernetes' &&
        fresh.scope.clusterId === scope.clusterId && (!named || (fresh.target?.runtime === 'kubernetes' &&
          fresh.target.uid === target.uid && fresh.target.namespace === target.namespace &&
          fresh.target.kind === target.kind && fresh.target.name === target.name));
      const remaining = fresh.findings?.some(f => f.severity !== 'info' &&
        [f.subject, ...f.relatedResources].some(ref => ref.runtime === 'kubernetes' &&
          ref.namespace === target.namespace && ref.kind === target.kind && ref.name === target.name));
      if (verified && (!complete || !fresh.findings || remaining)) {
        setActionMessage({ text: remaining ? 'The refreshed scan still reports a workload issue.'
          : 'Refresh incomplete. Resolution unverified. Press r to recheck.', type: 'error' });
      } else {
        setActionMessage({ text: message, type: verified ? 'success' : 'error' });
      }
    } catch {
      setActionMessage({ text: 'Refresh failed. Resolution unverified. Press r to retry.', type: 'error' });
    } finally {
      setIsLoading(false);
    }
  }

  useInput((input, key) => {
    if (modalMode === 'fix') return;
    if (modalMode === 'namespace') {
      if (key.escape) setModalMode('none');
      return;
    }

    if (modalMode === 'backend') {
      if (key.escape) {
        setModalMode('none');
      } else if (key.upArrow) {
        const next = Math.max(0, backendIndexRef.current - 1);
        backendIndexRef.current = next;
        setBackendIndex(next);
      } else if (key.downArrow) {
        const next = Math.min(AVAILABLE_BACKENDS.length - 1, backendIndexRef.current + 1);
        backendIndexRef.current = next;
        setBackendIndex(next);
      } else if (key.return) {
        const nextBackend = AVAILABLE_BACKENDS[backendIndexRef.current];
        const nextOpts = { ...options, backend: nextBackend };
        setOptions(nextOpts);
        setModalMode('none');
        void triggerReanalysis(nextOpts);
      }
      return;
    }

    if (input === '?' || (showKeys && key.escape)) {
      setShowKeys(!showKeys);
      return;
    }
    if (selectedItem && (input === 'v' || key.return)) {
      setExpanded(current => !current);
      return;
    }
    if (expanded && key.escape) {
      setExpanded(false);
      return;
    }
    // Back or Exit dashboard controls
    if (key.escape) {
      if (onBack) {
        onBack();
      } else {
        onExit?.();
        exit();
      }
      return;
    }

    if (input === 'q' || (key.ctrl && input === 'c')) {
      onExit?.();
      exit();
      return;
    }

    if (isLoading || isExplaining) return;
    if (expanded && (key.upArrow || key.downArrow)) return;
    if (key.upArrow || key.downArrow) { clearExplainError(); setActionMessage(null); }
    if (key.upArrow) {
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (key.downArrow) {
      setSelectedIndex((i) => Math.min(Math.max(items.length - 1, 0), i + 1));
    } else if (input === 'a' && selectedItem) {
      if (!cause) {
        setActionMessage({ text: 'No verified patch for this finding. Select the affected Pod and container or run the council with c.', type: 'info' });
        return;
      }
      setActionMessage(null);
      setModalMode('fix');
    } else if ((input === 'e' || input === 'c') && selectedItem) {
      setExpanded(true);
      void handleExplainCurrent(selectedItem, input === 'c');
    } else if (input === 'n') {
      setNamespaceInput('');
      setModalMode('namespace');
    } else if (input === 'b') {
      setModalMode('backend');
    } else if (input === 'r') {
      void triggerReanalysis(options);
    }
  });

  const onNamespaceSubmit = (val: string) => {
    const trimmed = val.trim();
    // An empty string means all namespaces. undefined would restore the configured default.
    const nextOpts = { ...options, namespace: trimmed };
    setOptions(nextOpts);
    setModalMode('none');
    void triggerReanalysis(nextOpts);
  };

  return (
    <Box flexDirection="column" height={Math.max(1, rows - 1)} overflow="hidden" paddingX={1}>
      <Text wrap="truncate-end">
        <Text bold color="cyan">KDM Analyze</Text>
        {selectedItem && `  Finding ${selectedIndex + 1} of ${items.length}`}
        {!expanded && result && !scannedNamespace && '  ·  All namespaces'}
        {!expanded && scannedNamespace && !selectedItem && '  ·  ' + scannedNamespace}
        {showKeys && '  ·  ' + currentBackend}
      </Text>

      {modalMode === 'none' && (
        <Box flexDirection="column" flexGrow={1} minHeight={0} marginTop={1}>
          {isLoading && (scanCouncil
            ? <CouncilLiveView state={scanCouncil} target={scanProgress} />
            : <Text color="cyan"><InkSpinner /> {scanProgress}</Text>)}
          {isExplaining && !isLiveNDJSON && <Text color="cyan"><InkSpinner /> {progress}</Text>}
          {!isExplaining && meter && <Text dimColor>{meter}</Text>}
          {result?.coverage && result.coverage.status !== 'complete' && (
            <Text color="yellow" wrap="truncate-end">Scan {result.coverage.status}. {result.errors.join(' ')}</Text>
          )}
          {!isLoading && !selectedItem && result && actionMessage?.type !== 'error' && (
            result.counts?.suppressed ? (
              <Text color="yellow">All {result.counts.suppressed} detected findings are suppressed.</Text>
            ) : result.status === 'OK' && (!result.coverage || result.coverage.status === 'complete') ? (
              <Text color="green">No problems detected</Text>
            ) : <Text color="yellow">No findings available. Press r to retry.</Text>
          )}
          {selectedItem && (
            <ScrollViewport key={selectedItem.id + String(expanded)} expanded={expanded}>
              <FindingSummary item={selectedItem} number={selectedIndex + 1} selected />
              <Box flexDirection="column" paddingLeft={2}>
                {cause && (selectedItem.result.consensus
                  ? <Text><Text bold color="yellow">Affected container  </Text>Pod/{cause.name} · {cause.container}</Text>
                  : <Text><Text bold color="yellow">Likely cause  </Text>{cause.summary}</Text>)}
                {!cause && symptom && <Text dimColor wrap={expanded ? 'wrap' : 'truncate-end'}>Related: {symptom}</Text>}
                <ProblemDetailsPane
                  expanded={expanded}
                  item={selectedItem}
                  commands={findingCommands(selectedItem, selectedItem.failure, {
                    kubeconfig: options.kubeconfig,
                    kubecontext: result?.scope?.runtime === 'kubernetes' ? result.scope.context : options.kubecontext,
                  })}
                  isExplaining={isExplaining}
                  explainError={explainError}
                  agentProgressMessage={agentProgressMessage}
                  councilAgents={councilAgents}
                  councilState={councilState}
                  isLiveNDJSON={isLiveNDJSON}
                  backend={currentBackend}
                />
              </Box>
              {!expanded && items.slice(selectedIndex + 1, selectedIndex + 1 + Math.ceil(rows / 3)).map((item, index) => (
                <Box key={item.id} marginTop={1}>
                  <FindingSummary item={item} number={selectedIndex + index + 2} />
                </Box>
              ))}
            </ScrollViewport>
          )}
        </Box>
      )}

      {modalMode === 'fix' && result && cause && (
        <ScrollViewport expanded>
          <ApplyFix output={result} options={options} cause={cause} close={() => setModalMode('none')} finish={refreshAfterFix} />
        </ScrollViewport>
      )}

      {modalMode === 'namespace' && (
        <NamespaceModal
          value={namespaceInput}
          onChange={setNamespaceInput}
          onSubmit={onNamespaceSubmit}
        />
      )}

      {modalMode === 'backend' && <BackendModal selectedIndex={backendIndex} />}

      {actionMessage && (
        <Box marginTop={1}>
          <Text
            color={
              actionMessage.type === 'success'
                ? 'green'
                : actionMessage.type === 'error'
                ? 'red'
                : 'cyan'
            }
          >
            {actionMessage.text}
          </Text>
        </Box>
      )}

      {modalMode === 'none' && (
        <Box flexDirection="column" flexShrink={0}>
          {showKeys && <Shortcuts items={['c Council', 'n Namespace', 'b Backend', 'r Refresh', 'v Full view', 'PgUp/PgDn Page', 'Esc Back']} />}
          <Shortcuts items={[
            ...(expanded ? ['↑↓ Scroll', 'Esc Back'] : isLoading ? [] : isExplaining ? ['Enter Details']
              : selectedItem ? ['↑↓ Select', 'e Explain', 'c Council', 'Enter Details'] : ['r Refresh']),
            ...(selectedItem && !isLoading && !isExplaining ? [cause ? 'a Apply fix' : 'a Check fixes'] : []),
            '? Keys', 'q Quit',
          ]} />
        </Box>
      )}
    </Box>
  );
}

export const AnalyzeDashboard = withScreenRecovery('the findings', AnalyzeDashboardView);

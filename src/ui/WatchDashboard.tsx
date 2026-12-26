import { Confirm } from './components/Confirm';
import { ScrollViewport } from './components/ScrollViewport';
import { Sparkline } from './components/Sparkline';
import { Spinner } from './components/Spinner';
import { StatusIndicator } from './components/StatusIndicator';
import { addSample, clusterCpu } from './usage-history';
import { ScreenTitle, Shortcuts } from './components/ScreenChrome';
import { clean, describeError } from '../analysis/evidence';
import { listStart } from './list-window';
import { withScreenRecovery } from './components/ScreenBoundary';
import { runAnalysis } from '../analysis/analysis';
import { formatTextOutput } from '../analysis/output';
import React, { useState, useEffect } from 'react';
import { Box, Text, useInput, useApp, useWindowSize } from 'ink';
import { getRunningPods, PodData, getK8sClusterStats, K8sClusterStats } from '../kubernetes/pods';
import { getRunningContainers, ContainerData, getDockerSystemStats, DockerSystemStats, formatDockerBytes } from '../docker/containers';
import { getK8sApi } from '../kubernetes/client';
import { getDockerClient } from '../docker/client';
import { createAIClient } from '../ai/factory';
import { getAIConfig } from '../config/store';
import { statusTone } from '../kubernetes/pod-status';
import { readContainerLogs, readPodLogs } from './workload-logs';
import { REFRESH_STALE_MS } from './refresh';
import { triggerBack, triggerExit } from './navigation-utils';
import { CopilotShell, type TroubleshootTarget } from './CopilotShell';

const StatusBadge = ({ status }: { status: string }) => (
  <StatusIndicator status={({ healthy: 'online', pending: 'loading', failing: 'error' } as const)[statusTone(status)]}
    label={status.toUpperCase()} pulse={false} />
);

export const truncateName = (name: string, maxLength: number): string => {
  if (name.length <= maxLength) return name;
  return name.substring(0, maxLength - 3) + '...';
};

export interface WatchDashboardProps {
  onBack?: () => void;
  onExit?: () => void;
}

const WatchDashboardView: React.FC<WatchDashboardProps> = ({ onBack, onExit }) => {
  const { exit } = useApp();
  const [pods, setPods] = useState<PodData[]>([]);
  const [containers, setContainers] = useState<ContainerData[]>([]);
  const [k8sStats, setK8sStats] = useState<K8sClusterStats | null>(null);
  const [dockerStats, setDockerStats] = useState<DockerSystemStats | null>(null);
  const [k8sCpu, setK8sCpu] = useState<number[]>([]);
  const [dockerCpu, setDockerCpu] = useState<number[]>([]);
  const [sourceErrors, setSourceErrors] = useState<{ source: string; message: string }[]>([]);
  const [showDetails, setShowDetails] = useState(false);
  const sequence = React.useRef(0);
  const refreshStartedAt = React.useRef(0);
  const { columns, rows } = useWindowSize();

  // Pane Navigation
  const [activePane, setActivePane] = useState<'k8s' | 'docker'>('k8s');
  const [k8sSelectedIndex, setK8sSelectedIndex] = useState(0);
  const [dockerSelectedIndex, setDockerSelectedIndex] = useState(0);

  // Actions states
  const [showLogs, setShowLogs] = useState(false);
  const [logsText, setLogsText] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  
  const [aiDiagnosis, setAiDiagnosis] = useState<string | null>(null);
  const [runningAi, setRunningAi] = useState(false);
  const [troubleshootResource, setTroubleshootResource] = useState<TroubleshootTarget | null>(null);
  
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState<PodData | ContainerData | null>(null);
  const [logTarget, setLogTarget] = useState('');
  const [analysisTarget, setAnalysisTarget] = useState('');

  const fetchData = async () => {
    const id = ++sequence.current;
    refreshStartedAt.current = Date.now();
    const [podsResult, containersResult, k8sStatsResult, dockerStatsResult] = await Promise.allSettled([
      getRunningPods(),
      getRunningContainers(),
      getK8sClusterStats(),
      getDockerSystemStats()
    ]);

    if (id !== sequence.current) return;
    refreshStartedAt.current = 0;
    setPods(podsResult.status === 'fulfilled' ? podsResult.value : []);
    setContainers(containersResult.status === 'fulfilled' ? containersResult.value : []);
    const message = (error: unknown) => clean(error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 160);
    setSourceErrors([
      ...(podsResult.status === 'rejected' ? [{ source: 'K8S', message: message(podsResult.reason) }] : []),
      ...(containersResult.status === 'rejected' ? [{ source: 'DOCKER', message: message(containersResult.reason) }] : []),
    ]);

    const cluster = k8sStatsResult.status === 'fulfilled' ? k8sStatsResult.value : null;
    const docker = dockerStatsResult.status === 'fulfilled' ? dockerStatsResult.value : null;
    setK8sStats(cluster);
    setDockerStats(docker);
    setK8sCpu(history => addSample(history, clusterCpu(cluster)));
    setDockerCpu(history => addSample(history, docker?.cpu));
  };

  useEffect(() => {
    void fetchData();
    const interval = setInterval(() => {
      if (Date.now() - refreshStartedAt.current < REFRESH_STALE_MS) return;
      void fetchData();
    }, 3000);

    return () => {
      clearInterval(interval);
    };
  }, []);

  // Selected resource calculation
  const getSelectedResource = () => {
    if (activePane === 'k8s') {
      return pods[k8sSelectedIndex] || null;
    } else {
      return containers[dockerSelectedIndex] || null;
    }
  };

  const selectedResource = getSelectedResource();

  // Helper: Fetch Logs for selected resource
  const fetchSelectedLogs = async (res: PodData | ContainerData) => {
    setLogTarget(res.name);
    setLoadingLogs(true);
    setLogsText('');
    try {
      if ('namespace' in res) {
        // Kubernetes Pod
        setLogsText(await readPodLogs(res.name, res.namespace, { tail: 50 }) || 'No logs available.');
      } else {
        // Docker Container
        setLogsText(await readContainerLogs(res.id, { tail: 50 }) || 'No logs available.');
      }
    } catch (err) {
      setLogsText(`Failed to fetch logs: ${describeError(err)}`);
    } finally {
      setLoadingLogs(false);
    }
  };

  // Helper: Run AI analysis
  const runAiAnalysis = async (res: PodData | ContainerData) => {
    if (runningAi) return;
    setAnalysisTarget(res.name);
    setRunningAi(true);
    setAiDiagnosis(null);
    try {
      if ('namespace' in res) {
        const report = await runAnalysis({ targetResource: 'Pod/' + res.name, namespace: res.namespace, explain: true });
        setAiDiagnosis(formatTextOutput(report));
        return;
      }
      const failureDetails = `State: ${res.state}, Status: ${res.status}`;
      const prompt = [
        `Simplify the following monitor failure message and provide a solution.`,
        `Provide the most likely root cause and a recommended fix.`,
        `Be concise.`,
        ``,
        `Resource Name: ${res.name}`,
        `Resource Info: ${failureDetails}`,
      ].join('\n');

      let provider = 'openai';
      try {
        const aiConfig = getAIConfig();
        if (aiConfig?.defaultProvider) provider = aiConfig.defaultProvider;
      } catch {}

      const client = await createAIClient(provider);
      const completion = await client.getCompletion(prompt);
      setAiDiagnosis(completion || 'No response from AI.');
    } catch (err) {
      setAiDiagnosis(`AI Analysis failed: ${(err as Error).message}`);
    } finally {
      setRunningAi(false);
    }
  };

  // Helper: Restart selected resource
  const restartResource = async (res: PodData | ContainerData) => {
    setActionMessage(`Restarting ${res.name}...`);
    try {
      if ('namespace' in res) {
        const api = getK8sApi();
        await api.deleteNamespacedPod({
          name: res.name,
          namespace: res.namespace,
        });
        setActionMessage(`Pod ${res.name} deleted. A controller may recreate it.`);
      } else {
        const docker = getDockerClient();
        await docker.getContainer(res.id).restart();
        setActionMessage(`Container ${res.name} restarted successfully.`);
      }
      setTimeout(() => setActionMessage(null), 3000);
      void fetchData();
    } catch (err) {
      setActionMessage(`Restart failed: ${(err as Error).message}`);
      setTimeout(() => setActionMessage(null), 4000);
    }
  };

  // Keep index within bounds
  useEffect(() => {
    if (k8sSelectedIndex >= pods.length && pods.length > 0) {
      setK8sSelectedIndex(pods.length - 1);
    }
  }, [pods.length]);

  useEffect(() => {
    if (dockerSelectedIndex >= containers.length && containers.length > 0) {
      setDockerSelectedIndex(containers.length - 1);
    }
  }, [containers.length]);

  // Handle key inputs
  useInput((input, key) => {
    const lowerInput = input.toLowerCase();

    // Close overlays if active
    if (showLogs) {
      if (key.escape || lowerInput === 'q' || lowerInput === 'b') {
        setShowLogs(false);
      }
      return;
    }

    if (aiDiagnosis) {
      if (key.escape || lowerInput === 'q' || lowerInput === 'b') {
        setAiDiagnosis(null);
      }
      return;
    }

    if (key.escape && showDetails) {
      setShowDetails(false);
      return;
    }
    if (key.escape || lowerInput === 'b') {
      triggerBack(onBack, exit);
      return;
    }

    if (lowerInput === 'q' || (key.ctrl && input === 'c')) {
      triggerExit(onExit, exit);
      return;
    }

    if (key.return && selectedResource) { setShowDetails(v => !v); return; }

    // Switch focus
    if (key.tab || key.rightArrow) {
      setActivePane(pane => key.tab && pane === 'docker' ? 'k8s' : 'docker');
      return;
    }
    if (key.leftArrow) {
      setActivePane('k8s');
      return;
    }

    // Navigate lists
    if (key.upArrow) {
      if (activePane === 'k8s') {
        setK8sSelectedIndex(prev => Math.max(0, prev - 1));
      } else {
        setDockerSelectedIndex(prev => Math.max(0, prev - 1));
      }
      return;
    }
    if (key.downArrow) {
      if (activePane === 'k8s') {
        setK8sSelectedIndex(prev => Math.max(0, Math.min(pods.length - 1, prev + 1)));
      } else {
        setDockerSelectedIndex(prev => Math.max(0, Math.min(containers.length - 1, prev + 1)));
      }
      return;
    }

    // Actions
    if (selectedResource) {
      if (lowerInput === 'l') {
        setShowLogs(true);
        void fetchSelectedLogs(selectedResource);
        return;
      }
      if (lowerInput === 't') {
        setTroubleshootResource('namespace' in selectedResource
          ? { kind: 'Pod', name: selectedResource.name, namespace: selectedResource.namespace }
          : { kind: 'Container', name: selectedResource.name, id: selectedResource.id });
        return;
      }
      if (lowerInput === 'a') {
        void runAiAnalysis(selectedResource);
        return;
      }
      if (lowerInput === 'r') {
        setConfirmRestart(selectedResource);
        return;
      }
    }
  }, { isActive: !troubleshootResource && !confirmRestart });

  const isCompact = columns < 80;
  const limit = Math.max(1, Math.min(8, rows - 10 - sourceErrors.length));
  const columnWidth = isCompact ? '100%' : '50%';
  const podStart = listStart(k8sSelectedIndex, pods.length, limit);
  const containerStart = listStart(dockerSelectedIndex, containers.length, limit);
  const availableWidth = isCompact ? (columns - 8) : (Math.floor(columns / 2) - 8);
  // The metrics line needs 37 columns before the trend.
  const showTrend = availableWidth >= 40;
  const maxNameLength = Math.max(10, availableWidth - 14);

  if (troubleshootResource) {
    return (
      <CopilotShell
        targetResource={troubleshootResource}
        onExit={() => setTroubleshootResource(null)}
      />
    );
  }

  // Render Log Streaming Overlay
  if (showLogs || aiDiagnosis) {
    return (
      <Box flexDirection="column" paddingX={1} height={Math.max(1, rows - 1)}>
        <ScreenTitle title={showLogs ? 'Logs [SNAPSHOT]' : 'AI Diagnosis'} context={showLogs ? logTarget : analysisTarget} />
        <ScrollViewport expanded>
          <Text>{showLogs ? (loadingLogs ? <Spinner label="Loading logs…" /> : logsText) : aiDiagnosis}</Text>
        </ScrollViewport>
        <Shortcuts items={['↑↓ Scroll', 'PgUp/PgDn Page', 'Esc Back']} />
      </Box>
    );
  }

  if (confirmRestart) {
    const action = 'namespace' in confirmRestart
      ? `Delete Pod ${confirmRestart.namespace}/${confirmRestart.name}? A controller may recreate it.`
      : `Restart container ${confirmRestart.name}?`;
    return (
      <Box flexDirection="column" paddingX={1}>
        <ScreenTitle title="Watch" context="Confirmation" />
        <Confirm message={action} onCancel={() => setConfirmRestart(null)}
          onConfirm={() => { setConfirmRestart(null); void restartResource(confirmRestart); }} />
      </Box>
    );
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      <ScreenTitle title="Watch" context={activePane === 'k8s' ? 'Kubernetes · live' : 'Docker · live'} />
      {sourceErrors.map(({ source, message }) => <Text key={source} color="yellow">ERROR: {source} - {message} · Retrying in 3s.</Text>)}

      {/* Split Pane Row */}
      {!showDetails && <Box flexDirection="row">
        {(!isCompact || activePane === 'k8s') && <Box
          flexDirection="column"
          width={columnWidth}
          paddingRight={isCompact ? 0 : 2}
        >
          <Text color={activePane === 'k8s' ? 'cyan' : undefined} bold>Kubernetes Pods ({pods.length})</Text>
          <Text dimColor wrap="truncate-end">
            {k8sStats && k8sStats.source !== 'N/A'
              ? `${k8sStats.source === 'requests' ? 'Requests' : 'Usage'}  CPU ${k8sStats.cpu} · Mem ${k8sStats.memory}`
              : 'Kubernetes metrics unavailable'}
            {showTrend && <> <Sparkline data={k8sCpu} width={10} /></>}
          </Text>
          {pods.length === 0 && !sourceErrors.some(e => e.source === 'K8S') ? (
            <Text color="gray">  No pods found.</Text>
          ) : (
            pods.slice(podStart, podStart + limit).map((p, i) => {
              const idx = podStart + i;
              const isSelected = activePane === 'k8s' && idx === k8sSelectedIndex;
              return (
                <Box key={`${p.namespace}/${p.name}`} flexDirection="row" justifyContent="space-between" marginBottom={0}>
                  <Text bold={isSelected} color={isSelected ? 'cyan' : undefined}>
                    {isSelected ? '> ' : '  '}
                    {truncateName(p.name, maxNameLength)}
                  </Text>
                  <StatusBadge status={p.status} />
                </Box>
              );
            })
          )}
        </Box>}

        {(!isCompact || activePane === 'docker') && <Box flexDirection="column" width={columnWidth}>
          <Text color={activePane === 'docker' ? 'cyan' : undefined} bold>Docker Containers ({containers.length})</Text>
          <Text dimColor wrap="truncate-end">
            {dockerStats
              ? `CPU ${dockerStats.cpu.toFixed(1)}% · Mem ${formatDockerBytes(dockerStats.memoryUsage)} / ${formatDockerBytes(dockerStats.memoryLimit)}`
              : 'Docker metrics unavailable'}
            {showTrend && <> <Sparkline data={dockerCpu} width={10} /></>}
          </Text>
          {containers.length === 0 && !sourceErrors.some(e => e.source === 'DOCKER') ? (
            <Text color="gray">  No containers found.</Text>
          ) : (
            containers.slice(containerStart, containerStart + limit).map((c, i) => {
              const idx = containerStart + i;
              const isSelected = activePane === 'docker' && idx === dockerSelectedIndex;
              return (
                <Box key={c.id} flexDirection="row" justifyContent="space-between" marginBottom={0}>
                  <Text bold={isSelected} color={isSelected ? 'cyan' : undefined}>
                    {isSelected ? '> ' : '  '}
                    {truncateName(c.name, maxNameLength)}
                  </Text>
                  <StatusBadge status={c.state} />
                </Box>
              );
            })
          )}
        </Box>}
      </Box>}

      {showDetails && <Box flexDirection="column">
        {selectedResource ? (
          <Box flexDirection="column">
            <Box flexDirection="row">
              <Text bold>  Name:   </Text>
              <Text>{selectedResource.name}</Text>
            </Box>
            <Box flexDirection="row">
              <Text bold>  Status: </Text>
              <Text>{'namespace' in selectedResource ? selectedResource.status : selectedResource.state}</Text>
            </Box>
            {'namespace' in selectedResource ? (
              <>
                <Box flexDirection="row">
                  <Text bold>  Namespace: </Text>
                  <Text>{selectedResource.namespace}</Text>
                </Box>
                <Box flexDirection="row">
                  <Text bold>  Restarts:  </Text>
                  <Text>{selectedResource.restarts}</Text>
                </Box>
              </>
            ) : (
              <>
                <Box flexDirection="row">
                  <Text bold>  Image:  </Text>
                  <Text>{selectedResource.image}</Text>
                </Box>
                <Box flexDirection="row">
                  <Text bold>  Details: </Text>
                  <Text>{selectedResource.status}</Text>
                </Box>
              </>
            )}
          </Box>
        ) : (
          <Text color="gray">  No resource selected.</Text>
        )}
      </Box>}
      <Box flexDirection="column">
        {runningAi && (
          <Box marginTop={1}>
            <Text color="yellow"><Spinner label="Running AI Analysis..." /></Text>
          </Box>
        )}
        {actionMessage && (
          <Box marginTop={1}>
            <Text color="cyan">{actionMessage}</Text>
          </Box>
        )}
      </Box>

      <Shortcuts items={[
        '↑↓ Select', 'Tab Switch',
        ...(selectedResource ? [showDetails ? 'Enter List' : 'Enter Details', 'l Logs'] : []),
        ...(showDetails && selectedResource ? ['t Troubleshoot', 'a Analyze', activePane === 'k8s' ? 'r Delete pod' : 'r Restart'] : []),
        'Esc Back', 'q Quit',
      ]} />
    </Box>
  );
};

export const WatchDashboard = withScreenRecovery('live monitoring', WatchDashboardView);

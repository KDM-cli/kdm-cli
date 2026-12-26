import type { UpdateOffer } from '../utils/self-update';
import { Confirm } from './components/Confirm';
import { Shortcuts } from './components/ScreenChrome';
import { withScreenRecovery } from './components/ScreenBoundary';
import React, { useState, useEffect, useCallback } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import { checkDockerConnection } from '../docker/client';
import { checkK8sConnection } from '../kubernetes/client';
import { checkMinikubeConnection } from '../minikube/client';
import { AnalyzeDashboard } from './AnalyzeDashboard';
import { WatchDashboard } from './WatchDashboard';
import { HealthDashboard } from './HealthDashboard';
import { ShowDashboard } from './show/ShowDashboard';
import { LogsDashboard } from './LogsDashboard';
import { AuthDashboard } from './AuthDashboard';
import { CacheDashboard } from './CacheDashboard';
import { CustomAnalyzerDashboard } from './CustomAnalyzerDashboard';
import { CopilotShell } from './CopilotShell';
import { getConfig, setConfigValue } from '../config/store';
import { createCustomAnalyzer, type CustomAnalyzerConfig } from '../analyzers/custom';
import { registry } from '../analyzers';

const getCustomAnalyzers = (): CustomAnalyzerConfig[] =>
  (getConfig() as any).customAnalyzers ?? [];

const saveCustomAnalyzers = (analyzers: CustomAnalyzerConfig[]): void => {
  setConfigValue('customAnalyzers' as any, analyzers as any);
};

/**
 * Docker connection status summary.
 */
export interface DockerSummary {
  connected: boolean;
  containerCount: number;
}

/**
 * Kubernetes connection status summary.
 */
export interface K8sSummary {
  connected: boolean;
  podCount: number | null;
}

/**
 * Minikube connection status summary.
 */
export interface MinikubeSummary {
  installed: boolean;
  running: boolean;
  unknown?: boolean;
}

/**
 * Interactive menu action definition.
 */
export interface MenuAction {
  id: string;
  key: string;
  name: string;
  cmd: string;
  description: string;
  args: string[];
}

/**
 * Props for the InitialDashboard component.
 */
export interface InitialDashboardProps {
  version: string;
  checkUpdate?: (installed: string, signal: AbortSignal) => Promise<UpdateOffer | undefined>;
  onUpdate?: (version: string) => void;
  onSelect?: (args: string[]) => void;
  onExit?: () => void;
  initialDocker?: DockerSummary;
  initialK8s?: K8sSummary;
  initialMinikube?: MinikubeSummary;
  initialScreen?: string;
}

const MENU_ACTIONS: MenuAction[] = [
  {
    id: 'analyze',
    key: 'a',
    name: 'Analyze Cluster',
    cmd: 'kdm analyze',
    description: 'Find workload failures and review fixes',
    args: ['analyze'],
  },
  {
    id: 'show',
    key: 's',
    name: 'Show Resources',
    cmd: 'kdm show runners',
    description: 'Browse pods, containers and nodes',
    args: ['show', 'runners'],
  },
  {
    id: 'council',
    key: 'c',
    name: 'AI Agent Council',
    cmd: 'kdm analyze --explain -b ollama',
    description: 'Investigate failures with Ollama',
    args: ['analyze', '--explain', '--backend', 'ollama'],
  },
  {
    id: 'copilot',
    key: 'g',
    name: 'Gemini Copilot Shell',
    cmd: 'kdm copilot',
    description: 'Ask Gemini about your workloads',
    args: ['copilot'],
  },
  {
    id: 'watch',
    key: 'w',
    name: 'Live Watch',
    cmd: 'kdm watch',
    description: 'Follow live workload changes',
    args: ['watch'],
  },
  {
    id: 'health',
    key: 'h',
    name: 'Health Status',
    cmd: 'kdm health all',
    description: 'Check workload status and resource usage',
    args: ['health', 'all'],
  },
  {
    id: 'logs',
    key: 'l',
    name: 'View Logs',
    cmd: 'kdm logs',
    description: 'Search and stream workload logs',
    args: ['logs'],
  },
  {
    id: 'cache',
    key: 'm',
    name: 'AI Cache Manager',
    cmd: 'kdm cache',
    description: 'Review saved explanations',
    args: ['cache'],
  },
  {
    id: 'custom-analyzers',
    key: 'u',
    name: 'Custom Analyzers',
    cmd: 'kdm custom-analyzer',
    description: 'Manage command and webhook checks',
    args: ['custom-analyzer'],
  },
  {
    id: 'auth',
    key: 'k',
    name: 'AI Provider Config',
    cmd: 'kdm auth',
    description: 'Choose a model and manage credentials',
    args: ['auth'],
  },
  {
    id: 'help',
    key: '?',
    name: 'CLI Help',
    cmd: 'kdm --help',
    description: 'See commands and keyboard controls',
    args: ['--help'],
  },
  {
    id: 'exit',
    key: 'q',
    name: 'Exit',
    cmd: 'exit',
    description: 'Exit KDM',
    args: [],
  },
];

const primaryIds = new Set(['analyze', 'show', 'watch', 'health', 'logs']);
const primaryActions = MENU_ACTIONS.filter(action => primaryIds.has(action.id));
const moreActions = MENU_ACTIONS.filter(action => !primaryIds.has(action.id) && action.id !== 'exit');

/**
 * Determines whether cluster connections should be fetched asynchronously.
 * Skips fetching only when all three initial status objects are supplied.
 */
export function shouldFetchStatus(
  docker?: DockerSummary,
  k8s?: K8sSummary,
  minikube?: MinikubeSummary
): boolean {
  if (!docker) return true;
  if (!k8s) return true;
  if (!minikube) return true;
  return false;
}

/**
 * Screen displaying KDM CLI help documentation with back action.
 */
const HelpScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  useInput((input, key) => {
    if (key.escape || input.toLowerCase() === 'b' || input.toLowerCase() === 'q') {
      onBack();
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold color="cyan">KDM Help</Text>
      <Box flexDirection="column" marginTop={1}>
        {primaryActions.map(action => (
          <Text key={action.id}><Text bold>{action.cmd.padEnd(18)}</Text>{action.description}</Text>
        ))}
        <Text><Text bold>{'kdm --help'.padEnd(18)}</Text>All commands and options</Text>
      </Box>
      <Shortcuts items={['Esc Back']} />
    </Box>
  );
};

export const SUB_SCREENS: Record<
  string,
  (onBack: () => void, onExit?: () => void) => React.ReactNode
> = {
  analyze: (onBack, onExit) => (
    <AnalyzeDashboard initialOptions={{ output: 'text' }} onBack={onBack} onExit={onExit} />
  ),
  show: (onBack, onExit) => <ShowDashboard onBack={onBack} onExit={onExit} />,
  council: (onBack, onExit) => (
    <AnalyzeDashboard
      initialOptions={{ output: 'text', explain: true, backend: 'ollama' }}
      onBack={onBack}
      onExit={onExit}
    />
  ),
  copilot: (onBack, onExit) => <CopilotShell onExit={onBack} />,
  watch: (onBack, onExit) => <WatchDashboard onBack={onBack} onExit={onExit} />,
  health: (onBack, onExit) => <HealthDashboard initialTarget="all" onBack={onBack} onExit={onExit} />,
  logs: (onBack, onExit) => <LogsDashboard onBack={onBack} onExit={onExit} />,
  cache: (onBack, onExit) => <CacheDashboard onBack={onBack} onExit={onExit} />,
  'custom-analyzers': (onBack, onExit) => (
    <CustomAnalyzerDashboard
      analyzers={getCustomAnalyzers()}
      onAdd={(config) => {
        const analyzers = getCustomAnalyzers();
        analyzers.push(config);
        saveCustomAnalyzers(analyzers);
        registry.register(createCustomAnalyzer(config));
      }}
      onRemove={(name) => {
        saveCustomAnalyzers(getCustomAnalyzers().filter((analyzer) => analyzer.name !== name));
        registry.unregister(name);
      }}
      onBack={onBack}
      onExit={onExit}
    />
  ),
  auth: (onBack, onExit) => <AuthDashboard onBack={onBack} onExit={onExit} />,
  help: (onBack) => <HelpScreen onBack={onBack} />,
};

/**
 * Renders the active sub-dashboard screen with a Back button back to home.
 */
const renderSubScreen = (
  activeScreen: string,
  onBack: () => void,
  onExit?: () => void
): React.ReactNode => {
  const screenRenderer = SUB_SCREENS[activeScreen];
  return screenRenderer ? screenRenderer(onBack, onExit) : null;
};

/**
 * Handles keyboard input for main menu navigation and execution.
 */
function handleMenuKeyInput(
  input: string,
  key: { upArrow?: boolean; downArrow?: boolean; return?: boolean; escape?: boolean },
  items: MenuAction[],
  selectedIndex: number,
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>,
  onExecute: (action: MenuAction) => void,
  onRefresh: () => void,
  onExit?: () => void
): void {
  if (key.upArrow) {
    setSelectedIndex((i) => Math.max(0, i - 1));
    return;
  }
  if (key.downArrow) {
    setSelectedIndex((i) => Math.min(items.length - 1, i + 1));
    return;
  }
  if (key.return) {
    onExecute(items[selectedIndex]);
    return;
  }
  if (input === 'r') {
    onRefresh();
    return;
  }
  if (input === 'q' || key.escape) {
    onExit?.();
    return;
  }
  const matched = MENU_ACTIONS.find((item) => item.key === input);
  if (matched) {
    onExecute(matched);
  }
}

/**
 * Interactive initial home dashboard for KDM CLI.
 */
const InitialDashboardView: React.FC<InitialDashboardProps> = ({
  version,
  checkUpdate,
  onUpdate,
  onSelect,
  onExit,
  initialDocker,
  initialK8s,
  initialMinikube,
  initialScreen = 'home',
}) => {
  const [activeScreen, setActiveScreen] = useState<string>(initialScreen);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [update, setUpdate] = useState<UpdateOffer>();
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  useEffect(() => {
    if (!checkUpdate) return;
    const controller = new AbortController();
    void checkUpdate(version, controller.signal).then(offer => {
      if (!controller.signal.aborted) setUpdate(offer);
    }).catch(() => { /* An unavailable registry is non-fatal. */ });
    return () => controller.abort();
  }, [checkUpdate, version]);

  const dismissUpdate = () => {
    setConfirmUpdate(false);
    setUpdate(undefined);
  };

  const [more, setMore] = useState(false);
  const { columns, rows } = useWindowSize();
  const items = more ? moreActions : primaryActions;
  const [loading, setLoading] = useState(false);
  const [docker, setDocker] = useState<DockerSummary | null>(initialDocker ?? null);
  const [k8s, setK8s] = useState<K8sSummary | null>(initialK8s ?? null);
  const [minikube, setMinikube] = useState<MinikubeSummary | null>(initialMinikube ?? null);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    const [d, k, m] = await Promise.allSettled([
      checkDockerConnection(), checkK8sConnection(), checkMinikubeConnection(),
    ]);
    setDocker(d.status === 'fulfilled' ? d.value : null);
    setK8s(k.status === 'fulfilled' ? k.value : null);
    setMinikube(m.status === 'fulfilled' ? m.value : null);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (shouldFetchStatus(initialDocker, initialK8s, initialMinikube)) {
      void fetchStatus();
    }
  }, [fetchStatus, initialDocker, initialK8s, initialMinikube]);

  const handleExecute = useCallback((action: MenuAction) => {
    onSelect?.(action.args);
    if (action.id === 'exit') {
      onExit?.();
    } else {
      setActiveScreen(action.id);
    }
  }, [onExit, onSelect]);

  useInput((input, key) => {
    if (activeScreen === 'home') {
      if (confirmUpdate && update) {
        // Confirm answers the question itself. This only leaves the notice for copies KDM cannot update.
        if (!update.canInstall && (key.escape || key.return)) dismissUpdate();
        return;
      }
      if (update && input === 'i') {
        setConfirmUpdate(true);
        return;
      }
      if (update && input === 'x') {
        setUpdate(undefined);
        return;
      }
      if (input === 't' || (more && key.escape)) {
        setMore(!more);
        setSelectedIndex(0);
        return;
      }
      handleMenuKeyInput(
        input,
        key,
        items,
        selectedIndex,
        setSelectedIndex,
        handleExecute,
        () => void fetchStatus(),
        onExit
      );
    }
  });

  if (activeScreen !== 'home') {
    return (
      <Box flexDirection="column">
        {renderSubScreen(activeScreen, () => setActiveScreen('home'), onExit)}
      </Box>
    );
  }

  if (confirmUpdate && update) {
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text bold color="cyan">KDM update  v{version} → v{update.version}</Text>
        {update.canInstall ? <>
          <Text>This installs kdm-cli@{update.version} globally from npm and restarts KDM.</Text>
          <Confirm message="Install and restart?" onConfirm={() => onUpdate?.(update.version)} onCancel={dismissUpdate} />
        </> : <>
          <Text>Automatic installation requires a global npm copy of KDM.</Text>
          <Text>For a one-time launch, run npx kdm-cli@{update.version}</Text>
          <Shortcuts items={['Esc Back']} />
        </>}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold color="cyan" wrap="truncate-end">KDM{columns >= 52 ? ' · Kubernetes & Docker Monitor' : ''} v{version}</Text>
      <Text>
        {loading ? <Text dimColor>Checking connections…</Text> : <>
          {columns < 52 ? 'K8s' : 'Kubernetes'}: <Text color={k8s?.connected ? 'green' : 'yellow'}>{!k8s?.connected ? 'offline' : k8s.podCount == null ? 'count unavailable' : k8s.podCount + ' pods'}</Text>
          {'  ·  '}Docker: <Text color={docker?.connected ? 'green' : 'yellow'}>{docker?.connected ? docker.containerCount + ' containers' : 'offline'}</Text>
          {more && <Text dimColor>  ·  Minikube: {minikube?.unknown ? 'unknown' : minikube?.running ? 'running' : minikube?.installed ? 'stopped' : 'unavailable'}</Text>}
        </>}
      </Text>
      {update && <Text color="yellow">v{update.version} available  ·  i Update  ·  x Later</Text>}
      <Box flexDirection="column" marginTop={rows >= 16 ? 1 : 0}>
        <Text bold>{more ? 'More tools' : 'Main actions'}</Text>
        {items.map((item, i) => (
          <Text key={item.id} wrap="truncate-end" bold={i === selectedIndex} color={i === selectedIndex ? 'cyan' : undefined}>
            {i === selectedIndex ? '> ' : '  '}{item.name.padEnd(23)}<Text dimColor>[{item.key}]</Text>
            {columns >= 74 && <Text dimColor>   {item.description}</Text>}
          </Text>
        ))}
      </Box>
      {columns < 74 && rows >= 15 && !update && <Text wrap="truncate-end" dimColor>{items[selectedIndex].description}</Text>}
      <Shortcuts items={['↑↓ Select', 'Enter Open', more ? 't Main actions' : 't More tools', 'r Refresh', '? Help', 'q Quit']} />
    </Box>
  );
};

export const InitialDashboard = withScreenRecovery('the main menu', InitialDashboardView);

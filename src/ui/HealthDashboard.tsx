import { ScreenTitle, Shortcuts } from './components/ScreenChrome';
import { Sparkline } from './components/Sparkline';
import { addSample, clusterCpu } from './usage-history';
import { listStart } from './list-window';
import { withScreenRecovery } from './components/ScreenBoundary';
import React, { useState, useEffect } from 'react';
import { Box, Text, useInput, useApp, useWindowSize } from 'ink';
import { getRunningPods, PodData } from '../kubernetes/pods';
import { getRunningContainers, ContainerData, formatDockerBytes } from '../docker/containers';
import { getK8sClusterStats } from '../kubernetes/pods';
import { getDockerSystemStats } from '../docker/containers';
import { statusTone } from '../kubernetes/pod-status';
import { REFRESH_STALE_MS } from './refresh';
import { triggerBack, triggerExit } from './navigation-utils';

export interface HealthDashboardProps {
  initialTarget: string;
  initialWatch?: boolean;
  initialInterval?: number;
  onBack?: () => void;
  onExit?: () => void;
}

interface SelectableItem {
  id: string;
  type: 'header' | 'pod' | 'container';
  name: string;
  status: string;
  details: string;
  data: any;
}

function WorkloadInlineInspection({ item }: { item: SelectableItem }) {
  const isPod = item.type === 'pod';
  const action = /ImagePull/.test(item.status)
    ? 'Check the image name, tag and registry credentials.'
    : isPod ? 'Check pod events and recent logs.' : 'Check the container logs and exit status.';
  return (
    <Box flexDirection="column" paddingLeft={4}>
      <Text>{item.name} · {item.details}</Text>
      <Text color="cyan">{action}</Text>
    </Box>
  );
}

const WorkloadListItem: React.FC<{
  item: SelectableItem;
  isSelected: boolean;
  inspected: boolean;
  k8sExpanded: boolean;
  dockerExpanded: boolean;
}> = ({ item, isSelected, inspected, k8sExpanded, dockerExpanded }) => {
  if (item.type === 'header') {
    const isExpanded = item.id === 'k8s-header' ? k8sExpanded : dockerExpanded;
    const arrow = isExpanded ? '▼' : '▶';
    const displayTitle = `${arrow} ${item.name.substring(2)}`;
    return (
      <Box marginTop={1} marginBottom={0}>
        <Text bold color={isSelected ? 'yellow' : 'cyan'}>
          {isSelected ? '> ' : '  '}
          {displayTitle}
        </Text>
      </Box>
    );
  }

  const pending = statusTone(item.status) === 'pending';
  const healthy = statusTone(item.status) === 'healthy';
  const color = healthy ? 'green' : pending ? 'yellow' : 'red';
  return (
    <Box flexDirection="column">
      <Box>
        <Text color="cyan">{isSelected ? '> ' : '  '}</Text>
        <Text color={color}>{healthy ? '✔' : pending ? '…' : '✖'} </Text>
        <Box flexGrow={1} flexBasis={0}>
          <Text bold={isSelected} color={isSelected ? 'cyan' : undefined} wrap="truncate-end">
            {item.name} <Text dimColor>{item.type === 'pod' ? item.data.namespace : item.details}</Text>
          </Text>
        </Box>
        <Text color={color}> {item.status}</Text>
      </Box>
      {inspected && isSelected && <WorkloadInlineInspection item={item} />}
    </Box>
  );
};

const buildSelectableItems = (
  showK8s: boolean,
  showDocker: boolean,
  k8sExpanded: boolean,
  dockerExpanded: boolean,
  pods: PodData[],
  containers: ContainerData[]
): SelectableItem[] => {
  const list: SelectableItem[] = [];
  if (showK8s) {
    list.push({
      id: 'k8s-header',
      type: 'header',
      name: `▼ Kubernetes Workloads (${pods.length})`,
      status: '',
      details: '',
      data: null,
    });
    if (k8sExpanded) {
      pods.forEach(p => {
        list.push({
          id: `pod:${p.namespace}/${p.name}`,
          type: 'pod',
          name: p.name,
          status: p.status,
          details: `namespace: ${p.namespace}, restarts: ${p.restarts}`,
          data: p,
        });
      });
    }
  }
  if (showDocker) {
    list.push({
      id: 'docker-header',
      type: 'header',
      name: `▼ Docker Containers (${containers.length})`,
      status: '',
      details: '',
      data: null,
    });
    if (dockerExpanded) {
      containers.forEach(c => {
        list.push({
          id: `container:${c.id}`,
          type: 'container',
          name: c.name,
          status: c.state,
          details: c.status,
          data: c,
        });
      });
    }
  }
  return list;
};

const handleSpaceKey = (
  activeItem: SelectableItem | undefined,
  setK8sExpanded: React.Dispatch<React.SetStateAction<boolean>>,
  setDockerExpanded: React.Dispatch<React.SetStateAction<boolean>>
) => {
  if (!activeItem || activeItem.type !== 'header') return;
  if (activeItem.id === 'k8s-header') {
    setK8sExpanded(prev => !prev);
  } else if (activeItem.id === 'docker-header') {
    setDockerExpanded(prev => !prev);
  }
};

const handleReturnKey = (
  activeItem: SelectableItem | undefined,
  setInspectedIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
) => {
  if (!activeItem || activeItem.type === 'header') return;
  setInspectedIds(prev => prev[activeItem.id] ? {} : { [activeItem.id]: true });
};

const getNextTarget = (prev: string): string => {
  if (prev === 'all') return 'pods';
  if (prev === 'pods') return 'containers';
  return 'all';
};

const HealthDashboardView: React.FC<HealthDashboardProps> = ({
  initialTarget,
  initialWatch = false,
  initialInterval = 5,
  onBack,
  onExit,
}) => {
  const { rows } = useWindowSize();
  const pageSize = Math.max(1, rows - 10);
  const { exit } = useApp();
  const [target, setTarget] = useState(initialTarget);
  const [watch, setWatch] = useState(initialWatch);
  const [interval, setIntervalVal] = useState(initialInterval);
  
  const [pods, setPods] = useState<PodData[]>([]);
  const [containers, setContainers] = useState<ContainerData[]>([]);
  const [k8sStats, setK8sStats] = useState<Awaited<ReturnType<typeof getK8sClusterStats>>>();
  const [dockerStats, setDockerStats] = useState<Awaited<ReturnType<typeof getDockerSystemStats>>>();

  const [k8sCpu, setK8sCpu] = useState<number[]>([]);
  const [dockerCpu, setDockerCpu] = useState<number[]>([]);

  const [k8sExpanded, setK8sExpanded] = useState(true);
  const [dockerExpanded, setDockerExpanded] = useState(true);
  
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [inspectedIds, setInspectedIds] = useState<Record<string, boolean>>({});
  const [lastUpdated, setLastUpdated] = useState<string>('');

  const [readError, setReadError] = useState('');
  const request = React.useRef(0);
  const startedAt = React.useRef(0);
  const fetchData = async () => {
    const id = ++request.current;
    startedAt.current = Date.now();
    const showK8s = target === 'all' || target === 'pods';
    const showDocker = target === 'all' || target === 'containers';

    const [podsRes, containersRes, k8sStatsRes, dockerStatsRes] = await Promise.allSettled([
      showK8s ? getRunningPods() : Promise.resolve([]),
      showDocker ? getRunningContainers() : Promise.resolve([]),
      showK8s ? getK8sClusterStats() : Promise.resolve(null),
      showDocker ? getDockerSystemStats() : Promise.resolve(null),
    ]);

    if (id !== request.current) return;
    startedAt.current = 0;
    const missing = [
      podsRes.status === 'rejected' && 'Pods', containersRes.status === 'rejected' && 'containers',
      showK8s && (k8sStatsRes.status === 'rejected' || !k8sStatsRes.value || k8sStatsRes.value.source === 'N/A') && 'Kubernetes metrics',
      showDocker && (dockerStatsRes.status === 'rejected' || !dockerStatsRes.value) && 'Docker metrics',
    ].filter(Boolean);
    setReadError(missing.length ? 'Unavailable: ' + missing.join(', ') + '. Press r to retry.' : '');
    setPods(podsRes.status === 'fulfilled' ? podsRes.value : []);
    setContainers(containersRes.status === 'fulfilled' ? containersRes.value : []);
    setK8sStats(k8sStatsRes.status === 'fulfilled' && k8sStatsRes.value ? k8sStatsRes.value : undefined);
    setDockerStats(dockerStatsRes.status === 'fulfilled' ? dockerStatsRes.value : null);
    setK8sCpu(history => addSample(history, k8sStatsRes.status === 'fulfilled' ? clusterCpu(k8sStatsRes.value) : undefined));
    setDockerCpu(history => addSample(history, dockerStatsRes.status === 'fulfilled' ? dockerStatsRes.value?.cpu : undefined));
    setLastUpdated(new Date().toLocaleTimeString());
  };

  useEffect(() => {
    void fetchData();
  }, [target]);

  useEffect(() => {
    if (!watch) return;
    const intervalId = setInterval(() => {
      if (Date.now() - startedAt.current < REFRESH_STALE_MS) return;
      void fetchData();
    }, interval * 1000);
    return () => clearInterval(intervalId);
  }, [watch, interval, target]);

  const showK8s = target === 'all' || target === 'pods';
  const showDocker = target === 'all' || target === 'containers';

  const selectableItems = buildSelectableItems(
    showK8s,
    showDocker,
    k8sExpanded,
    dockerExpanded,
    pods,
    containers
  );

  const start = listStart(selectedIndex, selectableItems.length, pageSize);
  useEffect(() => { setSelectedIndex(i => Math.max(0, Math.min(i, selectableItems.length - 1))); }, [selectableItems.length]);

  // Handle keyboard inputs
  useInput((input, key) => {
    const lowerInput = input.toLowerCase();

    if (key.escape || lowerInput === 'b') {
      const hasInspected = Object.values(inspectedIds).some(Boolean);
      if (hasInspected) {
        setInspectedIds({});
        return;
      }
      triggerBack(onBack, exit);
      return;
    }

    if (lowerInput === 'q' || (key.ctrl && input === 'c')) {
      triggerExit(onExit, exit);
      return;
    }

    if (key.tab || key.upArrow || key.downArrow) setInspectedIds({});
    if (key.tab) {
      setTarget(prev => getNextTarget(prev));
      setSelectedIndex(0);
      return;
    }

    if (lowerInput === 'r') { void fetchData(); return; }
    if (lowerInput === 'w') {
      setWatch(prev => !prev);
      return;
    }

    if (input === '+') {
      setIntervalVal(prev => Math.min(60, prev + 1));
      return;
    }
    if (input === '-') {
      setIntervalVal(prev => Math.max(1, prev - 1));
      return;
    }

    if (key.upArrow) {
      setSelectedIndex(prev => Math.max(0, prev - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIndex(prev => Math.max(0, Math.min(selectableItems.length - 1, prev + 1)));
      return;
    }

    if (input === ' ') {
      handleSpaceKey(selectableItems[selectedIndex], setK8sExpanded, setDockerExpanded);
      return;
    }

    if (key.return) {
      handleReturnKey(selectableItems[selectedIndex], setInspectedIds);
      return;
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <ScreenTitle title="Health" context={`${target} · ${watch ? 'live every ' + interval + 's' : 'manual'} · ${lastUpdated || 'Loading…'}`} />
      {readError && <Text color="yellow">{readError}</Text>}
      {showK8s && k8sStats && k8sStats.source !== 'N/A' && (
        <Text>Kubernetes {k8sStats.source === 'requests' ? 'requests' : 'usage'}  CPU {k8sStats.cpu}  ·  Memory {k8sStats.memory}  <Sparkline data={k8sCpu} /></Text>
      )}
      {showDocker && dockerStats && (
        <Text>Docker usage  CPU {dockerStats.cpu.toFixed(1)}%  ·  Memory {formatDockerBytes(dockerStats.memoryUsage)}
          {dockerStats.memoryLimit > 0 && ' / ' + formatDockerBytes(dockerStats.memoryLimit)}  <Sparkline data={dockerCpu} />
        </Text>
      )}

      {/* Workload List */}
      <Box flexDirection="column" >
        {selectableItems.slice(start, start + pageSize).map((item, idx) => (
          <WorkloadListItem
            key={item.id}
            item={item}
            isSelected={start + idx === selectedIndex}
            inspected={inspectedIds[item.id] === true}
            k8sExpanded={k8sExpanded}
            dockerExpanded={dockerExpanded}
          />
        ))}
      </Box>

      <Shortcuts items={[
        '↑↓ Select', 'Tab Target', selectableItems[selectedIndex]?.type === 'header' ? 'Space Toggle' : 'Enter Inspect',
        'r Refresh', watch ? 'w Pause' : 'w Watch', ...(watch ? ['+/- Interval'] : []), 'Esc Back', 'q Quit',
      ]} />
    </Box>
  );
};

export const HealthDashboard = withScreenRecovery('health', HealthDashboardView);

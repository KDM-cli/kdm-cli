import { ScreenTitle, Shortcuts } from './components/ScreenChrome';
import { listStart } from './list-window';
import { withScreenRecovery } from './components/ScreenBoundary';
import React, { useState, useEffect, useMemo } from 'react';
import { Box, Text, useInput, useApp, useWindowSize } from 'ink';
import TextInput from 'ink-text-input';
import { getRunningPods, PodData } from '../kubernetes/pods';
import { getRunningContainers, ContainerData } from '../docker/containers';
import { describeError } from '../analysis/evidence';
import { readContainerLogs, readPodLogs } from './workload-logs';
import { REFRESH_STALE_MS } from './refresh';
import chalk from 'chalk';
import { triggerBack, triggerExit } from './navigation-utils';

export interface LogsDashboardProps {
  initialName?: string;
  onBack?: () => void;
  onExit?: () => void;
}

interface SelectorResource {
  id: string;
  name: string;
  type: 'pod' | 'container';
  details: string;
  data: any;
}

const colorizeLine = (line: string): string => {
  if (/\b(ERROR|FAIL|CRITICAL|ERR)\b/i.test(line)) {
    return chalk.red(line);
  }
  if (/\b(WARN|WARNING)\b/i.test(line)) {
    return chalk.yellow(line);
  }
  if (/\b(INFO)\b/i.test(line)) {
    return chalk.green(line);
  }
  if (/\b(DEBUG)\b/i.test(line)) {
    return chalk.blue(line);
  }
  return line;
};

const findContainerMatch = (containers: ContainerData[], name: string, by: 'name' | 'id'): SelectorResource | null => {
  const found = containers.find(c =>
    by === 'id' ? c.id.startsWith(name) || (name.length > c.id.length && name.startsWith(c.id))
      : c.name === name || c.name.replace(/^\//, '') === name
  );
  if (!found) return null;
  return {
    id: `container:${found.id}`,
    name: found.name,
    type: 'container',
    details: `(docker container)`,
    data: found,
  };
};

const findPodMatch = (pods: PodData[], name: string): SelectorResource | null => {
  const found = pods.find(p => p.name === name);
  if (!found) return null;
  return {
    id: `pod:${found.name}`,
    name: found.name,
    type: 'pod',
    details: `(k8s pod)`,
    data: found,
  };
};

const LogsDashboardView: React.FC<LogsDashboardProps> = ({ initialName, onBack, onExit }) => {
  const { rows } = useWindowSize();
  const pageSize = Math.max(1, rows - 10);
  const { exit } = useApp();
  // Stage 1: Resource Selector state
  const [resources, setResources] = useState<SelectorResource[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loadingResources, setLoadingResources] = useState(true);

  // Stage 2: Log Viewer state
  const [selectedResource, setSelectedResource] = useState<SelectorResource | null>(null);
  const [rowsFromEnd, setRowsFromEnd] = useState(0);
  const [logError, setLogError] = useState('');
  const logRequest = React.useRef(0);
  const logStartedAt = React.useRef(0);
  const [logsLines, setLogsLines] = useState<string[]>([]);
  const [streaming, setStreaming] = useState(true);
  const [showTimestamps, setShowTimestamps] = useState(true);
  
  // Log Search state
  const [searchMode, setSearchMode] = useState(false);
  const [logSearchQuery, setLogSearchQuery] = useState('');
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
  // The view stays on the current match until the user pages away from it.
  const [followMatch, setFollowMatch] = useState(true);

  const timestampRegex = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*)/i;

  // Fetch pods and containers for selector
  const [readError, setReadError] = useState('');
  const [notFound, setNotFound] = useState('');
  const fetchResources = async () => {
    try {
      const [podsResult, containersResult] = await Promise.allSettled([
        getRunningPods(),
        getRunningContainers()
      ]);

      const list: SelectorResource[] = [];

      if (podsResult.status === 'fulfilled') {
        podsResult.value.forEach(p => {
          list.push({
            id: `pod:${p.namespace}/${p.name}`,
            name: p.name,
            type: 'pod',
            details: `(k8s pod) namespace: ${p.namespace}`,
            data: p,
          });
        });
      }

      if (containersResult.status === 'fulfilled') {
        containersResult.value.forEach(c => {
          list.push({
            id: `container:${c.id}`,
            name: c.name,
            type: 'container',
            details: `(docker container) status: ${c.status}`,
            data: c,
          });
        });
      }

      const missing = [podsResult.status === 'rejected' && 'Kubernetes Pods', containersResult.status === 'rejected' && 'Docker containers'].filter(Boolean);
      setReadError(missing.length ? 'Could not load ' + missing.join(' and ') + '. Ctrl+R to retry.' : '');
      setResources(list);
    } catch (err) {
      setReadError('Could not load resources. Ctrl+R to retry.');
    } finally {
      setLoadingResources(false);
    }
  };

  const resolveInitialResource = async (name: string) => {
    try {
      const [podsResult, containersResult] = await Promise.allSettled([
        getRunningPods(),
        getRunningContainers()
      ]);

      let match: SelectorResource | null = null;

      // Names such as "db" and "cafe" are also valid container ID prefixes. Exact names come first.
      const found = containersResult.status === 'fulfilled' ? containersResult.value : [];
      match = findContainerMatch(found, name, 'name')
        ?? (podsResult.status === 'fulfilled' ? findPodMatch(podsResult.value, name) : null)
        ?? findContainerMatch(found, name, 'id');

      if (match) {
        setSelectedResource(match);
      } else {
        // Fallback to selector
        setNotFound(`No pod or container named "${name}" was found. Select one below.`);
        await fetchResources();
      }
    } catch {
      await fetchResources();
    }
  };

  useEffect(() => {
    if (initialName) {
      void resolveInitialResource(initialName);
    } else {
      void fetchResources();
    }
  }, [initialName]);

  // Fetch/stream logs
  const fetchLogs = async (res: SelectorResource) => {
    const id = ++logRequest.current;
    logStartedAt.current = Date.now();
    try {
      // Timestamps are always requested. The t key hides them.
      const options = { tail: 100, timestamps: true };
      const output = res.type === 'pod'
        ? await readPodLogs(res.name, res.data.namespace, options)
        : await readContainerLogs(res.data.id, options);
      const lines = String(output ?? '').split('\n').filter(l => l.trim().length > 0);
      if (id !== logRequest.current) return;
      setLogError('');
      setLogsLines(lines);
    } catch (err) {
      if (id === logRequest.current) setLogError(describeError(err).split('\n')[0].slice(0, 200));
    } finally {
      if (id === logRequest.current) logStartedAt.current = 0;
    }
  };

  useEffect(() => {
    if (!selectedResource) return;

    void fetchLogs(selectedResource);

    if (!streaming) return () => { logRequest.current++; };

    const interval = setInterval(() => {
      if (Date.now() - logStartedAt.current < REFRESH_STALE_MS) return;
      void fetchLogs(selectedResource);
    }, 2000);

    return () => { clearInterval(interval); logRequest.current++; };
  }, [selectedResource, streaming]);

  // Filter resources for fuzzy search selector
  const filteredResources = useMemo(() => {
    if (!searchQuery.trim()) return resources;
    const q = searchQuery.toLowerCase();
    return resources.filter(r => r.name.toLowerCase().includes(q));
  }, [resources, searchQuery]);

  // Sync index boundaries
  useEffect(() => {
    if (selectedIndex >= filteredResources.length && filteredResources.length > 0) {
      setSelectedIndex(filteredResources.length - 1);
    }
  }, [filteredResources.length]);

  // Find search matches in logs
  const matchedLineIndices = useMemo(() => {
    if (!logSearchQuery.trim()) return [];
    const q = logSearchQuery.toLowerCase();
    const indices: number[] = [];
    logsLines.forEach((line, idx) => {
      const displayLine = showTimestamps ? line : line.replace(timestampRegex, '');
      if (displayLine.toLowerCase().includes(q)) {
        indices.push(idx);
      }
    });
    return indices;
  }, [logsLines, logSearchQuery, showTimestamps]);

  const start = listStart(selectedIndex, filteredResources.length, pageSize);
  // Keyboard navigation and key bindings
  useInput((input, key) => {
    const lowerInput = input.toLowerCase();

    // Keybindings inside log search input mode
    if (searchMode) {
      if (key.escape || key.return) {
        setSearchMode(false);
        setCurrentMatchIndex(0);
      }
      return;
    }

    if ((selectedResource && lowerInput === 'q') || (key.ctrl && input === 'c')) {
      triggerExit(onExit, exit);
      return;
    }

    if (key.ctrl && lowerInput === 'r') {
      if (selectedResource) void fetchLogs(selectedResource);
      else {
        // The search box also receives this key. Undo the "r" it just typed.
        setSearchQuery(searchQuery);
        void fetchResources();
      }
      return;
    }

    // Selector Mode keys
    if (!selectedResource) {
      if (key.escape) {
        triggerBack(onBack, exit);
        return;
      }
      if (key.upArrow) {
        setSelectedIndex(prev => Math.max(0, prev - 1));
        return;
      }
      if (key.downArrow) {
        setSelectedIndex(prev => Math.max(0, Math.min(filteredResources.length - 1, prev + 1)));
        return;
      }
      if (key.return) {
        const activeRes = filteredResources[selectedIndex];
        if (activeRes) {
          setSelectedResource(activeRes);
        }
        return;
      }
      return;
    }

    if (key.pageUp || key.pageDown) {
      const lastStart = Math.max(0, logsLines.length - pageSize);
      const next = Math.max(0, Math.min(lastStart, logStart + (key.pageUp ? -pageSize : pageSize)));
      setRowsFromEnd(lastStart - next);
      setFollowMatch(false);
      return;
    }
    // Log Viewer Mode keys
    if (key.escape || lowerInput === 'b') {
      // Go back to selector if it wasn't pre-specified
      if (!initialName) {
        setSelectedResource(null);
        setRowsFromEnd(0);
        setLogError('');
        setLogsLines([]);
        setLogSearchQuery('');
        setSearchMode(false);
      } else {
        triggerBack(onBack, exit);
      }
      return;
    }

    if (input === ' ') {
      setStreaming(prev => !prev);
      return;
    }

    if (lowerInput === 't') {
      setShowTimestamps(prev => !prev);
      return;
    }

    if (input === '/') {
      setSearchMode(true);
      setLogSearchQuery('');
      setFollowMatch(true);
      return;
    }

    if (lowerInput === 'n') {
      if (matchedLineIndices.length > 0) {
        setFollowMatch(true);
        if (key.shift) {
          // N: Previous match
          setCurrentMatchIndex(prev => (prev - 1 + matchedLineIndices.length) % matchedLineIndices.length);
        } else {
          // n: Next match
          setCurrentMatchIndex(prev => (prev + 1) % matchedLineIndices.length);
        }
      }
      return;
    }
  });

  const match = matchedLineIndices[currentMatchIndex];
  const logStart = match !== undefined && followMatch
    ? listStart(match, logsLines.length, pageSize)
    : Math.max(0, logsLines.length - pageSize - rowsFromEnd);

  // Render Selector Stage
  if (!selectedResource) {
    return (
      <Box flexDirection="column" paddingX={1}>
        <ScreenTitle title="Logs" context="Select a resource" />
        <Box marginBottom={1} paddingX={1}>
          <Text bold color="cyan"> Search: </Text>
          <TextInput
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="type to filter..."
          />
        </Box>
        {notFound && <Text color="yellow">{notFound}</Text>}
        {readError && <Text color="yellow">{readError}</Text>}
        <Box flexDirection="column">
          {loadingResources ? (
            <Text color="yellow">Loading active workloads...</Text>
          ) : filteredResources.length === 0 ? (
            <Text color="gray">{readError ? 'No matching resources available.' : 'No matching resources found.'}</Text>
          ) : (
            filteredResources.slice(start, start + pageSize).map((res, idx) => {
              const isSelected = start + idx === selectedIndex;
              return (
                <Box key={res.id} flexDirection="row">
                  <Text color={isSelected ? 'cyan' : undefined} bold={isSelected} wrap="truncate-end">
                    {isSelected ? '> ' : '  '}{res.name}  <Text dimColor>{res.details}</Text>
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
        <Shortcuts items={['↑↓ Select', 'Enter View logs', 'Esc Back', 'Ctrl+C Quit']} />
      </Box>
    );
  }

  // Render Log Viewer Stage
  const renderLogLine = (line: string, lineIdx: number) => {
    let displayLine = line;
    if (!showTimestamps) {
      displayLine = line.replace(timestampRegex, '');
    }

    const colorized = colorizeLine(displayLine);

    if (!logSearchQuery.trim()) {
      return <Text key={lineIdx}>{colorized}</Text>;
    }

    const q = logSearchQuery.toLowerCase();
    const lowerDisplay = displayLine.toLowerCase();
    const matchIdx = lowerDisplay.indexOf(q);

    if (matchIdx === -1) {
      return <Text key={lineIdx}>{colorized}</Text>;
    }

    const prefix = displayLine.substring(0, matchIdx);
    const matchVal = displayLine.substring(matchIdx, matchIdx + q.length);
    const suffix = displayLine.substring(matchIdx + q.length);

    const isCurrentMatch = matchedLineIndices[currentMatchIndex] === lineIdx;
    const highlightBg = isCurrentMatch ? 'red' : 'yellow';

    return (
      <Text key={lineIdx}>
        {colorizeLine(prefix)}
        <Text backgroundColor={highlightBg} color="black">
          {matchVal}
        </Text>
        {colorizeLine(suffix)}
      </Text>
    );
  };

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box justifyContent="space-between" marginBottom={1}>
        <Text bold color="cyan">
          {selectedResource.name} — Logs [{streaming ? 'STREAMING' : 'PAUSED'}]
        </Text>
        {logSearchQuery && (
          <Text color="yellow">
            Match {matchedLineIndices.length > 0 ? currentMatchIndex + 1 : 0} of {matchedLineIndices.length}
          </Text>
        )}
      </Box>

      {logError && <Text color="yellow">Failed to stream logs. {logError}. Ctrl+R to retry.</Text>}
      <Box flexDirection="column">
        {logsLines.length === 0 ? (
          <Text color="gray">{logError ? 'No log lines available.' : 'Waiting for logs...'}</Text>
        ) : (
          logsLines.slice(logStart, logStart + pageSize).map((line, idx) => renderLogLine(line, logStart + idx))
        )}
      </Box>

      {searchMode && (
        <Box marginTop={1} borderStyle="round" borderColor="yellow" paddingX={1}>
          <Text bold color="yellow"> Search logs: </Text>
          <TextInput
            value={logSearchQuery}
            onChange={setLogSearchQuery}
            placeholder="type to search log lines..."
          />
        </Box>
      )}

      <Shortcuts items={searchMode ? ['Enter Apply', 'Esc Close'] : [
        streaming ? 'Space Pause' : 'Space Resume', '/ Search', 'PgUp/PgDn Page',
        showTimestamps ? 't Hide time' : 't Show time', ...(logSearchQuery ? ['n/N Match'] : []), 'Esc Back', 'q Quit',
      ]} />
    </Box>
  );
};

export const LogsDashboard = withScreenRecovery('logs', LogsDashboardView);

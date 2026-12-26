import { ScreenTitle, Shortcuts } from './components/ScreenChrome';
import { withScreenRecovery } from './components/ScreenBoundary';
import React, { useState, useMemo } from 'react';
import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { registry } from '../analyzers';
import { getActiveFilters, setActiveFilters } from '../config/store';
import { Checkbox } from './Checkbox';

export const DEFAULT_FILTERS = registry.defaults();

export interface FiltersDashboardProps {
  availableAnalyzers?: string[];
  initialActiveFilters?: string[];
  onSave?: (filters: string[]) => void;
}

/**
 * Resolves the starting active filters based on store configuration or defaults.
 */
const resolveInitialActiveFilters = (provided?: string[]): string[] => {
  if (provided !== undefined) {
    return provided;
  }
  // Scans use the defaults when nothing is selected, so show the same.
  const configured = getActiveFilters();
  return configured.length > 0 ? configured : DEFAULT_FILTERS;
};

const FiltersDashboardView: React.FC<FiltersDashboardProps> = ({
  availableAnalyzers,
  initialActiveFilters,
  onSave = setActiveFilters,
}) => {
  const { exit } = useApp();

  const analyzers = useMemo(() => {
    return availableAnalyzers ?? registry.list().map((a) => a.name);
  }, [availableAnalyzers]);

  const [activeFilters, setActiveFiltersState] = useState<string[]>(() =>
    resolveInitialActiveFilters(initialActiveFilters),
  );
  const [saveError, setSaveError] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useInput((input, key) => {
    if (key.upArrow || input === 'k') {
      setSelectedIndex((prev) => Math.max(0, prev - 1));
      return;
    }

    if (key.downArrow || input === 'j') {
      setSelectedIndex((prev) => (analyzers.length > 0 ? Math.min(analyzers.length - 1, prev + 1) : 0));
      return;
    }

    if (input === ' ') {
      const current = analyzers[selectedIndex];
      if (!current) return;

      const next = activeFilters.includes(current) ? activeFilters.filter(f => f !== current) : [...activeFilters, current];
      if (!next.length) {
        setSaveError('Keep at least one filter active. Select another before clearing this one.');
        return;
      }
      try {
        onSave(next);
        setActiveFiltersState(next);
        setSaveError('');
      } catch {
        setSaveError('Could not save filters. Check configuration permissions and press Space to retry.');
      }
      return;
    }

    if (input === 'q' || input === 'Q' || key.escape) {
      exit();
    }
  });

  const { rows } = useWindowSize();
  const count = Math.max(1, rows - 7);
  const start = Math.max(0, selectedIndex - count + 1);

  return (
    <Box flexDirection="column" paddingX={1} paddingY={0}>
      <ScreenTitle title="Analyzer Filters" context={`Active: ${activeFilters.length} / ${analyzers.length}`} />
      <Box flexDirection="column">
        {analyzers.length === 0 ? (
          <Text dimColor>(no analyzers available)</Text>
        ) : (
          analyzers.slice(start, start + count).map((name, index) => (
            <Checkbox
              key={name}
              label={name}
              checked={activeFilters.includes(name)}
              isSelected={index + start === selectedIndex}
            />
          ))
        )}
      </Box>

      {saveError && <Text color="yellow">{saveError}</Text>}

      <Shortcuts items={['↑↓ Select', 'Space Toggle and save', 'q Quit']} />
    </Box>
  );
};

export const FiltersDashboard = withScreenRecovery('analyzer filters', FiltersDashboardView);

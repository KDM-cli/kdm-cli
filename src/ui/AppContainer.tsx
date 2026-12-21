/**
 * AppContainer — KDM Copilot Shell
 * Unified interactive workspace container with multi-tab header, responsive layout,
 * and signal handling.
 */

import React, { useEffect, useState } from 'react';
import { Box, Text, useInput, useWindowSize, type Key } from 'ink';
import { getInstalledVersion } from '../utils/version-check';

const installedVersion = 'v' + getInstalledVersion();

export interface AppContainerProps {
  children?: React.ReactNode;
  activeTab?: number;
  onExit?: () => void;
  bannerError?: string | null;
  registerSignalHandlers?: boolean;
  onSignal?: (signal: string) => void;
  title?: string;
  version?: string;
  onTabChange?: (tab: number) => void;
}

const tabs = ['Monitor', 'Agents', 'Diffs', 'Settings'];

function wantsExit(ctx: { input: string; key: Key; activeTab: number }): boolean {
  const lower = ctx.input.toLowerCase();
  if (ctx.input === '\u0003') return true;
  if (ctx.key.ctrl && lower === 'c') return true;
  return ctx.activeTab !== 1 && lower === 'q';
}

function isTabShortcut(ctx: { activeTab: number; key: Key; input: string }): boolean {
  if (!/^[1-4]$/.test(ctx.input)) return false;
  return ctx.activeTab !== 1 || Boolean(ctx.key.meta);
}

function useSigtermHandler({ registerSignalHandlers, onExit, onSignal }: AppContainerProps) {
  useEffect(() => {
    if (!registerSignalHandlers) return;
    const handleSigterm = () => {
      onSignal?.('SIGTERM');
      onExit?.();
    };
    process.on('SIGTERM', handleSigterm);
    return () => {
      process.removeListener('SIGTERM', handleSigterm);
    };
  }, [registerSignalHandlers, onExit, onSignal]);
}

export const AppContainer: React.FC<AppContainerProps> = ({
  children,
  activeTab: initialTab = 1,
  onExit,
  bannerError,
  registerSignalHandlers = false,
  onSignal,
  title = 'KDM Copilot Shell',
  version = installedVersion,
  onTabChange,
}) => {
  const [activeTab, setActiveTab] = useState<number>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useInput((input, key) => {
    if (wantsExit({ input, key, activeTab })) {
      onExit?.();
      return;
    }
    if (isTabShortcut({ activeTab, key, input })) {
      const nextTab = parseInt(input, 10);
      setActiveTab(nextTab);
      onTabChange?.(nextTab);
    }
  });

  useSigtermHandler({ registerSignalHandlers, onExit, onSignal });

  const { rows = 24, columns = 80 } = useWindowSize();
  const compactHeader = columns < 96;

  return (
    <Box flexDirection="column" width="100%" height={Math.max(1, rows - 1)} overflow="hidden">
      <Box
        flexDirection={compactHeader ? 'column' : 'row'}
        justifyContent={compactHeader ? 'flex-start' : 'space-between'}
        flexShrink={0}
      >
        <Text bold color="cyan" wrap="truncate-end">
          {' '}
          {title} {version}
        </Text>
        <Box flexShrink={0} flexWrap="wrap">
          {tabs.map((label, index) => (
            <Text key={label} bold={activeTab === index + 1} dimColor={activeTab !== index + 1} color={activeTab === index + 1 ? 'cyan' : undefined}>
              [Alt+{index + 1}: {label}]{' '}
            </Text>
          ))}
        </Box>
      </Box>

      {bannerError ? (
        <Box borderStyle="single" borderColor="yellow" paddingX={1} flexShrink={0}>
          <Text color="yellow">⚠ {bannerError}</Text>
        </Box>
      ) : null}

      <Box flexGrow={1} flexShrink={1} flexDirection="column" overflow="hidden">
        {children}
      </Box>
    </Box>
  );
};

export const AppContainerView = AppContainer;

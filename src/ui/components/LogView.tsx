// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add log-view`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to use KDM's terminal colors.
import React, { useState } from 'react';
import { stripVTControlCharacters } from 'node:util';
import { Box, Text, useInput, useStdin } from 'ink';

export type LogLevel = 'debug' | 'info' | 'success' | 'warn' | 'error';

export interface LogEntry {
  /** Stable and unique within the log stream. */
  id: string | number;
  message: string;
  level?: LogLevel;
}

export interface LogViewProps {
  /** Log entries in oldest-to-newest order. */
  entries: readonly LogEntry[];
  /** Maximum visible entries, excluding the status line. Defaults to 8. */
  height?: number;
  /** Limit on entries available to scroll through. Defaults to 200. */
  maxEntries?: number;
  /** Start by following the newest entry. Defaults to true. */
  defaultFollow?: boolean;
  /** Capture keyboard input when a terminal supports raw input. Defaults to true. */
  focus?: boolean;
}

const LEVEL_COLOR: Record<LogLevel, string> = {
  debug: 'gray',
  info: 'blue',
  success: 'green',
  warn: 'yellow',
  error: 'red',
};

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback;
}

export function LogView({
  entries,
  height = 8,
  maxEntries = 200,
  defaultFollow = true,
  focus = true,
}: LogViewProps) {
  const { isRawModeSupported } = useStdin();
  const acceptsInput = focus && isRawModeSupported === true;
  // A paused viewport follows the identity of its top row as the buffer shifts.
  const [paused, setPaused] = useState<{ anchor?: LogEntry['id'] } | null>(
    () => defaultFollow ? null : {},
  );

  const rowCount = positiveInteger(height, 8);
  const history = entries.slice(-positiveInteger(maxEntries, 200));
  const lastStart = Math.max(0, history.length - rowCount);
  const anchorIndex = paused ? history.findIndex(entry => entry.id === paused.anchor) : -1;
  const start = paused ? Math.max(0, Math.min(anchorIndex, lastStart)) : lastStart;
  const visible = history.slice(start, start + rowCount);

  function pauseAt(index: number) {
    const next = Math.max(0, Math.min(index, lastStart));
    setPaused({ anchor: history[next]?.id });
  }

  useInput((input, key) => {
    if (key.ctrl || key.meta) return;

    if (input === ' ') {
      if (paused) setPaused(null);
      else pauseAt(start);
    } else if (key.end || input === 'G') {
      setPaused(null);
    } else if (key.home || input === 'g') {
      pauseAt(0);
    } else if (key.upArrow || input === 'k') {
      pauseAt(start - 1);
    } else if (key.downArrow || input === 'j') {
      if (paused) pauseAt(start + 1);
    } else if (key.pageUp) {
      pauseAt(start - rowCount);
    } else if (key.pageDown && paused) {
      pauseAt(start + rowCount);
    }
  }, { isActive: acceptsInput });

  return (
    <Box flexDirection="column" width="100%">
      {visible.length === 0 && <Text dimColor>No log entries yet.</Text>}
      {visible.map(({ id, message, level = 'info' }) => (
        <Text key={`${typeof id}:${id}`} wrap="truncate-end">
          <Text bold color={LEVEL_COLOR[level]}>{level.toUpperCase().padEnd(7)}</Text>
          {' '}
          {stripVTControlCharacters(message).replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1f\x7f-\x9f]/g, '')}
        </Text>
      ))}
      <Text dimColor wrap="truncate-end">
        {paused ? 'Paused' : 'Following'}
        {history.length > 0 ? ` · ${start + 1}–${start + visible.length} / ${history.length}` : ''}
        {acceptsInput ? ' · ↑↓ Scroll · Space Pause/resume · End Follow' : ''}
      </Text>
    </Box>
  );
}

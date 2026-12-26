// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add status-indicator`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to use KDM's terminal colors. Errors have their own symbol, so color is not the only signal.
import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';

export type StatusValue = 'online' | 'offline' | 'loading' | 'warning' | 'error' | 'idle';

const PULSE_FRAMES = ['●', '◉', '●', '○'];
const LOOK: Record<StatusValue, [color: string, dot: string]> = {
  online: ['green', '●'], offline: ['red', '○'], error: ['red', '✕'],
  warning: ['yellow', '▲'], loading: ['yellow', '◉'], idle: ['gray', '○'],
};

export interface StatusIndicatorProps {
  status: StatusValue;
  label: string;
  /** Animate the dot. On for `loading` unless set. */
  pulse?: boolean;
}

export const StatusIndicator: React.FC<StatusIndicatorProps> = ({ status, label, pulse = status === 'loading' }) => {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!pulse) return;
    const timer = setInterval(() => setFrame(prev => (prev + 1) % PULSE_FRAMES.length), 400);
    return () => clearInterval(timer);
  }, [pulse]);

  const [color, dot] = LOOK[status];
  return (
    <Box gap={1} flexShrink={0}>
      <Text color={color}>{pulse ? PULSE_FRAMES[frame] : dot}</Text>
      <Text color={color}>{label}</Text>
    </Box>
  );
};

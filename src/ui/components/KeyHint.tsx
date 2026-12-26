// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add key-hint`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to use KDM's terminal colors and to fit narrow terminals.
import React from 'react';
import { Box, Text, useWindowSize } from 'ink';

export interface KeyHintItem {
  /** For example "Enter", "↑↓" or "Space". */
  key: string;
  label: string;
}

const GAP = 2;
/** Room for the padding and borders around a hint row. */
const MARGIN = 4;

/** Hints wrap whole, so a key stays beside its action. */
export const KeyHint: React.FC<{ keys: KeyHintItem[] }> = ({ keys }) => {
  const { columns } = useWindowSize();
  const width = keys.reduce((total, { key, label }) => total + key.length + label.length + 3 + GAP, -GAP);
  // Screens reserve a fixed height, so brackets must not push the row onto another line.
  const brackets = width <= columns - MARGIN;
  return (
    <Box flexWrap="wrap" flexShrink={0} columnGap={GAP}>
      {keys.map(({ key, label }) => (
        <Box key={key} flexShrink={0}>
          <Text>
            <Text bold color="cyan">{brackets ? `[${key}]` : key}</Text>
            <Text dimColor> {label}</Text>
          </Text>
        </Box>
      ))}
    </Box>
  );
};

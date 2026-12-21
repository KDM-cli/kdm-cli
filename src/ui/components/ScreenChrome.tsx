import React from 'react';
import { Box, Text } from 'ink';

export function ScreenTitle({ title, context }: { title: string; context?: string }) {
  return (
    <Box marginBottom={1} flexShrink={0}>
      <Text wrap="truncate-end">
        <Text bold color="cyan">KDM {title}</Text>
        {context && <Text dimColor>  ·  {context}</Text>}
      </Text>
    </Box>
  );
}

/** Wrap whole shortcuts so a key stays beside its action on narrow terminals. */
export function Shortcuts({ items }: { items: string[] }) {
  return (
    <Box flexWrap="wrap" flexShrink={0} marginTop={1} columnGap={2}>
      {items.map(item => {
        const split = item.indexOf(' ');
        return (
          <Box key={item} flexShrink={0}>
            <Text>
              <Text bold color="cyan">{item.slice(0, split)}</Text>
              <Text dimColor>{item.slice(split)}</Text>
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}

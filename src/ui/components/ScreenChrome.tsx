import React from 'react';
import { Box, Text } from 'ink';
import { KeyHint } from './KeyHint';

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

/** The shortcut row of a screen. Each item is a key, a space, then its action. */
export function Shortcuts({ items }: { items: string[] }) {
  return (
    <Box flexShrink={0} marginTop={1}>
      <KeyHint keys={items.map(item => {
        const split = item.indexOf(' ');
        return { key: item.slice(0, split), label: item.slice(split + 1) };
      })} />
    </Box>
  );
}

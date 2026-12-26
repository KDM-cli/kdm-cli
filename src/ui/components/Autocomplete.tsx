// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add autocomplete`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to scroll long lists, accept pasted text and leave Esc to the screen.
import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { listStart } from '../list-window';

export interface AutocompleteItem {
  /** Unique within the list. */
  value: string;
  label: string;
  description?: string;
}

export interface AutocompleteProps<T extends AutocompleteItem> {
  items: T[];
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (item: T) => void;
  /** Value of the item to highlight first. */
  initialValue?: string;
  placeholder?: string;
  label?: string;
  maxVisible?: number;
  /** Shown in place of the list when nothing matches. */
  empty?: React.ReactNode;
}

const matching = <T extends AutocompleteItem>(items: T[], query: string) =>
  items.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));

export function Autocomplete<T extends AutocompleteItem>({
  items, query, onQueryChange, onSelect, initialValue, placeholder = 'type to filter...', label, maxVisible = 5, empty = 'No matches',
}: AutocompleteProps<T>) {
  const filtered = matching(items, query);
  const [index, setIndex] = useState(() => Math.max(0, filtered.findIndex(item => item.value === initialValue)));
  // The list can shrink while an item near the end is highlighted.
  const highlighted = Math.max(0, Math.min(index, filtered.length - 1));
  const start = listStart(highlighted, filtered.length, maxVisible);

  function search(next: string) {
    onQueryChange(next);
    setIndex(0);
  }

  useInput((input, key) => {
    if (key.ctrl || key.meta) return;
    const item = filtered[highlighted];
    if (key.upArrow) setIndex(Math.max(0, highlighted - 1));
    else if (key.downArrow) setIndex(Math.min(filtered.length - 1, highlighted + 1));
    else if (key.return) { if (item) onSelect(item); }
    else if (key.tab) { if (item) search(item.label); }
    else if (key.backspace || key.delete) search(query.slice(0, -1));
    else {
      const text = input.replace(/[\x00-\x1f\x7f]/g, '');
      if (text && !key.escape && !key.leftArrow && !key.rightArrow && !key.pageUp && !key.pageDown) search(query + text);
    }
  });

  return (
    <Box flexDirection="column">
      <Text wrap="truncate-end">
        {label && <Text bold>{label} </Text>}
        <Text color="cyan">❯ </Text>
        {query}<Text inverse> </Text>{!query && <Text dimColor>{placeholder}</Text>}
      </Text>
      <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1}>
        {!filtered.length && <Text dimColor>{empty}</Text>}
        {filtered.slice(start, start + maxVisible).map((item, i) => {
          const active = start + i === highlighted;
          return (
            <Text key={item.value} bold={active} color={active ? 'cyan' : undefined} wrap="truncate-end">
              {active ? '> ' : '  '}{item.label}{item.description && <Text dimColor>  {item.description}</Text>}
            </Text>
          );
        })}
      </Box>
    </Box>
  );
}

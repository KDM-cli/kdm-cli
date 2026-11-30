import React, { useState, useRef, useEffect, type FC } from 'react';
import { Box, Text, useInput, type Key } from 'ink';

export interface SlashCommandDefinition {
  command: string;
  description: string;
  usage?: string;
}

export const DEFAULT_SLASH_COMMANDS: SlashCommandDefinition[] = [
  { command: '/pods', description: 'Inspect Kubernetes pods in namespace', usage: '/pods [-n <namespace>]' },
  { command: '/containers', description: 'Inspect Docker containers', usage: '/containers [--all]' },
  { command: '/watch', description: 'Launch live cluster monitoring dashboard', usage: '/watch' },
  { command: '/analyze', description: 'Run multi-agent automated root cause analysis', usage: '/analyze [pod-name]' },
  { command: '/investigate', description: 'Inspect local workspace manifests' },
  { command: '/diff', description: 'View pending remediation changes' },
  { command: '/health', description: 'Check Docker and Kubernetes connectivity', usage: '/health' },
  { command: '/help', description: 'Display available slash commands', usage: '/help' },
  { command: '/clear', description: 'Clear terminal screen', usage: '/clear' },
  { command: '/quit', description: 'Exit shell', usage: '/quit' },
];

/**
 * Parses slash command string into command name and arguments.
 */
export function parseSlashCommand(input: string): {
  isSlash: boolean;
  command: string;
  args: string[];
  raw: string;
} | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.split(/\s+/);
  return {
    isSlash: true,
    command: parts[0],
    args: parts.slice(1),
    raw: trimmed,
  };
}

/**
 * Validates whether a command is a registered slash command.
 */
export function executeSlashCommand(
  cmd: string,
  allowedCommands?: string[]
): { success: boolean; error?: string } {
  const valid = allowedCommands ?? DEFAULT_SLASH_COMMANDS.map((c) => c.command);
  if (!valid.includes(cmd)) {
    return {
      success: false,
      error: `Unknown command '${cmd}'. Type /help for available commands.`,
    };
  }
  return { success: true };
}

export interface ComposerProps {
  onSubmit: (prompt: string) => void;
  onSlashCommand?: (command: string, args: string[]) => void;
  history?: string[];
  placeholder?: string;
  disabled?: boolean;
  isFocused?: boolean;
  initialValue?: string;
  commands?: SlashCommandDefinition[];
  slashCommands?: Array<SlashCommandDefinition | { name: string; description: string; usage?: string }>;
  maxBufferLength?: number;
  terminalWidth?: number;
}

function isSlashPrefix(buffer: string) {
  return buffer.startsWith('/') && !buffer.includes(' ');
}

function isNewline(input: string, key: Key) {
  return key.return ? key.shift || key.meta : input === '\n';
}

function isPrintable(input: string, key: Key) {
  return Boolean(input) && !key.ctrl && !key.meta;
}

/**
 * Composer component:
 * Interactive multiline command prompt with history traversal (Up/Down),
 * slash command autocompletion on '/' (/pods, /containers, /watch, /analyze, /health, /help, /clear, /quit),
 * Tab completion, Escape dismissal, debounce lock, and newline insertion (Shift+Enter / Alt+Enter).
 */
export const Composer: FC<ComposerProps> = ({
  onSubmit,
  onSlashCommand,
  history = [],
  placeholder = 'Type a prompt or / command...',
  disabled = false,
  isFocused = true,
  initialValue = '',
  commands,
  slashCommands: propSlashCommands,
  maxBufferLength = 10000,
  terminalWidth,
}) => {
  const [buffer, renderBuffer] = useState(initialValue);
  const inputBuffer = useRef(initialValue);
  const draftBuffer = useRef('');
  const historyIndex = useRef(-1);
  const [showAutocomplete, setShowAutocomplete] = useState(false);
  const [autocompleteIndex, setAutocompleteIndex] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isSubmittingRef = useRef(false);

  function setBuffer(value: string) {
    inputBuffer.current = value;
    renderBuffer(value);
  }

  // Normalize commands list
  const allCommands: SlashCommandDefinition[] = (commands ??
    (propSlashCommands
      ? propSlashCommands.map((c) => ('command' in c ? c : { command: c.name, description: c.description, usage: c.usage }))
      : DEFAULT_SLASH_COMMANDS)) as SlashCommandDefinition[];

  const registeredCommandNames = allCommands.map((c) => c.command);

  // Filter commands by active buffer prefix
  const filteredCommands = isSlashPrefix(buffer)
    ? allCommands.filter((c) => c.command.startsWith(buffer.trim()))
    : [];

  useEffect(() => {
    if (filteredCommands.length === 0) {
      setAutocompleteIndex(0);
    } else if (autocompleteIndex >= filteredCommands.length) {
      setAutocompleteIndex(0);
    }
  }, [filteredCommands.length, autocompleteIndex]);

  const menuOpen = showAutocomplete && filteredCommands.length > 0;

  function completeCommand() {
    const selected = filteredCommands[autocompleteIndex] ?? filteredCommands[0];
    if (!menuOpen || !selected) return false;
    setBuffer(selected.command + ' ');
    setShowAutocomplete(false);
    return true;
  }

  function submit() {
    if (completeCommand() || isSubmittingRef.current) return;
    const trimmed = inputBuffer.current.trim();
    if (!trimmed) return;
    const parsed = parseSlashCommand(trimmed);
    if (parsed) {
      const validation = executeSlashCommand(parsed.command, registeredCommandNames);
      if (!validation.success) {
        setErrorMessage(validation.error ?? 'Unknown command');
        return;
      }
      onSlashCommand?.(parsed.command, parsed.args);
    }
    isSubmittingRef.current = true;
    onSubmit(trimmed);
    setBuffer('');
    draftBuffer.current = '';
    historyIndex.current = -1;
    setShowAutocomplete(false);
    setErrorMessage(null);
    setTimeout(() => { isSubmittingRef.current = false; }, 50);
  }

  function navigate(direction: -1 | 1) {
    if (menuOpen) {
      const count = filteredCommands.length;
      setAutocompleteIndex(index => (index + direction + count) % count);
      return;
    }
    navigateHistory(direction);
  }

  function navigateHistory(direction: -1 | 1) {
    const index = historyIndex.current;
    if (!history.length || (direction === 1 && index === -1)) return;
    if (index === -1) draftBuffer.current = inputBuffer.current;
    const current = index === -1 ? history.length : Math.min(index, history.length - 1);
    const next = Math.max(0, current + direction);
    if (next >= history.length) {
      historyIndex.current = -1;
      setBuffer(draftBuffer.current);
      return;
    }
    historyIndex.current = next;
    setBuffer(history[next]);
  }

  function append(input: string, showSuggestions: boolean) {
    const next = (inputBuffer.current + input).slice(0, maxBufferLength);
    setBuffer(next);
    setShowAutocomplete(showSuggestions && isSlashPrefix(next));
    setErrorMessage(null);
  }

  useInput((input, key) => {
    if (isNewline(input, key)) return append('\n', false);
    if (key.return || /^\r+$/.test(input)) return submit();
    if (key.tab) {
      completeCommand();
      return;
    }
    if (key.escape) {
      setShowAutocomplete(false);
      setErrorMessage(null);
      return;
    }
    if (key.upArrow) return navigate(-1);
    if (key.downArrow) return navigate(1);
    if (key.backspace || key.delete) {
      const next = inputBuffer.current.slice(0, -1);
      setBuffer(next);
      setShowAutocomplete(isSlashPrefix(next));
      setErrorMessage(null);
      return;
    }
    if (isPrintable(input, key)) append(input, true);
  }, { isActive: isFocused && !disabled });

  const safeTerminalWidth = terminalWidth ? Math.max(0, Math.floor(terminalWidth)) : undefined;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={isFocused ? 'cyan' : 'gray'}
      padding={1}
      width={safeTerminalWidth}
    >
      {/* Slash Autocomplete Suggestions Dropdown */}
      {menuOpen ? (
        <Box flexDirection="column" marginBottom={1} borderStyle="single" borderColor="blue" paddingX={1}>
          <Text dimColor>Available Commands:</Text>
          {filteredCommands.map((item, idx) => (
            <Box key={item.command} flexDirection="row" justifyContent="space-between">
              <Text color={idx === autocompleteIndex ? 'cyan' : 'yellow'} bold={idx === autocompleteIndex}>
                {idx === autocompleteIndex ? '▶ ' : '  '}
                {item.command}
              </Text>
              <Text dimColor> {item.description}</Text>
            </Box>
          ))}
        </Box>
      ) : null}

      {/* Prompt Line */}
      <Box flexDirection="row">
        <Text bold color="green">
          ❯{' '}
        </Text>
        <Text>{buffer.length > 0 ? buffer : <Text dimColor>{placeholder}</Text>}</Text>
      </Box>

      {/* Error Message */}
      {errorMessage ? (
        <Box marginTop={1}>
          <Text color="red">{errorMessage}</Text>
        </Box>
      ) : null}

      {/* Helper Footer */}
      <Box marginTop={1}>
        <Text dimColor>Enter: Send · Shift+Enter: Newline · Up/Down: History · /: Commands</Text>
      </Box>
    </Box>
  );
};

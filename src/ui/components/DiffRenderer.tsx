import React, { useMemo, type FC } from 'react';
import { Box, Text } from 'ink';
import { createTwoFilesPatch } from 'diff';

export interface DiffLine {
  type: 'add' | 'del' | 'context' | 'hunk' | 'header' | 'other';
  oldLine?: number;
  newLine?: number;
  content: string;
}

export interface DiffRendererProps {
  diff?: string;
  diffContent?: string;
  oldContent?: string;
  newContent?: string;
  filePath?: string;
  filename?: string;
  maxLines?: number;
  showLineNumbers?: boolean;
  terminalWidth?: number;
  availableTerminalHeight?: number;
  disableColor?: boolean;
  disableTruncation?: boolean;
}

/**
 * Parses unified diff strings and tracks old/new line numbers.
 */
export function parseDiffWithLineNumbers(diffText: string): DiffLine[] {
  const lines = diffText.split(/\r?\n/);
  const result: DiffLine[] = [];
  let currentOldLine = 0;
  let currentNewLine = 0;
  let inHunk = false;
  const hunkHeaderRegex = /^@@ -(\d+),?\d* \+(\d+),?\d* @@/;

  for (const line of lines) {
    const hunkMatch = line.match(hunkHeaderRegex);
    if (hunkMatch) {
      currentOldLine = parseInt(hunkMatch[1], 10) - 1;
      currentNewLine = parseInt(hunkMatch[2], 10) - 1;
      inHunk = true;
      result.push({ type: 'hunk', content: line });
      continue;
    }

    if (!inHunk) {
      result.push({ type: 'header', content: line });
      continue;
    }

    if (line.startsWith('+') && !line.startsWith('+++')) {
      currentNewLine++;
      result.push({ type: 'add', newLine: currentNewLine, content: line });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      currentOldLine++;
      result.push({ type: 'del', oldLine: currentOldLine, content: line });
    } else if (line.startsWith(' ')) {
      currentOldLine++;
      currentNewLine++;
      result.push({ type: 'context', oldLine: currentOldLine, newLine: currentNewLine, content: line });
    } else {
      result.push({ type: 'other', content: line });
    }
  }

  return result;
}

const diffColors: Record<string, string> = { '+': 'green', '-': 'red', '@@': 'cyan', '---': 'yellow', '+++': 'yellow' };

function diffLineColor(line: string) {
  return diffColors[line.slice(0, 3)] ?? diffColors[line.slice(0, 2)] ?? diffColors[line[0]];
}

function DiffDisplayLine({ line, color, parsed, width }: { line: string; color?: string; parsed?: DiffLine; width: number }) {
  if (!parsed) return <Text color={color}>{line}</Text>;
  const number = parsed.newLine ?? parsed.oldLine ?? '';
  return (
    <Box flexDirection="row">
      <Text dimColor>{String(number).padStart(width)} </Text>
      <Text color={color}>{line}</Text>
    </Box>
  );
}

function resolveDiff({ diff, diffContent, oldContent, newContent, filePath }: DiffRendererProps): string {
  if (diff !== undefined) return diff;
  if (diffContent !== undefined) return diffContent;
  if (oldContent === undefined || newContent === undefined) return '';
  if (oldContent === newContent) return '';
  const name = filePath || 'manifest.yaml';
  return createTwoFilesPatch(name, `${name}.patched`, oldContent, newContent);
}

function normalizeRawDiff(rawDiff: string): string {
  // Decode transport-escaped single-line diffs without corrupting literal '\n' inside multiline diffs.
  if (rawDiff.includes('\n')) return rawDiff.trim();
  return rawDiff.replace(/\\n/g, '\n').trim();
}

function computeGutterWidth(parsedLines: DiffLine[], showLineNumbers: boolean): number {
  if (!showLineNumbers) return 3;
  const maxLineNum = parsedLines.reduce((max, item) => {
    const lineNum = Math.max(item.oldLine || 0, item.newLine || 0);
    return Math.max(max, lineNum);
  }, 0);
  return maxLineNum > 0 ? maxLineNum.toString().length + 1 : 3;
}

/**
 * DiffRenderer component:
 * Unified color-coded diff viewer for Kubernetes manifests and Dockerfile changes.
 * Color codes additions (green), deletions (red), hunk headers (cyan), and file headers (yellow).
 * Handles line numbers, empty diffs, line truncation, and terminal width safety.
 */
export const DiffRenderer: FC<DiffRendererProps> = ({
  diff,
  diffContent,
  oldContent,
  newContent,
  filePath,
  filename,
  maxLines = 50,
  showLineNumbers = false,
  terminalWidth,
  disableColor = false,
  disableTruncation = false,
}) => {
  const fileLabel = filePath || filename;
  const rawDiff = useMemo(
    () => resolveDiff({ diff, diffContent, oldContent, newContent, filePath: fileLabel }),
    [diff, diffContent, oldContent, newContent, fileLabel]
  );

  const safeTerminalWidth = terminalWidth ? Math.max(0, Math.floor(terminalWidth)) : undefined;
  const normalizedDiff = normalizeRawDiff(rawDiff);
  const rawLines = normalizedDiff.split('\n');
  const displayLines = rawLines.slice(0, disableTruncation ? rawLines.length : maxLines);
  const remainingCount = rawLines.length - displayLines.length;

  const parsedLines = useMemo(
    () => (showLineNumbers ? parseDiffWithLineNumbers(normalizedDiff) : []),
    [showLineNumbers, normalizedDiff]
  );
  const gutterWidth = useMemo(
    () => computeGutterWidth(parsedLines, showLineNumbers),
    [parsedLines, showLineNumbers]
  );

  if (!normalizedDiff) {
    return (
      <Box padding={1} width={safeTerminalWidth}>
        <Text dimColor>No configuration differences detected.</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" padding={1} width={safeTerminalWidth}>
      <Box flexDirection="row" justifyContent="space-between" marginBottom={0}>
        <Text bold color="cyan">── Manifest Unified Diff ───────────────────</Text>
        {fileLabel ? <Text dimColor>File: {fileLabel}</Text> : null}
      </Box>

      {displayLines.map((line, index) => (
        <DiffDisplayLine
          key={index}
          line={line}
          color={disableColor ? undefined : diffLineColor(line)}
          parsed={parsedLines[index]}
          width={gutterWidth}
        />
      ))}

      {remainingCount > 0 ? <Text dimColor italic>... and {remainingCount} more lines</Text> : null}
    </Box>
  );
};

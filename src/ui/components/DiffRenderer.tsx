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

const hunkHeaderRegex = /^@@ -(\d+),?\d* \+(\d+),?\d* @@/;

interface DiffParseState {
  oldLine: number;
  newLine: number;
  inHunk: boolean;
}

function classifyBodyDiffLine(line: string, state: DiffParseState): DiffLine {
  if (line.startsWith('+') && !line.startsWith('+++')) {
    state.newLine++;
    return { type: 'add', newLine: state.newLine, content: line };
  }
  if (line.startsWith('-') && !line.startsWith('---')) {
    state.oldLine++;
    return { type: 'del', oldLine: state.oldLine, content: line };
  }
  if (line.startsWith(' ')) {
    state.oldLine++;
    state.newLine++;
    return { type: 'context', oldLine: state.oldLine, newLine: state.newLine, content: line };
  }
  return { type: 'other', content: line };
}

function parseSingleDiffLine(line: string, state: DiffParseState): DiffLine {
  const hunkMatch = line.match(hunkHeaderRegex);
  if (hunkMatch) {
    state.oldLine = parseInt(hunkMatch[1], 10) - 1;
    state.newLine = parseInt(hunkMatch[2], 10) - 1;
    state.inHunk = true;
    return { type: 'hunk', content: line };
  }
  if (!state.inHunk) return { type: 'header', content: line };
  return classifyBodyDiffLine(line, state);
}

/**
 * Parses unified diff strings and tracks old/new line numbers.
 */
export function parseDiffWithLineNumbers(diffText: string): DiffLine[] {
  const state: DiffParseState = { oldLine: 0, newLine: 0, inHunk: false };
  return diffText.split(/\r?\n/).map((line) => parseSingleDiffLine(line, state));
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

function resolveSafeWidth(terminalWidth?: number): number | undefined {
  return terminalWidth ? Math.max(0, Math.floor(terminalWidth)) : undefined;
}

function computeDisplaySlice(ctx: { normalizedDiff: string; maxLines: number; disableTruncation: boolean }) {
  const rawLines = ctx.normalizedDiff.split('\n');
  const displayLines = rawLines.slice(0, ctx.disableTruncation ? rawLines.length : ctx.maxLines);
  return { displayLines, remainingCount: rawLines.length - displayLines.length };
}

function DiffHeaderRow({ fileLabel }: { fileLabel?: string }) {
  return (
    <Box flexDirection="row" justifyContent="space-between" marginBottom={0}>
      <Text bold color="cyan">── Manifest Unified Diff ───────────────────</Text>
      {fileLabel ? <Text dimColor>File: {fileLabel}</Text> : null}
    </Box>
  );
}

function DiffEmptyBanner({ width }: { width?: number }) {
  return (
    <Box padding={1} width={width}>
      <Text dimColor>No configuration differences detected.</Text>
    </Box>
  );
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

  const safeTerminalWidth = resolveSafeWidth(terminalWidth);
  const normalizedDiff = normalizeRawDiff(rawDiff);
  const { displayLines, remainingCount } = computeDisplaySlice({
    normalizedDiff,
    maxLines,
    disableTruncation,
  });

  const parsedLines = useMemo(
    () => (showLineNumbers ? parseDiffWithLineNumbers(normalizedDiff) : []),
    [showLineNumbers, normalizedDiff]
  );
  const gutterWidth = useMemo(
    () => computeGutterWidth(parsedLines, showLineNumbers),
    [parsedLines, showLineNumbers]
  );

  if (!normalizedDiff) return <DiffEmptyBanner width={safeTerminalWidth} />;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" padding={1} width={safeTerminalWidth}>
      <DiffHeaderRow fileLabel={fileLabel} />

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

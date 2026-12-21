import React, { useEffect, useState } from 'react';
import { Box, Text, useBoxMetrics, useInput, useStdin, useStdout, type DOMElement } from 'ink';

/** Scroll by rendered terminal rows so wrapped findings and explanations stay reachable. */
export function ScrollViewport({ children, expanded }: { children: React.ReactNode; expanded: boolean }) {
  const { stdin, isRawModeSupported } = useStdin();
  const { stdout } = useStdout();
  const viewport = React.useRef<DOMElement>(null);
  const content = React.useRef<DOMElement>(null);
  const { height } = useBoxMetrics(viewport);
  const measured = useBoxMetrics(content);
  const [offset, setOffset] = useState(0);
  const max = Math.max(0, measured.height - height);
  const visibleOffset = Math.min(offset, max);
  const canScroll = height > 0 && max > 0;
  const scroll = (delta: number) => {
    setOffset(previous => Math.max(0, Math.min(max, Math.min(previous, max) + delta)));
  };
  const wheelScroll = React.useEffectEvent(scroll);
  useEffect(() => {
    if (!canScroll || (!('isTTY' in stdout) || !stdout.isTTY) || !isRawModeSupported || process.env.TERM === 'dumb') return;
    // Ink filters mouse reports out of useInput. Observe the raw stream alongside its keyboard parser.
    let pending = '';
    const onData = (chunk: string | Buffer) => {
      const input = pending + chunk.toString();
      for (const match of input.matchAll(/\x1b\[<(64|65);\d+;\d+M/g)) {
        wheelScroll(match[1] === '65' ? 3 : -3);
      }
      // A single SGR report may be split across reads, including after ESC alone.
      pending = input.match(/\x1b(?:\[(?:<[\d;]{0,30})?)?$/)?.[0] ?? '';
    };
    const restoreMouse = () => { stdout.write('\x1b[?1006l\x1b[?1000l'); };
    stdin.on('data', onData);
    stdout.write('\x1b[?1000h\x1b[?1006h');
    process.once('exit', restoreMouse);
    return () => {
      stdin.off('data', onData);
      process.off('exit', restoreMouse);
      restoreMouse();
    };
  }, [canScroll, stdin, stdout, isRawModeSupported]);
  useInput((input, key) => {
    if (key.pageDown || input === ']') scroll(Math.max(1, height - 1));
    if (key.pageUp || input === '[') scroll(-Math.max(1, height - 1));
    if (expanded && key.upArrow) scroll(-1);
    if (expanded && key.downArrow) scroll(1);
    if (key.home) setOffset(0);
    if (key.end) setOffset(max);
  });
  return (
    <>
      <Box ref={viewport} flexBasis={0} flexGrow={1} minHeight={0} flexDirection="column" overflow="hidden" contentOffsetY={visibleOffset}>
        <Box ref={content} flexDirection="column" flexShrink={0}>{children}</Box>
      </Box>
      {expanded && canScroll && measured.hasMeasured && (
        <Text dimColor>Lines {visibleOffset + 1}–{Math.min(measured.height, visibleOffset + height)} of {measured.height}</Text>
      )}
    </>
  );
}

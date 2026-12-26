import React from 'react';
import { Readable, Writable } from 'node:stream';
import { Box, Text, render } from 'ink';
import { expect, it, vi } from 'vitest';
import { ScrollViewport } from '../ui/components/ScrollViewport';

const view = (count: number) => (
  <Box height={6} flexDirection="column">
    <ScrollViewport expanded={false} followKey={count}>
      {Array.from({ length: count }, (_, i) => <Text key={i}>row {i + 1}.</Text>)}
    </ScrollViewport>
  </Box>
);

it('stays on the newest row and pages back through a long reply', async () => {
  let frame = '';
  const stdout = Object.assign(new Writable({ write(chunk, _, done) { if (String(chunk).includes('row')) frame = String(chunk); done(); } }), { isTTY: true, columns: 80, rows: 30 });
  const stdin = Object.assign(new Readable({ read() {} }), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const app = render(view(20), { stdout, stdin, debug: true } as never);
  const press = async (keys: string) => { stdin.push(keys); await new Promise(resolve => setTimeout(resolve, 40)); };
  try {
    await vi.waitFor(() => expect(frame).toContain('row 20.'));
    expect(frame).not.toContain('row 1.');
    for (let i = 0; i < 6; i++) await press('\x1b[5~');
    await vi.waitFor(() => expect(frame).toContain('row 1.'));
    // Typing a bracket belongs to the composer.
    await press(']');
    expect(frame).toContain('row 1.');
    app.rerender(view(21));
    await vi.waitFor(() => expect(frame).toContain('row 21.'));
  } finally { app.unmount(); }
});

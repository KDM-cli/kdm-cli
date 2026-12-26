import { withScreenRecovery } from './components/ScreenBoundary';
import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { Composer } from './components/Composer';
import type { DiagnosticSession } from '../analysis/diagnostic-session';
import { formatTextOutput } from '../analysis/output';

function DiagnosticFollowUpView({ session, onExit, signal }: {
  session: DiagnosticSession; onExit: () => void; signal: AbortSignal;
}) {
  const [lines, setLines] = useState<string[]>([]);
  const [failure, setFailure] = useState('');
  const [working, setWorking] = useState('');
  const active = useRef<AbortController | null>(null);
  const close = () => { active.current?.abort(); onExit(); };
  useEffect(() => {
    signal.addEventListener('abort', close, { once: true });
    return () => { active.current?.abort(); signal.removeEventListener('abort', close); };
  }, [signal]);
  useInput((_input, key) => { if (key.escape) close(); });
  async function submit(input: string) {
    const question = input.trim();
    if (['exit', 'quit', '/exit', '/quit'].includes(question)) return close();
    if (!question || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const refresh = question === '/rescan';
    setFailure('');
    setWorking(refresh ? 'Rescanning…' : 'Reading the retained report…');
    try {
      let answer: string;
      if (refresh) {
        await session.tool(true).execute({}, { signal: controller.signal });
        answer = formatTextOutput(session.report);
      } else {
        answer = await session.ask(question, controller.signal);
      }
      if (!controller.signal.aborted) setLines(old => [...old, question, answer].slice(-12));
    } catch (error) {
      if (!controller.signal.aborted) setFailure('Request failed: ' + (error instanceof Error ? error.message : 'provider unavailable') + '. You can ask again.');
    } finally { active.current = null; setWorking(''); }
  }
  return <Box flexDirection="column">
    <Text>Report v{session.version}  ·  Ask a question  ·  /rescan  ·  Esc Close</Text>
    {lines.map((line, i) => <Text key={i}>{line}</Text>)}
    {failure && <Text color="yellow">{failure}</Text>}
    {working && <Text>{working}</Text>}
    <Composer onSubmit={submit} commands={[{ command: '/rescan', description: 'Refresh the report' }, { command: '/exit', description: 'Exit' }, { command: '/quit', description: 'Exit' }]} disabled={Boolean(working)} />
  </Box>;
}

export const DiagnosticFollowUp = withScreenRecovery('report questions', DiagnosticFollowUpView);

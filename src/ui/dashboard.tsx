import { ScreenTitle, Shortcuts } from './components/ScreenChrome';
import { withScreenRecovery } from './components/ScreenBoundary';
import React, {useEffect, useState, useRef} from 'react';
import {render, Box, Text, useApp, useInput} from 'ink';
import TextInput from 'ink-text-input';
import chalk from 'chalk';
import {createServer, ServerOptions} from '../server/server';

type LogEntry = {
  timestamp: string;
  method: string;
  path: string;
  status: number;
  responseTimeMs: number;
};

const formatMs = (ms: number) => `${ms}ms`;

const RequestRow: React.FC<{entry: LogEntry}> = ({entry}) => (
  <Box>
    <Text color="gray">{new Date(entry.timestamp).toLocaleTimeString()} </Text>
    <Text>{chalk.bold(entry.method)}</Text>
    <Text> {entry.path} </Text>
    <Text>{entry.status}</Text>
    <Text color="gray"> {formatMs(entry.responseTimeMs)}</Text>
  </Box>
);

const Dashboard: React.FC<{initialOptions: ServerOptions}> = ({initialOptions}) => {
  const {exit} = useApp();
  const [running, setRunning] = useState(false);
  const [port, setPort] = useState<number>(initialOptions.port ?? 8080);
  const [portDraft, setPortDraft] = useState(String(port));
  const [editingPort, setEditingPort] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const starting = useRef(false);
  const serverRef = useRef<{ close: () => void; port: number } | null>(null);

  const maxLogs = 200;

  const pushLog = (entry: LogEntry) => {
    setLogs((prev) => {
      const next = [...prev, entry];
      if (next.length > maxLogs) next.splice(0, next.length - maxLogs);
      return next;
    });
  };

  const startServer = async (listenPort = port) => {
    if (starting.current || serverRef.current) return;
    starting.current = true;
    setError('');
    try {
      const srv = await createServer({
        port: listenPort,
        backend: initialOptions.backend,
        filter: initialOptions.filter,
        onRequest: (info) => {
          pushLog(info as LogEntry);
        },
      });
      if (!mounted.current) { srv.close(); return; }
      serverRef.current = srv;
      setPort(srv.port);
      setRunning(true);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      setError(code === 'EADDRINUSE' ? 'Port already in use. Press p to choose another port, then s to start.'
        : 'Could not start the server. Check the port and listen permissions, then press s.');
    } finally {
      starting.current = false;
    }
  };

  const stopServer = async () => {
    try {
      serverRef.current?.close();
    } catch {
      setError('Could not stop the server. Press s to retry.');
      return false;
    }
    serverRef.current = null;
    setRunning(false);
    return true;
  };

  const restartServer = async (listenPort = port) => {
    if (await stopServer()) await startServer(listenPort);
  };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; serverRef.current?.close(); };
  }, []);

  useInput((input, key) => {
    if (editingPort) {
      if (key.escape) { setEditingPort(false); setError(''); }
      return;
    }
    if (input === 's') {
      if (running) stopServer(); else startServer();
    }
    if (input === 'r') {
      restartServer();
    }
    if (input === 'c') {
      setLogs([]);
    }
    if (input === 'p') {
      setPortDraft(String(port));
      setEditingPort(true);
    }
    if (input.toLowerCase() === 'q') {
      // ensure server closed
      stopServer();
      exit();
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <ScreenTitle title="Serve" context={`localhost:${port}`} />
      <Text color={running ? 'green' : 'yellow'}>{running ? 'Running' : 'Stopped'}</Text>
      {error && <Text color="yellow">{error}</Text>}
      {editingPort ? (
        <Box marginTop={1}>
          <Text>New port: </Text>
          <TextInput
            value={portDraft}
            onChange={setPortDraft}
            onSubmit={async value => {
              const next = Number(value);
              if (!/^\d+$/.test(value) || next > 65535) { setError('Enter a port from 0 to 65535, or Esc to cancel.'); return; }
              setEditingPort(false);
              setError('');
              if (running) await restartServer(next);
              else setPort(next);
            }}
          />
        </Box>
      ) : null}

      <Box marginTop={1} flexDirection="column">
        <Text bold>Recent requests</Text>
        <Box flexDirection="column" marginTop={1}>
          {logs.slice(-8).reverse().map((l, i) => (
            <RequestRow key={`${l.timestamp}-${i}`} entry={l} />
          ))}
          {logs.length === 0 && <Text color="gray">No requests yet.</Text>}
        </Box>
      </Box>
      <Shortcuts items={editingPort ? ['Enter Apply', 'Esc Cancel'] : [
        running ? 's Stop' : 's Start', 'r Restart', 'p Port', 'c Clear logs', 'q Quit',
      ]} />
    </Box>
  );
};

const ServeDashboard = withScreenRecovery('the server dashboard', Dashboard);

export function runDashboard(initialOptions: ServerOptions) {
  const {waitUntilExit} = render(<ServeDashboard initialOptions={initialOptions} />);
  return waitUntilExit();
}

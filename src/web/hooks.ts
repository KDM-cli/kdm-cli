import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { createInitialCouncilState, councilEventReducer, type CouncilDashboardState } from '../ui/council-state';
import type { StreamMessage } from '../server/web-actions';
import { ApiError, getJson, postJson, stream } from './api';
import { parseRoute, type Route } from './model';

/** Result of a repeated read. The last good data stays available while a later read fails. */
export interface Polled<T> {
  data?: T;
  error?: ApiError;
}

/**
 * Reads a path now and again after each pause. Reads never overlap, and stop while the tab is hidden.
 * Pass no path to stop reading.
 */
export function usePoll<T>(path: string | undefined, seconds: number): Polled<T> & { refresh: () => void } {
  const [state, setState] = useState<Polled<T>>({});
  const [round, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      timer = undefined;
      const next = await getJson<T>(path, abort.signal).then(data => ({ data }), (error: ApiError) => ({ error }));
      if (abort.signal.aborted) return;
      setState(previous => ({ data: previous.data, ...next }));
      // A refused token stays refused. Only a new link helps, and that reloads the page.
      if ('error' in next && next.error.status === 401) return;
      timer = setTimeout(tick, seconds * 1000);
    };
    const tick = () => { if (!document.hidden) void read(); };
    const resume = () => {
      if (document.hidden || timer === undefined) return;
      clearTimeout(timer);
      void read();
    };
    void read();
    document.addEventListener('visibilitychange', resume);
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [path, seconds, round]);
  return { ...state, refresh };
}

/** Follows the page named in the address bar. */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const update = () => setRoute(parseRoute(location.hash));
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return route;
}

/** Sends one change at a time and keeps its failure for the form that sent it. */
export function useAction() {
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  /** Returns the answer, or nothing if KDM refused. */
  const send = useCallback(async <T>(path: string, body: object): Promise<T | undefined> => {
    setState({ busy: true });
    try {
      const answer = await postJson<T>(path, body);
      setState({ busy: false });
      return answer;
    } catch (error) {
      setState({ busy: false, error: (error as Error).message });
      return undefined;
    }
  }, []);
  return { ...state, send };
}

type Report = Extract<StreamMessage, { type: 'result' }>;

/** State of the current or last scan. A fix ends with a scan, so it uses the same state. */
export interface Scan {
  status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  message: string;
  /** Whether a fix is or was being applied. It cannot be cancelled. */
  applying?: boolean;
  report?: Report;
  council?: CouncilDashboardState;
}

type ScanAction = StreamMessage | { type: 'start'; applying: boolean } | { type: 'cancelled' } | { type: 'closed' };

/** Applies one message from the scan to its state. */
export function scanReducer(scan: Scan, action: ScanAction): Scan {
  const { applying } = scan;
  switch (action.type) {
    case 'start': return { status: 'running', message: 'Starting…', applying: action.applying };
    case 'progress': return { ...scan, message: action.message };
    case 'council': return { ...scan, council: councilEventReducer(scan.council ?? createInitialCouncilState(), action.event) };
    case 'result': return { status: 'done', message: '', report: action };
    case 'error': return { status: 'failed', message: action.message, applying };
    case 'cancelled': return { status: 'cancelled', message: '' };
    // The connection can end without a report, for example when KDM is stopped.
    case 'closed': return scan.status === 'running' ? { status: 'failed', message: 'KDM stopped before the scan finished.', applying } : scan;
    default: return scan;
  }
}

/** Runs one scan or fix at a time. Kept above the pages, so changing page does not cancel it. */
export function useScan() {
  const [scan, dispatch] = useReducer(scanReducer, { status: 'idle', message: '' });
  const active = useRef<AbortController>(undefined);
  const latest = useRef('');
  const locked = useRef(false);
  const start = useCallback(async (path: string, body: object, applying: boolean) => {
    active.current?.abort();
    const abort = active.current = new AbortController();
    const send = (action: ScanAction) => { if (active.current === abort && !abort.signal.aborted) dispatch(action); };
    locked.current = applying;
    send({ type: 'start', applying });
    try {
      for await (const message of stream(path, body, abort.signal)) send(message);
      send({ type: 'closed' });
    } catch (error) {
      send({ type: 'error', message: error instanceof ApiError ? error.message : 'The connection to KDM was lost.' });
    }
    if (active.current === abort) locked.current = false;
  }, []);
  /** Scans again. A fix that is being applied keeps the page until its outcome is known. */
  const run = useCallback((options: object) => {
    if (locked.current) return;
    latest.current = JSON.stringify(options);
    void start('/api/analyze', options, false);
  }, [start]);
  const cancel = useCallback(() => {
    if (locked.current) return;
    active.current?.abort();
    dispatch({ type: 'cancelled' });
  }, []);
  /** Runs a scan opened by a link. Going back to that link keeps the report instead of scanning again. */
  const runOnce = useCallback((options: object) => {
    if (latest.current !== JSON.stringify(options)) run(options);
  }, [run]);
  /** Applies a reviewed fix, then shows the report of the scan that follows it. */
  const apply = useCallback((approval: { fixId: string; reviewId: string }) => {
    if (!locked.current) void start('/api/fix/apply', approval, true);
  }, [start]);
  return { scan, run, runOnce, cancel, apply };
}

/** One entry in a Copilot chat. */
export interface ChatEntry { from: 'user' | 'copilot' | 'failure'; text: string; diff?: string }

/** A Copilot chat. Its subject is the part of the address that names a workload or report. */
export interface Chat { subject: string; id?: string; entries: ChatEntry[]; working?: string }

/** Settings that a chat keeps from its first question on. */
export interface ChatStart { backend?: string; anonymize?: boolean; target?: object; scanId?: string }

/** Applies one message from Copilot to the chat. */
export function chatReducer(chat: Chat, message: StreamMessage): Chat {
  switch (message.type) {
    case 'chat': return { ...chat, id: message.chatId };
    case 'progress': return { ...chat, working: message.message };
    case 'answer': return { ...chat, working: undefined, entries: [...chat.entries, { from: 'copilot', text: message.text, diff: message.diff }] };
    case 'error': return { ...chat, working: undefined, entries: [...chat.entries, { from: 'failure', text: message.message }] };
    default: return chat;
  }
}

/** Runs the Copilot chat. Kept above the pages, so changing page does not lose it. */
export function useCopilot() {
  const [backend, setBackend] = useState('');
  const [anonymize, setAnonymize] = useState(true);
  const [chat, setChat] = useState<Chat>({ subject: '', entries: [] });
  const active = useRef<AbortController>(undefined);
  const stop = useCallback(() => {
    active.current?.abort();
    active.current = undefined;
    setChat(current => ({ ...current, working: undefined }));
  }, []);
  const reset = useCallback((subject: string) => {
    active.current?.abort();
    active.current = undefined;
    setChat({ subject, entries: [] });
  }, []);
  /** Adds an answer that needs no server, such as the list of commands. */
  const note = useCallback((prompt: string, text: string) => setChat(current => ({
    ...current, entries: [...current.entries, { from: 'user', text: prompt }, { from: 'copilot', text }],
  })), []);
  const ask = useCallback(async (prompt: string, chatId: string | undefined, start: ChatStart) => {
    if (active.current) return;
    const abort = active.current = new AbortController();
    const receive = (message: StreamMessage) => { if (active.current === abort) setChat(current => chatReducer(current, message)); };
    setChat(current => ({ ...current, working: 'Starting', entries: [...current.entries, { from: 'user', text: prompt }] }));
    try {
      let answered = false;
      for await (const message of stream('/api/copilot', chatId ? { prompt, chatId } : { prompt, start }, abort.signal)) {
        answered ||= message.type === 'answer' || message.type === 'error';
        receive(message);
      }
      if (!answered) receive({ type: 'error', message: 'KDM stopped before it answered.' });
    } catch (error) {
      receive({ type: 'error', message: error instanceof ApiError ? error.message : 'The connection to KDM was lost.' });
    }
    if (active.current === abort) active.current = undefined;
  }, []);
  return { chat, ask, stop, reset, note, backend, setBackend, anonymize, setAnonymize };
}

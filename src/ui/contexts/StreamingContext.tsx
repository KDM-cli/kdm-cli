import React, { createContext, useContext, useReducer, useMemo, useRef, type FC, type ReactNode } from 'react';
import type { NDJSONEvent, SubagentProgress } from '../../agent/types.js';
import { translateNDJSONToSubagentProgress } from '../../agent/event-translator.js';

export type { SubagentProgress } from '../../agent/types.js';

export interface ActiveToolCall {
  id: string;
  agentName: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'success' | 'error';
  startTime: number;
  durationMs?: number;
  output?: string;
}

export interface StreamingState {
  subagents: Record<string, SubagentProgress>;
  subagentOrder: string[];
  streamingThoughts: Record<string, string>;
  activeTools: ActiveToolCall[];
  isStreaming: boolean;
  streamError: string | null;
}

export interface StreamingActions {
  updateSubagentProgress: (progress: SubagentProgress) => void;
  appendSubagentProgress: (progress: SubagentProgress) => void;
  appendThought: (agentName: string, chunk: string) => void;
  setThought: (agentName: string, thought: string) => void;
  setStreamingThought: (thought: string) => void;
  startToolCall: (params: {
    agentName: string;
    toolName: string;
    args: Record<string, unknown>;
  }) => string;
  finishToolCall: (params: {
    id?: string;
    agentName?: string;
    toolName: string;
    status: 'success' | 'error';
    output?: string;
    durationMs?: number;
  }) => void;
  setActiveTool: (tool: ActiveToolCall | null) => void;
  clearStream: () => void;
  clearStreaming: () => void;
  setStreaming: (isStreaming: boolean) => void;
  setStreamError: (error: string | null) => void;
  processNDJSON: (event: NDJSONEvent) => void;
}

export interface StreamingContextValue extends StreamingActions {
  state: StreamingState;
  actions: StreamingActions;
  subagents: SubagentProgress[];
  subagentsMap: Record<string, SubagentProgress>;
  subagentOrder: string[];
  activeThought: string;
  streamingThoughts: Record<string, string>;
  activeTool: ActiveToolCall | null;
  activeTools: ActiveToolCall[];
  isStreaming: boolean;
  streamError: string | null;
}

type FinishToolPayload = {
  id?: string;
  agentName?: string;
  toolName: string;
  status: 'success' | 'error';
  output?: string;
  durationMs?: number;
  finishedAt: number;
};

type StreamingAction =
  | { type: 'UPDATE_SUBAGENT_PROGRESS'; payload: SubagentProgress }
  | { type: 'APPEND_THOUGHT'; payload: { agentName: string; chunk: string } }
  | { type: 'SET_THOUGHT'; payload: { agentName: string; thought: string } }
  | { type: 'SET_GLOBAL_THOUGHT'; payload: string }
  | { type: 'START_TOOL_CALL'; payload: ActiveToolCall }
  | { type: 'FINISH_TOOL_CALL'; payload: FinishToolPayload }
  | { type: 'SET_ACTIVE_TOOL'; payload: ActiveToolCall | null }
  | { type: 'CLEAR_STREAM' }
  | { type: 'SET_STREAMING'; payload: boolean }
  | { type: 'SET_STREAM_ERROR'; payload: string | null };

const initialStreamingState: StreamingState = {
  subagents: {},
  subagentOrder: [],
  streamingThoughts: {},
  activeTools: [],
  isStreaming: false,
  streamError: null,
};

function shouldPreserveToolArgs(prev: SubagentProgress | undefined, next: SubagentProgress): boolean {
  if (!next.toolCall || !prev?.toolCall) return false;
  if (next.toolCall.status === 'running') return false;
  return prev.toolCall.name === next.toolCall.name;
}

function mergeToolCallArgs(prev: SubagentProgress | undefined, next: SubagentProgress): SubagentProgress {
  if (!shouldPreserveToolArgs(prev, next)) return next;
  const nextTool = next.toolCall!;
  if (Object.keys(nextTool.args).length > 0) return next;
  return { ...next, toolCall: { ...nextTool, args: prev!.toolCall!.args } };
}

function applySubagentUpdate(state: StreamingState, progress: SubagentProgress): StreamingState {
  const order = state.subagentOrder.includes(progress.agentName)
    ? state.subagentOrder
    : [...state.subagentOrder, progress.agentName];
  const existing = state.subagents[progress.agentName];
  const merged = mergeToolCallArgs(existing, progress);
  const currentThoughts = state.streamingThoughts[progress.agentName] || '';
  const updatedThoughts = progress.thought !== undefined ? progress.thought : currentThoughts;

  return {
    ...state,
    subagents: { ...state.subagents, [progress.agentName]: { ...existing, ...merged } },
    subagentOrder: order,
    streamingThoughts: { ...state.streamingThoughts, [progress.agentName]: updatedThoughts },
    isStreaming: progress.state === 'running' ? true : state.isStreaming,
  };
}

function reduceAgentProgress(state: StreamingState, action: StreamingAction): StreamingState | undefined {
  if (action.type === 'UPDATE_SUBAGENT_PROGRESS') {
    return applySubagentUpdate(state, action.payload);
  }
  if (action.type === 'APPEND_THOUGHT') {
    const { agentName, chunk } = action.payload;
    const existing = state.streamingThoughts[agentName] || '';
    return { ...state, streamingThoughts: { ...state.streamingThoughts, [agentName]: existing + chunk } };
  }
  if (action.type === 'SET_THOUGHT') {
    const { agentName, thought } = action.payload;
    return { ...state, streamingThoughts: { ...state.streamingThoughts, [agentName]: thought } };
  }
  if (action.type === 'SET_GLOBAL_THOUGHT') {
    return { ...state, streamingThoughts: { ...state.streamingThoughts, _global: action.payload } };
  }
  return undefined;
}

function isAnyAgentToolMatch(tool: ActiveToolCall, payload: FinishToolPayload): boolean {
  if (tool.toolName !== payload.toolName) return false;
  return !payload.agentName || tool.agentName === payload.agentName;
}

function isRunningToolMatch(tool: ActiveToolCall, payload: FinishToolPayload): boolean {
  return tool.status === 'running' && isAnyAgentToolMatch(tool, payload);
}

function findLastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let idx = items.length - 1; idx >= 0; idx--) {
    if (predicate(items[idx])) return idx;
  }
  return -1;
}

function findToolCallIndex(tools: ActiveToolCall[], payload: FinishToolPayload): number {
  if (payload.id) {
    return tools.findIndex((t) => t.id === payload.id);
  }
  const runningIdx = findLastIndex(tools, (t) => isRunningToolMatch(t, payload));
  if (runningIdx >= 0) return runningIdx;
  return findLastIndex(tools, (t) => isAnyAgentToolMatch(t, payload));
}

function applyFinishToolCall(tools: ActiveToolCall[], payload: FinishToolPayload): ActiveToolCall[] {
  const targetIdx = findToolCallIndex(tools, payload);
  if (targetIdx < 0) return tools;
  return tools.map((tool, idx) =>
    idx === targetIdx
      ? {
          ...tool,
          status: payload.status,
          output: payload.output,
          durationMs: payload.durationMs ?? (payload.finishedAt - tool.startTime),
        }
      : tool
  );
}

function reduceActiveTools(state: StreamingState, action: StreamingAction): StreamingState | undefined {
  if (action.type === 'START_TOOL_CALL') {
    return {
      ...state,
      activeTools: [...state.activeTools.filter((t) => t.id !== action.payload.id), action.payload],
    };
  }
  if (action.type === 'FINISH_TOOL_CALL') {
    return { ...state, activeTools: applyFinishToolCall(state.activeTools, action.payload) };
  }
  if (action.type === 'SET_ACTIVE_TOOL') {
    const payload = action.payload;
    if (!payload) return { ...state, activeTools: [] };
    return { ...state, activeTools: [...state.activeTools.filter((t) => t.id !== payload.id), payload] };
  }
  return undefined;
}

function streamingReducer(state: StreamingState, action: StreamingAction): StreamingState {
  const updated = reduceAgentProgress(state, action) ?? reduceActiveTools(state, action);
  if (updated) return updated;
  if (action.type === 'CLEAR_STREAM') return initialStreamingState;
  if (action.type === 'SET_STREAMING') return { ...state, isStreaming: action.payload };
  if (action.type === 'SET_STREAM_ERROR') return { ...state, streamError: action.payload, isStreaming: false };
  return state;
}

export const StreamingContext = createContext<StreamingContextValue | null>(null);

function recordCouncilProgress(
  event: NDJSONEvent,
  dispatch: React.Dispatch<StreamingAction>,
  nextId: () => string
) {
  const progress = translateNDJSONToSubagentProgress(event);
  if (!progress) return;
  dispatch({ type: 'UPDATE_SUBAGENT_PROGRESS', payload: progress });
  if (event.event === 'agent_tool_call') {
    dispatch({
      type: 'START_TOOL_CALL',
      payload: {
        id: nextId(),
        agentName: event.role,
        toolName: event.tool,
        args: event.args,
        status: 'running',
        startTime: Date.now(),
      },
    });
  }
  if (event.event === 'agent_tool_result') {
    dispatch({
      type: 'FINISH_TOOL_CALL',
      payload: {
        agentName: event.role,
        toolName: event.tool,
        status: 'success',
        durationMs: event.durationMs,
        output: progress.toolCall?.output,
        finishedAt: Date.now(),
      },
    });
  }
}

export interface StreamingProviderProps {
  children: ReactNode;
  initialState?: Partial<StreamingState>;
}

export const StreamingProvider: FC<StreamingProviderProps> = ({ children, initialState }) => {
  const [state, dispatch] = useReducer(streamingReducer, {
    ...initialStreamingState,
    ...initialState,
  });
  const idCounter = useRef(0);

  const actions = useMemo<StreamingActions>(() => {
    const nextToolId = (prefix: string) => `${prefix}-${Date.now()}-${++idCounter.current}`;
    return {
      updateSubagentProgress: (progress) => dispatch({ type: 'UPDATE_SUBAGENT_PROGRESS', payload: progress }),
      appendSubagentProgress: (progress) => dispatch({ type: 'UPDATE_SUBAGENT_PROGRESS', payload: progress }),
      appendThought: (agentName, chunk) => dispatch({ type: 'APPEND_THOUGHT', payload: { agentName, chunk } }),
      setThought: (agentName, thought) => dispatch({ type: 'SET_THOUGHT', payload: { agentName, thought } }),
      setStreamingThought: (thought) => dispatch({ type: 'SET_GLOBAL_THOUGHT', payload: thought }),
      startToolCall: ({ agentName, toolName, args }) => {
        const id = nextToolId('tool');
        dispatch({
          type: 'START_TOOL_CALL',
          payload: { id, agentName, toolName, args, status: 'running', startTime: Date.now() },
        });
        return id;
      },
      finishToolCall: (params) =>
        dispatch({ type: 'FINISH_TOOL_CALL', payload: { ...params, finishedAt: Date.now() } }),
      setActiveTool: (tool) => dispatch({ type: 'SET_ACTIVE_TOOL', payload: tool }),
      clearStream: () => dispatch({ type: 'CLEAR_STREAM' }),
      clearStreaming: () => dispatch({ type: 'CLEAR_STREAM' }),
      setStreaming: (isStreaming) => dispatch({ type: 'SET_STREAMING', payload: isStreaming }),
      setStreamError: (error) => dispatch({ type: 'SET_STREAM_ERROR', payload: error }),
      processNDJSON: (event) => recordCouncilProgress(event, dispatch, () => nextToolId('ndjson')),
    };
  }, []);

  const contextValue = useMemo<StreamingContextValue>(() => {
    const subagentsList = state.subagentOrder.map((name) => state.subagents[name]);
    const lastAgent = state.subagentOrder[state.subagentOrder.length - 1];
    const activeThought = state.streamingThoughts._global || (lastAgent ? state.streamingThoughts[lastAgent] || '' : '');
    const activeTool = state.activeTools.length > 0 ? state.activeTools[state.activeTools.length - 1] : null;

    return {
      state,
      actions,
      subagents: subagentsList,
      subagentsMap: state.subagents,
      subagentOrder: state.subagentOrder,
      activeThought,
      streamingThoughts: state.streamingThoughts,
      activeTool,
      activeTools: state.activeTools,
      isStreaming: state.isStreaming,
      streamError: state.streamError,
      ...actions,
    };
  }, [state, actions]);

  return <StreamingContext.Provider value={contextValue}>{children}</StreamingContext.Provider>;
};

export function useStreaming(): StreamingContextValue {
  const ctx = useContext(StreamingContext);
  if (!ctx) {
    throw new Error('useStreaming must be used within a StreamingProvider');
  }
  return ctx;
}

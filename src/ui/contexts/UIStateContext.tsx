import React, { createContext, useContext, useReducer, useMemo, useRef, type FC, type ReactNode } from 'react';

export type ActiveDialog = 'none' | 'confirmation' | 'help' | 'settings' | 'dialog';

export type FocusedComponent =
  | 'composer'
  | 'confirmationQueue'
  | 'subagentProgress'
  | 'dashboard'
  | 'dialog';

export interface ConfirmationRequest {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  diff?: string;
  riskLevel: 'low' | 'medium' | 'high';
  prompt: string;
  timestamp?: number;
}

export type ConfirmationDecision = 'ALLOW' | 'DENY' | 'EDIT';

export interface UIState {
  activeDialog: ActiveDialog;
  confirmationQueue: ConfirmationRequest[];
  expandedCards: Record<string, boolean>;
  focusedComponent: FocusedComponent;
  activeTab: number;
  terminalDimensions: {
    columns: number;
    rows: number;
  };
}

export interface UIStateActions {
  setActiveDialog: (dialog: ActiveDialog) => void;
  closeDialog: () => void;
  enqueueConfirmation: (request: ConfirmationRequest) => void;
  resolveConfirmation: (id: string, decision: ConfirmationDecision) => void;
  toggleCardExpansion: (cardId: string) => void;
  setCardExpanded: (cardId: string, expanded: boolean) => void;
  expandAllCards: () => void;
  collapseAllCards: () => void;
  setFocusedComponent: (component: FocusedComponent) => void;
  setActiveTab: (tab: number) => void;
  setTerminalDimensions: (dims: { columns: number; rows: number }) => void;
  openConfirmation: (req: ConfirmationRequest) => void;
  closeConfirmation: () => void;
  toggleHelp: () => void;
}

export interface UIStateContextValue {
  state: UIState;
  actions: UIStateActions;
  activeDialog: ActiveDialog;
  confirmationQueue: ConfirmationRequest[];
  expandedCards: Record<string, boolean>;
  focusedComponent: FocusedComponent;
  activeTab: number;
  terminalDimensions: { columns: number; rows: number };
  activeConfirmation: ConfirmationRequest | null;
  isHelpOpen: boolean;
  setActiveDialog: (dialog: ActiveDialog) => void;
  closeDialog: () => void;
  enqueueConfirmation: (request: ConfirmationRequest) => void;
  resolveConfirmation: (id: string, decision: ConfirmationDecision) => void;
  toggleCardExpansion: (cardId: string) => void;
  setCardExpanded: (cardId: string, expanded: boolean) => void;
  expandAllCards: () => void;
  collapseAllCards: () => void;
  setFocusedComponent: (component: FocusedComponent) => void;
  setActiveTab: (tab: number) => void;
  setTerminalDimensions: (dims: { columns: number; rows: number }) => void;
  openConfirmation: (req: ConfirmationRequest) => void;
  closeConfirmation: () => void;
  toggleHelp: () => void;
}

type UIStateAction =
  | { type: 'SET_ACTIVE_DIALOG'; payload: ActiveDialog }
  | { type: 'CLOSE_DIALOG' }
  | { type: 'ENQUEUE_CONFIRMATION'; payload: ConfirmationRequest }
  | { type: 'RESOLVE_CONFIRMATION'; payload: { id: string; decision: ConfirmationDecision } }
  | { type: 'TOGGLE_CARD_EXPANSION'; payload: string }
  | { type: 'SET_CARD_EXPANDED'; payload: { cardId: string; expanded: boolean } }
  | { type: 'EXPAND_ALL_CARDS' }
  | { type: 'COLLAPSE_ALL_CARDS' }
  | { type: 'SET_FOCUSED_COMPONENT'; payload: FocusedComponent }
  | { type: 'SET_ACTIVE_TAB'; payload: number }
  | { type: 'SET_TERMINAL_DIMENSIONS'; payload: { columns: number; rows: number } };

const initialUIState: UIState = {
  activeDialog: 'none',
  confirmationQueue: [],
  expandedCards: {},
  focusedComponent: 'composer',
  activeTab: 1,
  terminalDimensions: {
    columns: typeof process !== 'undefined' && process.stdout?.columns ? process.stdout.columns : 120,
    rows: typeof process !== 'undefined' && process.stdout?.rows ? process.stdout.rows : 40,
  },
};

function reduceEnqueueConfirmation(state: UIState, request: ConfirmationRequest): UIState {
  const exists = state.confirmationQueue.some((r) => r.id === request.id);
  const queue = exists ? state.confirmationQueue : [...state.confirmationQueue, request];
  return {
    ...state,
    confirmationQueue: queue,
    activeDialog: 'confirmation',
    focusedComponent: 'confirmationQueue',
  };
}

function reduceResolveConfirmation({ state, id }: { state: UIState; id: string }): UIState {
  const remaining = state.confirmationQueue.filter((r) => r.id !== id);
  const stillHasPending = remaining.length > 0;
  return {
    ...state,
    confirmationQueue: remaining,
    activeDialog: stillHasPending ? 'confirmation' : 'none',
    focusedComponent: stillHasPending ? 'confirmationQueue' : 'composer',
  };
}

function reduceSetActiveDialog({ state, payload }: { state: UIState; payload: ActiveDialog }): UIState {
  return {
    ...state,
    activeDialog: payload,
    focusedComponent: payload === 'none' ? 'composer' : 'dialog',
  };
}

function reduceCloseDialog({ state }: { state: UIState }): UIState {
  return {
    ...state,
    activeDialog: 'none',
    focusedComponent: state.confirmationQueue.length > 0 ? 'confirmationQueue' : 'composer',
  };
}

function reduceDialogs(state: UIState, action: UIStateAction): UIState | undefined {
  if (action.type === 'SET_ACTIVE_DIALOG') {
    return reduceSetActiveDialog({ state, payload: action.payload });
  }
  if (action.type === 'CLOSE_DIALOG') {
    return reduceCloseDialog({ state });
  }
  if (action.type === 'ENQUEUE_CONFIRMATION') {
    return reduceEnqueueConfirmation(state, action.payload);
  }
  if (action.type === 'RESOLVE_CONFIRMATION') {
    return reduceResolveConfirmation({ state, id: action.payload.id });
  }
  return undefined;
}

function expandAllCardMap({ expandedCards }: { expandedCards: Record<string, boolean> }): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const key of Object.keys(expandedCards)) next[key] = true;
  return next;
}

function reduceCardExpansion(state: UIState, action: UIStateAction): UIState | undefined {
  switch (action.type) {
    case 'TOGGLE_CARD_EXPANSION':
      return {
        ...state,
        expandedCards: { ...state.expandedCards, [action.payload]: !state.expandedCards[action.payload] },
      };
    case 'SET_CARD_EXPANDED':
      return {
        ...state,
        expandedCards: { ...state.expandedCards, [action.payload.cardId]: action.payload.expanded },
      };
    case 'EXPAND_ALL_CARDS':
      return { ...state, expandedCards: expandAllCardMap({ expandedCards: state.expandedCards }) };
    case 'COLLAPSE_ALL_CARDS':
      return { ...state, expandedCards: {} };
    default:
      return undefined;
  }
}

function uiStateReducer(state: UIState, action: UIStateAction): UIState {
  const updated = reduceDialogs(state, action) ?? reduceCardExpansion(state, action);
  if (updated) return updated;
  if (action.type === 'SET_FOCUSED_COMPONENT') return { ...state, focusedComponent: action.payload };
  if (action.type === 'SET_ACTIVE_TAB') return { ...state, activeTab: action.payload };
  if (action.type === 'SET_TERMINAL_DIMENSIONS') return { ...state, terminalDimensions: action.payload };
  return state;
}

export const UIStateContext = createContext<UIStateContextValue | null>(null);

export interface UIStateProviderProps {
  children: ReactNode;
  initialState?: Partial<UIState>;
  onDecision?: (id: string, decision: ConfirmationDecision) => void;
}

function createPendingRefs(initialState?: Partial<UIState>) {
  const initialQueue = initialState?.confirmationQueue ?? [];
  return {
    ids: new Set(initialQueue.map((r) => r.id)),
    queue: [...initialQueue],
  };
}

function enqueuePendingTracking(ctx: {
  pendingIdsRef: React.MutableRefObject<Set<string>>;
  pendingQueueRef: React.MutableRefObject<ConfirmationRequest[]>;
  request: ConfirmationRequest;
  dispatch: React.Dispatch<UIStateAction>;
}) {
  if (!ctx.pendingIdsRef.current.has(ctx.request.id)) {
    ctx.pendingIdsRef.current.add(ctx.request.id);
    ctx.pendingQueueRef.current = [...ctx.pendingQueueRef.current, ctx.request];
  }
  ctx.dispatch({ type: 'ENQUEUE_CONFIRMATION', payload: ctx.request });
}

function resolvePendingTracking(ctx: {
  pendingIdsRef: React.MutableRefObject<Set<string>>;
  pendingQueueRef: React.MutableRefObject<ConfirmationRequest[]>;
  onDecisionRef: React.MutableRefObject<((id: string, decision: ConfirmationDecision) => void) | undefined>;
  id: string;
  decision: ConfirmationDecision;
  dispatch: React.Dispatch<UIStateAction>;
}) {
  if (ctx.pendingIdsRef.current.has(ctx.id)) {
    ctx.pendingIdsRef.current.delete(ctx.id);
    ctx.pendingQueueRef.current = ctx.pendingQueueRef.current.filter((r) => r.id !== ctx.id);
    ctx.onDecisionRef.current?.(ctx.id, ctx.decision);
  }
  ctx.dispatch({ type: 'RESOLVE_CONFIRMATION', payload: { id: ctx.id, decision: ctx.decision } });
}

function buildUIContextValue(ctx: { state: UIState; actions: UIStateActions }): UIStateContextValue {
  const activeConfirmation = ctx.state.confirmationQueue.length > 0 ? ctx.state.confirmationQueue[0] : null;
  return {
    state: ctx.state,
    actions: ctx.actions,
    activeDialog: ctx.state.activeDialog,
    confirmationQueue: ctx.state.confirmationQueue,
    expandedCards: ctx.state.expandedCards,
    focusedComponent: ctx.state.focusedComponent,
    activeTab: ctx.state.activeTab,
    terminalDimensions: ctx.state.terminalDimensions,
    activeConfirmation,
    isHelpOpen: ctx.state.activeDialog === 'help',
    ...ctx.actions,
  };
}

export const UIStateProvider: FC<UIStateProviderProps> = ({
  children,
  initialState,
  onDecision,
}) => {
  const [state, dispatch] = useReducer(uiStateReducer, {
    ...initialUIState,
    ...initialState,
  });

  // Track pending confirmation IDs synchronously so repeated calls in one render tick publish at most once.
  const initialRefs = useMemo(() => createPendingRefs(initialState), []);
  const pendingIdsRef = useRef<Set<string>>(initialRefs.ids);
  const pendingQueueRef = useRef<ConfirmationRequest[]>(initialRefs.queue);
  const onDecisionRef = useRef(onDecision);
  onDecisionRef.current = onDecision;

  const actions = useMemo<UIStateActions>(() => {
    const enqueue = (request: ConfirmationRequest) =>
      enqueuePendingTracking({ pendingIdsRef, pendingQueueRef, request, dispatch });

    const resolve = (id: string, decision: ConfirmationDecision) =>
      resolvePendingTracking({ pendingIdsRef, pendingQueueRef, onDecisionRef, id, decision, dispatch });

    return {
      setActiveDialog: (dialog) => dispatch({ type: 'SET_ACTIVE_DIALOG', payload: dialog }),
      closeDialog: () => dispatch({ type: 'CLOSE_DIALOG' }),
      enqueueConfirmation: enqueue,
      resolveConfirmation: resolve,
      toggleCardExpansion: (cardId) => dispatch({ type: 'TOGGLE_CARD_EXPANSION', payload: cardId }),
      setCardExpanded: (cardId, expanded) => dispatch({ type: 'SET_CARD_EXPANDED', payload: { cardId, expanded } }),
      expandAllCards: () => dispatch({ type: 'EXPAND_ALL_CARDS' }),
      collapseAllCards: () => dispatch({ type: 'COLLAPSE_ALL_CARDS' }),
      setFocusedComponent: (component) => dispatch({ type: 'SET_FOCUSED_COMPONENT', payload: component }),
      setActiveTab: (tab) => dispatch({ type: 'SET_ACTIVE_TAB', payload: tab }),
      setTerminalDimensions: (dims) => dispatch({ type: 'SET_TERMINAL_DIMENSIONS', payload: dims }),
      openConfirmation: enqueue,
      closeConfirmation: () => {
        const current = pendingQueueRef.current[0];
        if (current) resolve(current.id, 'DENY');
        else dispatch({ type: 'CLOSE_DIALOG' });
      },
      toggleHelp: () =>
        dispatch({
          type: 'SET_ACTIVE_DIALOG',
          payload: state.activeDialog === 'help' ? 'none' : 'help',
        }),
    };
  }, [state.activeDialog]);

  const contextValue = useMemo<UIStateContextValue>(
    () => buildUIContextValue({ state, actions }),
    [state, actions]
  );

  return <UIStateContext.Provider value={contextValue}>{children}</UIStateContext.Provider>;
};

export function useUIState(): UIStateContextValue {
  const ctx = useContext(UIStateContext);
  if (!ctx) {
    throw new Error('useUIState must be used within a UIStateProvider');
  }
  return ctx;
}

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

function reduceResolveConfirmation(state: UIState, id: string): UIState {
  const remaining = state.confirmationQueue.filter((r) => r.id !== id);
  const stillHasPending = remaining.length > 0;
  return {
    ...state,
    confirmationQueue: remaining,
    activeDialog: stillHasPending ? 'confirmation' : 'none',
    focusedComponent: stillHasPending ? 'confirmationQueue' : 'composer',
  };
}

function reduceDialogs(state: UIState, action: UIStateAction): UIState | undefined {
  if (action.type === 'SET_ACTIVE_DIALOG') {
    return {
      ...state,
      activeDialog: action.payload,
      focusedComponent: action.payload === 'none' ? 'composer' : 'dialog',
    };
  }
  if (action.type === 'CLOSE_DIALOG') {
    return {
      ...state,
      activeDialog: 'none',
      focusedComponent: state.confirmationQueue.length > 0 ? 'confirmationQueue' : 'composer',
    };
  }
  if (action.type === 'ENQUEUE_CONFIRMATION') {
    return reduceEnqueueConfirmation(state, action.payload);
  }
  if (action.type === 'RESOLVE_CONFIRMATION') {
    return reduceResolveConfirmation(state, action.payload.id);
  }
  return undefined;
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
    case 'EXPAND_ALL_CARDS': {
      const next: Record<string, boolean> = {};
      for (const key of Object.keys(state.expandedCards)) next[key] = true;
      return { ...state, expandedCards: next };
    }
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
  const pendingIdsRef = useRef<Set<string>>(
    new Set((initialState?.confirmationQueue ?? []).map((r) => r.id))
  );
  const pendingQueueRef = useRef<ConfirmationRequest[]>([...(initialState?.confirmationQueue ?? [])]);
  const onDecisionRef = useRef(onDecision);
  onDecisionRef.current = onDecision;

  const actions = useMemo<UIStateActions>(() => {
    const enqueue = (request: ConfirmationRequest) => {
      if (!pendingIdsRef.current.has(request.id)) {
        pendingIdsRef.current.add(request.id);
        pendingQueueRef.current = [...pendingQueueRef.current, request];
      }
      dispatch({ type: 'ENQUEUE_CONFIRMATION', payload: request });
    };

    const resolve = (id: string, decision: ConfirmationDecision) => {
      if (pendingIdsRef.current.has(id)) {
        pendingIdsRef.current.delete(id);
        pendingQueueRef.current = pendingQueueRef.current.filter((r) => r.id !== id);
        onDecisionRef.current?.(id, decision);
      }
      dispatch({ type: 'RESOLVE_CONFIRMATION', payload: { id, decision } });
    };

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
        if (current) {
          resolve(current.id, 'DENY');
        } else {
          dispatch({ type: 'CLOSE_DIALOG' });
        }
      },
      toggleHelp: () =>
        dispatch({
          type: 'SET_ACTIVE_DIALOG',
          payload: state.activeDialog === 'help' ? 'none' : 'help',
        }),
    };
  }, [state.activeDialog]);

  const contextValue = useMemo<UIStateContextValue>(() => {
    const activeConfirmation = state.confirmationQueue.length > 0 ? state.confirmationQueue[0] : null;
    return {
      state,
      actions,
      activeDialog: state.activeDialog,
      confirmationQueue: state.confirmationQueue,
      expandedCards: state.expandedCards,
      focusedComponent: state.focusedComponent,
      activeTab: state.activeTab,
      terminalDimensions: state.terminalDimensions,
      activeConfirmation,
      isHelpOpen: state.activeDialog === 'help',
      ...actions,
    };
  }, [state, actions]);

  return <UIStateContext.Provider value={contextValue}>{children}</UIStateContext.Provider>;
};

export function useUIState(): UIStateContextValue {
  const ctx = useContext(UIStateContext);
  if (!ctx) {
    throw new Error('useUIState must be used within a UIStateProvider');
  }
  return ctx;
}

import React from 'react';
import { Box, Text, useApp, useInput, useStdin } from 'ink';
import { KeyHint } from './KeyHint';

interface BoundaryProps {
  title: string;
  onBack?: () => void;
  onExit?: () => void;
  children: React.ReactNode;
}

function Recovery({ title, retry, onBack, onExit }: Omit<BoundaryProps, 'children'> & { retry: () => void }) {
  const { exit } = useApp();
  const { isRawModeSupported } = useStdin();
  React.useEffect(() => {
    if (!isRawModeSupported) exit(new Error('Dashboard recovery requires an interactive terminal.'));
  }, [exit, isRawModeSupported]);
  useInput((input, key) => {
    if (input === 'r') retry();
    else if (key.escape && onBack) onBack();
    else if (input === 'q' || key.escape) { onExit?.(); exit(); }
  }, { isActive: isRawModeSupported });
  if (!isRawModeSupported) return null;
  return <Box flexDirection="column" paddingX={1}>
    <Text color="yellow">Could not display {title}.</Text>
    <KeyHint keys={[{ key: 'r', label: 'Reopen screen' }, ...(onBack ? [{ key: 'Esc', label: 'Back' }] : []), { key: 'q', label: 'Quit' }]} />
  </Box>;
}

/** Unmount a broken view and let the operator explicitly reopen it. */
export class ScreenBoundary extends React.Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <Recovery {...this.props} retry={() => this.setState({ failed: false })} />;
    return this.props.children;
  }
}

export function withScreenRecovery<P extends object>(title: string, View: React.ComponentType<P>) {
  return function Screen(props: P) {
    const navigation = props as { onBack?: () => void; onExit?: () => void };
    return <ScreenBoundary title={title} onBack={navigation.onBack} onExit={navigation.onExit}><View {...props} /></ScreenBoundary>;
  };
}

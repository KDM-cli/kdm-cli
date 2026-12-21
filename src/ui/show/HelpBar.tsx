import React from 'react';
import { Shortcuts } from '../components/ScreenChrome';

export function HelpBar({ searching, filtered }: { searching: boolean; filtered: boolean }) {
  if (searching) return <Shortcuts items={['Enter Apply', 'Esc Close']} />;
  return <Shortcuts items={[
    'Tab Switch', '↑↓ Select', 'Enter Details', '/ Search', 'r Refresh',
    filtered ? 'Esc Clear filter' : 'Esc Back', 'q Quit',
  ]} />;
}

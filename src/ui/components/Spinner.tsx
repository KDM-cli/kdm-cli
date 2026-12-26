// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add spinner`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to render as text, so it can sit inside a line and take its color.
import React, { useEffect, useState } from 'react';
import { Text } from 'ink';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export const Spinner: React.FC<{ label?: string; interval?: number }> = ({ label, interval = 80 }) => {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame(prev => (prev + 1) % FRAMES.length), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return <Text>{FRAMES[frame]}{label && ` ${label}`}</Text>;
};

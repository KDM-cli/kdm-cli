// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add confirm`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to use KDM's terminal colors.
import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';

export interface ConfirmProps {
  message: string;
  /** The answer that Enter gives. No unless set. */
  defaultValue?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const Confirm: React.FC<ConfirmProps> = ({ message, defaultValue = false, onConfirm, onCancel }) => {
  const [answered, setAnswered] = useState(false);

  useInput((input, key) => {
    if (key.ctrl || key.meta && !key.escape) return;
    const answer = input.toLowerCase();
    const yes = answer === 'y' || (key.return && defaultValue);
    if (!yes && answer !== 'n' && !key.escape && !key.return) return;
    setAnswered(true);
    if (yes) onConfirm();
    else onCancel();
  }, { isActive: !answered });

  return (
    <Box gap={1}>
      <Text color="cyan">?</Text>
      <Text bold color="yellow">{message}</Text>
      <Text dimColor>{defaultValue ? '(Y/n)' : '(y/N)'}</Text>
    </Box>
  );
};

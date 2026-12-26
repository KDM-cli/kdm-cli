// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add sparkline`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to scale from zero and to draw only real samples.
import React from 'react';
import { Text } from 'ink';

const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

/** Draws the newest `width` samples. One sample is not a trend, so it draws nothing. */
export const Sparkline: React.FC<{ data: number[]; width?: number }> = ({ data, width = 20 }) => {
  const points = data.slice(-width);
  if (points.length < 2) return null;
  // Scaling from the lowest sample would make small changes on an idle machine look like spikes.
  const max = Math.max(...points) || 1;
  return <Text color="cyan">{points.map(value => BLOCKS[Math.round(Math.max(0, value) / max * 7)]).join('')}</Text>;
};

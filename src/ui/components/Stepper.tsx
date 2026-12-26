// From InkUI (https://github.com/kamlesh723/InkUI), added with `npx @inkui-cli/inkui add stepper`.
// MIT License, Copyright (c) 2024 Kamlesh Yadav. Adapted to use KDM's terminal colors.
import React from 'react';
import { Box, Text } from 'ink';

export interface Step {
  key: string;
  title: string;
  description?: string;
  optional?: boolean;
}

export interface StepperProps {
  steps: Step[];
  currentStep: string;
  orientation?: 'horizontal' | 'vertical';
  showNumbers?: boolean;
  completedSteps?: string[];
  errorSteps?: string[];
}

export const Stepper: React.FC<StepperProps> = ({
  steps,
  currentStep,
  orientation = 'horizontal',
  showNumbers = false,
  completedSteps = [],
  errorSteps = [],
}) => {
  const getIndicator = (step: Step) => {
    if (errorSteps.includes(step.key)) return { char: '✕', color: 'red' };
    if (completedSteps.includes(step.key)) return { char: '✓', color: 'green' };
    if (step.key === currentStep) return { char: '●', color: 'cyan' };
    return { char: '○', color: 'gray' };
  };

  if (orientation === 'vertical') {
    return (
      <Box flexDirection="column">
        {steps.map((step, i) => {
          const { char, color } = getIndicator(step);
          const isCurrent = step.key === currentStep;
          const connector = completedSteps.includes(step.key) ? 'green' : 'gray';

          return (
            <Box key={step.key} flexDirection="column">
              <Box flexDirection="row" gap={1}>
                {showNumbers && <Text dimColor>{i + 1}.</Text>}
                <Text color={color}>{char}</Text>
                <Text bold={isCurrent} dimColor={!isCurrent}>
                  {step.title}
                  {step.optional && <Text dimColor> (optional)</Text>}
                </Text>
              </Box>
              {step.description && (
                <Box marginLeft={2}>
                  <Text dimColor>│ {step.description}</Text>
                </Box>
              )}
              {i < steps.length - 1 && (
                <Box marginLeft={2}>
                  <Text color={connector}>│</Text>
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
    );
  }

  // Horizontal
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" alignItems="center">
        {steps.map((step, i) => {
          const { char, color } = getIndicator(step);
          const isCurrent = step.key === currentStep;
          const connectorColor = completedSteps.includes(step.key) ? 'green' : 'gray';

          return (
            <React.Fragment key={step.key}>
              {showNumbers && <Text dimColor>{i + 1}.</Text>}
              <Text color={color}>{char}</Text>
              <Text dimColor={!isCurrent} bold={isCurrent}>
                {' '}{step.title}{step.optional ? ' (opt)' : ''}
              </Text>
              {i < steps.length - 1 && (
                <Text color={connectorColor}>{'  ──  '}</Text>
              )}
            </React.Fragment>
          );
        })}
      </Box>
      <Box flexDirection="row">
        {steps.map((step, i) => (
          <React.Fragment key={step.key}>
            {step.description && (
              <Text dimColor>
                {'  '}{step.description}
                {i < steps.length - 1 ? '  ' : ''}
              </Text>
            )}
          </React.Fragment>
        ))}
      </Box>
    </Box>
  );
};

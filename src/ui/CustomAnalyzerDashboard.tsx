import { KeyHint } from './components/KeyHint';
import { ScreenTitle, Shortcuts } from './components/ScreenChrome';
import { listStart } from './list-window';
import { withScreenRecovery } from './components/ScreenBoundary';
import React, { useState } from 'react';
import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import TextInput from 'ink-text-input';
import type { CustomAnalyzerConfig } from '../analyzers/custom';
import { registry } from '../analyzers';

type WizardStep = 1 | 2 | 3;
type AnalyzerType = 'command' | 'url';

export interface CustomAnalyzerDashboardProps {
  analyzers: CustomAnalyzerConfig[];
  onAdd: (config: CustomAnalyzerConfig) => void;
  onRemove: (name: string) => void;
  onBack?: () => void;
  onExit?: () => void;
}

export const isValidUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

const CustomAnalyzerDashboardView: React.FC<CustomAnalyzerDashboardProps> = ({
  analyzers,
  onAdd,
  onRemove,
  onBack,
  onExit,
}) => {
  const { rows } = useWindowSize();
  const pageSize = Math.max(1, rows - 10);
  const { exit } = useApp();

  const handleExit = () => {
    onExit?.();
    exit();
  };
  const handleBack = () => onBack ? onBack() : exit();
  const [rules, setRules] = useState(analyzers);
  const [selected, setSelected] = useState(0);
  const [step, setStep] = useState<WizardStep | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<AnalyzerType>('command');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null);

  const start = listStart(selected, rules.length, pageSize);
  const cancelWizard = () => {
    setStep(null);
    setName('');
    setValue('');
    setType('command');
    setError('');
  };

  const submitStep = (input: string) => {
    const trimmed = input.trim();
    if (step === 1) {
      if (!trimmed) {
        setError('Rule name is required.');
        return;
      }
      if (rules.some((analyzer) => analyzer.name === trimmed)) {
        setError(`Rule "${trimmed}" already exists.`);
        return;
      }
      if (registry.isBuiltIn(trimmed)) {
        setError(`Rule name "${trimmed}" conflicts with a built-in analyzer.`);
        return;
      }
      setName(trimmed);
      setError('');
      setStep(2);
      return;
    }
    if (step === 2) {
      setError('');
      setStep(3);
      return;
    }
    if (!trimmed) {
      setError(`${type === 'command' ? 'Command' : 'Webhook URL'} is required.`);
      return;
    }
    if (type === 'url' && !isValidUrl(trimmed)) {
      setError('Webhook URL must be a valid HTTP or HTTPS URL.');
      return;
    }
    const config = type === 'command' ? { name, command: trimmed } : { name, url: trimmed };
    try { onAdd(config); } catch {
      setError('Could not save the rule. Check configuration permissions and retry.');
      return;
    }
    setRules((current) => [...current, config]);
    cancelWizard();
  };

  useInput((input, key) => {
    if (pendingRemoval) {
      if (input.toLowerCase() === 'y') {
        const removedName = pendingRemoval;
        try { onRemove(removedName); } catch {
          setError('Could not remove the rule. Check configuration permissions and retry.');
          setPendingRemoval(null);
          return;
        }
        setError('');
        setRules((current) => current.filter((rule) => rule.name !== removedName));
        setSelected((current) => Math.min(current, Math.max(0, rules.length - 2)));
        setPendingRemoval(null);
      } else if (input.toLowerCase() === 'n' || key.escape) {
        setPendingRemoval(null);
      }
      return;
    }
    if (key.escape) {
      if (step !== null) cancelWizard();
      else handleBack();
      return;
    }
    if (input.toLowerCase() === 'b' && step === null) {
      handleBack();
      return;
    }
    if ((input.toLowerCase() === 'q' || (key.ctrl && input === 'c')) && step === null) {
      handleExit();
      return;
    }
    if (step !== null) {
      if (step === 2 && (key.upArrow || key.downArrow)) {
        setType((current) => (current === 'command' ? 'url' : 'command'));
      } else if (step === 2 && key.return) {
        setError('');
        setStep(3);
      }
      return;
    }
    if (key.upArrow && rules.length > 0) {
      setSelected((current) => (current - 1 + rules.length) % rules.length);
    } else if (key.downArrow && rules.length > 0) {
      setSelected((current) => (current + 1) % rules.length);
    } else if (input.toLowerCase() === 'a') {
      setStep(1);
      setError('');
    } else if (input.toLowerCase() === 'd' || key.delete) {
      const analyzer = rules[selected];
      if (analyzer) {
        setPendingRemoval(analyzer.name);
      }
    } else if (input.toLowerCase() === 'q') {
      handleExit();
    }
  });

  if (step !== null) {
    return (
      <Box borderStyle="round" flexDirection="column" paddingX={1}>
        <Text bold>Add Custom Analyzer</Text>
        <Text>Step {step}/3</Text>
        {step === 1 ? (
          <>
            <Text>Rule name:</Text>
            <TextInput value={name} onChange={setName} onSubmit={submitStep} />
          </>
        ) : step === 2 ? (
          <>
            <Text>Type (use ↑/↓, then Enter):</Text>
            <Text color={type === 'command' ? 'cyan' : undefined}>
              {type === 'command' ? '> ' : '  '}Command
            </Text>
            <Text color={type === 'url' ? 'cyan' : undefined}>
              {type === 'url' ? '> ' : '  '}Webhook
            </Text>
            <KeyHint keys={[{ key: 'Enter', label: 'Next' }, { key: 'Esc', label: 'Cancel' }]} />
          </>
        ) : (
          <>
            <Text>{type === 'command' ? 'Command:' : 'Webhook URL:'}</Text>
            <TextInput value={value} onChange={setValue} onSubmit={submitStep} />
          </>
        )}
        {error ? <Text color="red">{error}</Text> : null}
        {step !== 2 ? <KeyHint keys={[{ key: 'Enter', label: 'Next' }, { key: 'Esc', label: 'Cancel' }]} /> : null}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" padding={1}>
      <ScreenTitle title="Custom Analyzers" context={`${rules.length} ${rules.length === 1 ? 'rule' : 'rules'}`} />
      {rules.length > 0 && <Text dimColor>  Name                 Type       Command / URL</Text>}
      {rules.length === 0 ? (
        <Text dimColor>No custom analyzers configured.</Text>
      ) : (
        rules.slice(start, start + pageSize).map((analyzer, index) => {
          const analyzerType = analyzer.command ? 'Command' : 'Webhook';
          const detail = analyzer.command ?? analyzer.url ?? '';
          return (
            <Text key={analyzer.name} wrap="truncate-end" color={start + index === selected ? 'cyan' : undefined}>
              {start + index === selected ? '> ' : '  '}
              {analyzer.name.padEnd(20).slice(0, 20)} {analyzerType.padEnd(10)} {detail}
            </Text>
          );
        })
      )}
      {error && <Text color="yellow">{error}</Text>}
      {pendingRemoval ? (
        <Text color="yellow">Remove &quot;{pendingRemoval}&quot;? [y/N]</Text>
      ) : (
        <Shortcuts items={['a Add rule', ...(rules.length ? ['d Remove'] : []), 'Esc Back', 'q Quit']} />
      )}
    </Box>
  );
};

export const CustomAnalyzerDashboard = withScreenRecovery('custom analyzers', CustomAnalyzerDashboardView);

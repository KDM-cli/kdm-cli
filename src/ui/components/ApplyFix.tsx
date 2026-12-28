import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import TextInput from 'ink-text-input';
import { applyFix, FIX_TIMEOUT_MS, loadFix, type AppliedFix, type Fix, type FixRequest, type FixReview } from '../../remediation/fix';
import { fixMessage } from '../../remediation/workload-fix';
import { Spinner } from './Spinner';
import { KeyHint } from './KeyHint';
import { Stepper } from './Stepper';

const steps = [
  { key: 'check', title: 'Check' }, { key: 'change', title: 'Change' }, { key: 'review', title: 'Review' },
  { key: 'apply', title: 'Apply' }, { key: 'verify', title: 'Verify' },
];

/** The full row needs 62 columns plus the dashboard's padding. Narrow terminals get the position instead. */
function FixSteps({ current, failed }: { current: string; failed: boolean }) {
  const { columns } = useWindowSize();
  const index = steps.findIndex(step => step.key === current);
  if (columns < 70) {
    return <Text color={failed ? 'red' : 'cyan'}>Step {index + 1} of {steps.length} · {steps[index].title}</Text>;
  }
  return <Stepper steps={steps} currentStep={current} completedSteps={steps.slice(0, index).map(step => step.key)}
    errorSteps={failed ? [current] : []} />;
}

interface Props extends FixRequest {
  close: () => void;
  finish: (applied: AppliedFix) => void;
}

export function ApplyFix(props: Props) {
  const { options, cause, failure, close, finish } = props;
  const [draft, setDraft] = useState<Fix>();
  const [value, setValue] = useState('');
  const [review, setReview] = useState<FixReview>();
  const [busy, setBusy] = useState('Checking live resource and owner…');
  const [error, setError] = useState('');
  const [step, setStep] = useState('check');
  const locked = useRef(false);
  const [session] = useState(() => new AbortController());
  useEffect(() => {
    const signal = AbortSignal.any([session.signal, AbortSignal.timeout(FIX_TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]);
    loadFix(props, signal).then(result => {
      setDraft(result);
      setValue(result.suggested);
      setStep('change');
    }).catch(e => setError(fixMessage(e))).finally(() => setBusy(''));
    return () => session.abort();
  }, []);

  async function preview(input: string) {
    if (!draft || locked.current) return;
    locked.current = true;
    setError('');
    setStep('review');
    setBusy('Checking the patch with Kubernetes (dry run)…');
    try {
      setReview(await draft.preview(draft.secret ? input : input.trim()));
    } catch (e) {
      setStep('change');
      setError(fixMessage(e));
    } finally {
      setBusy('');
      locked.current = false;
    }
  }

  useInput((input, key) => {
    if (locked.current) return;
    if (key.escape || (review && input === 'n')) return close();
    if (!review || !draft || key.ctrl || key.meta || input !== 'y') return;
    locked.current = true;
    setStep('apply');
    setBusy('Rechecking resource identity…');
    void applyFix(draft, review.input, (message, stage) => {
      setBusy(message);
      setStep(stage);
    }).then(finish);
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color="cyan">Apply fix</Text>
      <FixSteps current={step} failed={Boolean(error)} />
      <Text>{draft?.summary ?? cause?.summary ?? failure.text}</Text>
      {draft && <>
        <Text>Context <Text bold>{draft.context}</Text>{draft.target.namespace && <> · Namespace <Text bold>{draft.target.namespace}</Text></>}</Text>
        <Text>Target <Text bold>{draft.target.kind}/{draft.target.name}</Text>{draft.container && ' · Container ' + draft.container}</Text>
        <Text color="yellow">{draft.warning}</Text>
        {draft.history && <Text bold color="red">{draft.history}</Text>}
        <Text dimColor>{draft.note}</Text>
        {!review && draft.likely && <Text>Likely cause <Text bold color="magenta">{draft.likely.title}</Text> ({Math.round(draft.likely.confidence * 100)}% sure, from the log). {draft.likely.hint}</Text>}
        {!review && Boolean(draft.logs?.length) && <Box flexDirection="column">
          <Text bold>Last log lines before the crash</Text>
          {draft.logs!.map((line, i) => <Text key={i} wrap="truncate-end">  {line}</Text>)}
        </Box>}
      </>}
      {error && <Text color="red">{error}</Text>}
      {busy ? <Text color="cyan"><Spinner /> {busy}</Text> : review ? <>
        <Text color="green">Server dry run passed</Text>
        <Text>PATCH {review.field}  {review.old ?? '(unset)'} → <Text bold>{review.value}</Text></Text>
        <Text bold color={review.destructive ? 'red' : 'yellow'}>{review.destructive ? 'Delete and recreate this Pod?' : 'Apply this change to the live cluster?'}</Text>
        <KeyHint keys={[{ key: 'y', label: 'Apply' }, { key: 'n/Esc', label: 'Cancel' }]} />
      </> : draft ? <>
        <Text>Current value  {draft.current}</Text>
        <Text>{draft.prompt}</Text>
        <Box><Text color="cyan">› </Text><TextInput value={value} onChange={setValue} onSubmit={preview} mask={draft.secret ? '*' : undefined} /></Box>
        <KeyHint keys={[{ key: 'Enter', label: 'Review patch' }, { key: 'Esc', label: 'Cancel' }]} />
      </> : <KeyHint keys={[{ key: 'Esc', label: 'Back' }]} />}
    </Box>
  );
}

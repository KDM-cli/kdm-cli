import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import TextInput from 'ink-text-input';
import type { AnalysisOptions, AnalysisOutput } from '../../analysis/types';
import type { PodCause } from '../../analysis/pod-cause';
import { applyAndVerify, fixMessage, prepareFix, previewFix, type FixDraft } from '../../remediation/workload-fix';
import { InkSpinner } from './InkSpinner';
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

interface Props {
  output: AnalysisOutput;
  options: AnalysisOptions;
  cause: PodCause;
  close: () => void;
  finish: (verified: boolean, message: string, target: FixDraft['target']) => void;
}

export function ApplyFix({ output, options, cause, close, finish }: Props) {
  const [draft, setDraft] = useState<FixDraft>();
  const [value, setValue] = useState('');
  const [review, setReview] = useState<Awaited<ReturnType<typeof previewFix>>>();
  const [busy, setBusy] = useState('Checking live resource and owner…');
  const [error, setError] = useState('');
  const [step, setStep] = useState('check');
  const locked = useRef(false);
  const [session] = useState(() => new AbortController());
  useEffect(() => {
    const signal = AbortSignal.any([session.signal, AbortSignal.timeout(300000), ...(options.signal ? [options.signal] : [])]);
    prepareFix(output, options, cause, signal).then(result => {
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
      setReview(await previewFix(draft, input.trim()));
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
    applyAndVerify(draft, review.input, (message, stage) => {
      setBusy(message);
      setStep(stage);
    }).then(verified => {
      const target = draft.target.kind + '/' + draft.target.name;
      finish(verified, verified ? 'Resolved · ' + target + ' is ready and passed the rescan.'
        : 'Patch accepted · ' + target + ' has not passed verification. Check the refreshed findings.', draft.target);
    }).catch(e => finish(false, 'Resolution unverified. ' + fixMessage(e), draft.target));
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color="cyan">Apply fix</Text>
      <FixSteps current={step} failed={Boolean(error)} />
      <Text>{cause.summary}</Text>
      {draft && <>
        <Text>Context <Text bold>{draft.session.context}</Text> · Namespace <Text bold>{draft.target.namespace}</Text></Text>
        <Text>Target <Text bold>{draft.target.kind}/{draft.target.name}</Text> · Container {cause.container}</Text>
        <Text color="yellow">{draft.target.kind === 'Pod' ? 'Changing the image restarts this container.'
          : 'This updates the Pod template for all replicas and can trigger a rollout.'}</Text>
        {cause.fault === 'memory' && <Text dimColor>Suggested limit is twice the current limit. Check capacity and usage before applying.</Text>}
        {cause.fault === 'image' && <Text dimColor>Use a trusted image. A registry access failure may need credentials instead.</Text>}
        {cause.fault === 'readiness' && <Text dimColor>Confirm the app serves this health endpoint before changing the probe.</Text>}
      </>}
      {error && <Text color="red">{error}</Text>}
      {busy ? <Text color="cyan"><InkSpinner /> {busy}</Text> : review ? <>
        <Text color="green">Server dry run passed</Text>
        <Text>PATCH {review.field}  {review.old ?? '(unset)'} → <Text bold>{review.value}</Text></Text>
        <Text bold color="yellow">Apply this change to the live cluster?</Text>
        <KeyHint keys={[{ key: 'y', label: 'Apply' }, { key: 'n/Esc', label: 'Cancel' }]} />
      </> : draft ? <>
        <Text>Current value  {draft.current}</Text>
        <Text>{draft.prompt}</Text>
        <Box><Text color="cyan">› </Text><TextInput value={value} onChange={setValue} onSubmit={preview} /></Box>
        <KeyHint keys={[{ key: 'Enter', label: 'Review patch' }, { key: 'Esc', label: 'Cancel' }]} />
      </> : <KeyHint keys={[{ key: 'Esc', label: 'Back' }]} />}
    </Box>
  );
}

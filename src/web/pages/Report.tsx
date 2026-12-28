import { useState } from 'react';
import type { AnalyzerResult, Failure } from '../../analyzers/types';
import type { AnalysisOutput } from '../../analysis/types';
import type { ConsensusDiagnosis } from '../../agent/types';
import { findingCommands, type DiagnosticStep } from '../../analysis/finding-commands';
import { relatedSymptoms } from '../../analysis/workloads';
import type { Scan } from '../hooks';
import { count, linkTo, plain } from '../model';
import { Notice, Prose } from '../parts';
import { Fix, type Approval } from './Fix';

const SEVERITY = { info: 'Info', warning: 'Warning', error: 'Error', critical: 'Critical' };

/** A command to run in a terminal. KDM only shows it. */
function Command({ step }: { step: DiagnosticStep }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(step.command).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, () => {});
  return (
    <li>
      <p>{step.action}. <span className="quiet">{step.verify}</span></p>
      <div className="command"><code>{step.command}</code><button type="button" className="small" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button></div>
    </li>
  );
}

/** Root cause and suggested solution from the multi-agent council or a local rule. */
const Diagnosis = ({ consensus: { rootCause, confidence, bestSolution } }: { consensus: ConsensusDiagnosis }) => (
  <>
    <Prose text={rootCause} />
    <p className="quiet">Confidence: {confidence}. Suggested change risk: {bestSolution.riskLevel}.</p>
    <h4>{bestSolution.actionTitle}</h4>
    <ol>{bestSolution.steps.map((step, index) => <li key={index}><Prose text={step} /></li>)}</ol>
    {bestSolution.commandToRun && <><p className="quiet">Suggested command. Review it before you run it:</p><pre className="suggested">{bestSolution.commandToRun}</pre></>}
  </>
);

/** Explanation of one result, if one was requested. */
function Explanation({ row, tokens }: { row: AnalyzerResult; tokens: string }) {
  if (!row.consensus && !row.details) return null;
  return (
    <div className="explanation">
      <h3>Explanation</h3>
      {row.fallbackReason && <p className="quiet">{row.fallbackReason}</p>}
      {row.consensus ? <Diagnosis consensus={row.consensus} /> : <Prose text={plain(row.details!)} />}
      {tokens && <p className="quiet">{tokens}</p>}
    </div>
  );
}

/** One finding. A fix needs a finding that belongs to a live resource. */
const Finding = ({ failure, fix }: { failure: Failure; fix?: () => void }) => (
  <li className={'finding ' + (failure.severity ?? 'error')}>
    <div>
      <strong>{SEVERITY[failure.severity ?? 'error']}</strong> {failure.text}
      {failure.kubernetesDoc && <p className="quiet">{failure.kubernetesDoc}</p>}
    </div>
    {fix && failure.findingId && <button type="button" className="small" onClick={fix} aria-label={'Fix: ' + failure.text}>Fix</button>}
  </li>
);

/** Read-only checks for a result. Several findings often need the same command, so each is listed once. */
function checksFor(row: AnalyzerResult, output: AnalysisOutput): DiagnosticStep[] {
  // Name the scanned context, so a copied command cannot reach a different cluster.
  const kubecontext = output.scope?.runtime === 'kubernetes' ? output.scope.context : undefined;
  const steps = row.errors.flatMap(failure => findingCommands(row, failure, { kubecontext }));
  return [...new Map(steps.map(step => [step.command, step])).values()];
}

/** One resource with its findings, explanation and next checks. */
function Result({ row, tokens, output, fix }: { row: AnalyzerResult; tokens: string; output: AnalysisOutput; fix: (finding: number) => void }) {
  const steps = checksFor(row, output);
  const related = relatedSymptoms(row, new Map(output.findings?.map(finding => [finding.id, finding])));
  return (
    <article className="result">
      <header>
        <h2>{row.kind}/{row.name}</h2>
        <span className="quiet">{[row.namespace, row.parentObject].filter(Boolean).join(' · ')}</span>
        {row.kind === 'Pod' && <a className="arrow" href={linkTo('logs', { kind: 'pod', name: row.name, namespace: row.namespace })}>Logs</a>}
      </header>
      <ul className="findings">{row.errors.map((failure, index) => <Finding key={index} failure={failure} fix={output.scope?.runtime === 'kubernetes' ? () => fix(index) : undefined} />)}</ul>
      {related.map(({ finding, text }) => <p key={finding.id} className="quiet">Related: {text}</p>)}
      <Explanation row={row} tokens={tokens} />
      {steps.length > 0 && <details><summary>Commands to check next</summary><ul className="commands">{steps.map(step => <Command key={step.command} step={step} />)}</ul></details>}
    </article>
  );
}

/** Says what the scan found without claiming more than it checked. */
export function reportTitle({ coverage, counts, problems, status }: AnalysisOutput): string {
  const found = count(problems, 'finding');
  if (coverage && coverage.status !== 'complete') return (coverage.status === 'failed' ? 'Scan failed' : 'Scan incomplete') + ', ' + found;
  if (counts?.suppressed && !problems) return 'All findings are suppressed';
  return status === 'OK' ? 'No problems detected' : found;
}

/** Saves the full report as a JSON file. */
function download(output: AnalysisOutput): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: 'kdm-report.json' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Where the scan looked. */
function scopeText({ scope, requestedFilters }: AnalysisOutput): string {
  const place = scope?.runtime === 'kubernetes' ? [scope.context, scope.namespace ?? 'all namespaces'] : [];
  return [...place, requestedFilters?.join(', ')].filter(Boolean).join(' · ');
}

/** The finished report. */
export function Report({ report: { output, tokens, scanId, outcome }, apply }: { report: NonNullable<Scan['report']>; apply: (approval: Approval) => void }) {
  const { explanation } = output;
  const [fixing, setFixing] = useState<{ result: number; finding: number }>();
  const unexplained = explanation && !['not_requested', 'completed'].includes(explanation.status) && output.problems > 0;
  return (
    <section className="report" aria-label="Report">
      {outcome && <Notice title={outcome.resolved ? 'Fixed' : 'Not confirmed'} urgent={!outcome.resolved}>{outcome.text}</Notice>}
      <header>
        <h2 className="title">{reportTitle(output)}</h2>
        <span className="toolbar">
          <a className="arrow" href={linkTo('copilot', { scan: scanId })}>Ask Copilot about this report</a>
          <button type="button" onClick={() => download(output)}>Download JSON</button>
        </span>
      </header>
      <p className="quiet">{scopeText(output)}</p>
      {output.errors.length > 0 && (
        <Notice title="Some checks could not run" urgent><ul>{output.errors.map((error, index) => <li key={index}>{plain(error)}</li>)}</ul></Notice>
      )}
      {unexplained && <Notice title={'Explanations: ' + explanation.status}>Findings below come from the scan itself and do not depend on AI.</Notice>}
      {output.results.map((row, index) => <Result key={index} row={row} tokens={tokens[index]} output={output} fix={finding => setFixing({ result: index, finding })} />)}
      {fixing && <Fix target={{ scanId, ...fixing }} close={() => setFixing(undefined)} apply={apply} />}
    </section>
  );
}

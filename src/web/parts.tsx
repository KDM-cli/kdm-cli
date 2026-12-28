import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from 'react';
import { analyzeLink, copilotLink, logsLink, type Tone, type Workload } from './model';

/** Status text with a coloured dot. The text carries the meaning, the colour only helps scanning. */
export const Status = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={'status ' + tone}>{children}</span>;

/** A message with an optional next step. */
export const Notice = ({ title, children, urgent = false }: { title: string; children?: ReactNode; urgent?: boolean }) => (
  <div className={urgent ? 'notice urgent' : 'notice'} role={urgent ? 'alert' : undefined}>
    <strong>{title}</strong>
    {children && <div>{children}</div>}
  </div>
);

/** A window over the page. Escape closes it unless it is busy. */
export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => { box.current?.showModal(); }, []);
  return <dialog ref={box} onClose={close} aria-labelledby={label}><h2 id={label}>{title}</h2>{children}</dialog>;
}

/** Asks the user to confirm a restart. Provided by the app, because the row can disappear once a Pod is deleted. */
export const RestartContext = createContext<(workload: Workload) => void>(() => {});

/** Links and actions for a workload. The analyzers only cover Kubernetes. */
export function WorkloadActions({ workload }: { workload: Workload }) {
  const restart = useContext(RestartContext);
  const { kind, name } = workload;
  const action = kind === 'pod' ? 'Delete' : 'Restart';
  return (
    <span className="actions">
      <a href={logsLink(workload)} aria-label={'Logs for ' + name}>Logs</a>
      {kind === 'pod' && <a href={analyzeLink(workload)} aria-label={'Analyze ' + name}>Analyze</a>}
      <a href={copilotLink(workload)} aria-label={'Ask Copilot about ' + name}>Copilot</a>
      <button type="button" className="link" onClick={() => restart(workload)} aria-label={action + ' ' + name}>{action}</button>
    </span>
  );
}

/** Recent values as a line. The current value is written next to it, so it is hidden from screen readers. */
export function Trend({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const top = Math.max(...values) || 1;
  const points = values.map((value, index) => (index / (values.length - 1)) * 100 + ',' + (23 - (value / top) * 21));
  return (
    <svg className="trend" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points.join(' ')} />
    </svg>
  );
}

/** Renders the bold and code marks that AI providers write. Everything else stays plain text. */
export const Prose = ({ text }: { text: string }) => (
  <div className="prose">
    {text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((part, index) => {
      if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
      if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
      return part;
    })}
  </div>
);

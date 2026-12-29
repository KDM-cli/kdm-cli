import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from 'react';
import { analyzeLink, copilotLink, logsLink, type Tone, type Workload } from './model';

const paths = {
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  workloads: 'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5',
  logs: 'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4',
  analyze: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5 M6 11h2l2-4 2 7 1-3h2',
  copilot: 'M10 4c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9Z M19 2v6 M16 5h6',
  settings: 'M10 2h4l.6 2.6 2.3 1.3 2.6-.7 2 3.5-1.9 1.9v2.8l1.9 1.9-2 3.5-2.6-.7-2.3 1.3L14 22h-4l-.6-2.6-2.3-1.3-2.6.7-2-3.5 1.9-1.9v-2.8L2.5 8.7l2-3.5 2.6.7 2.3-1.3z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  scan: 'M3 8V4h4 M17 4h4v4 M21 16v4h-4 M7 20H3v-4 M3 12h18',
  delete: 'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
  restart: 'M3 4v6h6 M3 10a9 9 0 1 1 2 8',
};

export const Icon = ({ name }: { name: keyof typeof paths }) => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
);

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
    <span className="resource-actions">
      <a href={logsLink(workload)} aria-label={'Logs for ' + name} title="Logs"><Icon name="logs" /><span>Logs</span></a>
      {kind === 'pod' && <a href={analyzeLink(workload)} aria-label={'Analyze ' + name} title="Analyze"><Icon name="analyze" /><span>Analyze</span></a>}
      <a href={copilotLink(workload)} aria-label={'Ask Copilot about ' + name} title="Ask Copilot"><Icon name="copilot" /><span>Copilot</span></a>
      <button type="button" title={action} onClick={() => restart(workload)} aria-label={action + ' ' + name}><Icon name={kind === 'pod' ? 'delete' : 'restart'} /><span>{action}</span></button>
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

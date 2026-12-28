import { useEffect, useState, type FormEvent } from 'react';
import type { WebOptions } from '../../server/web-data';
import type { CouncilDashboardState } from '../../ui/council-state';
import { usePoll, type Scan } from '../hooks';
import { Notice, Status } from '../parts';
import { linkTo, type Tone } from '../model';
import type { Approval } from './Fix';
import { Report } from './Report';

const COUNCIL = 'council';
const PROFILE_NAMES: Record<string, string> = {
  default: 'Basic (5 checks)', core: 'Core workloads', 'optional-crds': 'Optional cluster add-ons', integrations: 'KEDA, Kyverno, Prometheus',
};

/** Values of the Analyze form. */
export interface AnalyzeForm {
  target: string;
  namespace: string;
  selector: string;
  checks: string;
  explain: string;
  anonymize: boolean;
  fresh: boolean;
}

/** Splits "profile:core" or "filter:Pod" into the matching request option. */
function chosenChecks(checks: string): object {
  const [type, value] = checks.split(':');
  if (type === 'profile') return { profile: value };
  return type === 'filter' ? { filters: [value] } : {};
}

/** Turns the choice of explanation into request options. */
function chosenEngine(explain: string): object {
  if (!explain) return { explain: false, multiAgent: false };
  return explain === COUNCIL ? { explain: true, multiAgent: true } : { explain: true, multiAgent: false, backend: explain };
}

/** Builds the request for the server from the form. */
export function toRequest({ target, namespace, selector, checks, explain, anonymize, fresh }: AnalyzeForm): object {
  return {
    namespace: namespace.trim(),
    ...(target.trim() ? { targetResource: target.trim() } : chosenChecks(checks)),
    ...(selector.trim() && { labelSelector: selector.trim() }),
    ...chosenEngine(explain),
    ...(explain && { anonymize, noCache: fresh }),
  };
}

const AGENT_TONES: Record<string, Tone> = { pending: 'stopped', running: 'pending', completed: 'healthy', failed: 'failing' };

/** Live progress of each council agent. */
const Council = ({ council }: { council: CouncilDashboardState }) => (
  <ul className="council">
    {Object.values(council.agents).map(agent => (
      <li key={agent.role}><Status tone={AGENT_TONES[agent.status]}>{agent.name}</Status><p>{agent.message}</p></li>
    ))}
  </ul>
);

/** Progress, failure or result of the scan. */
function Outcome({ scan, apply }: { scan: Scan; apply: (approval: Approval) => void }) {
  if (scan.status === 'running') {
    return <section aria-live="polite" className="progress"><p><span className="spinner" aria-hidden="true" />{scan.message}</p>{scan.council && <Council council={scan.council} />}</section>;
  }
  if (scan.status === 'failed') return <Notice title={scan.applying ? 'The fix is not confirmed' : 'The scan failed'} urgent>{scan.message}</Notice>;
  if (scan.status === 'cancelled') return <p className="quiet" role="status">Scan cancelled.</p>;
  return scan.report ? <Report key={scan.report.scanId} report={scan.report} apply={apply} /> : null;
}

/** Choices for who explains the findings. Ollama runs locally and needs no saved provider. */
function engines({ providers }: WebOptions): [value: string, label: string][] {
  const saved = providers.map(({ name, model }): [string, string] => [name, name + (model ? ' (' + model + ')' : '')]);
  const ollama: [string, string][] = providers.some(({ name }) => name === 'ollama') ? [] : [['ollama', 'Ollama on this computer']];
  return [['', 'No AI, findings only'], ...saved, ...ollama, [COUNCIL, 'Multi-agent council (Ollama)']];
}

/** Starts and stops scans. */
interface Controls { run: (request: object) => void; runOnce: (request: object) => void; cancel: () => void }
interface FormProps extends Controls { options: WebOptions; query: URLSearchParams; scan: Scan }

/** Scan settings. A link from a workload fills in its name and starts the scan. */
function Form({ options, query, scan, run, runOnce, cancel }: FormProps) {
  const running = scan.status === 'running';
  const [form, setForm] = useState<AnalyzeForm>({
    target: query.get('target') ?? '', namespace: query.get('namespace') ?? options.namespace ?? '',
    selector: '', checks: '', explain: '', anonymize: true, fresh: false,
  });
  const set = (change: Partial<AnalyzeForm>) => setForm(current => ({ ...current, ...change }));
  useEffect(() => {
    if (query.get('target')) runOnce(toRequest(form));
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(toRequest(form));
  };
  return (
    <form className="panel" onSubmit={submit}>
      <div className="fields">
        <label>Resource<input value={form.target} onChange={event => set({ target: event.target.value })} placeholder="Everything, or deployment/checkout-api" autoCapitalize="off" spellCheck={false} /></label>
        <label>Namespace<input value={form.namespace} onChange={event => set({ namespace: event.target.value })} placeholder="All namespaces" autoCapitalize="off" spellCheck={false} /></label>
        <label>Checks<select value={form.checks} disabled={Boolean(form.target.trim())} onChange={event => set({ checks: event.target.value })}>
          <option value="">Saved filters</option>
          <optgroup label="Profiles">{options.profiles.map(name => <option key={name} value={'profile:' + name}>{PROFILE_NAMES[name] ?? name}</option>)}</optgroup>
          <optgroup label="One check">{options.filters.map(name => <option key={name} value={'filter:' + name}>{name}</option>)}</optgroup>
        </select></label>
        <label>Label selector<input value={form.selector} onChange={event => set({ selector: event.target.value })} placeholder="app=checkout" autoCapitalize="off" spellCheck={false} /></label>
        <label>Explain with<select value={form.explain} onChange={event => set({ explain: event.target.value })}>
          {engines(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
      {form.explain && (
        <div className="toolbar">
          <label className="check"><input type="checkbox" checked={form.anonymize} onChange={event => set({ anonymize: event.target.checked })} />Hide resource names from the AI</label>
          <label className="check"><input type="checkbox" checked={form.fresh} onChange={event => set({ fresh: event.target.checked })} />Ignore saved explanations</label>
        </div>
      )}
      {!options.providers.length && <p className="quiet">To use a cloud AI provider, <a href={linkTo('settings')}>add it in Settings</a>.</p>}
      <div className="toolbar">
        <button type="submit" className="primary" disabled={running}>Run scan</button>
        {running && !scan.applying && <button type="button" onClick={cancel}>Cancel</button>}
      </div>
    </form>
  );
}

interface Props extends Controls { query: URLSearchParams; scan: Scan; apply: (approval: Approval) => void }

/** Scans the cluster for problems and explains them. */
export function Analyze({ query, scan, apply, ...controls }: Props) {
  const { data: options, error } = usePoll<WebOptions>('/api/options', 60);
  return (
    <>
      <h1>Analyze</h1>
      {!options && error && <Notice title="Could not load the scan options" urgent>{error.message}</Notice>}
      {options && <Form key={query.toString()} options={options} query={query} scan={scan} {...controls} />}
      <Outcome scan={scan} apply={apply} />
    </>
  );
}

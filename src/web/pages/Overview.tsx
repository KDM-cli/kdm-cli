import { useEffect, useState } from 'react';
import type { WebStatus, WebUsage, WebWorkloads } from '../../server/web-data';
import { addSample, clusterCpu } from '../../ui/usage-history';
import { usePoll } from '../hooks';
import { linkTo, type Tone, type Workload } from '../model';
import { Icon, Notice, Status, Trend } from '../parts';
import { WorkloadTable } from './Workloads';

const TONES: [Tone, string][] = [['healthy', 'healthy'], ['pending', 'not ready'], ['failing', 'failing'], ['stopped', 'stopped']];
const SHOWN = 8;

/** Formats bytes the way Docker does. */
function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const unit = bytes > 0 ? Math.min(Math.floor(Math.log10(bytes) / 3), units.length - 1) : 0;
  return Number((bytes / 1000 ** unit).toFixed(1)) + ' ' + units[unit];
}

/** Share of workloads in each state, as one bar with its counts. */
function HealthBar({ workloads }: { workloads: Workload[] }) {
  const groups = TONES.map(([tone, label]) => ({ tone, label, total: workloads.filter(item => item.tone === tone).length }))
    .filter(group => group.total);
  if (!groups.length) return null;
  return (
    <>
      <div className="bar" aria-hidden="true">{groups.map(({ tone, total }) => <i key={tone} className={tone} style={{ flexGrow: total }} />)}</div>
      <p className="counts">{groups.map(({ tone, label, total }) => <Status key={tone} tone={tone}>{total} {label}</Status>)}</p>
    </>
  );
}

interface RuntimeProps {
  name: 'Kubernetes' | 'Docker';
  connected: boolean;
  error?: string;
  help: string;
  workloads: Workload[];
  usage?: { cpu: string; memory: string; limit?: string; note?: string } | null;
  trend: number[];
}

function RuntimeMark({ name }: Pick<RuntimeProps, 'name'>) {
  return name === 'Kubernetes' ? (
    <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24">
      <path fill="#326ce5" d="M12 0 21.4 4.5 24 14.8 17.3 23H6.7L0 14.8 2.6 4.5Z" />
      <g fill="none" stroke="white" strokeWidth="1.5">
        <circle cx="12" cy="12" r="6.5" />
        {Array.from({ length: 7 }, (_, i) => <path key={i} transform={`rotate(${i * 360 / 7} 12 12)`} d="M12 3v9" />)}
      </g>
      <circle cx="12" cy="12" r="1.5" fill="#326ce5" />
    </svg>
  ) : (
    <svg aria-hidden="true" width="28" height="24" viewBox="0 0 28 24" fill="#1475dc">
      <path d="M1 12h18c1 0 2-.3 2.7-.9-1-1.3-1.2-3.1-.5-4.7 1.9.9 2.8 2.1 3 3.6 1.3-.3 2.6-.1 3.8.5-.8 1.6-2.4 2.4-4.5 2.4C21.6 18.1 17 21 10 21c-5.4 0-8.7-3.4-9-9Z" />
      <path d="M2 8.5h3v2.8H2z M5.6 8.5h3v2.8h-3z M9.2 8.5h3v2.8h-3z M12.8 8.5h3v2.8h-3z M16.4 8.5h3v2.8h-3z M5.6 5h3v2.8h-3z M9.2 5h3v2.8h-3z M12.8 5h3v2.8h-3z M9.2 1.5h3v2.8h-3z" />
    </svg>
  );
}

/** Keep a failed list request distinct from an empty runtime. */
function Runtime({ name, connected, error, help, workloads, usage, trend }: RuntimeProps) {
  const pods = name === 'Kubernetes';
  const resource = pods ? 'Pods' : 'Containers';
  return (
    <section className="runtime">
      <header>
        <RuntimeMark name={name} />
        <h2>{name}</h2>
        <Status tone={connected ? 'healthy' : 'stopped'}>{connected ? 'Connected' : 'Not connected'}</Status>
      </header>
      {!connected ? <p className="quiet">{help}</p> : (
        <>
          <dl className="usage">
            <div>
              <dt>{resource}</dt>
              <dd>{error ? '—' : (
                <a href={linkTo('workloads', { show: pods ? 'pod' : 'container' })} aria-label={resource + ': ' + workloads.length}>
                  {workloads.length}
                </a>
              )}</dd>
            </div>
            <div>
              <dt>CPU{usage?.note}</dt>
              <dd>{usage?.cpu ?? '—'}<Trend values={trend} /></dd>
            </div>
            <div>
              <dt>Memory{usage?.note}</dt>
              <dd>{usage?.memory ?? '—'}{usage?.limit && <> <small>/ {usage.limit}</small></>}</dd>
            </div>
          </dl>
          {error ? <Notice title="Could not list workloads" urgent>{error}</Notice> : <HealthBar workloads={workloads} />}
        </>
      )}
    </section>
  );
}

/** Keeps a short CPU history while the page is open. */
function useCpuHistory(usage?: WebUsage) {
  const [history, setHistory] = useState<{ kubernetes: number[]; docker: number[] }>({ kubernetes: [], docker: [] });
  useEffect(() => {
    if (!usage) {
      setHistory({ kubernetes: [], docker: [] });
      return;
    }
    setHistory(past => ({
      kubernetes: addSample(past.kubernetes, clusterCpu(usage.kubernetes)),
      docker: addSample(past.docker, usage.docker?.cpu),
    }));
  }, [usage]);
  return history;
}

function WorkloadSummary({ workloads }: { workloads: Workload[] }) {
  const visible = workloads.slice(0, SHOWN);
  const failures = workloads.filter(item => item.tone === 'failing').length;
  return (
    <section className="summary">
      <header>
        <h2>Workloads <span className="quiet">{visible.length < workloads.length ? visible.length + ' of ' : ''}{workloads.length}</span></h2>
        {failures > 0 && (
          <a href={linkTo('workloads', { show: 'failing' })}>
            <Status tone="failing">{failures} failing</Status>
          </a>
        )}
        <a className="arrow" href={linkTo('workloads')} aria-label="View all workloads">View all</a>
      </header>
      <WorkloadTable items={visible} />
    </section>
  );
}

/** Explains the Minikube state in a few words. */
function minikubeNote({ installed, running, unknown }: WebStatus['minikube']): string | undefined {
  if (!installed) return undefined;
  if (unknown) return 'Minikube state unknown';
  return running ? 'Minikube running' : 'Minikube stopped';
}

interface Props { status?: WebStatus; data?: WebWorkloads; workloads: Workload[] }

/** Runtime metrics and workloads, ordered by urgency. */
export function Overview({ status, data, workloads }: Props) {
  const metrics = usePoll<WebUsage>('/api/usage', 10);
  const usage = metrics.error ? undefined : metrics.data;
  const trend = useCpuHistory(usage);
  if (!status || !data) return <p className="quiet" role="status">Checking Docker and Kubernetes…</p>;
  const { docker, kubernetes, minikube } = status;
  const cluster = usage?.kubernetes;
  const note = minikubeNote(minikube);
  const context = kubernetes.context === 'minikube' && note ? note : [kubernetes.context, note].filter(Boolean).join(' · ');
  return (
    <>
      <header className="page-heading">
        <h1>Overview</h1>
        {context && <span className="quiet context">{context}</span>}
        {(docker.connected || kubernetes.connected) && (
          <a className="button primary" href={linkTo('analyze')}><Icon name="scan" />Scan cluster</a>
        )}
      </header>
      <div className="runtimes">
        <Runtime name="Kubernetes" connected={kubernetes.connected} error={data.pods.error}
          help={minikube.installed && !minikube.running && !minikube.unknown
            ? 'Run minikube start to connect.' : 'Check the current context with kubectl get pods.'}
          workloads={workloads.filter(item => item.kind === 'pod')} trend={trend.kubernetes}
          usage={cluster && { cpu: cluster.cpu, memory: cluster.memory, note: cluster.source === 'requests' ? ' requested' : '' }} />
        <Runtime name="Docker" connected={docker.connected} error={data.containers.error}
          help="Start Docker Desktop or the Docker service."
          workloads={workloads.filter(item => item.kind === 'container')} trend={trend.docker}
          usage={usage?.docker && { cpu: usage.docker.cpu.toFixed(1) + '%',
            memory: formatBytes(usage.docker.memoryUsage), limit: usage.docker.memoryLimit > 0 ? formatBytes(usage.docker.memoryLimit) : undefined }} />
      </div>
      {workloads.length > 0 ? <WorkloadSummary workloads={workloads} /> : (
        <p className="quiet" role="status">{docker.connected || kubernetes.connected
          ? 'No workloads to display.' : 'Waiting for Kubernetes or Docker to connect…'}</p>
      )}
    </>
  );
}

import { useEffect, useState } from 'react';
import type { WebStatus, WebUsage, WebWorkloads } from '../../server/web-data';
import { addSample, clusterCpu } from '../../ui/usage-history';
import { usePoll } from '../hooks';
import { count, linkTo, type Tone, type Workload } from '../model';
import { Notice, Status, Trend, WorkloadActions } from '../parts';

const TONES: [Tone, string][] = [['failing', 'failing'], ['pending', 'starting or not ready'], ['healthy', 'healthy'], ['stopped', 'stopped']];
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
  if (!groups.length) return <p className="quiet">Nothing is running yet.</p>;
  return (
    <>
      <div className="bar" aria-hidden="true">{groups.map(({ tone, total }) => <i key={tone} className={tone} style={{ flexGrow: total }} />)}</div>
      <p className="counts">{groups.map(({ tone, label, total }) => <Status key={tone} tone={tone}>{total} {label}</Status>)}</p>
    </>
  );
}

interface RuntimeProps {
  name: string;
  detail?: string;
  connected: boolean;
  error?: string;
  help: string;
  workloads: Workload[];
  usage?: { cpu: string; memory: string; note?: string } | null;
  trend: number[];
  lavender?: boolean;
}

/** Connection, health and usage of Docker or Kubernetes. */
function Runtime({ name, detail, connected, error, help, workloads, usage, trend, lavender }: RuntimeProps) {
  return (
    <section className={'runtime pastel' + (lavender ? ' lavender' : '')}>
      <header>
        <h2>{name}</h2>
        <Status tone={connected ? 'healthy' : 'stopped'}>{connected ? 'Connected' : 'Not connected'}</Status>
        {connected && detail && <span className="quiet">{detail}</span>}
      </header>
      {!connected && <p>{help}</p>}
      {connected && error && <Notice title={'Could not list workloads: ' + error} urgent />}
      {connected && !error && <HealthBar workloads={workloads} />}
      {connected && usage && (
        <dl className="usage">
          <div><dt>CPU{usage.note}</dt><dd>{usage.cpu}</dd></div>
          <div><dt>Memory{usage.note}</dt><dd>{usage.memory}</dd></div>
          <Trend values={trend} />
        </dl>
      )}
    </section>
  );
}

/** Keeps a short CPU history while the page is open. */
function useCpuHistory(usage?: WebUsage) {
  const [history, setHistory] = useState<{ kubernetes: number[]; docker: number[] }>({ kubernetes: [], docker: [] });
  useEffect(() => {
    if (!usage) return;
    setHistory(past => ({
      kubernetes: addSample(past.kubernetes, clusterCpu(usage.kubernetes)),
      docker: addSample(past.docker, usage.docker?.cpu),
    }));
  }, [usage]);
  return history;
}

/** The workloads that need attention, or confirmation that none do. */
function Attention({ workloads }: { workloads: Workload[] }) {
  const failing = workloads.filter(item => item.tone === 'failing');
  if (!failing.length) return null;
  return (
    <section>
      <ul className="attention">
        {failing.slice(0, SHOWN).map(item => (
          <li key={item.id}>
            <span className="name">{item.name}<small>{item.namespace ?? 'Docker'}</small></span>
            <Status tone={item.tone}>{item.status}</Status>
            <WorkloadActions workload={item} />
          </li>
        ))}
      </ul>
      {failing.length > SHOWN && <a className="arrow" href={linkTo('workloads', { show: 'failing' })}>Show all {failing.length}</a>}
    </section>
  );
}

/** One line that answers whether anything is wrong. */
function headline(workloads: Workload[], connected: boolean): string {
  if (!connected) return 'Connect Docker or Kubernetes to begin';
  const failing = workloads.filter(item => item.tone === 'failing').length;
  if (failing) return count(failing, 'workload') + (failing === 1 ? ' needs' : ' need') + ' attention';
  return workloads.length ? 'No failing workloads' : 'No workloads found';
}

/** Explains the Minikube state in a few words. */
function minikubeNote({ installed, running, unknown }: WebStatus['minikube']): string | undefined {
  if (!installed) return undefined;
  if (unknown) return 'Minikube state unknown';
  return running ? 'Minikube running' : 'Minikube stopped';
}

/** Answers whether anything is wrong and offers the next step. */
const Hero = ({ workloads, connected }: { workloads: Workload[]; connected: boolean }) => (
  <header className="hero">
    <h1>{headline(workloads, connected)}</h1>
    <p className="lead">{connected ? 'Scan the cluster to find the cause. KDM can guide you through a fix.' : 'Start one of them, and this page connects on its own.'}</p>
    {connected && (
      <div className="toolbar">
        <a className="button primary" href={linkTo('analyze')}>Scan the cluster</a>
        <a className="button" href={linkTo('workloads')}>View all workloads</a>
      </div>
    )}
  </header>
);

/** Points to Copilot. */
const CopilotBand = () => (
  <section className="band">
    <div>
      <p className="eyebrow">Copilot</p>
      <h2>Ask what is going on</h2>
      <p className="lead">Get answers about a Pod, a container or your last report.</p>
    </div>
    <a className="button dark" href={linkTo('copilot')}>Open Copilot</a>
  </section>
);

interface Props { status?: WebStatus; data?: WebWorkloads; workloads: Workload[] }

/** Start page: what is wrong, then the state of each runtime. */
export function Overview({ status, data, workloads }: Props) {
  const { data: usage } = usePoll<WebUsage>('/api/usage', 10);
  const trend = useCpuHistory(usage);
  if (!status || !data) return <p className="quiet" role="status">Checking Docker and Kubernetes…</p>;
  const { docker, kubernetes, minikube } = status;
  const cluster = usage?.kubernetes;
  return (
    <>
      <Hero workloads={workloads} connected={docker.connected || kubernetes.connected} />
      <Attention workloads={workloads} />
      <div className="runtimes">
        <Runtime name="Kubernetes" connected={kubernetes.connected} error={data.pods.error}
          detail={[kubernetes.context, minikubeNote(minikube)].filter(Boolean).join(' · ')}
          help={(minikube.installed && !minikube.running && !minikube.unknown ? 'Minikube is installed but not running. Run minikube start, or c' : 'C')
            + 'heck that kubectl get pods works in your terminal. This page connects on its own once the cluster responds.'}
          workloads={workloads.filter(item => item.kind === 'pod')} trend={trend.kubernetes}
          usage={cluster && { cpu: cluster.cpu, memory: cluster.memory, note: cluster.source === 'requests' ? ' requested' : '' }} />
        <Runtime name="Docker" lavender connected={docker.connected} error={data.containers.error}
          help="Start Docker Desktop or the Docker service. This page connects on its own once Docker responds."
          workloads={workloads.filter(item => item.kind === 'container')} trend={trend.docker}
          usage={usage?.docker && { cpu: usage.docker.cpu.toFixed(1) + '%',
            memory: formatBytes(usage.docker.memoryUsage) + ' of ' + formatBytes(usage.docker.memoryLimit) }} />
      </div>
      <CopilotBand />
    </>
  );
}

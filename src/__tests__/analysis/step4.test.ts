import * as timers from 'node:timers/promises';
import { runAgentCouncilProcess } from '../../agent/python-bridge';
import { podCause } from '../../analysis/pod-cause';
import { prepareFix, previewFix, applyAndVerify } from '../../remediation/workload-fix';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { findingCommands } from '../../analysis/finding-commands';
import { formatTextOutput } from '../../analysis/output';
import { explainSingleResult, reportIdentities } from '../../analysis/analysis';
import { councilIncident } from '../../agent/council-incident';
import { scan } from '../../analysis/scan';
import { validSchedule } from '../../analyzers/schedule';
import { matches } from '../../analyzers/inspect';
import { usesConfig } from '../../analyzers/workload-checks';
import { parseK8sCpuQuantity, parseK8sMemoryQuantity } from '../../kubernetes/pods';

vi.mock('node:timers/promises', { spy: true });
vi.mock('../../config/store', () => ({ getConfig: () => ({}), getAIConfig: () => ({ providers: [] }) }));
const dir = mkdtempSync(join(tmpdir(), 'kdm-step4-'));
const kubeconfig = join(dir, 'config');
writeFileSync(
  kubeconfig,
  JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'test',
    clusters: [{ name: 'test', cluster: { server: 'https://test.invalid' } }],
    contexts: [{ name: 'test', context: { cluster: 'test', user: 'u' } }],
    users: [{ name: 'u', user: {} }],
  }),
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const hooks = ['ValidatingWebhookConfiguration', 'MutatingWebhookConfiguration'];
const cluster = [
  'Node',
  'Namespace',
  'StorageClass',
  'PersistentVolume',
  'IngressClass',
  'GatewayClass',
  'ClusterRole',
  ...hooks,
];
const kinds = [
  'Pod',
  'Deployment',
  'Service',
  'Endpoints',
  'EndpointSlice',
  'Secret',
  'Event',
  'ConfigMap',
  'ReplicaSet',
  'DaemonSet',
  'StatefulSet',
  'Job',
  'CronJob',
  'PersistentVolumeClaim',
  'Ingress',
  'NetworkPolicy',
  'HorizontalPodAutoscaler',
  'PodDisruptionBudget',
  'Gateway',
  'HTTPRoute',
  'RoleBinding',
  'Role',
  'ReferenceGrant',
  ...cluster,
];
const plural = (kind: string) =>
  kind === 'Ingress'
    ? 'ingresses'
    : kind === 'NetworkPolicy'
      ? 'networkpolicies'
      : kind.endsWith('Class')
        ? kind.toLowerCase() + 'es'
        : kind.toLowerCase() + 's';
const discovery = kinds
  .map((kind) => ({ kind, name: plural(kind), namespaced: !cluster.includes(kind) }))
  .concat([{ kind: 'Pod', name: 'pods/log', namespaced: true }]);
let data: Record<string, any[]>, denied: string;
const calls: any[] = [];
const api = new Proxy(
  {},
  {
    get:
      (_, method: string) =>
      async (q: any = {}) => {
        if (method === 'getAPIResources')
          return { groupVersion: q.group ? q.group + '/' + q.version : 'v1', resources: discovery };
        const kind = q.plural
          ? kinds.find((k) => plural(k) === q.plural)
          : method.replace(/^(list|read)(Namespaced)?/, '').replace('ForAllNamespaces', '');
        calls.push({ kind, ...q });
        if (kind === denied) throw { code: 403 };
        if (kind === 'PodLog') return q.previous ? 'ERROR previous' : 'ERROR current';
        if (method.startsWith('read')) {
          if (kind === 'Secret' && !data.Secret) throw { code: 404 };
          return { metadata: { name: q.name, namespace: q.namespace }, ...data[kind!]?.[0] };
        }
        return {
          items: (data[kind!] ?? [])
            .map((o, i) => ({
              ...o,
              metadata: {
                name: 'app',
                namespace: cluster.includes(kind!) ? undefined : q.namespace,
                uid: kind + i,
                ...o.metadata,
              },
            }))
            .filter(
              (o) =>
                !q.fieldSelector?.startsWith('metadata.name=') ||
                o.metadata.name === q.fieldSelector.slice(14),
            ),
        };
      },
  },
);
beforeEach(() => {
  data = {};
  denied = '';
  calls.length = 0;
  vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockReturnValue(api as never);
});
afterEach(() => vi.restoreAllMocks());
async function run(filter: string, namespace: string | undefined = 'demo') {
  const { report, output } = await scan({ kubeconfig, namespace: namespace || undefined, filters: [filter] });
  expect(report, output.errors.join()).toBeDefined();
  for (const f of report!.findings)
    expect(f.evidenceIds.every((id) => report!.evidence.some((e) => e.id === id))).toBe(true);
  return report!;
}
const condition = (type: string, status = 'True') => ({ type, status });
const ready = { status: { conditions: [condition('Accepted'), condition('Programmed')] } };
const container = { name: 'web', securityContext: { runAsNonRoot: true, readOnlyRootFilesystem: true } };
const cases: [string, string, any, any, string][] = [
  [
    'Pod',
    'Pod',
    {
      status: {
        initContainerStatuses: [{ name: 'init', ready: false, lastState: { terminated: { exitCode: 137 } } }],
      },
    },
    {
      status: {
        initContainerStatuses: [{ name: 'init', ready: false, state: { terminated: { exitCode: 0 } } }],
      },
    },
    'exit 137',
  ],
  [
    'Deployment',
    'Deployment',
    { spec: { replicas: 3 } },
    { spec: { replicas: 3 }, status: { conditions: [condition('Available'), condition('Progressing')] } },
    'available replica',
  ],
  [
    'ReplicaSet',
    'ReplicaSet',
    { status: { conditions: [condition('ReplicaFailure')] } },
    { status: { conditions: [condition('ReplicaFailure', 'False')] } },
    'ReplicaFailure',
  ],
  [
    'StatefulSet',
    'StatefulSet',
    { spec: { serviceName: 'missing', replicas: 0 } },
    { spec: { replicas: 0 } },
    'governing Service',
  ],
  [
    'DaemonSet',
    'DaemonSet',
    { spec: { template: { spec: { imagePullSecrets: [{ name: 'missing' }] } } } },
    {},
    'pull Secret',
  ],
  [
    'Job',
    'Job',
    { status: { conditions: [condition('Failed')] } },
    { spec: { backoffLimit: 0 }, status: { failed: 2, conditions: [condition('Complete')] } },
    'Job failed',
  ],
  [
    'CronJob',
    'CronJob',
    { spec: { schedule: '77 * * * *' } },
    { spec: { schedule: '@daily', suspend: true } },
    'Invalid',
  ],
  [
    'Ingress',
    'Ingress',
    { spec: { defaultBackend: { service: { name: 'missing' } } } },
    { spec: { defaultBackend: { resource: { name: 'bucket' } } } },
    'Missing backend',
  ],
  [
    'ConfigMap',
    'ConfigMap',
    { data: { a: 'b' } },
    { metadata: { name: 'kube-root-ca.crt' }, data: { a: 'b' } },
    'directly references',
  ],
  [
    'HorizontalPodAutoscaler',
    'HorizontalPodAutoscaler',
    { spec: { scaleTargetRef: { kind: 'Deployment', name: 'missing' } } },
    { status: { conditions: [{ ...condition('ScalingLimited'), reason: 'TooFewReplicas' }] } },
    'scale target',
  ],
  [
    'PodDisruptionBudget',
    'PodDisruptionBudget',
    { status: { desiredHealthy: 2, currentHealthy: 1 } },
    { status: { desiredHealthy: 2, currentHealthy: 2, disruptionsAllowed: 0 } },
    'healthy pods',
  ],
  [
    'NetworkPolicy',
    'NetworkPolicy',
    { spec: { ingress: [{}] } },
    { spec: { ingress: [], egress: [], policyTypes: ['Ingress', 'Egress'] } },
    'permits all',
  ],
  [
    'Node',
    'Node',
    { status: { conditions: [condition('Ready'), condition('KernelDeadlock')] } },
    { status: { conditions: [condition('Ready'), condition('KernelReady'), condition('VendorFlag')] } },
    'KernelDeadlock',
  ],
  [
    'PersistentVolumeClaim',
    'PersistentVolumeClaim',
    { status: { phase: 'Lost' } },
    { status: { phase: 'Bound' } },
    'Lost',
  ],
  ['GatewayClass', 'GatewayClass', { ...ready, metadata: { generation: 2 } }, ready, 'stale'],
  [
    'Gateway',
    'Gateway',
    { ...ready, spec: { listeners: [{}], gatewayClassName: 'missing' } },
    { ...ready, spec: { listeners: [{}] } },
    'Missing GatewayClass',
  ],
  [
    'HTTPRoute',
    'HTTPRoute',
    { spec: { rules: [{ backendRefs: [{ name: 'missing', port: 80 }] }] } },
    { spec: { rules: [{ filters: [{ type: 'RequestRedirect' }] }] } },
    'Missing backend',
  ],
  [
    'Security',
    'Pod',
    { spec: { containers: [container], serviceAccountName: 'default' } },
    { spec: { containers: [container] } },
    'default ServiceAccount',
  ],
  [
    'Storage',
    'PersistentVolumeClaim',
    { spec: { storageClassName: 'missing' } },
    { spec: { storageClassName: '' } },
    'does not exist',
  ],
  [
    'Logs',
    'Pod',
    {
      spec: { initContainers: [container] },
      status: { initContainerStatuses: [{ name: 'web', restartCount: 1 }] },
    },
    { spec: { containers: [container] } },
    'previous',
  ],
  ['Service', 'Service', { spec: {} }, { spec: { type: 'ExternalName' } }, 'no ready endpoints'],
];
describe('step 4 analyzer ports', () => {
  it.each(cases)(
    '%s detects the incident and preserves its valid counterpart',
    async (filter, kind, bad, good, text) => {
      data[kind] = [bad];
      const report = await run(filter);
      expect(report.findings.map((f) => f.text).join(), JSON.stringify(report.coverage)).toContain(text);
      data[kind] = [good];
      const clean = await run(filter);
      expect(clean.coverage.status, clean.coverage.limitations.join()).toBe('complete');
      expect(clean.findings).toEqual([]);
    },
  );
  it.each(cases)('%s never reports complete coverage for denied input', async (filter, kind) => {
    denied = kind;
    expect((await run(filter)).coverage.status).not.toBe('complete');
  });
  it.each(hooks)('%s checks named receivers in their own namespace', async (kind) => {
    data[kind] = [
      {
        webhooks: [
          { name: 'check.example', clientConfig: { service: { namespace: 'other', name: 'app' } } },
          { name: 'url', clientConfig: { url: 'https://example.invalid' } },
        ],
      },
    ];
    expect((await run(kind)).findings[0].text).toContain('check.example');
    expect(calls.some((q) => q.kind === 'Service' && q.namespace === 'other')).toBe(true);
    data.Service = [{ spec: { ports: [{ port: 443 }] } }];
    data.EndpointSlice = [{ endpoints: [{ addresses: ['10.0.0.1'], conditions: { ready: true } }] }];
    expect((await run(kind)).findings).toEqual([]);
    data.EndpointSlice[0].endpoints[0].conditions.ready = false;
    expect((await run(kind)).findings[0].text).toContain('no ready endpoints');
    denied = 'Service';
    const report = await run(kind);
    expect(report.coverage.status).toBe('partial');
    expect(report.findings).toEqual([]);
  });
  it('protects Secret contents and distinguishes denial from absence', async () => {
    data.DaemonSet = [cases[4][2]];
    data.Secret = [{ data: { token: 'PRIVATE' } }];
    expect(JSON.stringify(await run('DaemonSet'))).not.toContain('PRIVATE');
    denied = 'Secret';
    const r = await run('DaemonSet');
    expect(r.coverage.status).toBe('partial');
    expect(r.findings).toEqual([]);
  });
  it.each(['Node was low on ephemeral storage', ''])('reports one eviction with or without status detail (%s)', async message => {
    data.Pod = [{ status: { phase: 'Failed', reason: 'Evicted', message } }];
    const report = await run('Pod');
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].check.code).toBe('Pod.evicted');
    expect(report.findings[0].text).toContain(message || 'Pod evicted');
  });

  it.each(['Controller is waiting for admission', ''])('distinguishes scheduling gates from scheduling failures (%s)', async message => {
    data.Pod = [{
      spec: { schedulingGates: [{ name: 'example.com/admission' }] },
      status: { phase: 'Pending', conditions: [
        { type: 'PodScheduled', status: 'False', reason: 'SchedulingGated', message },
      ] },
    }];
    const { output } = await scan({ kubeconfig, namespace: 'demo', filters: ['Pod'] });
    const row = output.results[0];
    expect(row.errors[0]).toMatchObject({ code: 'scheduling-gated', severity: 'info' });
    expect(row.errors[0].text).toContain(message || 'example.com/admission');
    expect(formatTextOutput(output)).toContain('Info: SchedulingGated');
    expect(findingCommands(row, row.errors[0])[0].command).toContain("get pod/app -o jsonpath='{.spec.schedulingGates[*].name}'");
  });

  it('reports suspension separately from Job failures and skips event reads for suspension alone', async () => {
    data.Job = [{ spec: { suspend: true } }];
    const { output } = await scan({ kubeconfig, namespace: 'demo', filters: ['Job'] });
    const row = output.results[0];
    expect(row.errors).toHaveLength(1);
    expect(findingCommands(row, row.errors[0])[0].command).toContain('get job/app -o jsonpath={.spec.suspend}');
    expect(calls.some(call => call.kind === 'Event')).toBe(false);
    data.Job[0].status = { conditions: [condition('Failed')] };
    expect((await run('Job')).findings).toHaveLength(2);
    data.Job[0].status = { failed: 2, conditions: [condition('Complete')] };
    expect((await run('Job')).findings).toEqual([]);
  });

  it('reports a stopped rollout even when all replicas are available and the message is absent', async () => {
    const progress = { ...condition('Progressing', 'False'), reason: 'ReplicaSetCreateError' };
    data.Deployment = [{ spec: { replicas: 1 }, status: { availableReplicas: 1, conditions: [progress] } }];
    const report = await run('Deployment');
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].text).toContain('ReplicaSetCreateError');
    progress.status = 'True';
    expect((await run('Deployment')).findings).toEqual([]);
  });

  it('keeps failures when event reads are denied and matches a probe warning by UID', async () => {
    data.Pod = [{ status: { phase: 'Failed' } }];
    data.Event = ['old', 'Pod0'].map((uid) => ({
      type: 'Warning',
      reason: 'Unhealthy',
      message: uid,
      involvedObject: { name: 'app', namespace: 'demo', kind: 'Pod', uid },
    }));
    const r = await run('Pod');
    expect(r.findings.map((f) => f.text).join()).toContain('Unhealthy Pod0');
    expect(r.findings.map((f) => f.text).join()).not.toContain('old');
    denied = 'Event';
    expect((await run('Pod')).coverage.status).toBe('partial');
  });
  it('ignores warnings from before the Pod became ready', async () => {
    const event = { type: 'Warning', reason: 'Unhealthy', message: 'Readiness probe failed',
      lastTimestamp: '2026-12-10T10:00:00Z', involvedObject: { name: 'app', namespace: 'demo', kind: 'Pod', uid: 'Pod0' } };
    data.Event = [event];
    data.Pod = [{ status: { phase: 'Running',
      conditions: [{ ...condition('Ready'), lastTransitionTime: '2026-12-10T10:05:00Z' }],
      containerStatuses: [{ name: 'web', ready: true, restartCount: 1, lastState: { terminated: { exitCode: 1, reason: 'Error' } } }] } }];
    expect((await run('Pod')).findings.map((f) => f.text).join()).not.toContain('Unhealthy');
    event.lastTimestamp = '2026-12-10T10:06:00Z';
    expect((await run('Pod')).findings.map((f) => f.text).join()).toContain('Unhealthy');
  });

  it('does not report init containers that are still working', async () => {
    const started = (minutes: number) => ({ running: { startedAt: new Date(Date.now() - minutes * 60000).toISOString() } });
    const status = (state: object) => ({ status: { phase: 'Pending',
      initContainerStatuses: [{ name: 'migrate', ready: false, restartCount: 0, state }],
      containerStatuses: [{ name: 'web', ready: false, restartCount: 0, state: { waiting: { reason: 'PodInitializing' } } }] } });
    data.Pod = [status(started(1))];
    expect((await run('Pod')).findings).toEqual([]);
    data.Pod = [status(started(9))];
    expect((await run('Pod')).findings.map((f) => f.text)).toEqual(['Init container migrate has not finished after 9 minutes']);
  });

  it('completes coverage when a referenced Secret is definitively absent', async () => {
    data.DaemonSet = [{ spec: { template: { spec: { imagePullSecrets: [{ name: 'registry' }] } } }, status: {} }];
    const report = await run('DaemonSet');
    expect(report.findings.map((f) => f.text)).toContain('Missing image pull Secret registry');
    expect(report.coverage.status).toBe('complete');
  });

  it('does not read logs of a container that never started', async () => {
    data.Pod = [{ spec: { containers: [{ name: 'web' }] }, status: { phase: 'Pending',
      containerStatuses: [{ name: 'web', ready: false, restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff' } } }] } }];
    expect((await run('Logs')).coverage.status).toBe('complete');
    expect(calls.some((c) => c.kind === 'PodLog')).toBe(false);
  });

  it('reports an HPA that cannot read metrics', async () => {
    data.HorizontalPodAutoscaler = [{ spec: { maxReplicas: 3 }, status: { conditions: [
      { ...condition('ScalingActive', 'False'), reason: 'FailedGetResourceMetric', message: 'no metrics' }] } }];
    expect((await run('HorizontalPodAutoscaler')).findings.map((f) => f.text)).toContain('HPA scaling is inactive: no metrics');
  });

  it('reports a budget that blocks every eviction', async () => {
    data.PodDisruptionBudget = [{ status: { desiredHealthy: 1, currentHealthy: 1, expectedPods: 1, disruptionsAllowed: 0 } }];
    const [finding] = (await run('PodDisruptionBudget')).findings;
    expect(finding).toMatchObject({ severity: 'warning', text: expect.stringContaining('allows zero disruptions') });
  });

  it('resolves named ports on native sidecars', async () => {
    data.Service = [{ spec: { selector: { a: 'b' }, ports: [{ port: 80, targetPort: 'metrics' }] } }];
    data.Pod = [{ metadata: { labels: { a: 'b' } }, spec: { containers: [{ name: 'web' }],
      initContainers: [{ name: 'proxy', restartPolicy: 'Always', ports: [{ name: 'metrics', containerPort: 9 }] }] } }];
    expect((await run('Service')).findings.map((f) => f.text).join()).not.toContain('unresolved');
  });

  it('scans a large namespace without exhausting the evidence budget', async () => {
    data.Pod = Array.from({ length: 600 }, (_, i) => ({ metadata: { name: 'p' + i, managedFields: [{ x: 'y'.repeat(2000) }] },
      spec: { containers: [{ name: 'web', command: ['z'.repeat(4000)] }] }, status: { phase: i === 599 ? 'Failed' : 'Running' } }));
    const report = await run('Pod');
    expect(report.coverage.status).toBe('complete');
    expect(report.findings.map((f) => f.subject.name)).toEqual(['p599']);
  });

  it('correlates probe events to the restarted container and termination time', async () => {
    const finishedAt = '2026-12-10T10:00:00Z';
    const terminated = { exitCode: 137, reason: 'Error', finishedAt };
    data.Pod = [
      { status: { containerStatuses: [{ name: 'web', restartCount: 1, lastState: { terminated } }] } },
    ];
    const event = {
      type: 'Warning',
      reason: 'Unhealthy',
      message: 'Liveness probe failed',
      lastTimestamp: '2026-12-10T09:59:58Z',
      involvedObject: {
        kind: 'Pod',
        name: 'app',
        uid: 'Pod0',
        namespace: 'demo',
        fieldPath: 'spec.containers{web}',
      },
    };
    data.Event = [event];
    const probes = async () =>
      (await run('Pod')).findings.filter((f) => f.check.code.endsWith('probe-before-restart'));
    expect((await probes())[0].subject.container).toBe('web');
    event.involvedObject.fieldPath = 'spec.containers{other}';
    expect(await probes()).toEqual([]);
    event.involvedObject.fieldPath = 'spec.containers{web}';
    event.lastTimestamp = '2026-12-10T10:01:00Z';
    expect(await probes()).toEqual([]);
  });
  it('avoids unused assertions after denied Pod reads', async () => {
    data.ConfigMap = [{ data: { key: 'value' } }];
    denied = 'Pod';
    const r = await run('ConfigMap');
    expect(r.coverage.status).toBe('partial');
    expect(r.findings).toEqual([]);
  });
  it('recognizes delayed binding and retains a provisioning failure', async () => {
    data.PersistentVolumeClaim = [{ spec: { storageClassName: 'app' }, status: { phase: 'Pending' } }];
    data.StorageClass = [{ volumeBindingMode: 'WaitForFirstConsumer' }];
    expect((await run('PersistentVolumeClaim')).findings).toEqual([]);
    data.Event = [
      {
        type: 'Warning',
        reason: 'ProvisioningFailed',
        involvedObject: {
          kind: 'PersistentVolumeClaim',
          uid: 'PersistentVolumeClaim0',
          name: 'app',
          namespace: 'demo',
        },
      },
    ];
    expect((await run('PersistentVolumeClaim')).findings[0].text).toContain('ProvisioningFailed');
  });
  it('limits utilization checks to the requested metric', async () => {
    data.Deployment = [{ spec: { template: { spec: { containers: [container] } } } }];
    const spec = {
      scaleTargetRef: { kind: 'Deployment', name: 'app' },
      metrics: [{ type: 'Resource', resource: { name: 'cpu', target: { type: 'AverageValue' } } }],
    };
    data.HorizontalPodAutoscaler = [{ spec }];
    expect((await run('HorizontalPodAutoscaler')).findings).toEqual([]);
    spec.metrics[0].resource.target.type = 'Utilization';
    expect((await run('HorizontalPodAutoscaler')).findings[0].text).toContain('cpu');
  });
  it('attributes missing RBAC and PV references to their real subjects', async () => {
    data.RoleBinding = [{ roleRef: { kind: 'ClusterRole', name: 'missing' } }];
    expect((await run('Security')).findings[0].subject.kind).toBe('RoleBinding');
    data.PersistentVolume = [{ status: { phase: 'Released' } }];
    expect((await run('Storage', '')).findings[0].subject.kind).toBe('PersistentVolume');
  });
  it('accepts descriptors, names and ranges and rejects invalid cron fields', () => {
    for (const value of ['@hourly', '*/5 0-23 * JAN-MAR MON,FRI', '0 0 ? * 0'])
      expect(validSchedule(value)).toBe(true);
    for (const value of ['* * * *', '*/0 * * * *', '0 24 * * *', '0 1 3-1 * *'])
      expect(validSchedule(value)).toBe(false);
  });
  it('evaluates selectors and projected and init references', () => {
    expect(
      matches(
        {
          matchExpressions: [
            { key: 'team', operator: 'NotIn', values: ['other'] },
            { key: 'app', operator: 'Exists' },
          ],
        },
        { app: 'api' },
      ),
    ).toBe(true);
    expect(matches(undefined, {})).toBe(false);
    expect(
      usesConfig(
        {
          spec: {
            containers: [],
            volumes: [{ name: 'v', projected: { sources: [{ configMap: { name: 'app' } }] } }],
          },
        },
        'app',
      ),
    ).toBe(true);
    expect(
      usesConfig(
        {
          spec: {
            containers: [],
            initContainers: [{ name: 'init', envFrom: [{ configMapRef: { name: 'app' } }] }],
          },
        },
        'app',
      ),
    ).toBe(true);
  });
  it('checks quantity precision, suffixes and malformed input', () => {
    expect(parseK8sCpuQuantity('125n')).toBeCloseTo(0.000125, 9);
    expect(parseK8sMemoryQuantity('1.5Gi')).toBe(1.5 * 2 ** 30);
    expect(parseK8sMemoryQuantity('2e3')).toBe(2000);
    expect(parseK8sMemoryQuantity('1.2.3Mi')).toBe(0);
  });
});

describe('workload correlation', () => {
  const filters = ['Deployment', 'ReplicaSet', 'Pod'];
  const options = { kubeconfig, namespace: 'demo', filters };
  const owner = (kind: string) => ({ kind, name: 'app', uid: kind + '0', controller: true, apiVersion: 'apps/v1' });
  beforeEach(() => {
    data.Deployment = [{ spec: { replicas: 2 } }];
    data.ReplicaSet = [{ metadata: { ownerReferences: [owner('Deployment')] }, spec: { replicas: 2 } }];
    data.Pod = ['api-first', 'api-second', 'unrelated'].map(name => ({
      metadata: { name, ownerReferences: name === 'unrelated' ? [] : [owner('ReplicaSet')] },
      status: { containerStatuses: [{ name: 'private-web', state: {
        waiting: { reason: name === 'unrelated' ? 'CrashLoopBackOff' : 'ImagePullBackOff' },
      } }] },
    }));
  });

  it('links observed controllers, groups duplicate symptoms and preserves individual findings', async () => {
    const { output } = await scan(options);
    expect(output.coverage?.status).toBe('complete');
    expect(output.problems).toBe(5);
    const [deployment] = output.results;
    const pod = output.results.find(row => row.name === 'api-first')!;
    expect(pod.parentObject).toBe('Deployment/app');
    expect(output.results.find(row => row.name === 'unrelated')!.parentObject).toBeUndefined();
    expect(deployment.relatedFindingIds).toHaveLength(2);
    expect(deployment.relatedFindingIds![0]).toBe(pod.errors[0].findingId);
    expect(formatTextOutput(output)).toContain('Related: Pod/api-first');
    expect(calls.filter(c => filters.includes(c.kind))).toHaveLength(3);
    const reverse = await scan({ ...options, filters: [...filters].reverse(), maxConcurrency: 1 });
    expect(reverse.output.results).toEqual(output.results);
  });

  it('keeps related evidence scoped, cited and masked for both explanation paths', async () => {
    const { output } = await scan(options);
    const result = output.results[0];
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ response: 'Check [E1]' }));
    await explainSingleResult({ result, report: output, backend: 'ollama', language: 'english', shouldAnonymize: true, noCache: true });
    const prompt = JSON.parse(String(request.mock.calls[0][1]?.body)).prompt;
    const incident = councilIncident(output, result, true, reportIdentities(output));
    for (const text of [prompt, JSON.stringify(incident.header)]) {
      expect(text).toContain('ImagePullBackOff');
      expect(text).not.toMatch(/api-first|private-web|unrelated|CrashLoopBackOff/);
    }
    expect(prompt).toContain('Owned resource [E');
    expect(result.details).toBe('Check [' + result.errors[0].evidenceIds![0] + ']');
    expect(incident.header.findings.every(f => f.evidenceIds.every(id => incident.header.evidenceIds.includes(id)))).toBe(true);
  });

  it('omits suppressed symptoms from the controller explanation', async () => {
    const { output } = await scan(options);
    const exclusions = output.results.filter(row => row.kind === 'Pod').map(row => ({
      fingerprint: row.errors[0].fingerprint!, reason: 'maintenance',
    }));
    const filtered = await scan({ ...options, exclusions });
    expect(filtered.output.results[0].relatedFindingIds).toHaveLength(1);
    expect(formatTextOutput(filtered.output)).not.toContain('ImagePullBackOff');
  });

  it.each([{ uid: 'retired' }, { name: 'other' }, { controller: false }, { apiVersion: 'other/v1' }])(
    'rejects an invalid owner %j', async patch => {
      data.Pod = [data.Pod[0]];
      Object.assign(data.Pod[0].metadata.ownerReferences[0], patch);
      const { output } = await scan(options);
      expect(output.results.find(row => row.kind === 'Pod')!.parentObject).toBeUndefined();
      expect(formatTextOutput(output)).not.toContain('Related: Pod/');
    },
  );

  it('keeps only three distinct examples while preserving all findings', async () => {
    data.Pod = Array.from({ length: 7 }, (_, i) => ({
      metadata: { name: 'worker-' + i, ownerReferences: [owner('ReplicaSet')] },
      status: { reason: 'Evicted', message: 'Eviction reason ' + i },
    }));
    const { output } = await scan(options);
    expect(output.problems).toBe(9);
    expect(output.results[0].relatedFindingIds).toHaveLength(3);
  });

  it('does not join matching owner names and UIDs across namespaces', async () => {
    data.Pod = [data.Pod[0]];
    data.Pod[0].metadata.namespace = 'other';
    data.ReplicaSet[0].metadata.namespace = 'demo';
    data.Deployment[0].metadata = { namespace: 'demo' };
    const { output } = await scan({ kubeconfig, filters });
    expect(output.results.find(row => row.kind === 'Pod')!.parentObject).toBeUndefined();
    expect(formatTextOutput(output)).not.toContain('Related: Pod/');
  });

  it('traces batch workloads even when the intermediate Job is healthy', async () => {
    data.CronJob = [{ spec: { schedule: 'invalid' } }];
    data.Job = [{ metadata: { ownerReferences: [{ ...owner('CronJob'), apiVersion: 'batch/v1' }] } }];
    data.Pod[0].metadata.ownerReferences = [{ ...owner('Job'), apiVersion: 'batch/v1' }];
    const { output } = await scan({ ...options, filters: ['CronJob', 'Job', 'Pod'] });
    expect(output.results.find(row => row.name === 'api-first')!.parentObject).toBe('CronJob/app');
    expect(output.results.find(row => row.kind === 'CronJob')!.relatedFindingIds).toHaveLength(1);
  });
});

describe('reviewed workload fixes', () => {
  const opts = { kubeconfig, namespace: 'demo', filters: ['Deployment', 'Pod'] };
  const meta = (kind: string) => ({ name: 'app', namespace: 'demo', uid: kind + '0', resourceVersion: '5', generation: 1 });
  const owner = (kind: string) => ({ kind, name: 'app', uid: kind + '0', apiVersion: 'apps/v1', controller: true });
  const containers = () => [{ name: 'web', image: 'test:v1', resources: { limits: { memory: '64Mi' } } }];
  beforeEach(() => {
    data.Deployment = [{ metadata: meta('Deployment'), spec: { replicas: 1, template: { spec: { containers: containers() } } },
      status: { observedGeneration: 1, availableReplicas: 0 } }];
    data.ReplicaSet = [{ metadata: { ...meta('ReplicaSet'), ownerReferences: [owner('Deployment')] },
      spec: { replicas: 1 }, status: { readyReplicas: 1 } }];
    data.Pod = [{ metadata: { ...meta('Pod'), ownerReferences: [owner('ReplicaSet')] },
      spec: { containers: containers() }, status: { phase: 'Running', containerStatuses: [{
        name: 'web', ready: false, restartCount: 3, state: { waiting: { reason: 'CrashLoopBackOff' } },
        lastState: { terminated: { reason: 'OOMKilled', exitCode: 137 } },
      }] } }];
  });

  async function setup(healthy = true) {
    const patch = vi.fn(async (q: any) => {
      const obj = structuredClone(data.Deployment[0]);
      obj.spec.template.spec.containers[0].resources.limits.memory = '128Mi';
      if (q.dryRun === 'All') return obj;
      Object.assign(obj.metadata, { generation: 2, resourceVersion: '6' });
      obj.status = { observedGeneration: 2, readyReplicas: 1, availableReplicas: 1, replicas: 1, updatedReplicas: 1 };
      data.Deployment[0] = obj;
      if (healthy) {
        data.Pod[0].metadata.uid = 'new-pod';
        data.Pod[0].spec = structuredClone(obj.spec.template.spec);
        data.Pod[0].status = { phase: 'Running', conditions: [condition('Ready')],
          containerStatuses: [{ name: 'web', ready: true, state: { running: {} }, restartCount: 0 }] };
      }
      return obj;
    });
    vi.mocked(KubeConfig.prototype.makeApiClient).mockReturnValue(new Proxy(api, {
      get: (t, k) => k === 'patchNamespacedDeployment' ? patch : Reflect.get(t, k),
    }) as never);
    const { output } = await scan(opts);
    const deployment = output.results.find(r => r.kind === 'Deployment')!;
    const cause = podCause(output, deployment);
    expect(cause).toMatchObject({ fault: 'memory', container: 'web', uid: 'Pod0' });
    const draft = await prepareFix(output, opts, cause!, AbortSignal.timeout(5000));
    return { draft, patch, output, deployment };
  }

  it('diagnoses the verified OOM behind a Deployment availability failure through Python', async () => {
    const { draft, output, deployment } = await setup();
    const incident = councilIncident(output, deployment, false, []);
    expect(incident.header.primary?.fault).toBe('memory');
    const result = await runAgentCouncilProcess({ incident, context: {}, failureText: '', timeoutMs: 4000 });
    expect(result.rootCause).toContain('OOMKilled');
    expect(result.evidenceCitations).toContain(draft.session.cause.observationId);
  });

  it('diagnoses a single OOM through both unavailable controllers in a named scan', async () => {
    data.ReplicaSet[0].status.readyReplicas = 0;
    const { output } = await scan({ kubeconfig, namespace: 'demo', targetResource: 'deployment/app' });
    expect(output.coverage?.status).toBe('complete');
    for (const kind of ['Deployment', 'ReplicaSet']) {
      const row = output.results.find(r => r.kind === kind)!;
      const incident = councilIncident(output, row, false, []);
      expect(incident.header.primary?.fault).toBe('memory');
      const diagnosis = await runAgentCouncilProcess({ incident, context: {}, failureText: '', timeoutMs: 4000 });
      expect(diagnosis.rootCause).toContain('OOMKilled');
      expect(diagnosis.evidenceCitations).toContain(incident.header.primary!.id);
    }
  });

  it.each([false, true])('preserves an OOM diagnosis at 83 restarts, with BackOff event=%s', async withEvent => {
    data.Pod[0].status.containerStatuses[0].restartCount = 83;
    data.ReplicaSet[0].status.readyReplicas = 0;
    if (withEvent) data.Event = [{ type: 'Warning', reason: 'BackOff',
      involvedObject: { kind: 'Pod', name: 'app', namespace: 'demo', uid: 'Pod0', fieldPath: 'spec.containers{web}' },
      message: 'Back-off restarting failed container web in pod app_demo' }];
    const { output } = await scan({ kubeconfig, namespace: 'demo', profile: 'core' });
    expect(output.results).toHaveLength(3);
    for (const row of output.results) {
      expect(councilIncident(output, row, false, []).header.primary?.fault).toBe('memory');
    }
  });

  it('keeps independent ReplicaSet failures in the specialist investigation', async () => {
    data.ReplicaSet[0].status = { readyReplicas: 0, conditions: [{ type: 'ReplicaFailure', status: 'True' }] };
    const { output } = await scan({ kubeconfig, namespace: 'demo', profile: 'core' });
    for (const kind of ['Deployment', 'ReplicaSet']) {
      const row = output.results.find(r => r.kind === kind)!;
      expect(councilIncident(output, row, false, []).header.primary).toBeUndefined();
    }
  });

  it('does not collapse multiple failing Pods with identical display symptoms', async () => {
    data.ReplicaSet[0].status.readyReplicas = 0;
    const second = structuredClone(data.Pod[0]);
    Object.assign(second.metadata, { name: 'second', uid: 'Pod1' });
    data.Pod.push(second);
    const { output } = await scan({ kubeconfig, namespace: 'demo', profile: 'core' });
    for (const kind of ['Deployment', 'ReplicaSet']) {
      const row = output.results.find(r => r.kind === kind)!;
      expect(councilIncident(output, row, false, []).header.primary).toBeUndefined();
    }
  });

  it.each(['sidecar', 'replica'])('requires a specific Pod and container for mixed faults (%s)', async scenario => {
    const image = { name: 'web', ready: false, restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff' } } };
    if (scenario === 'sidecar') {
      data.Pod[0].spec.containers.push({ name: 'proxy', image: 'missing' });
      data.Pod[0].status.containerStatuses.push({ ...image, name: 'proxy' });
    } else {
      const second = structuredClone(data.Pod[0]);
      Object.assign(second.metadata, { name: 'second', uid: 'Pod1' });
      second.status.containerStatuses = [image];
      data.Pod.push(second);
    }
    const { output } = await scan(opts);
    const parent = output.results.find(row => row.kind === 'Deployment')!;
    parent.relatedFindingIds = parent.relatedFindingIds!.slice(0, 1);
    expect(podCause(output, parent)).toBeUndefined();
    const pods = output.results.filter(row => row.kind === 'Pod');
    if (scenario === 'sidecar') expect(podCause(output, pods[0])).toBeUndefined();
    const faults = pods.flatMap(row => row.errors.map(error => podCause(output, row, error)?.fault));
    expect(new Set(faults)).toEqual(new Set(['memory', 'image']));
  });

  it('does not offer a limit change for historical OOM kills on a ready container', async () => {
    Object.assign(data.Pod[0].status.containerStatuses[0], { ready: true, state: { running: {} } });
    const { output } = await scan(opts);
    for (const row of output.results) expect(podCause(output, row)).toBeUndefined();
  });

  it.each([true, false])('verifies the actual Pods after rollout (healthy=%s)', async healthy => {
    const { draft, patch } = await setup(healthy);
    expect(draft.suggested).toBe('128Mi');
    expect(patch).not.toHaveBeenCalled();
    await previewFix(draft, '128Mi');
    expect(patch.mock.calls[0][0]).toMatchObject({ name: 'app', namespace: 'demo', dryRun: 'All', body: [
      { op: 'test', path: '/metadata/uid', value: 'Deployment0' },
      { op: 'test', path: '/metadata/resourceVersion', value: '5' },
      { op: 'test', value: 'web' }, { op: 'test', value: '64Mi' },
      { op: 'replace', path: '/spec/template/spec/containers/0/resources/limits/memory', value: '128Mi' },
    ] });
    const delay = vi.mocked(timers.setTimeout).mockResolvedValueOnce(undefined);
    expect(await applyAndVerify(draft, '128Mi', vi.fn())).toBe(healthy);
    expect(delay).toHaveBeenCalledWith(5000, undefined, expect.anything());
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[1][0].dryRun).toBeUndefined();
    await expect(applyAndVerify(draft, '128Mi', vi.fn())).rejects.toThrow(/preview/i);
  });

  it.each([
    ['stale limit', (pod: any) => { pod.spec.containers[0].resources.limits.memory = '64Mi'; }],
    ['changed image', (pod: any) => { pod.spec.containers[0].image = 'other:v2'; }],
    ['missing status', (pod: any) => { delete pod.status.containerStatuses; }],
    ['missing running state', (pod: any) => { pod.status.containerStatuses[0].state = {}; }],
    ['terminating Pod', (pod: any) => { pod.metadata.deletionTimestamp = new Date(); }],
    ['pending Pod', (pod: any) => { pod.status.phase = 'Pending'; }],
    ['unready condition', (pod: any) => { pod.status.conditions = [condition('Ready', 'False')]; }],
    ['non-controller owner', (pod: any) => { pod.metadata.ownerReferences[0].controller = false; }],
    ['detached ReplicaSet', () => { data.ReplicaSet[0].metadata.ownerReferences[0].controller = false; }],
    ['changed owner group', (pod: any) => { pod.metadata.ownerReferences[0].apiVersion = 'other/v1'; }],
  ] as const)('does not report resolution from controller counts alone with %s', async (_, change) => {
    const { draft, patch } = await setup();
    await previewFix(draft, '128Mi');
    vi.mocked(timers.setTimeout).mockImplementationOnce(async () => { change(data.Pod[0]); });
    expect(await applyAndVerify(draft, '128Mi', vi.fn())).toBe(false);
    expect(patch).toHaveBeenCalledTimes(2);
  });

  it('does not accept a healthy first replica when another still runs the old template', async () => {
    const { draft } = await setup();
    await previewFix(draft, '128Mi');
    vi.mocked(timers.setTimeout).mockImplementationOnce(async () => {
      const extra = structuredClone(data.Pod[0]);
      Object.assign(extra.metadata, { uid: 'second', name: 'second' });
      extra.spec.containers[0].resources.limits.memory = '64Mi';
      data.Pod.push(extra);
    });
    expect(await applyAndVerify(draft, '128Mi', vi.fn())).toBe(false);
  });

  it('rejects an aborted preview session before issuing a write', async () => {
    const { draft, patch, output } = await setup();
    const controller = new AbortController();
    const cancellable = await prepareFix(output, opts, draft.session.cause, controller.signal);
    await previewFix(cancellable, '128Mi');
    controller.abort();
    await expect(applyAndVerify(cancellable, '128Mi', vi.fn())).rejects.toThrow(/abort/i);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('invalidates a late dry run when a newer review failed', async () => {
    const { draft, patch } = await setup();
    let finish!: (obj: any) => void;
    patch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = previewFix(draft, '128Mi');
    await expect(previewFix(draft, '32Mi')).rejects.toThrow(/larger/);
    const preview = structuredClone(data.Deployment[0]);
    preview.spec.template.spec.containers[0].resources.limits.memory = '128Mi';
    finish(preview);
    await expect(pending).rejects.toThrow(/superseded/i);
    await expect(applyAndVerify(draft, '128Mi', vi.fn())).rejects.toThrow(/preview/i);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('blocks skipped, refused, modified and stale previews', async () => {
    const { draft, patch } = await setup();
    await expect(applyAndVerify(draft, '128Mi', vi.fn())).rejects.toThrow(/preview/i);
    await expect(previewFix(draft, '32Mi')).rejects.toThrow(/larger/);
    expect(patch).not.toHaveBeenCalled();
    patch.mockRejectedValueOnce({ code: 403 });
    await expect(previewFix(draft, '128Mi')).rejects.toMatchObject({ code: 403 });
    await expect(applyAndVerify(draft, '128Mi', vi.fn())).rejects.toThrow(/preview/i);
    await previewFix(draft, '128Mi');
    await expect(applyAndVerify(draft, '256Mi', vi.fn())).rejects.toThrow(/preview/i);
    await previewFix(draft, '128Mi');
    data.Deployment[0].metadata.resourceVersion = '6';
    await expect(applyAndVerify(draft, '128Mi', vi.fn())).rejects.toThrow(/changed/);
    expect(patch.mock.calls.every(([q]) => q.dryRun === 'All')).toBe(true);
  });

  it('requires a trusted replacement image and scopes a standalone Pod patch', async () => {
    delete data.Pod[0].metadata.ownerReferences;
    data.Pod[0].status.containerStatuses[0].state = { waiting: { reason: 'ImagePullBackOff' } };
    const { output } = await scan(opts);
    const cause = podCause(output, output.results.find(r => r.kind === 'Pod')!)!;
    expect(cause.fault).toBe('image');
    const patch = vi.fn(async () => {
      const updated = structuredClone(data.Pod[0]);
      updated.spec.containers[0].image = 'registry.example/app:v2';
      return updated;
    });
    vi.mocked(KubeConfig.prototype.makeApiClient).mockReturnValue(new Proxy(api, {
      get: (t, k) => k === 'patchNamespacedPod' ? patch : Reflect.get(t, k),
    }) as never);
    const draft = await prepareFix(output, opts, cause, AbortSignal.timeout(5000));
    expect(draft.suggested).toBe('');
    await expect(previewFix(draft, 'test:v2; echo hello')).rejects.toThrow(/trusted image/);
    expect(patch).not.toHaveBeenCalled();
    await previewFix(draft, 'registry.example/app:v2');
    expect(patch).toHaveBeenCalledWith(expect.objectContaining({
      dryRun: 'All', body: expect.arrayContaining([{ op: 'replace', path: '/spec/containers/0/image', value: 'registry.example/app:v2' }]),
    }), expect.anything());
  });

  it('requires a matching container readiness event before offering an HTTP probe change', async () => {
    data.Pod[0].status.containerStatuses = [{ name: 'web', ready: false, state: { running: {} } }];
    for (const spec of [data.Pod[0].spec, data.Deployment[0].spec.template.spec]) {
      spec.containers[0].readinessProbe = { httpGet: { path: '/wrong', port: 8080 } };
    }
    data.Event = [{ type: 'Warning', reason: 'Unhealthy', message: 'Readiness probe failed: status 404',
      involvedObject: { kind: 'Pod', name: 'app', namespace: 'demo', uid: 'wrong', fieldPath: 'spec.containers{web}' } }];
    const wrong = await scan(opts);
    expect(podCause(wrong.output, wrong.output.results[0])).toBeUndefined();
    data.Event[0].involvedObject.uid = 'Pod0';
    const { output } = await scan(opts);
    const cause = podCause(output, output.results.find(r => r.kind === 'Deployment')!)!;
    expect(cause.fault).toBe('readiness');
    const draft = await prepareFix(output, opts, cause, AbortSignal.timeout(5000));
    await expect(previewFix(draft, '65536')).rejects.toThrow(/port/);
    expect(draft.current).toBe('8080/wrong');
  });

  it('rejects a different cluster and a detached owner without sending a patch', async () => {
    const { draft, output, patch } = await setup();
    const changed = { ...output, scope: { ...output.scope!, clusterId: 'unrelated' } } as typeof output;
    await expect(prepareFix(changed, opts, draft.session.cause, AbortSignal.timeout(5000))).rejects.toThrow(/cluster/);
    data.Pod[0].metadata.ownerReferences = [];
    await expect(prepareFix(output, opts, draft.session.cause, AbortSignal.timeout(5000))).rejects.toThrow(/ownership/);
    expect(patch).not.toHaveBeenCalled();
  });

  it('does not call incomplete post-patch Pod coverage resolved', async () => {
    const { draft } = await setup();
    await previewFix(draft, '128Mi');
    vi.mocked(timers.setTimeout).mockImplementationOnce(async () => { denied = 'Pod'; });
    expect(await applyAndVerify(draft, '128Mi', vi.fn())).toBe(false);
  });

  it('refuses a replaced Pod even with the same name', async () => {
    const { draft, patch } = await setup();
    await previewFix(draft, '128Mi');
    data.Pod[0].metadata.uid = 'different';
    await expect(applyAndVerify(draft, '128Mi', vi.fn())).rejects.toThrow(/replaced/);
    expect(patch).toHaveBeenCalledTimes(1);
  });
});

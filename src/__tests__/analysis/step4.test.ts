import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { scan } from '../../analysis/scan';
import { validSchedule } from '../../analyzers/schedule';
import { matches } from '../../analyzers/inspect';
import { usesConfig } from '../../analyzers/workload-checks';
import { parseK8sCpuQuantity, parseK8sMemoryQuantity } from '../../kubernetes/pods';

vi.mock('../../config/store', () => ({ getConfig: () => ({}) }));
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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { registry } from '../../analyzers';
import { registerIntegrations } from '../../integrations/integrations';
import { scan } from '../../analysis/scan';
import { validateConfig } from '../../integrations/prometheus/config';

vi.mock('../../config/store', () => ({ getConfig: () => ({}) }));
registerIntegrations();
const kinds = ['Deployment', 'Service', 'ConfigMap', 'Secret', 'Namespace', 'Event', 'Pod', 'DeviceClass',
  'TriggerAuthentication', 'ClusterTriggerAuthentication', ...registry.profile('optional-crds'),
  'ScaledJob', 'ScaledObject', 'PolicyReport', 'ClusterPolicyReport'];
const plural = (kind: string) => ({ ValidatingAdmissionPolicy: 'validatingadmissionpolicies', DeviceClass: 'deviceclasses' }[kind] ?? kind.toLowerCase() + 's');
const ranges = new Map(kinds.map(kind => [kind, registry.requirement(kind)]));
let data: Record<string, any[]>, denied: string, absent: string, draVersion: string;
const reads: Array<{ kind: string; selector?: string }> = [];
beforeEach(() => {
  data = {}; denied = ''; absent = ''; draVersion = 'v1'; reads.length = 0;
  vi.spyOn(KubeConfig.prototype, 'loadFromDefault').mockImplementation(function(this: KubeConfig) {
    this.loadFromOptions({ clusters: [{ name: 'fixture', server: 'https://fixture.invalid' }], users: [{ name: 'u' }],
      contexts: [{ name: 'fixture', user: 'u', cluster: 'fixture' }], currentContext: 'fixture' });
  });
  vi.spyOn(KubeConfig.prototype, 'makeApiClient').mockReturnValue(new Proxy({}, {
    get: (_, method: string) => async (q: any = {}) => {
      if (method === 'getAPIResources') {
        const version = q.group ? q.group + '/' + q.version : 'v1';
        if (q.group === 'resource.k8s.io' && q.version !== draVersion) throw { code: 404 };
        return { groupVersion: version, resources: [...ranges].filter(([kind, r]) => kind !== absent &&
          (r.apiVersion === version || q.group === 'resource.k8s.io' && r.apiVersion.startsWith(q.group + '/')))
          .map(([kind, r]) => ({ kind, name: plural(kind), namespaced: r.scope === 'namespaced' })) };
      }
      const kind = q.plural ? kinds.find(k => plural(k) === q.plural) : method.replace(/^(list|read)(Namespaced)?/, '').replace('ForAllNamespaces', '');
      if (!kind) throw Error('Unexpected SDK call ' + method);
      reads.push({ kind, selector: q.labelSelector });
      if (kind === denied) throw { code: 403 };
      const items = (data[kind] ?? []).map((obj, i) => ({ ...obj, metadata: { name: 'test', uid: kind + i,
        namespace: ranges.get(kind)?.scope === 'namespaced' ? 'demo' : undefined, ...obj.metadata } }));
      if (method.startsWith('read')) {
        const item = items.find(o => o.metadata.name === q.name);
        if (!item) throw { code: 404 };
        return item;
      }
      return { items: items.filter(o => (!q.fieldSelector?.startsWith('metadata.name=') || o.metadata.name === q.fieldSelector.slice(14)) &&
        (!q.labelSelector || o.metadata.labels?.root === 'yes')) };
    },
  }) as never);
});
afterEach(() => vi.restoreAllMocks());
async function run(filter: string, extra = {}) {
  const { output } = await scan({ filters: [filter], ...extra });
  return output;
}
const badCondition = (type: string) => ({ status: { conditions: [{ type, status: 'False' }] } });
const pod = { spec: { containers: [{ name: 'prometheus', volumeMounts: [{ mountPath: '/etc/prometheus', name: 'conf' }] }],
  volumes: [{ name: 'conf', configMap: { name: 'test' } }] } };
const goodTemplate = { spec: { jobTargetRef: { template: { spec: { containers: [{ name: 'app', image: 'test' }] } } } } };
const broken: Record<string, any> = {
  ValidatingAdmissionPolicy: { status: { typeChecking: { expressionWarnings: [{ fieldRef: 'expression', warning: 'invalid' }] } } },
  ValidatingAdmissionPolicyBinding: { spec: { policyName: 'absent' } },
  ResourceClaim: { spec: { devices: { requests: [{ firstAvailable: [{ deviceClassName: 'absent' }] }] } } },
  NodePool: { spec: { limits: { cpu: 1 } }, status: { resources: { cpu: '1000m' } } },
  NodeClaim: badCondition('Initialized'), ClusterCatalog: {}, ClusterExtension: {},
  ClusterServiceVersion: { status: { phase: 'Failed' } },
  Subscription: { status: { state: 'AtLatestKnown', conditions: [{ type: 'ResolutionFailed', status: 'True' }] } },
  InstallPlan: { status: { phase: 'Failed', message: 'install failed' } },
  CatalogSource: { status: { connectionState: { lastObservedState: 'TRANSIENT_FAILURE' } } },
  OperatorGroup: {}, ScaledObject: { spec: { scaleTargetRef: { name: 'absent' } } }, ScaledJob: {},
  PolicyReport: { results: [{ policy: 'policy', rule: 'rule', result: 'fail' }] },
  ClusterPolicyReport: { results: [{ policy: 'policy', rule: 'rule', result: 'error' }] }, PrometheusConfig: pod,
};
const healthy: Record<string, any> = {
  ValidatingAdmissionPolicyBinding: { spec: { policyName: 'test' } },
  ResourceClaim: { spec: { devices: { requests: [{ exactly: { deviceClassName: 'test' } }] } } },
  NodePool: { spec: { limits: { cpu: 0 } }, status: { resources: { cpu: '1000m' } } },
  NodeClaim: { metadata: { generation: 2 }, status: { conditions: [{ type: 'Registered', status: 'False', observedGeneration: 1 }] } },
  ClusterCatalog: { spec: { source: { image: { ref: 'repo/catalog:latest' } } } },
  ClusterExtension: { spec: { source: { sourceType: 'Catalog', catalog: { packageName: 'operator' } } } },
  InstallPlan: { status: { phase: 'Complete' } }, ClusterServiceVersion: { status: { phase: 'Succeeded' } },
  Subscription: { status: { state: 'AtLatestKnown' } }, CatalogSource: { status: { connectionState: { lastObservedState: 'READY' } } },
  ScaledObject: { spec: { scaleTargetRef: { name: 'test' } } }, ScaledJob: goodTemplate,
  PolicyReport: { results: [{ result: 'pass' }] }, ClusterPolicyReport: { results: [{ result: 'skip' }] }, PrometheusConfig: pod,
};
describe.each(Object.keys(broken))('%s through the discovery and evidence pipeline', filter => {
  const kind = registry.describe(filter).subject!.kind;
  it('reports a broken object with linked evidence', async () => {
    data[kind] = [broken[filter]];
    if (filter === 'PrometheusConfig') data.ConfigMap = [{ data: { 'prometheus.yml': 'scrape_configs: broken' } }];
    if (kind === 'OperatorGroup') data[kind].push({ metadata: { name: 'other' } });
    const out = await run(filter);
    expect(out.coverage?.status, out.errors.join()).toBe('complete');
    expect(out.findings?.length).toBeGreaterThan(0);
    for (const finding of out.findings!) expect(finding.evidenceIds.every(id => out.evidence!.some(e => e.id === id))).toBe(true);
  });
  it('accepts a healthy object', async () => {
    data.ValidatingAdmissionPolicy = [{}]; data.Deployment = [{}]; data.DeviceClass = [{}];
    data.ConfigMap = [{ data: { 'prometheus.yml': 'scrape_configs: [{job_name: healthy}]' } }];
    data[kind] = [healthy[filter] ?? {}];
    const out = await run(filter);
    expect(out.coverage?.status, out.errors.join()).toBe('complete');
    expect(out.findings).toEqual([]);
  });
  it('distinguishes an unserved API from a denied list', async () => {
    absent = kind;
    const missing = await run(filter);
    expect(missing.coverage?.checks[0].outcome).toBe('unsupported');
    absent = ''; denied = kind;
    const blocked = await run(filter);
    expect(blocked.evidence?.some(e => e.outcome === 'forbidden')).toBe(true);
    expect(blocked.findings).toEqual([]);
  });
});

it('negotiates the served DRA version and drops root selectors for DeviceClass lookup', async () => {
  draVersion = 'v1beta1';
  data.ResourceClaim = [{ metadata: { labels: { root: 'yes' } }, spec: { devices: { requests: [{ deviceClassName: 'test' }] } } }];
  data.DeviceClass = [{}];
  const out = await run('ResourceClaim', { labelSelector: 'root=yes' });
  expect(out.coverage?.status).toBe('complete');
  expect(out.findings).toEqual([]);
  expect(out.evidence?.some(e => e.subject.runtime === 'kubernetes' && e.subject.apiVersion === 'v1beta1')).toBe(true);
  expect(reads).toContainEqual({ kind: 'DeviceClass', selector: undefined });
});

it('distinguishes KEDA missing auth, missing key, missing Secret and denied Secret without exporting values', async () => {
  data.ScaledJob = [{ spec: { ...goodTemplate.spec, triggers: [{ authenticationRef: { name: 'test' } }] } }];
  expect((await run('ScaledJob')).findings?.[0].text).toMatch(/Missing TriggerAuthentication/);
  data.TriggerAuthentication = [{ spec: { secretTargetRef: [{ name: 'test', key: 'wanted' }] } }];
  expect((await run('ScaledJob')).findings?.[0].text).toMatch(/Missing Secret/);
  data.Secret = [{ data: { other: 'confidential-marker' } }];
  const missingKey = await run('ScaledJob');
  expect(missingKey.findings?.[0].text).toMatch(/Missing key/);
  expect(JSON.stringify(missingKey)).not.toContain('confidential-marker');
  denied = 'Secret';
  const blocked = await run('ScaledJob');
  expect(blocked.coverage?.status).not.toBe('complete');
  expect(blocked.findings).toEqual([]);
});

it('validates bounded Prometheus config without returning YAML fragments', () => {
  expect(validateConfig('scrape_configs: [{job_name: test, relabel_configs: [{action: hashmod}]}]', false).errors[0].code).toBe('relabel-rule');
  expect(JSON.stringify(validateConfig('secret-marker: [', false))).not.toContain('secret-marker');
  expect(() => validateConfig('x'.repeat(262145), false)).toThrow(/budget/);
});

it('keeps both existing profiles intact and selects optional checks explicitly', () => {
  expect(registry.defaults()).toEqual(['Pod', 'Deployment', 'Service', 'PersistentVolumeClaim', 'Node']);
  expect(registry.profile('k8sgpt-core')).toHaveLength(14);
  expect(registry.profile('optional-crds')).toHaveLength(12);
  expect(registry.profile('integrations')).toHaveLength(5);
});

it.each([
  ['ResourceClaim', 'DeviceClass'], ['ValidatingAdmissionPolicyBinding', 'ValidatingAdmissionPolicy'],
  ['ScaledObject', 'Deployment'], ['PrometheusConfig', 'ConfigMap'],
])('does not turn a denied %s dependency into a missing reference', async (filter, dependency) => {
  data[registry.describe(filter).subject!.kind] = [broken[filter]];
  denied = dependency;
  const out = await run(filter);
  expect(out.coverage?.status).not.toBe('complete');
  expect(out.evidence?.some(e => e.subject.kind === dependency && e.outcome === 'forbidden')).toBe(true);
  expect(out.findings).toEqual([]);
});

it('finds competing OperatorGroups even when the other group fails the root selector', async () => {
  data.OperatorGroup = [{ metadata: { labels: { root: 'yes' } } }, { metadata: { name: 'other' } }];
  const out = await run('OperatorGroup', { labelSelector: 'root=yes' });
  expect(out.findings?.map(f => f.subject.name)).toEqual(['test']);
});
it('keeps manual InstallPlan approval informational and ignores copied CSVs only across namespaces', async () => {
  data.InstallPlan = [{ spec: { approval: 'Manual' }, status: { phase: 'RequiresApproval' } }];
  expect((await run('InstallPlan')).findings?.[0]).toMatchObject({ severity: 'info', text: 'Awaiting manual approval' });
  data.ClusterServiceVersion = [{ status: { phase: 'Failed', reason: 'Copied' } }];
  expect((await run('ClusterServiceVersion')).findings).toEqual([]);
  expect((await run('ClusterServiceVersion', { namespace: 'demo' })).findings).toHaveLength(1);
});
it('compares large NodePool quantities without rounding up to the limit', async () => {
  data.NodePool = [{ spec: { limits: { cpu: '9007199254740993' } }, status: { resources: { cpu: '9007199254740992' } } }];
  expect((await run('NodePool')).findings).toEqual([]);
});
it('records validator capability and relabel context without emitting configuration values', async () => {
  data.Pod = [pod]; data.ConfigMap = [{ data: { 'prometheus.yml':
    'scrape_configs: [{job_name: private-marker, kubernetes_sd_configs: [{role: pod}], relabel_configs: [{action: keep}]}]' } }];
  const out = await run('PrometheusConfig');
  expect(out.findings).toEqual([]);
  expect(out.evidence?.find(e => e.source.collector === 'get')?.value).toMatchObject({
    validator: 'yaml-and-scrape-structure/v1', scrapeJobs: 1, relabelRules: 1, kubernetesDiscoveryJobs: 1 });
  expect(JSON.stringify(out)).not.toContain('private-marker');
});
it.each(['NodeClaim', 'ClusterCatalog', 'Subscription', 'PolicyReport'])('accepts an empty served %s collection', async filter => {
  const out = await run(filter);
  expect(out.coverage?.status).toBe('complete');
  expect(out.findings).toEqual([]);
});

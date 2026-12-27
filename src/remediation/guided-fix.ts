import { KubernetesObjectApi, PatchStrategy, type KubernetesObject, type V1Container, type V1ObjectMeta, type V1Pod, type V1PodSpec } from '@kubernetes/client-node';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Failure } from '../analyzers/types';
import type { AnalysisOptions, AnalysisOutput } from '../analysis/types';
import { getK8sApi, type KubernetesClientOptions } from '../kubernetes/client';
import { statusCode } from '../kubernetes/discovery';
import { parseK8sCpuQuantity, parseK8sMemoryQuantity } from '../kubernetes/pods';
import { likelyCause, type CrashCause } from './crash-cause';
import { crashLogs, leakWarning, raisedFrom, rememberLimit } from './evidence';
import { fixClient, FixError } from './workload-fix';

/**
 * Fixes for findings without a single known field to correct. The user supplies the value,
 * Kubernetes validates it with a dry run, and nothing is written before the user approves it.
 */
type Dict = Record<string, any>;
type Resource = KubernetesObject & { spec?: Dict; status?: Dict; data?: Dict };
type Ref = { apiVersion: string; kind: string; name: string; namespace?: string; uid: string };
type Change = { field: string; old?: string; value: string } & (
  | { type: 'patch'; body: Dict; target: Resource }
  | { type: 'create'; object: Resource }
  | { type: 'recreate'; pod: Resource; object: Resource }
);
type Plan = {
  target: Resource; container?: string; summary: string; prompt: string; note: string; warning: string;
  current: string; suggested: string; secret?: boolean; logs?: string[]; likely?: CrashCause; history?: string; build: (input: string) => Change;
};
export interface GuidedDraft extends Omit<Plan, 'build' | 'target'> {
  context: string;
  target: { kind: string; name: string; namespace: string; uid: string };
}
type Session = { client: KubernetesClientOptions; api: KubernetesObjectApi; subject: Ref; plan: Plan; review?: { input: string; change: Change } };
type Progress = (message: string, stage: 'apply' | 'verify') => void;
const sessions = new WeakMap<GuidedDraft, Session>();

const CONTROLLERS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob']);
const BUILT_IN_GROUP = /^(?:v1|(?:apps|batch|autoscaling|policy)\/.+|[a-z.]+\.k8s\.io\/.+)$/;
// Gateway API and other CRDs share the k8s.io suffix but do not support strategic merge.
const CRD_GROUP = /^(?:gateway\.networking|.+\.x)\.k8s\.io\//;
const strategic = (apiVersion = '') => BUILT_IN_GROUP.test(apiVersion) && !CRD_GROUP.test(apiVersion);
const EXAMPLES: Record<string, string> = {
  Deployment: 'spec.replicas=2', StatefulSet: 'spec.replicas=2', ReplicaSet: 'spec.replicas=2',
  Service: 'spec.selector.app=my-app', HorizontalPodAutoscaler: 'spec.maxReplicas=5', CronJob: 'spec.schedule=*/5 * * * *',
  Node: 'spec.unschedulable=false', PodDisruptionBudget: 'spec.minAvailable=1', Ingress: 'spec.ingressClassName=nginx',
};

const header = (ref: Ref) => ({ apiVersion: ref.apiVersion, kind: ref.kind, metadata: { name: ref.name, namespace: ref.namespace } });
const label = (o: Resource) => o.kind + '/' + o.metadata?.name;

async function read(api: KubernetesObjectApi, ref: Ref): Promise<Resource> {
  const live = await api.read(header(ref)) as Resource;
  if (!live.metadata?.uid || live.metadata.uid !== ref.uid || live.metadata.deletionTimestamp) {
    throw new FixError('The original resource is missing, replaced or terminating. Refresh the scan.');
  }
  // Responses do not always repeat these for typed resources.
  live.apiVersion = ref.apiVersion;
  live.kind = ref.kind;
  return live;
}

const refOf = (o: Resource): Ref => ({ apiVersion: o.apiVersion!, kind: o.kind!, name: o.metadata!.name!, namespace: o.metadata!.namespace, uid: o.metadata!.uid! });

/** Changes to a managed Pod are lost, so follow verified owners to the resource that holds the template. */
async function topOwner(api: KubernetesObjectApi, start: Resource): Promise<Resource> {
  let current = start;
  for (let depth = 0; depth < 4; depth++) {
    const owner = current.metadata?.ownerReferences?.find(o => o.controller);
    if (!owner || !CONTROLLERS.has(owner.kind)) return current;
    current = await read(api, { ...owner, namespace: start.metadata!.namespace });
  }
  return current;
}

function podSpec(o: Resource): V1PodSpec | undefined {
  if (o.kind === 'Pod') return o.spec as V1PodSpec;
  return (o.kind === 'CronJob' ? o.spec?.jobTemplate?.spec?.template?.spec : o.spec?.template?.spec) as V1PodSpec | undefined;
}

function templatePatch(o: Resource, spec: Dict): Dict {
  if (o.kind === 'Pod') return { spec };
  const template = { spec: { template: { spec } } };
  return o.kind === 'CronJob' ? { spec: { jobTemplate: template } } : template;
}

function isReady(pod: V1Pod) {
  return pod.status?.phase === 'Succeeded' || !!pod.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True');
}

/** A controller finding does not name the failing Pod. Choose an unready one it really owns. */
async function failingPod(client: KubernetesClientOptions, api: KubernetesObjectApi, controller: Resource) {
  const labels = controller.spec?.selector?.matchLabels as Record<string, string> | undefined;
  const namespace = controller.metadata?.namespace;
  if (!labels || !namespace) return;
  const { items } = await getK8sApi(client).listNamespacedPod({ namespace,
    labelSelector: Object.entries(labels).map(([k, v]) => k + '=' + v).join(',') });
  for (const item of items.filter(p => !isReady(p) && !p.metadata?.deletionTimestamp).slice(0, 5)) {
    const pod: Resource = { ...item, apiVersion: 'v1', kind: 'Pod' } as Resource;
    let owner = pod;
    try { owner = await topOwner(api, pod); } catch { continue; }
    const direct = pod.metadata?.ownerReferences?.some(o => o.controller && o.uid === controller.metadata?.uid);
    if (direct || owner.metadata?.uid === controller.metadata?.uid) return pod;
  }
}

type Need = { kind: 'Secret' | 'ConfigMap'; name: string; key?: string };
function configNeeds(spec: V1PodSpec): Need[] {
  const needs: Need[] = [];
  const add = (kind: Need['kind'], name?: string, key?: string, optional?: boolean) => { if (name && !optional) needs.push({ kind, name, key }); };
  for (const c of [...spec.initContainers ?? [], ...spec.containers]) {
    for (const env of c.env ?? []) {
      const { secretKeyRef: s, configMapKeyRef: m } = env.valueFrom ?? {};
      add('Secret', s?.name, s?.key, s?.optional);
      add('ConfigMap', m?.name, m?.key, m?.optional);
    }
    for (const from of c.envFrom ?? []) {
      add('Secret', from.secretRef?.name, undefined, from.secretRef?.optional);
      add('ConfigMap', from.configMapRef?.name, undefined, from.configMapRef?.optional);
    }
  }
  for (const v of spec.volumes ?? []) {
    const sources = [['Secret', v.secret?.secretName, v.secret], ['ConfigMap', v.configMap?.name, v.configMap]] as const;
    for (const [kind, name, source] of sources) {
      if (source?.items?.length) for (const item of source.items) add(kind, name, item.key, source.optional);
      else add(kind, name, undefined, source?.optional);
    }
  }
  return needs;
}

async function missingConfig(api: KubernetesObjectApi, target: Resource, pod: Resource): Promise<Plan | undefined> {
  const namespace = pod.metadata!.namespace!;
  const needs = configNeeds(pod.spec as V1PodSpec);
  const seen = new Map<string, Resource | null>();
  for (const { kind, name, key } of needs) {
    const id = kind + '/' + name;
    if (!seen.has(id)) {
      try {
        seen.set(id, await api.read({ apiVersion: 'v1', kind, metadata: { name, namespace } }) as Resource);
      } catch (error) {
        if (Number(statusCode(error)) !== 404) continue;
        seen.set(id, null);
      }
    }
    const found = seen.get(id);
    if (found === undefined) continue;
    const present = found && (!key || key in { ...found.data, ...(found as Dict).binaryData });
    if (present) continue;
    const secret = kind === 'Secret';
    const more = needs.filter(n => n.kind === kind && n.name === name && n.key && n.key !== key).length;
    return {
      target, secret, summary: id + (found ? ' has no key "' + key + '", which the Pod needs.' : ' does not exist, but the Pod needs it.'),
      prompt: key ? 'Value for key "' + key + '"' : 'First entry as KEY=value',
      note: (secret ? 'The value is hidden here and stored in the cluster. ' : '') +
        (more ? 'Other keys may also be missing. Press a again after this one.' : 'Use the real value the app expects.'),
      warning: found ? 'This adds one key to the existing ' + kind + '.' : 'This creates a new ' + kind + ' in ' + namespace + '.',
      current: found ? 'Key missing' : 'Not found', suggested: '',
      build(input) {
        const at = input.indexOf('=');
        const entry = key ? [key, input] : [input.slice(0, at).trim(), input.slice(at + 1)];
        if (!input || (!key && at < 1) || !/^[-._a-zA-Z0-9]{1,253}$/.test(entry[0])) throw new FixError(key ? 'Enter a value.' : 'Enter KEY=value.');
        const data = { [secret ? 'stringData' : 'data']: { [entry[0]]: entry[1] } };
        const shown = { field: id + ' ' + entry[0], value: secret ? '•••••• (' + entry[1].length + ' characters)' : entry[1] };
        if (found) {
          const live = { ...found, apiVersion: 'v1', kind };
          return { ...shown, type: 'patch', target: live, body: data };
        }
        return { ...shown, type: 'create', object: { apiVersion: 'v1', kind, metadata: { name, namespace }, ...data } as Resource };
      },
    };
  }
}

const recreateWarning = 'Kubernetes cannot change this field on a running Pod. KDM will DELETE this standalone Pod and create it again. Data in emptyDir volumes is lost.';

/** Rebuild a standalone Pod from its live spec without fields the server assigned. */
function podCopy(pod: Resource): Resource {
  const { name, namespace, labels, annotations } = pod.metadata!;
  const spec = structuredClone(pod.spec!) as Dict;
  delete spec.nodeName;
  delete spec.ephemeralContainers;
  const generated = (v: { name: string }) => v.name.startsWith('kube-api-access-');
  spec.volumes = spec.volumes?.filter((v: { name: string }) => !generated(v));
  for (const c of [...spec.containers, ...spec.initContainers ?? []]) {
    c.volumeMounts = c.volumeMounts?.filter((m: { name: string }) => !generated(m));
  }
  const kept = { ...annotations };
  delete kept['kubectl.kubernetes.io/last-applied-configuration'];
  return { apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace, labels, annotations: kept }, spec };
}

/** Change one container through its template, or by recreating a standalone Pod. */
function containerChange(target: Resource, name: string, patch: Dict, shown: { field: string; old?: string; value: string }, inPlace = false): Change {
  const list = podSpec(target)?.containers.some(c => c.name === name) ? 'containers' : 'initContainers';
  if (target.kind === 'Pod' && !inPlace) {
    const object = podCopy(target);
    const c = (object.spec![list] as Dict[]).find(x => x.name === name)!;
    if (patch.resources?.limits?.memory) rememberLimit(object.metadata!, c as V1Container);
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'env') c.env = [...(c.env ?? []).filter((e: Dict) => e.name !== value[0].name), { name: value[0].name, value: value[0].value }];
      else if (key === 'resources') for (const [k, v] of Object.entries(value as Dict)) c.resources = { ...c.resources, [k]: { ...c.resources?.[k], ...v } };
      else c[key] = value;
    }
    return { ...shown, type: 'recreate', pod: target, object };
  }
  return { ...shown, type: 'patch', target, body: templatePatch(target, { [list]: [{ name, ...patch }] }) };
}

const rolloutWarning = (target: Resource) => target.kind === 'Pod' ? recreateWarning
  : target.kind === 'CronJob' ? 'This changes the template for future Jobs. Existing Jobs are not changed.'
  : 'This updates the Pod template for all replicas and can trigger a rollout.';

function schedulingPlan(target: Resource, pod: Resource): Plan | undefined {
  const message = (pod as V1Pod).status?.conditions?.find(c => c.type === 'PodScheduled' && c.status === 'False')?.message ?? '';
  const resource = /Insufficient (cpu|memory)/.exec(message)?.[1] as 'cpu' | 'memory' | undefined;
  if (!resource) return;
  const parse = resource === 'cpu' ? parseK8sCpuQuantity : parseK8sMemoryQuantity;
  const amount = (c: V1Container) => parse(c.resources?.requests?.[resource] ?? '0');
  const largest = [...podSpec(target)?.containers ?? []].sort((a, b) => amount(b) - amount(a))[0];
  if (!largest || !amount(largest)) return;
  const old = largest.resources!.requests![resource];
  const start = resource === 'cpu' ? '100m' : '128Mi';
  return {
    target, container: largest.name, summary: 'No node has enough free ' + resource + ' for this Pod. It requests ' + old + '.',
    prompt: 'New ' + resource + ' request, lower than ' + old, current: old, suggested: parse(start) < amount(largest) ? start : '',
    note: 'The suggestion is only a small starting value. Use what the app really needs, or add node capacity instead.', warning: rolloutWarning(target),
    build(input) {
      if (!/^\d+(\.\d+)?(m|Mi|Gi|Ki)?$/.test(input) || parse(input) <= 0 || parse(input) >= amount(largest)) throw new FixError('Enter a lower ' + resource + ' request such as ' + start + '.');
      const limit = largest.resources?.limits?.[resource];
      // A limit equal to the old request was usually copied from it, but only the request blocks scheduling.
      return containerChange(target, largest.name, { resources: { requests: { [resource]: input } } },
        { field: 'resources/requests/' + resource + (limit ? ' (limit stays ' + limit + ')' : ''), old, value: input });
    },
  };
}

async function containerPlan(client: KubernetesClientOptions, target: Resource, pod: Resource, wanted?: string): Promise<Plan | undefined> {
  const statuses = [...(pod as V1Pod).status?.initContainerStatuses ?? [], ...(pod as V1Pod).status?.containerStatuses ?? []];
  const failing = statuses.filter(s => !s.ready && (s.state?.waiting || (s.state?.terminated && s.state.terminated.exitCode !== 0)));
  const status = failing.find(s => s.name === wanted) ?? (wanted ? undefined : failing[0]);
  if (!status) return;
  const spec = podSpec(target);
  const container = [...spec?.containers ?? [], ...spec?.initContainers ?? []].find(c => c.name === status.name);
  if (!container) return;
  const base = { target, container: container.name, warning: rolloutWarning(target) };
  const reason = status.state?.waiting?.reason ?? '';
  const last = status.state?.terminated ?? status.lastState?.terminated;

  if (/^(ImagePullBackOff|ErrImagePull|InvalidImageName|ErrImageNeverPull|ImageInspectError)$/.test(reason)) return {
    ...base, summary: 'The image cannot be used (' + reason + ').', prompt: 'Correct image including tag or digest', current: container.image ?? '', suggested: '',
    note: 'Use a trusted image. A registry access failure may need credentials instead.',
    warning: target.kind === 'Pod' ? 'Changing the image restarts this container.' : base.warning,
    build(input) {
      if (input === container.image || !/^[a-z0-9][a-z0-9./_:-]*(?::[\w][\w.-]{0,127}|@sha256:[a-f0-9]{64})$/.test(input)) throw new FixError('Enter a different, trusted image with a tag or sha256 digest.');
      return containerChange(target, container.name, { image: input }, { field: 'image', old: container.image, value: input }, true);
    },
  };

  const { name, namespace } = pod.metadata!;
  const { logs, lines } = await crashLogs(client, { name: name!, namespace: namespace! }, status);

  if (last?.reason === 'OOMKilled') {
    const from = await raisedFrom(client, target, container);
    const old = container.resources?.limits?.memory;
    const bytes = old ? parseK8sMemoryQuantity(old) : 0;
    return {
      ...base, logs, history: from && leakWarning(from, container.resources?.limits?.memory), summary: 'OOMKilled. The container ran out of memory.', prompt: 'New memory limit (Mi or Gi)', current: old ?? '(no limit)',
      // Repeating the same guess is not advice. After one raise the user has to choose.
      suggested: bytes && !from ? Math.ceil(bytes * 2 / 2 ** 20) + 'Mi' : '',
      note: from ? 'Check actual usage before raising it again.' : 'The suggestion is twice the current limit. An app that leaks memory will still run out.',
      build(input) {
        if (!/^[1-9]\d{0,6}(Mi|Gi)$/.test(input) || parseK8sMemoryQuantity(input) <= bytes) throw new FixError('Enter a larger limit such as 256Mi or 1Gi.');
        return containerChange(target, container.name, { resources: { limits: { memory: input } } }, { field: 'resources/limits/memory', old, value: input });
      },
    };
  }

  if (last && last.exitCode !== 0) {
    const command = [...container.command ?? [], ...container.args ?? []];
    return {
      ...base, logs, likely: likelyCause(lines), summary: 'The app itself exits with code ' + last.exitCode + '. ' + (logs.length ? 'Its last output is below.' : 'Check its logs for the reason.'),
      prompt: 'Set an environment variable (NAME=value), or a new command as a JSON array (["app","--flag"])',
      current: 'command ' + (command.length ? JSON.stringify(command) : '(image default)'), suggested: '',
      note: 'If the bug is in the app, fix and rebuild the image instead. Do not type passwords here. Use a Secret.',
      build(input) {
        if (input.startsWith('[')) {
          let value: unknown;
          try { value = JSON.parse(input); } catch { /* reported below */ }
          if (!Array.isArray(value) || !value.length || !value.every(v => typeof v === 'string')) throw new FixError('Enter the command as a JSON array of strings.');
          return containerChange(target, container.name, { command: value, args: null }, { field: 'command', old: JSON.stringify(command), value: input });
        }
        const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(input);
        if (!match) throw new FixError('Enter NAME=value or a JSON array.');
        const old = container.env?.find(e => e.name === match[1]);
        return containerChange(target, container.name, { env: [{ name: match[1], value: match[2], ...(old?.valueFrom && { valueFrom: null }) }] },
          { field: 'env/' + match[1], old: old?.valueFrom ? '(from reference)' : old?.value, value: match[2] });
      },
    };
  }
}

/** Parse spec.containers[web].image=value into a merge patch that touches only that field. */
export function fieldPatch(target: Resource, input: string): Change {
  const match = /^([A-Za-z][^=\s]*)\s*=\s*(.*)$/s.exec(input);
  if (!match || !match[2]) throw new FixError('Enter field.path=value, for example ' + (EXAMPLES[target.kind!] ?? 'spec.field=value') + '.');
  const [, path, raw] = match;
  // Quoted segments hold keys with dots, such as metadata.labels["app.kubernetes.io/name"].
  const parts = [...path.matchAll(/\.?([A-Za-z_][\w-]*)|\["([^"\]]+)"\]|\[([\w.-]+)\]/g)];
  if (parts.map(p => p[0]).join('') !== path) throw new FixError('That field path is not valid.');
  const keys = parts.map(p => ({ key: p[1] ?? p[2] ?? p[3], item: p[3] !== undefined }));
  if (keys.some(k => ['__proto__', 'constructor', 'prototype'].includes(k.key))) throw new FixError('That field path is not valid.');
  const root = keys[0].key;
  if (['status', 'apiVersion', 'kind'].includes(root) || (root === 'metadata' && !(['labels', 'annotations'].includes(keys[1]?.key) && keys.length === 3)) || keys.length < 2) {
    throw new FixError('KDM can change spec fields, and single labels or annotations. Choose one of those.');
  }
  if (keys.some(k => k.item) && !strategic(target.apiVersion)) throw new FixError('List items cannot be changed on this resource type. Set the whole list as JSON.');
  let value: unknown = raw;
  try { value = JSON.parse(raw); } catch { /* A bare word is a string. */ }
  if (root === 'metadata' && value !== null) value = raw;
  let old: any = target;
  for (const { key, item } of keys) old = item ? Array.isArray(old) ? old.find(x => x?.name === key) : undefined : old != null && Object.hasOwn(old, key) ? old[key] : undefined;
  if (isDeepStrictEqual(old, value)) throw new FixError('That is already the current value.');
  if (keys.at(-1)!.item) throw new FixError('Name a field inside the list item.');
  const body = keys.reduceRight<unknown>((inner, { key, item }) => item ? [{ name: key, ...(inner as Dict) }] : { [key]: inner }, value) as Dict;
  return { type: 'patch', target, body, field: path, old: old === undefined ? undefined : typeof old === 'string' ? old : JSON.stringify(old), value: raw };
}

function fieldPlan(target: Resource, text: string): Plan {
  if (target.kind === 'Secret') throw new FixError('KDM does not edit an existing Secret here, because that would show its values. Use kubectl edit secret.');
  return {
    target, summary: text, prompt: 'Change one field as field.path=value (null removes it)', current: label(target), suggested: '',
    note: 'Example: ' + (EXAMPLES[target.kind!] ?? 'spec.field=value') + (podSpec(target) && target.kind !== 'Pod' ? '  or  spec.template.spec.containers[' + podSpec(target)!.containers[0]?.name + '].image=app:v2' : '') +
      '. KDM has no known value for this finding, so press e or c first for advice.',
    warning: 'This changes the live ' + target.kind + '. Check the exact field and value in the preview.',
    build: input => fieldPatch(target, input),
  };
}

export async function prepareGuidedFix(output: AnalysisOutput, options: AnalysisOptions, failure: Failure, signal: AbortSignal): Promise<GuidedDraft> {
  const ref = output.findings?.find(f => f.id === failure.findingId)?.subject;
  const scope = output.scope;
  if (ref?.runtime !== 'kubernetes' || !ref.uid || scope?.runtime !== 'kubernetes' || ref.clusterId !== scope.clusterId ||
      (scope.namespace && ref.namespace && scope.namespace !== ref.namespace)) {
    throw new FixError('This finding is not tied to one live resource, so there is nothing to patch. Press e or c for advice.');
  }
  const { client, config } = fixClient(output, options, signal);
  const api = KubernetesObjectApi.makeApiClient(config);
  const subject: Ref = { apiVersion: (ref.apiGroup ? ref.apiGroup + '/' : '') + ref.apiVersion, kind: ref.kind, name: ref.name, namespace: ref.namespace, uid: ref.uid };
  const live = await read(api, subject);
  let target = live;
  let plan: Plan | undefined;
  if (live.kind === 'Pod' || podSpec(live)) {
    target = await topOwner(api, live);
    const pod = live.kind === 'Pod' ? live : await failingPod(client, api, live);
    // A ready Pod can still carry a warning. Do not offer a fix for a fault that has already cleared.
    if (pod && !isReady(pod as V1Pod)) {
      const wanted = failure.container ?? (live.kind === 'Pod' ? ref.container : undefined);
      plan = schedulingPlan(target, pod) ?? await missingConfig(api, target, pod);
      // The template of a Job cannot change, and a ReplicaSet does not replace its Pods.
      if (!plan && !['Job', 'ReplicaSet'].includes(target.kind!)) plan = await containerPlan(client, target, pod, wanted);
      else if (plan && ['Job', 'ReplicaSet'].includes(target.kind!) && plan.container) plan = undefined;
    }
  }
  plan ??= fieldPlan(target, failure.text);
  const meta = target.metadata!;
  const manager = meta.ownerReferences?.find(o => o.controller);
  const tool = meta.annotations?.['argocd.argoproj.io/tracking-id'] ? 'Argo CD' : meta.labels?.['kustomize.toolkit.fluxcd.io/name'] ? 'Flux'
    : meta.labels?.['app.kubernetes.io/managed-by'];
  const managed = manager ? manager.kind + '/' + manager.name : tool;
  if (managed) plan.warning += ' It is managed by ' + managed + ', which may undo this change. Update the source too.';
  const draft: GuidedDraft = {
    context: scope.context!, target: { kind: target.kind!, name: meta.name!, namespace: meta.namespace ?? '', uid: meta.uid! },
    container: plan.container, summary: plan.summary, prompt: plan.prompt, note: plan.note, warning: plan.warning,
    current: plan.current, suggested: plan.suggested, secret: plan.secret, logs: plan.logs, likely: plan.likely, history: plan.history,
  };
  sessions.set(draft, { client, api, subject, plan });
  return draft;
}

async function send(api: KubernetesObjectApi, change: Change, dryRun?: 'All') {
  if (change.type === 'create') return api.create(change.object, undefined, dryRun);
  if (change.type === 'recreate') {
    // The original still holds the name, so validate the copy under another one.
    const name = change.object.metadata!.name!.slice(0, 50) + '-kdm-check';
    return api.create({ ...change.object, metadata: { ...change.object.metadata, name } }, undefined, 'All');
  }
  const { target, body } = change;
  const { name, namespace, uid, resourceVersion } = target.metadata!;
  // Identity and version make the server reject a replaced or concurrently edited resource.
  const metadata: Dict = { ...body.metadata, name, namespace, uid, resourceVersion };
  return api.patch({ ...body, apiVersion: target.apiVersion, kind: target.kind, metadata } as KubernetesObject, undefined, dryRun, undefined, undefined,
    strategic(target.apiVersion) ? PatchStrategy.StrategicMergePatch : PatchStrategy.MergePatch);
}

/** Kubernetes explains rejected values well. A Secret value must never reach the screen. */
function explain(error: unknown, secret?: boolean): never {
  const code = Number(statusCode(error));
  if (!secret && (code === 422 || code === 400)) {
    let body = (error as { body?: unknown }).body;
    if (typeof body === 'string') try { body = JSON.parse(body); } catch { body = undefined; }
    const message = (body as { message?: unknown } | undefined)?.message;
    if (typeof message === 'string') throw new FixError('Kubernetes rejected this change: ' + message.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').slice(0, 400));
  }
  throw error;
}

function getSession(draft: GuidedDraft) {
  const session = sessions.get(draft);
  if (!session) throw new FixError('This fix has expired. Refresh the scan.');
  session.client.clientSession!.signal!.throwIfAborted();
  return session;
}

/** Status updates change resourceVersion constantly. Only a change to what the user reviewed matters. */
async function refreshed(api: KubernetesObjectApi, change: Change): Promise<Change> {
  if (change.type === 'create') return change;
  const old = change.type === 'patch' ? change.target : change.pod;
  const live = await read(api, refOf(old));
  const content = ({ spec, data }: Resource) => ({ spec, data });
  if (!isDeepStrictEqual(content(live), content(old)) || !isDeepStrictEqual(live.metadata?.labels, old.metadata?.labels)) {
    throw new FixError('Resource changed after the scan or preview. Refresh and review again.');
  }
  return change.type === 'patch' ? { ...change, target: live } : { ...change, pod: live };
}

export async function previewGuidedFix(draft: GuidedDraft, input: string) {
  const session = getSession(draft);
  session.review = undefined;
  const change = session.plan.build(input);
  if (change.old !== undefined && change.old === change.value) throw new FixError('That is already the current value.');
  if (change.type === 'recreate' && change.pod.metadata?.annotations?.['kubernetes.io/config.mirror']) throw new FixError('This static Pod is defined by a file on its node. Change that file.');
  const live = await refreshed(session.api, change);
  let result: Resource;
  try { result = await send(session.api, live, 'All') as Resource; } catch (error) { explain(error, session.plan.secret); }
  // Unknown fields are dropped silently, so an accepted dry run alone does not prove that anything changes.
  const content = ({ spec, data, metadata }: Resource) => ({ spec, data, labels: metadata?.labels, annotations: metadata?.annotations });
  if (live.type === 'patch' && isDeepStrictEqual(content(result), content(live.target))) {
    throw new FixError('Kubernetes accepted this but nothing would change. Check the field name and value.');
  }
  session.client.clientSession!.signal!.throwIfAborted();
  const review = { input, change };
  session.review = review;
  return { input, old: change.old, field: change.field, value: change.value, destructive: change.type === 'recreate' };
}

async function recreate(session: Session, change: Extract<Change, { type: 'recreate' }>, progress: Progress): Promise<string> {
  const { api } = session;
  const { name, namespace, uid } = change.pod.metadata!;
  const signal = session.client.clientSession!.signal!;
  progress('Deleting the old Pod. This can take 30 seconds…', 'apply');
  await getK8sApi(session.client).deleteNamespacedPod({ name: name!, namespace: namespace!, body: { preconditions: { uid } } });
  const deadline = Date.now() + 90000;
  for (;;) {
    try { await api.read(header(refOf(change.pod))); } catch (error) { if (Number(statusCode(error)) === 404) break; throw error; }
    if (Date.now() > deadline) throw new FixError('The old Pod is still terminating, so the new one was not created. Create it from its manifest once it is gone.');
    await delay(1000, undefined, { signal });
  }
  progress('Creating the corrected Pod…', 'apply');
  try {
    return (await api.create(change.object)).metadata!.uid!;
  } catch {
    try { await api.create(podCopy(change.pod)); } catch {
      throw new FixError('The old Pod was deleted, but creating a new one failed. Create ' + namespace + '/' + name + ' from its manifest.');
    }
    throw new FixError('Creating the corrected Pod failed. The original Pod was created again.');
  }
}

function healthy(o: Resource) {
  const { spec = {}, status = {} } = o;
  if (o.kind === 'Pod') return isReady(o as V1Pod);
  if ((status.observedGeneration ?? 0) < ((o.metadata as V1ObjectMeta).generation ?? 0)) return false;
  if (o.kind === 'DaemonSet') return status.updatedNumberScheduled === status.desiredNumberScheduled && status.numberAvailable === status.desiredNumberScheduled;
  const n = spec.replicas ?? 1;
  return n === 0 || ((status.updatedReplicas ?? (o.kind === 'ReplicaSet' ? n : 0)) === n && status.readyReplicas === n && (status.replicas ?? n) === n);
}

/** Returns whether the target became and stayed healthy. The dashboard rescans before reporting success. */
export async function applyGuidedFix(draft: GuidedDraft, input: string, progress: Progress) {
  const session = getSession(draft);
  const { review, api, plan } = session;
  session.review = undefined;
  if (!review || review.input !== input) throw new FixError('Preview the exact change before applying.');
  const change = await refreshed(api, review.change);
  const signal = session.client.clientSession!.signal!;
  signal.throwIfAborted();
  const target = { ...draft.target };
  if (change.type === 'recreate') {
    target.uid = await recreate(session, change, progress);
  } else {
    progress('Applying the reviewed change…', 'apply');
    try { await send(api, change); } catch (error) { explain(error, plan.secret); }
  }
  if (!['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].includes(target.kind)) return { verified: true, target };
  progress('Change accepted. Waiting for ' + target.kind + '/' + target.name + ' to become healthy…', 'verify');
  const ref = { ...refOf(plan.target), uid: target.uid };
  const deadline = Date.now() + 90000;
  try {
    while (Date.now() < deadline) {
      if (healthy(await read(api, ref))) {
        // A crashing container is briefly Ready after each start.
        progress('Healthy. Checking that it stays healthy…', 'verify');
        await delay(8000, undefined, { signal });
        if (healthy(await read(api, ref))) return { verified: true, target };
      }
      await delay(2000, undefined, { signal });
    }
  } catch { /* The write succeeded. Report it as unverified, not as failed. */ }
  return { verified: false, target };
}

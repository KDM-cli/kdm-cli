import { PatchStrategy, setHeaderOptions, type V1Pod, type V1Container, type V1ObjectMeta } from '@kubernetes/client-node';
import { setTimeout as delay } from 'node:timers/promises';
import { crashLogs, leakWarning, raisedFrom } from './evidence';
import { activeFault, type PodCause } from '../analysis/pod-cause';
import type { AnalysisOptions, AnalysisOutput } from '../analysis/types';
import type { KubernetesResourceOptions } from '../kubernetes/resources';
import { scan } from '../analysis/scan';
import { getConfig } from '../config/store';
import { getAppsApi, getK8sApi, getKubeConfig, type KubernetesClientOptions } from '../kubernetes/client';
import { statusCode } from '../kubernetes/discovery';
import { parseK8sMemoryQuantity } from '../kubernetes/pods';

type Kind = 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'Pod';
type Target = { kind: Kind; name: string; namespace: string; uid: string };
type Session = { client: KubernetesClientOptions; context: string; clusterId: string; cause: PodCause };
type Field = 'image' | 'resources/limits/memory' | 'readinessProbe/httpGet/path' | 'readinessProbe/httpGet/port';

export class FixError extends Error {}
/** This path cannot patch the resource, but a guided fix may. */
export class UnsupportedFixError extends FixError {}
export function fixMessage(error: unknown) {
  if (error instanceof FixError) return error.message;
  switch (Number(statusCode(error))) {
    case 401: case 403: return 'Kubernetes denied this operation. Check your context and permissions.';
    case 404: case 409: return 'Resource changed or disappeared. Refresh before retrying.';
    case 422: return 'Kubernetes rejected the patch. Check the value and refresh the resource.';
    default: return 'Could not confirm the cluster response. Refresh before retrying.';
  }
}

function requireIdentity(metadata: V1ObjectMeta | undefined, target: Omit<Target, 'kind'>) {
  if (!target.uid || !metadata || metadata.uid !== target.uid || metadata.name !== target.name ||
      metadata.namespace !== target.namespace || metadata.deletionTimestamp || !metadata.resourceVersion) {
    throw new FixError('The original resource is missing, replaced or terminating. Refresh the scan.');
  }
  return metadata.resourceVersion;
}

function controller(meta?: V1ObjectMeta) {
  const refs = meta?.ownerReferences ?? [];
  if (!refs.length) return;
  const owners = refs.filter(r => r.controller);
  const owner = owners[0];
  if (owners.length !== 1 || !owner.uid || !owner.name || owner.apiVersion !== 'apps/v1') {
    throw new UnsupportedFixError('No supported controller could be verified. Update the source manifest.');
  }
  return owner;
}

async function readController(client: KubernetesClientOptions, target: Target) {
  const api = getAppsApi(client);
  const query = { name: target.name, namespace: target.namespace };
  switch (target.kind) {
    case 'Deployment': return api.readNamespacedDeployment(query);
    case 'DaemonSet': return api.readNamespacedDaemonSet(query);
    case 'StatefulSet': return api.readNamespacedStatefulSet(query);
    default: throw new FixError('Unsupported controller.');
  }
}

async function inspect(session: Session) {
  const { client, cause } = session;
  const { namespace, name, uid, container, fault } = cause;
  const pod = await getK8sApi(client).readNamespacedPod({ name, namespace });
  const podVersion = requireIdentity(pod.metadata, cause);
  const status = pod.status?.containerStatuses?.find(s => s.name === container);
  if (!status || (fault === 'readiness' && !status.state?.running) || activeFault(status, cause.finding.check.code === 'Pod.readiness-probe') !== fault) {
    throw new FixError('The container state changed. Refresh to check whether the issue persists.');
  }
  const running = pod.spec?.containers.find(c => c.name === container);
  if (!running) throw new FixError('Container no longer exists. Refresh the scan.');
  let owner = controller(pod.metadata);
  const directOwner = owner;
  const originalOwners = cause.finding.relatedResources.filter(ref => ref.runtime === 'kubernetes' &&
    ['ReplicaSet', 'Deployment', 'StatefulSet', 'DaemonSet'].includes(ref.kind));
  if (originalOwners.length && !owner) throw new FixError('Pod ownership changed. Refresh the scan.');
  if (owner?.kind === 'ReplicaSet') {
    const rs = await getAppsApi(client).readNamespacedReplicaSet({ name: owner.name, namespace });
    requireIdentity(rs.metadata, { ...owner, namespace });
    owner = controller(rs.metadata);
    if (owner?.kind !== 'Deployment') throw new FixError('No owning Deployment. Update the ReplicaSet manifest.');
  }
  if (!owner) {
    if (fault !== 'image') throw new UnsupportedFixError('This standalone Pod cannot be patched in place for that field. Update its source manifest.');
    const target: Target = { kind: 'Pod', name, uid, namespace };
    return { target, version: podVersion, containers: pod.spec!.containers, running, status };
  }
  const kind = owner.kind;
  if (kind !== 'Deployment' && kind !== 'StatefulSet' && kind !== 'DaemonSet') {
    throw new UnsupportedFixError('This controller needs a manual manifest change.');
  }
  const target: Target = { kind, namespace, name: owner.name, uid: owner.uid };
  for (const ref of originalOwners) {
    if (ref.runtime !== 'kubernetes') continue;
    const expected = ref.kind === 'ReplicaSet' ? directOwner : target;
    if (!expected || ref.kind !== expected.kind || ref.uid !== expected.uid || ref.name !== expected.name ||
        ref.namespace !== namespace || ref.clusterId !== session.clusterId) {
      throw new FixError('Pod ownership changed. Refresh the scan.');
    }
  }
  const workload = await readController(client, target);
  const version = requireIdentity(workload.metadata, target);
  if (workload.metadata?.ownerReferences?.length || !workload.spec ||
      ('paused' in workload.spec && workload.spec.paused) ||
      ('updateStrategy' in workload.spec && workload.spec.updateStrategy?.type === 'OnDelete')) {
    throw new FixError('This workload requires a change through its managing controller or rollout policy.');
  }
  return { target, version, containers: workload.spec.template.spec?.containers ?? [], running, status };
}

function fieldValue(container: V1Container, field: Field) {
  if (field === 'image') return container.image;
  if (field === 'resources/limits/memory') return container.resources?.limits?.memory;
  const probe = container.readinessProbe?.httpGet;
  return field.endsWith('/port') ? probe?.port : probe?.path;
}

function matchesValue(container: V1Container, field: Field, value: string | number) {
  const actual = fieldValue(container, field);
  // The API server canonicalizes quantities, e.g. 1024Mi becomes 1Gi.
  return actual === value || (field === 'resources/limits/memory' && actual !== undefined &&
    parseK8sMemoryQuantity(actual) === parseK8sMemoryQuantity(value));
}

/** Bind a client to the exact cluster that was scanned. */
export function fixClient(output: AnalysisOutput, options: AnalysisOptions, signal: AbortSignal) {
  const scope = output.scope;
  if (scope?.runtime !== 'kubernetes' || !scope.context || !scope.clusterId || scope.clusterId === 'unverified') throw new FixError('Missing verified cluster scope.');
  const client: KubernetesClientOptions = {
    kubeconfig: options.kubeconfig ?? getConfig().kubernetes?.kubeconfig, kubecontext: scope.context,
    clientSession: { signal, onResolve(identity) {
      if (identity.clusterId !== scope.clusterId || identity.context !== scope.context) {
        throw new FixError('Cluster changed. Run a new scan.');
      }
    } },
  };
  try { return { client, config: getKubeConfig(client), context: scope.context, clusterId: scope.clusterId }; }
  catch { throw new FixError('Cannot verify the original cluster. Refresh your context.'); }
}

export async function prepareFix(output: AnalysisOutput, options: AnalysisOptions, cause: PodCause, signal: AbortSignal) {
  if (!cause.uid || !cause.namespace || (output.scope?.runtime === 'kubernetes' && output.scope.namespace && output.scope.namespace !== cause.namespace)) {
    throw new FixError('Missing verified cluster scope.');
  }
  const { client, context, clusterId } = fixClient(output, options, signal);
  const session = { client, context, clusterId, cause };
  const live = await inspect(session);
  const index = live.containers.findIndex(c => c.name === cause.container);
  const template = live.containers[index];
  if (!template || template.image !== live.running.image) throw new FixError('The workload template has changed. Refresh the scan.');
  const memory = template.resources?.limits?.memory;
  const bytes = memory && parseK8sMemoryQuantity(memory);
  if (cause.fault === 'memory' && !bytes) throw new UnsupportedFixError('No existing memory limit to raise. Check node pressure and application usage first.');
  if (cause.fault === 'readiness' && !template.readinessProbe?.httpGet) throw new UnsupportedFixError('Only HTTP readiness probes support an in-place correction.');
  const { kind, name, namespace } = live.target;
  const from = cause.fault === 'memory' ? await raisedFrom(client, { kind, metadata: { name, namespace, uid: live.target.uid } }, template) : undefined;
  const logs = cause.fault === 'memory' ? (await crashLogs(client, { name: cause.name, namespace: cause.namespace }, live.status)).logs : [];
  const suggested = cause.fault === 'memory' && bytes && !from ? Math.ceil(bytes * 2 / 2 ** 20) + 'Mi' : '';
  const prompt = cause.fault === 'memory' ? 'New memory limit (Mi or Gi)' :
    cause.fault === 'image' ? 'Correct image including tag or digest' : 'Correct HTTP readiness path or numeric port';
  const current = cause.fault === 'memory' ? memory : cause.fault === 'image' ? template.image :
    String(template.readinessProbe!.httpGet!.port) + (template.readinessProbe!.httpGet!.path ?? '/');
  return { session, target: live.target, version: live.version, index, template, running: live.running, suggested, prompt, current, logs, history: from && leakWarning(from, memory) };
}

export type FixDraft = Awaited<ReturnType<typeof prepareFix>>;

function replacement(draft: FixDraft, input: string): { field: Field; value: string | number } {
  const fault = draft.session.cause.fault;
  if (fault === 'memory') {
    if (!/^[1-9]\d{0,6}(Mi|Gi)$/.test(input) || parseK8sMemoryQuantity(input) <= parseK8sMemoryQuantity(draft.current!)) {
      throw new FixError('Enter a larger limit such as 256Mi or 1Gi.');
    }
    return { field: 'resources/limits/memory', value: input };
  }
  if (fault === 'image') {
    if (input.length > 512 || !/^[a-z0-9][a-z0-9./_:-]*(?::[\w][\w.-]{0,127}|@sha256:[a-f0-9]{64})$/.test(input)) {
      throw new FixError('Enter a trusted image with a tag or sha256 digest.');
    }
    return { field: 'image', value: input };
  }
  if (/^\/[a-zA-Z0-9_./-]{0,200}$/.test(input)) return { field: 'readinessProbe/httpGet/path', value: input };
  if (/^[1-9]\d{0,4}$/.test(input) && Number(input) <= 65535) return { field: 'readinessProbe/httpGet/port', value: Number(input) };
  throw new FixError('Enter a path beginning with / or a port from 1 to 65535.');
}

function patchRequest(draft: FixDraft, input: string) {
  const { field, value } = replacement(draft, input);
  const old = fieldValue(draft.template, field);
  if (old === value || fieldValue(draft.running, field) !== old) throw new FixError('Value unchanged or rollout already in progress.');
  const { target, session, index, version } = draft;
  const prefix = (target.kind === 'Pod' ? '/spec' : '/spec/template/spec') + '/containers/' + index;
  const path = prefix + '/' + field;
  const body = [
    { op: 'test', path: '/metadata/uid', value: target.uid },
    { op: 'test', path: '/metadata/resourceVersion', value: version },
    { op: 'test', path: prefix + '/name', value: session.cause.container },
    ...(old === undefined ? [] : [{ op: 'test', path, value: old }]),
    { op: old === undefined ? 'add' : 'replace', path, value },
  ];
  return { body, old, field, value };
}

async function patch(draft: FixDraft, input: string, dryRun: boolean) {
  const { session, target } = draft;
  session.client.clientSession!.signal!.throwIfAborted();
  const change = patchRequest(draft, input);
  const req = { namespace: target.namespace, name: target.name, body: change.body, ...(dryRun && { dryRun: 'All' }) };
  const headers = setHeaderOptions('Content-Type', PatchStrategy.JsonPatch);
  const { client } = session;
  switch (target.kind) {
    case 'Deployment': return getAppsApi(client).patchNamespacedDeployment(req, headers);
    case 'StatefulSet': return getAppsApi(client).patchNamespacedStatefulSet(req, headers);
    case 'DaemonSet': return getAppsApi(client).patchNamespacedDaemonSet(req, headers);
    case 'Pod': return getK8sApi(client).patchNamespacedPod(req, headers);
  }
}

// A successful server preview authorizes only that exact patch, once.
const previews = new WeakMap<FixDraft, { body?: string }>();

export async function previewFix(draft: FixDraft, input: string) {
  const review: { body?: string } = {};
  previews.set(draft, review);
  const { old, field, value, body } = patchRequest(draft, input);
  const result = await patch(draft, input, true);
  requireIdentity(result.metadata, draft.target);
  const spec = result.spec;
  const containers = spec && ('containers' in spec ? spec.containers : spec.template.spec?.containers);
  const container = containers?.[draft.index];
  if (!container || container.name !== draft.session.cause.container || !matchesValue(container, field, value)) {
    throw new FixError('Kubernetes changed the proposed value. Check admission policy and refresh.');
  }
  draft.session.client.clientSession!.signal!.throwIfAborted();
  if (previews.get(draft) !== review) throw new FixError('Preview superseded. Review the latest change.');
  review.body = JSON.stringify(body);
  return { input, old, field, value };
}

function podReady(pod: V1Pod, draft: FixDraft, input: string) {
  const { name } = draft.template;
  const { field, value } = replacement(draft, input);
  const container = pod.spec?.containers.find(c => c.name === name);
  const status = pod.status?.containerStatuses?.find(c => c.name === name);
  return !!pod.metadata?.uid && !pod.metadata.deletionTimestamp && pod.metadata.namespace === draft.target.namespace &&
    pod.status?.phase === 'Running' && pod.status.conditions?.some(c => c.type === 'Ready' && c.status === 'True') &&
    !!status?.ready && !!status.state?.running && !!container &&
    container.image === (field === 'image' ? input : draft.template.image) && matchesValue(container, field, value);
}

function ownedBy(meta: V1ObjectMeta | undefined, target: Target) {
  const owners = meta?.ownerReferences?.filter(ref => ref.controller === true) ?? [];
  const ref = owners[0];
  return owners.length === 1 && ref.apiVersion === 'apps/v1' && ref.kind === target.kind &&
    ref.uid === target.uid && ref.name === target.name && meta?.namespace === target.namespace;
}

function verifiedPods(selected: NonNullable<KubernetesResourceOptions['selected']>, draft: FixDraft, input: string, expected: number) {
  const pods = (selected.get('Pod') ?? []) as V1Pod[];
  if (pods.length !== expected) return false;
  const { target } = draft;
  const replicas = new Map((selected.get('ReplicaSet') ?? []).flatMap(({ metadata }) =>
    metadata?.uid && metadata.name && !metadata.deletionTimestamp && ownedBy(metadata, target)
      ? [[metadata.uid, metadata.name] as const] : []));
  return pods.every(pod => {
    if (!podReady(pod, draft, input)) return false;
    const meta = pod.metadata!;
    if (target.kind === 'Pod') return meta.uid === target.uid && meta.name === target.name;
    if (target.kind !== 'Deployment') return ownedBy(meta, target);
    const owners = meta.ownerReferences?.filter(ref => ref.controller === true) ?? [];
    const rs = owners[0];
    return owners.length === 1 && rs.kind === 'ReplicaSet' && rs.apiVersion === 'apps/v1' &&
      replicas.has(rs.uid) && replicas.get(rs.uid) === rs.name;
  });
}

async function readyReplicaCount(draft: FixDraft, input: string, generation?: number) {
  const { session: { client }, target } = draft;
  if (target.kind === 'Pod') {
    const pod = await getK8sApi(client).readNamespacedPod(target);
    requireIdentity(pod.metadata, target);
    return podReady(pod, draft, input) ? 1 : 0;
  }
  const workload = await readController(client, target);
  requireIdentity(workload.metadata, target);
  const status = workload.status;
  if (!generation || !status || workload.metadata?.generation !== generation || (status.observedGeneration ?? 0) < generation) return 0;
  const container = workload.spec?.template.spec?.containers[draft.index];
  const { field, value } = replacement(draft, input);
  if (!container || container.name !== draft.session.cause.container || !matchesValue(container, field, value)) return 0;
  if ('desiredNumberScheduled' in status) {
    const n = status.desiredNumberScheduled;
    return n > 0 && status.updatedNumberScheduled === n && status.numberReady === n && status.numberAvailable === n ? n : 0;
  }
  const n = workload.spec && 'replicas' in workload.spec ? workload.spec.replicas ?? 1 : 1;
  return n > 0 && status.replicas === n && status.updatedReplicas === n && status.readyReplicas === n && status.availableReplicas === n ? n : 0;
}

export async function applyAndVerify(draft: FixDraft, input: string, progress: (message: string, stage: 'apply' | 'verify') => void) {
  const preview = previews.get(draft)?.body;
  previews.delete(draft);
  if (!preview || preview !== JSON.stringify(patchRequest(draft, input).body)) {
    throw new FixError('Preview the exact change before applying.');
  }
  const { session, target, version } = draft;
  const signal = session.client.clientSession!.signal!;
  signal.throwIfAborted();
  const live = await inspect(session);
  if (live.target.kind !== target.kind || live.target.name !== target.name ||
      live.target.uid !== target.uid || live.version !== version) throw new FixError('Resource changed after preview. Refresh and review again.');
  const { field } = replacement(draft, input);
  if (live.running.image !== draft.running.image || fieldValue(live.running, field) !== fieldValue(draft.running, field)) {
    throw new FixError('The failing container changed. Refresh and review again.');
  }
  progress('Applying the reviewed patch…', 'apply');
  const applied = await patch(draft, input, false);
  requireIdentity(applied.metadata, target);
  progress('Patch accepted. Waiting for readiness and checking the workload again…', 'verify');
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const expected = await readyReplicaCount(draft, input, applied.metadata?.generation);
    if (expected) {
      // A replacement can become Ready briefly before it crashes again.
      progress('Rollout ready. Checking stability and rescanning Pods…', 'verify');
      if (deadline - Date.now() < 5000) return false;
      await delay(5000, undefined, { signal });
      const { output, selectionVerified } = await scan({
        kubeconfig: session.client.kubeconfig, kubecontext: session.context, namespace: target.namespace,
        targetResource: target.kind + '/' + target.name, filters: [target.kind], expectedClusterId: session.clusterId,
        expectedTargetUid: target.uid, signal, exclusions: [], builtInsOnly: true, scanTimeoutMs: 15000,
      }, selected => verifiedPods(selected, draft, input, expected));
      if (!selectionVerified) return false;
      const checked = output.coverage?.checks.some(c => c.analyzerId === 'Pod' && c.outcome === 'completed' && c.checkedResources >= expected);
      if (output.coverage?.status !== 'complete' || !checked || output.target?.runtime !== 'kubernetes' || output.target.uid !== target.uid) return false;
      if (!output.findings || output.findings.some(f => f.severity !== 'info')) return false;
      return (await readyReplicaCount(draft, input, applied.metadata?.generation)) === expected;
    }
    await delay(2500, undefined, { signal });
  }
  return false;
}

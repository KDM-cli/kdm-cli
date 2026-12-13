import type { ResourceRequirement } from '../analyzers/descriptors';
import { getK8sApi, getCustomObjectsApi } from './client';
import type { KubernetesResourceOptions } from './resources';

export function statusCode(error: unknown) {
  const e = error as { code?: number | string; statusCode?: number; status?: number; response?: { statusCode?: number } };
  return e?.statusCode ?? e?.response?.statusCode ?? e?.status ?? e?.code;
}

export class UnsupportedApi extends Error {
  constructor(version: string, kind: string) {
    super('Unsupported API: ' + version + ' ' + kind);
  }
}

async function resources(options: KubernetesResourceOptions, apiVersion: string) {
  const reads = options.reads!;
  return reads.shared(options, ['discovery', apiVersion], async () => {
    const [group, version] = apiVersion.split('/');
    const page = await reads.issue(() => version
      ? getCustomObjectsApi(options).getAPIResources({ group, version })
      : getK8sApi(options).getAPIResources());
    if (page?.groupVersion !== apiVersion || !Array.isArray(page.resources)) {
      throw new Error('Invalid API discovery response for ' + apiVersion);
    }
    const entries = page.resources.map(({ name, kind, namespaced, verbs }) => ({ name, kind, namespaced, verbs }));
    reads.retain(entries);
    return entries;
  });
}

// Only negotiate versions understood by the analyzer. Typed clients have a fixed wire version.
export async function discover(options: KubernetesResourceOptions, requirement: ResourceRequirement, plural?: string, readVerb?: 'get' | 'list') {
  const { apiVersion, kind, scope, subresource } = requirement;
  const versions = apiVersion === 'gateway.networking.k8s.io/v1'
    ? [apiVersion, 'gateway.networking.k8s.io/v1beta1'] : apiVersion === 'resource.k8s.io/v1' ? [apiVersion, 'resource.k8s.io/v1beta2', 'resource.k8s.io/v1beta1'] : [apiVersion];
  for (const candidate of versions) {
    let entries;
    try {
      entries = await resources(options, candidate);
    } catch (error) {
      if (Number(statusCode(error)) === 404) continue;
      throw error;
    }
    const entry = entries.find(r => subresource ? r.name === 'pods/' + subresource
      : r.kind === kind && !r.name.includes('/') && (!plural || r.name === plural));
    if (!entry) continue;
    if (entry.namespaced !== (scope === 'namespaced')) throw new UnsupportedApi(candidate, kind + ' scope');
    const verb = readVerb ?? (subresource || kind === 'Secret' || kind === 'Namespace' || kind === 'Endpoints' ? 'get' : 'list');
    if (entry.verbs && !entry.verbs.includes(verb)) continue;
    return candidate;
  }
  throw new UnsupportedApi(versions.join(' or '), kind + (subresource ? '/' + subresource : ''));
}

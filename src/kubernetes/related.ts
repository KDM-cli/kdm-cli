import { registry } from '../analyzers';
import type { AnalyzerContext } from '../analyzers/types';
import { getK8sApi } from './client';
import { listResources, readObject } from './reads';
import { listCustomResources } from './resources';
import { statusCode } from './discovery';

export const grouped = (c: AnalyzerContext, kind: string, plural: string) => {
  const requirement = c.requirement ? c.requirement(kind) : registry.requirement(kind);
  const [group, version] = requirement.apiVersion.split('/');
  return listCustomResources(c, kind, group, version, plural, requirement.scope === 'cluster');
};

export function volumes(c: AnalyzerContext) {
  return listResources({ ...c, namespace: undefined }, 'PersistentVolume', (page) =>
    getK8sApi(c).listPersistentVolume({ ...page, fieldSelector: c.fieldSelector }),
  );
}

export async function exists(c: AnalyzerContext, kind: 'Secret' | 'Namespace', name: string) {
  const namespace = kind === 'Secret' ? c.namespace : undefined;
  try {
    return await readObject(
      c,
      { kind, apiVersion: 'v1', namespace, name, collector: 'get', fieldPath: 'metadata' },
      async () => {
        const obj =
          kind === 'Secret'
            ? await getK8sApi(c).readNamespacedSecret({ name, namespace: namespace! })
            : await getK8sApi(c).readNamespace({ name });
        const m = obj.metadata;
        if (!m?.name) throw new Error('Missing resource metadata');
        return {
          metadata: {
            name: m.name,
            namespace: m.namespace,
            uid: m.uid,
            resourceVersion: m.resourceVersion,
            labels: kind === 'Namespace' ? m.labels : undefined,
          },
        };
      },
    );
  } catch (error) {
    if (Number(statusCode(error)) !== 404) throw error;
    c.reportReadError?.(kind + '/' + name, error);
    return undefined;
  }
}

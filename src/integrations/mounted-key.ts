import type { DiagnosticEvidence } from '../analysis/contracts';
import type { AnalyzerContext } from '../analyzers/types';
import { getK8sApi } from '../kubernetes/client';
import { readObject } from '../kubernetes/reads';
import { statusCode } from '../kubernetes/discovery';

// Project at the API boundary. Raw configuration and credentials never enter the shared cache.
export async function mountedKey<T>(c: AnalyzerContext, kind: 'ConfigMap' | 'Secret', name: string, key: string,
  check: string, project: (data: string, encoded: boolean) => T, facts?: (result: T) => DiagnosticEvidence['value']) {
  const namespace = c.namespace;
  if (!namespace) throw new Error('Namespaced reference requires a namespace');
  const metadata = { name, namespace };
  try {
    return await readObject(c, { kind, namespace, name, apiVersion: 'v1', collector: 'get', fieldPath: check + '/' + key }, async () => {
      const client = getK8sApi(c);
      const obj = kind === 'Secret' ? await client.readNamespacedSecret(metadata) : await client.readNamespacedConfigMap(metadata);
      if (obj.metadata?.name !== name || obj.metadata?.namespace !== namespace) throw new Error('Unexpected reference identity');
      const binary = 'binaryData' in obj ? obj.binaryData : undefined;
      const data = obj.data && Object.hasOwn(obj.data, key) ? obj.data[key] : undefined;
      const encoded = binary && Object.hasOwn(binary, key) ? binary[key] : undefined;
      const entry = data ?? encoded;
      return { metadata, found: true, hasKey: entry !== undefined, result: entry === undefined ? undefined : project(entry, kind === 'Secret' || data === undefined) };
    }, value => ({ keyPresent: value.hasKey, ...(value.result === undefined ? {} : facts?.(value.result)) }));
  } catch (error) {
    if (Number(statusCode(error)) !== 404) throw error;
    return { metadata, found: false, hasKey: false, result: undefined };
  }
}

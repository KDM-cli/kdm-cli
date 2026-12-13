// KDM adaptation of K8sGPT GetParent (pkg/util/util.go), Copyright 2023 The K8sGPT Authors.
// Apache-2.0, see third_party/licenses/k8sgpt-Apache-2.0.txt. Traversal is request-scoped and UID-bound.
import type { KubernetesObject } from '@kubernetes/client-node';
import { registry } from '../analyzers';
import type { AnalyzerContext } from '../analyzers/types';

type Node = { kind: string; object: KubernetesObject };
const identity = ({ kind, object }: Node) => JSON.stringify([object.metadata?.namespace, kind, object.metadata?.uid]);
const limit = 8;

// Ancestors give context. Never expand a named root to include its siblings.
export async function ancestors(root: Node, context: AnalyzerContext, maxDepth = limit) {
  const found = new Map<string, Node>();
  const visiting = new Set<string>();
  async function visit(node: Node, depth: number): Promise<void> {
    context.signal?.throwIfAborted();
    const key = identity(node);
    if (visiting.has(key)) throw new Error('Owner cycle at ' + node.kind);
    if (found.has(key)) return;
    visiting.add(key);
    const namespace = node.object.metadata?.namespace;
    for (const ref of node.object.metadata?.ownerReferences ?? []) {
      if (depth >= maxDepth) throw new Error('Owner depth limit exceeded');
      if (!ref.uid || !ref.name) throw new Error('Missing owner UID or name for ' + ref.kind);
      const descriptor = registry.describe(ref.kind);
      if (!descriptor.readTarget || descriptor.subject?.scope !== 'namespaced' || !namespace) {
        throw new Error('Unsupported owner ' + ref.kind);
      }
      const candidates = await descriptor.readTarget({ ...context, selected: undefined, namespace,
        labelSelector: undefined, fieldSelector: 'metadata.name=' + ref.name, requireCompleteList: true });
      const object = candidates.find(item => item.metadata?.uid === ref.uid && item.metadata.namespace === namespace
        && item.metadata.name === ref.name);
      if (!object) throw new Error('Missing or replaced owner ' + ref.kind + '/' + ref.name);
      await visit({ kind: ref.kind, object }, depth + 1);
    }
    visiting.delete(key);
    found.set(key, node);
  }
  await visit(root, 0);
  found.delete(identity(root));
  return [...found.values()];
}

export async function ownedResources(root: Node, context: AnalyzerContext, maxDepth = limit) {
  const selected = new Map<string, KubernetesObject[]>([[root.kind, [root.object]]]);
  const seen = new Set([identity(root)]);
  let frontier = [root];
  for (let depth = 0; frontier.length; depth++) {
    context.signal?.throwIfAborted();
    const parent = frontier[0].kind;
    const kind = registry.describe(parent).ownedChild;
    if (!kind) break;
    const children: Node[] = [];
    try {
      if (depth >= maxDepth) throw new Error('Owner depth limit exceeded');
      const owners = new Map(frontier.map(n => [n.object.metadata?.uid, n.object]));
      if (owners.has(undefined)) context.reportReadError?.(parent, new Error('Missing owner UID'));
      const read = registry.describe(kind).readTarget;
      if (!read) throw new Error('Unsupported child ' + kind);
      const items = await read({ ...context, selected: undefined, labelSelector: undefined, fieldSelector: undefined });
      for (const object of items) {
        const meta = object.metadata;
        if (meta?.namespace !== root.object.metadata?.namespace) continue;
        const related = (meta?.ownerReferences ?? []).flatMap(ref => {
          if (ref.kind !== parent) return [];
          if (!ref.uid) {
            context.reportReadError?.(kind, new Error('Missing owner UID'));
            return [];
          }
          const owner = owners.get(ref.uid);
          return owner && (!ref.name || ref.name === owner.metadata?.name) ? [owner] : [];
        });
        if (!related.length) continue;
        context.evidence?.linkOwners(object, related);
        const node = { kind, object };
        if (!meta?.uid || seen.has(identity(node))) {
          context.reportReadError?.(kind, new Error('Missing UID or owner cycle'));
          continue;
        }
        seen.add(identity(node));
        children.push(node);
      }
    } catch (error) {
      context.reportReadError?.(kind + ' dependencies', error);
    }
    selected.set(kind, [...(selected.get(kind) ?? []), ...children.map(child => child.object)]);
    frontier = children;
  }
  return selected;
}

import type { KubernetesResourceOptions } from './resources';

import type { KubernetesObject } from '@kubernetes/client-node';
import { discover } from './discovery';
import { interruptible, transportSignal } from './deadline';
import { failureOutcome, resourceFacts, type EvidenceStore, type ReadRef } from '../analysis/evidence';

type Key = readonly (string | number | undefined)[];
type Page = { limit?: number; _continue?: string };
type ListPage<T> = { items: T[]; metadata?: { _continue?: string; continue?: string } };

// One instance per scan. Only physical requests take a slot, including continuation pages.
export class RequestReads {
  private readonly cache = new Map<string, Promise<unknown>>();
  private readonly queue: Array<() => void> = [];
  private active = 0;
  private issued = 0;

  private retained = 0;
  readonly maxLogBytes: number;

  retain(value: unknown) {
    // Field ownership can be half of an object and no check reads it.
    const meta = (value as KubernetesObject | undefined)?.metadata;
    if (meta?.managedFields) delete meta.managedFields;
    const size = Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value) ?? '');
    if (this.store) return this.store.reserveCache(size);
    if (this.retained + size > this.limits.maxEvidenceBytes) throw new Error('Evidence cache byte limit exceeded');
    this.retained += size;
  }

  constructor(private readonly concurrency: number, private readonly budget: number,
    private readonly signal: AbortSignal,
    private readonly limits = { readTimeoutMs: 15000, maxLogBytes: 65536, maxEvidenceBytes: 1048576 },
    private readonly store?: EvidenceStore) {
    this.maxLogBytes = limits.maxLogBytes;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || !Number.isSafeInteger(budget) || budget < 1) {
      throw new Error('Invalid Kubernetes read limits');
    }
  }

  private wakeCancelled = () => {
    for (const resume of this.queue.splice(0)) resume();
  };

  async shared<T>(options: KubernetesResourceOptions, parts: Key, load: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    const key = JSON.stringify([options.kubeconfig, options.kubecontext, ...parts]);
    const existing = this.cache.get(key);
    if (existing) return existing as Promise<T>;
    const pending = load();
    this.cache.set(key, pending);
    try {
      const value = await pending;
      this.signal.throwIfAborted();
      return value;
    } catch (error) {
      this.cache.delete(key);
      throw error;
    }
  }

  async issue<T>(load: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    if (this.active >= this.concurrency) {
      if (!this.queue.length) this.signal.addEventListener('abort', this.wakeCancelled, { once: true });
      await new Promise<void>(resume => this.queue.push(resume));
      this.signal.throwIfAborted();
    } else {
      this.active++;
    }
    try {
      if (this.issued >= this.budget) throw new Error('Kubernetes API request budget exhausted');
      this.issued++;
      const deadline = AbortSignal.any([this.signal, AbortSignal.timeout(this.limits.readTimeoutMs)]);
      const result = await interruptible(deadline, () => transportSignal.run(deadline, load));
      this.signal.throwIfAborted();
      return result;
    } finally {
      const resume = this.queue.shift();
      if (!this.queue.length) this.signal.removeEventListener('abort', this.wakeCancelled);
      if (resume) resume(); // Transfer the occupied slot directly to the next waiter.
      else this.active--;
    }
  }
}

export function readOnce<T>(options: KubernetesResourceOptions, key: Key, load: () => Promise<T>): Promise<T> {
  options.signal?.throwIfAborted();
  const reads = options.reads;
  if (!reads) return load();
  return reads.shared(options, key, async () => {
    const value = await reads.issue(load);
    reads.retain(value);
    return value;
  });
}

class IncompleteList<T> {
  constructor(readonly items: T[], readonly error: unknown) {}
}

async function resolveApi(options: KubernetesResourceOptions, ref: ReadRef, plural?: string) {
  if (!options.requirement) return;
  const requirement = ref.collector === 'log'
    ? { ...options.requirement('Pod'), subresource: 'log' } : options.requirement(ref.kind);
  ref.apiVersion = requirement.apiVersion;
  if (requirement.scope === 'cluster') ref.namespace = undefined;
  const allowed = options.authorizedNamespace;
  if (allowed && ref.namespace !== allowed &&
      !(ref.kind === 'Namespace' && ref.name === allowed && ref.collector === 'get')) {
    throw new Error('Dependency outside authorized namespace');
  }
  try {
    ref.apiVersion = await discover(options, requirement, plural, ref.collector === 'get' ? 'get' : undefined);
  } catch (error) {
    ref.collector = 'discovery';
    ref.fieldPath = 'resources';
    throw error;
  }
}

function readOutcome(options: KubernetesResourceOptions, error: unknown) {
  if (options.signal?.aborted) return options.signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
  return failureOutcome(error);
}

function trimLog(text: string, limit: number) {
  if (Buffer.byteLength(text) <= limit) return text;
  const bytes = Buffer.from(text);
  let start = bytes.length - limit;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString();
}

export async function readObject<T>(options: KubernetesResourceOptions, ref: ReadRef, load: () => Promise<T>,
  projectFacts?: (value: T) => import('../analysis/contracts').DiagnosticEvidence['value']): Promise<T> {
  const { reads, evidence } = options;
  if (!reads) return load();
  const key = [ref.collector, ref.kind, ref.namespace, ref.name, ref.container, ref.uid, ref.fieldPath];
  const result = await reads.shared(options, key, async () => {
    const started = new Date().toISOString();
    try {
      await resolveApi(options, ref);
      let value: T = await reads.issue(load);
      const log = ref.collector === 'log';
      if (log && typeof value !== 'string') throw new Error('Invalid Pod log response');
      if (!log && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error('Invalid object response');
      const meta = (value as KubernetesObject).metadata;
      if (!log && ((meta?.name && meta.name !== ref.name) || (meta?.namespace && meta.namespace !== ref.namespace))) {
        throw new Error('Unexpected identity for ' + ref.kind);
      }
      const truncated = log && Buffer.byteLength(value as string) >= reads.maxLogBytes;
      if (log) value = trimLog(value as string, reads.maxLogBytes) as T;
      reads.retain(value);
      const facts = log ? { bytes: Buffer.byteLength(value as string), truncated } : projectFacts ? projectFacts(value) : resourceFacts(value as KubernetesObject);
      const item = evidence?.record(ref, started, log && !value ? 'empty' : 'available', facts,
        log ? undefined : value as KubernetesObject);
      return { value, item, truncated };
    } catch (error) {
      const failure = evidence?.record(ref, started, readOutcome(options, error));
      if (failure) options.onEvidence?.(failure);
      throw error;
    }
  });
  if (result.item) options.onEvidence?.(result.item);
  if (result.truncated) options.reportReadError?.('Pod logs', new Error('Log byte limit reached, output may be truncated'));
  return result.value;
}

function observe(options: KubernetesResourceOptions, items: unknown[]) {
  for (const item of items) {
    const record = options.evidence?.forObject(item as object);
    if (record) options.onEvidence?.(record);
  }
}

export async function listResources<T>(options: KubernetesResourceOptions, kind: string,
  load: (page: Page, served?: string) => Promise<ListPage<T>>, api = kind): Promise<T[]> {
  options.signal?.throwIfAborted();
  const selected = options.selected?.get(kind);
  if (selected) {
    observe(options, selected);
    return selected as T[];
  }
  const { reads, namespace, labelSelector, fieldSelector, evidence } = options;
  const ref: ReadRef = { kind, apiVersion: 'v1', namespace, collector: 'list', fieldPath: 'items',
    query: JSON.stringify([labelSelector, fieldSelector]) };
  const first = new Date().toISOString();
  const collect = async () => {
    const items: T[] = [];
    const tokens = new Set<string>();
    let token: string | undefined;
    let started = new Date().toISOString();
    try {
      await resolveApi(options, ref, api.split('/')[2]);
      do {
        options.signal?.throwIfAborted();
        started = new Date().toISOString();
        const page: Page = reads ? { limit: 500 } : {};
        if (token) page._continue = token;
        const response = reads ? await reads.issue(() => load(page, ref.apiVersion)) : await load(page);
        const finished = new Date().toISOString();
        if (!Array.isArray(response?.items)) throw new Error('Invalid list response for ' + kind);
        const next = response.metadata?._continue ?? response.metadata?.continue;
        if (next !== undefined && typeof next !== 'string') throw new Error('Invalid continuation for ' + kind);
        if (next && tokens.has(next)) throw new Error('Repeated continuation for ' + kind);
        for (const item of response.items) {
          const object = item as KubernetesObject;
          if (evidence && (!object?.metadata?.name || (object.kind && object.kind !== kind)
            || (object.apiVersion && object.apiVersion !== ref.apiVersion)
            || (ref.namespace && object.metadata.namespace && object.metadata.namespace !== ref.namespace))) {
            throw new Error('Invalid resource identity for ' + kind);
          }
          reads?.retain(item);
          evidence?.record(ref, started, 'available', resourceFacts(object), object, finished);
          items.push(item);
        }
        token = next;
        if (token) tokens.add(token);
      } while (token);
      const summary = evidence?.record({ ...ref, fieldPath: 'items.length' }, first, items.length ? 'available' : 'empty',
        { count: items.length });
      return { items, summary };
    } catch (error) {
      evidence?.record(ref, started, readOutcome(options, error));
      options.signal?.throwIfAborted();
      if (items.length) throw new IncompleteList(items, error);
      throw error;
    }
  };
  let items: T[];
  try {
    const result = reads ? await reads.shared(options, ['list', api, namespace, labelSelector, fieldSelector], collect)
      : await collect();
    items = result.items;
    if (result.summary) options.onEvidence?.(result.summary);
  } catch (error) {
    if (!(error instanceof IncompleteList)) throw error;
    if (options.requireCompleteList || !options.reportReadError) throw error.error;
    options.reportReadError(kind + ' list incomplete', error.error);
    items = error.items;
  }
  observe(options, items);
  options.onList?.(kind, items.length);
  return items;
}

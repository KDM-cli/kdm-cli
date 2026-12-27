import type { V1Container, V1ContainerStatus, V1ObjectMeta } from '@kubernetes/client-node';
import { getAppsApi, getK8sApi, type KubernetesClientOptions } from '../kubernetes/client';
import { parseK8sMemoryQuantity } from '../kubernetes/pods';

/** Context that helps the user choose a value. None of it is required, so a refused read only hides it. */
const LOG_LINES = 5;
/** The cause is often far above the end, for example before a native stack trace. */
const READ_LINES = 100;
const MAX_LINE = 200;
const LIMITS_ANNOTATION = 'kdm-cli/previous-memory-limits';

/** The line that says what went wrong, such as "TypeError: x is not a function" or "panic: ...". */
const MESSAGE = /(?:^|[\s.$:"])(?:\w*(?:Error|Exception)(?: \[\w+\])?(?::\s|$)|(?:panic|fatal error|FATAL ERROR): )|\((?:\w+::)*(?:\w+Error|Errno::\w+)\)$/;
const FRAME = /^\s*(?:at |from |File "|\.\.\. \d+ |\d+: 0x)/;
const FILLER = /^(?:[\s{}()[\],;^~]*|Node\.js v.*)$/;

/**
 * The lines to show. Usually the last ones, but Node.js, Java and Go print a stack or details after the message.
 * In that case start at the message, and prefer details over stack frames.
 */
export function pickLogs(lines: string[]): string[] {
  const text = lines.map(line => line.slice(0, 500));
  const last = lines.slice(-LOG_LINES);
  const at = text.map(line => MESSAGE.test(line) && !FRAME.test(line)).lastIndexOf(true);
  if (at < 0 || at >= lines.length - LOG_LINES) return last;
  const after = text.map((_, i) => i).slice(at + 1);
  // Normal output after the message means that the app survived that error.
  if (after.filter(i => /^\w/.test(text[i]) && !FRAME.test(text[i]) && !FILLER.test(text[i])).length >= LOG_LINES) return last;
  const useful = after.filter(i => !FILLER.test(text[i]));
  const ranked = [...useful.filter(i => !FRAME.test(text[i])), ...useful.filter(i => FRAME.test(text[i]))];
  return [at, ...ranked.slice(0, LOG_LINES - 1).sort((a, b) => a - b)].map(i => lines[i]);
}

/** Last output of the run that crashed: a few lines to show and more to look for the cause.
 * Terminal control sequences in it must not reach the screen. */
export async function crashLogs(client: KubernetesClientOptions, pod: { name: string; namespace: string }, status?: V1ContainerStatus): Promise<{ logs: string[]; lines: string[] }> {
  if (!status || (!status.state?.terminated && !status.lastState?.terminated)) return { logs: [], lines: [] };
  try {
    const text = await getK8sApi(client).readNamespacedPodLog({ ...pod, container: status.name,
      // While it waits or runs again, the crash is in the previous run.
      previous: !status.state?.terminated, // The byte limit drops the newest output first, so leave room for long lines.
      tailLines: READ_LINES, limitBytes: 262144 });
    const lines = String(text ?? '').split(/\r?\n/)
      .map(line => line.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trimEnd())
      .filter(Boolean);
    return { lines, logs: pickLogs(lines).map(line => line.length > MAX_LINE ? line.slice(0, MAX_LINE) + '…' : line) };
  } catch {
    return { logs: [], lines: [] };
  }
}

type Workload = { kind?: string; metadata?: V1ObjectMeta };
type Limits = Record<string, { image?: string; memory: string }>;

function recordedLimits(metadata?: V1ObjectMeta): Limits {
  try {
    const value: unknown = JSON.parse(metadata?.annotations?.[LIMITS_ANNOTATION] ?? '{}');
    return value && typeof value === 'object' ? value as Limits : {};
  } catch {
    return {};
  }
}

/** A recreated Pod has no history of its own, so carry the limit it replaces. */
export function rememberLimit(metadata: V1ObjectMeta, container: V1Container) {
  const memory = container.resources?.limits?.memory;
  if (!memory) return;
  const limits = { ...recordedLimits(metadata), [container.name]: { image: container.image, memory } };
  metadata.annotations = { ...metadata.annotations, [LIMITS_ANNOTATION]: JSON.stringify(limits) };
}

/** Find a lower limit that this same image already had. A Deployment keeps it in its old ReplicaSets. */
export async function raisedFrom(client: KubernetesClientOptions, target: Workload, container: V1Container): Promise<string | undefined> {
  const current = container.resources?.limits?.memory;
  const { namespace, uid } = target.metadata ?? {};
  if (!current || !namespace) return;
  const earlier: string[] = [];
  if (target.kind === 'Pod') {
    const old = recordedLimits(target.metadata)[container.name];
    if (old?.image === container.image && typeof old?.memory === 'string') earlier.push(old.memory);
  } else if (target.kind === 'Deployment') {
    try {
      const { items } = await getAppsApi(client).listNamespacedReplicaSet({ namespace });
      for (const { metadata, spec } of items) {
        if (!metadata?.ownerReferences?.some(o => o.controller && o.uid === uid)) continue;
        const old = spec?.template?.spec?.containers.find(c => c.name === container.name);
        if (old?.image === container.image && old?.resources?.limits?.memory) earlier.push(old.resources.limits.memory);
      }
    } catch { return; }
  }
  const lower = earlier.filter(m => /^\d+(\.\d+)?[A-Za-z]*$/.test(m) && parseK8sMemoryQuantity(m) < parseK8sMemoryQuantity(current));
  return lower.sort((a, b) => parseK8sMemoryQuantity(b) - parseK8sMemoryQuantity(a))[0];
}

export const leakWarning = (from: string, to?: string) =>
  'The limit was already raised from ' + from + ' to ' + to + ' and the container still runs out of memory. This may be a memory leak, which a higher limit only delays.';

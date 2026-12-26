import { getDockerClient } from '../docker/client';
import { getK8sApi } from '../kubernetes/client';
import { statusCode } from '../kubernetes/discovery';

interface LogOptions { tail: number; timestamps?: boolean }

const STAMP = /^(\S+) /;

/**
 * Reads recent Pod logs. Kubernetes rejects a request without a container name when the
 * Pod has several, so read each one and label its lines, oldest first.
 */
export async function readPodLogs(name: string, namespace: string, { tail, timestamps = false }: LogOptions): Promise<string> {
  const api = getK8sApi();
  const options = timestamps ? { timestamps } : {};
  try {
    return await api.readNamespacedPodLog({ name, namespace, tailLines: tail, ...options });
  } catch (error) {
    if (Number(statusCode(error)) !== 400) throw error;
    const pod = await api.readNamespacedPod({ name, namespace }).catch(() => undefined);
    const containers = [...(pod?.spec?.initContainers ?? []), ...(pod?.spec?.containers ?? [])].map((c) => c.name);
    if (containers.length < 2) throw error;

    const reads = await Promise.allSettled(containers.map((container) =>
      api.readNamespacedPodLog({ name, namespace, container, tailLines: tail, timestamps: true })));
    // A container that has not started has no log. Fail only if there is nothing to show.
    const failure = reads.find((read): read is PromiseRejectedResult => read.status === 'rejected');
    if (failure && reads.every((read) => read.status === 'rejected')) throw failure.reason;
    return reads
      .flatMap((read, index) => read.status === 'rejected' ? [] : String(read.value ?? '').split('\n').filter(Boolean)
        .map((line) => ({ time: Date.parse(STAMP.exec(line)?.[1] ?? '') || 0, line, container: containers[index] })))
      .sort((a, b) => a.time - b.time)
      .slice(-tail)
      .map(({ line, container }) => {
        const stamp = STAMP.exec(line)?.[0] ?? '';
        return `${timestamps ? stamp : ''}[${container}] ${line.slice(stamp.length)}`;
      })
      .join('\n');
  }
}

/**
 * Removes Docker's 8-byte stream headers (stream type, three zero bytes, payload length).
 * Containers with a TTY send raw text without them.
 */
export function decodeDockerLogs(output: unknown): string {
  if (!Buffer.isBuffer(output)) return String(output ?? '');
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < output.length) {
    const framed = offset + 8 <= output.length && output[offset] <= 2 && output.readUIntBE(offset + 1, 3) === 0;
    if (!framed) {
      if (!offset) return output.toString('utf8');
      break;
    }
    const end = offset + 8 + output.readUInt32BE(offset + 4);
    parts.push(output.subarray(offset + 8, end));
    offset = end;
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Reads recent Docker container logs as plain text. */
export async function readContainerLogs(id: string, { tail, timestamps = false }: LogOptions): Promise<string> {
  return decodeDockerLogs(await getDockerClient().getContainer(id).logs({
    stdout: true, stderr: true, tail, ...(timestamps && { timestamps }),
  }));
}

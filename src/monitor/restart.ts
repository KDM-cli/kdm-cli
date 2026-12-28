import { getDockerClient } from '../docker/client';
import { getK8sApi } from '../kubernetes/client';

/** A Pod, which has a namespace, or a container, which has an id. */
export type Restartable = { name: string; namespace: string } | { name: string; id: string };

/**
 * Restarts a container, or deletes a Pod so that its controller replaces it.
 * @param workload Pod or container.
 * @returns Message that says what happened.
 */
export async function restartWorkload(workload: Restartable): Promise<string> {
  if ('namespace' in workload) {
    const { name, namespace } = workload;
    await getK8sApi().deleteNamespacedPod({ name, namespace });
    return `Pod ${name} deleted. A controller may recreate it.`;
  }
  await getDockerClient().getContainer(workload.id).restart();
  return `Container ${workload.name} restarted successfully.`;
}

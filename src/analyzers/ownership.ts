// Only follow known controller edges. A label match or a reused name is insufficient.
export const workloadChildren: ReadonlyMap<string, string> = new Map([
  ['Deployment', 'ReplicaSet'], ['ReplicaSet', 'Pod'], ['DaemonSet', 'Pod'],
  ['StatefulSet', 'Pod'], ['CronJob', 'Job'], ['Job', 'Pod'],
]);

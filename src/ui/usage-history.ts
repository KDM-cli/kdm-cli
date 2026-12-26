const LIMIT = 20;

/** Adds a sample. A missing one starts over, so a trend never hides an outage. */
export function addSample(history: number[], sample: number | undefined): number[] {
  return sample === undefined || !Number.isFinite(sample) ? [] : [...history, sample].slice(-LIMIT);
}

/** CPU in millicores. Requests are a fixed reservation, not usage, so they have no trend. */
export const clusterCpu = (stats?: { cpu: string; source: string } | null) =>
  stats?.source === 'metrics-server' ? Number.parseInt(stats.cpu, 10) : undefined;

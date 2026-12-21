import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

interface MinikubeStatus {
  Name: string;
  Host: string;
  Kubelet?: string;
  APIServer?: string;
  Message?: string;
}

// Minikube can print one status per line and return a non-zero exit for a stopped profile.
export function parseMinikubeStatus(stdout: string): MinikubeStatus[] {
  const text = stdout.trim();
  if (!text) throw new Error('Minikube returned no status');
  let rows: unknown[];
  try {
    const parsed = JSON.parse(text);
    rows = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    rows = text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
  }
  const valid = (row: unknown): row is MinikubeStatus =>
    !!row && typeof row === 'object' && 'Name' in row && typeof row.Name === 'string' &&
    'Host' in row && typeof row.Host === 'string' && !!row.Name && !!row.Host;
  if (!rows.length || !rows.every(valid)) throw new Error('Minikube status unavailable');
  return rows;
}

export async function getMinikubeStatus(): Promise<MinikubeStatus[]> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync('minikube', ['status', '-o', 'json']));
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stdout?: string };
    if (!failure.stdout) throw error;
    stdout = failure.stdout;
  }
  return parseMinikubeStatus(stdout);
}

export async function checkMinikubeConnection() {
  try {
    const profiles = await getMinikubeStatus();
    const running = profiles.some(p => p.Host === 'Running' && p.APIServer === 'Running');
    return { installed: true, running, unknown: !running && !profiles.every(p => p.Host === 'Stopped') };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return { installed: !missing, running: false, unknown: !missing };
  }
}

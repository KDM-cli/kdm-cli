import chalk from 'chalk';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { logger } from './logger';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Read the actual package.json version at runtime
export function getInstalledVersion(): string {
  const paths = [
    join(__dirname, '..', 'package.json'),      // production: dist/../package.json
    join(__dirname, '..', '..', 'package.json') // development: src/utils/../../package.json
  ];
  for (const pkgPath of paths) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
      if (typeof pkg.version === 'string' && pkg.version) return pkg.version;
    } catch {
      // Try next path
    }
  }
  return '0.0.0';
}

// Compare two semver strings; returns 'lt' if a < b, 'gt' if a > b, 'eq' if equal
export function compareSemver(a: string, b: string): 'lt' | 'gt' | 'eq' {
  const parse = (v: string) => v.replace(/^v/, '').split('.').map(Number);
  const [a1, a2, a3] = parse(a);
  const [b1, b2, b3] = parse(b);
  if (a1 !== b1) return a1 < b1 ? 'lt' : 'gt';
  if (a2 !== b2) return a2 < b2 ? 'lt' : 'gt';
  if (a3 !== b3) return a3 < b3 ? 'lt' : 'gt';
  return 'eq';
}

// Determine update type for messaging
export function getUpdateType(installed: string, latest: string): string {
  const cmp = compareSemver(installed, latest);
  if (cmp === 'eq' || cmp === 'gt') return '';
  const [i1 = 0, i2 = 0] = installed.replace(/^v/, '').split('.').map(Number);
  const [l1 = 0, l2 = 0] = latest.replace(/^v/, '').split('.').map(Number);
  if (l1 > i1) return 'major';
  if (l2 > i2) return 'minor';
  return 'patch';
}

export function isStableVersion(version: string): boolean {
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)
    && version.split('.').every(part => Number.isSafeInteger(Number(part)));
}

export function updatesEnabled() {
  return !process.env.KDM_NO_UPDATE && !process.env.NO_UPDATE_NOTIFIER
    && /^(?:false|0)?$/i.test(process.env.CI ?? '');
}

class InvalidRegistryResponse extends Error {}

/** Read the latest stable version from npm. Rejects when it cannot be determined. */
export async function latestVersion(signal: AbortSignal): Promise<string> {
  const response = await fetch('https://registry.npmjs.org/kdm-cli/latest', { signal });
  if (!response.ok) throw new Error('The npm registry returned an error.');
  const data = await response.json() as { version?: unknown; name?: unknown };
  if (typeof data?.version !== 'string' || !isStableVersion(data.version)
    || (data.name !== undefined && data.name !== 'kdm-cli')) {
    throw new InvalidRegistryResponse('Invalid registry response: expected a stable kdm-cli version');
  }
  return data.version;
}

export async function findUpdate(installed: string, signal?: AbortSignal): Promise<string | undefined> {
  if (!isStableVersion(installed) || installed === '0.0.0') return;
  const timeout = AbortSignal.timeout(3000);
  try {
    const latest = await latestVersion(signal ? AbortSignal.any([signal, timeout]) : timeout);
    if (compareSemver(installed, latest) === 'lt') return latest;
  } catch (error) {
    // An offline registry must never block local diagnostics.
    if (error instanceof InvalidRegistryResponse && !signal) logger.error(error.message);
  }
}

export async function checkForUpdates(): Promise<void> {
  const args = process.argv.slice(2);
  const jsonOutput = args.some((arg, index) =>
    arg === '--output=json' || (arg === '--output' && args[index + 1] === 'json') ||
    (arg === '-o' && args[index + 1] === 'json') || arg === '-ojson'
  );
  if (process.stdout.isTTY === false || jsonOutput || args.includes('--mcp')) return;
  const latest = await findUpdate(getInstalledVersion());
  if (latest) console.log(chalk.yellow(`KDM update available! v${latest} · Run kdm update to install it.`));
}

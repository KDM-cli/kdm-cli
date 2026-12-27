import { execFile, spawn } from 'node:child_process';
import { lstat, open, readFile, realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { compareSemver, findUpdate, isStableVersion } from './version-check';

const run = promisify(execFile);

export interface UpdateOffer {
  version: string;
  canInstall: boolean;
}

async function npm(args: string[], timeout: number) {
  // Use the Node distribution's npm entry point on Windows to avoid a cmd.exe shell.
  const windows = process.platform === 'win32';
  const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return run(windows ? process.execPath : 'npm', windows ? [npmCli, ...args] : args, {
    cwd: homedir(), timeout, windowsHide: true, encoding: 'utf8',
  });
}

async function globalPackage() {
  const { stdout } = await npm(['root', '--global'], 5000);
  const root = await realpath(stdout.trim());
  const pkg = join(root, 'kdm-cli');
  if ((await lstat(pkg)).isSymbolicLink()) return;
  if (await realpath(process.argv[1]) !== join(pkg, 'bin', 'kdm.js')) return;
  return pkg;
}

export async function checkDashboardUpdate(installed: string, signal: AbortSignal): Promise<UpdateOffer | undefined> {
  const version = await findUpdate(installed, signal);
  if (!version || signal.aborted) return;
  return { version, canInstall: await canSelfUpdate() };
}

/** Only the global npm copy that is running now can be replaced. */
export async function canSelfUpdate() {
  return Boolean(await globalPackage().catch(() => undefined));
}

async function packageVersion(pkg: string) {
  const manifest = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'));
  if (manifest.name !== 'kdm-cli' || typeof manifest.version !== 'string' || !isStableVersion(manifest.version)) {
    throw new Error('Unexpected KDM package metadata.');
  }
  return manifest.version as string;
}

async function install(version: string) {
  await npm([
    'install', '--global', 'kdm-cli@' + version, '--registry=https://registry.npmjs.org/',
    '--ignore-scripts', '--engine-strict', '--no-fund', '--no-audit',
  ], 180000);
}

/** The new copy must start on this Node version, not only be present on disk. */
async function verify(pkg: string, version: string) {
  const entry = join(pkg, 'bin', 'kdm.js');
  const { stdout } = await run(process.execPath, [entry, '--version'], { timeout: 15000 });
  if (stdout.trim() !== version || await packageVersion(pkg) !== version) throw new Error('The updated KDM did not start correctly.');
  return entry;
}

export class UpdateRolledBack extends Error {}

/** Install one exact version and return its entry point. A version that does not start is replaced by the previous one. */
export async function installUpdate(version: string): Promise<string> {
  if (!isStableVersion(version)) throw new Error('Invalid update version.');
  const pkg = await globalPackage();
  if (!pkg) throw new Error('The running KDM is outside the global npm installation.');
  const lockPath = join(dirname(pkg), '.kdm-cli-update.lock');
  const lock = await open(lockPath, 'wx');
  try {
    const installed = await packageVersion(pkg);
    // Another terminal may have updated the shared copy since this one started.
    if (compareSemver(installed, version) !== 'lt') return await verify(pkg, installed);
    await install(version);
    try {
      return await verify(pkg, version);
    } catch {
      await install(installed);
      await verify(pkg, installed);
      throw new UpdateRolledBack('KDM v' + version + ' did not start, so v' + installed + ' was restored.');
    }
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export function restartDashboard(entry: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
}

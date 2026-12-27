import { createInterface } from 'node:readline/promises';
import { Command } from 'commander';
import { canSelfUpdate, installUpdate, UpdateRolledBack } from '../utils/self-update';
import { compareSemver, getInstalledVersion, latestVersion } from '../utils/version-check';

/** Install a version and explain any failure. Returns the new entry point, or nothing after a failure. */
export async function installWithMessages(version: string): Promise<string | undefined> {
  console.log(`Installing KDM v${version} from npm…`);
  try {
    return await installUpdate(version);
  } catch (error) {
    const { code, path } = error as NodeJS.ErrnoException;
    if (error instanceof UpdateRolledBack) console.error(error.message);
    else if (code === 'EEXIST') console.error('Another KDM update may be running. If not, delete ' + path + ' and try again.');
    else console.error(`Update failed. Check npm access, permissions and Node compatibility. Retry with npm install -g kdm-cli@${version}`);
    process.exitCode = 1;
  }
}

async function confirm(question: string) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl+C and Ctrl+D close the prompt without an answer.
  const closed = new Promise<string>(resolve => prompt.once('close', () => resolve('')));
  try {
    return /^y(es)?$/i.test((await Promise.race([prompt.question(question + ' (y/N) '), closed])).trim());
  } finally {
    prompt.close();
  }
}

function fail(message: string) {
  console.error(message);
  process.exitCode = 1;
}

async function update(options: { check?: boolean; yes?: boolean }) {
  const installed = getInstalledVersion();
  let latest: string;
  try {
    latest = await latestVersion(AbortSignal.timeout(10000));
  } catch {
    return fail('Could not check npm for a newer version. Check your connection and try again.');
  }
  if (compareSemver(installed, latest) !== 'lt') {
    console.log(`KDM v${installed} is up to date.`);
    return;
  }
  console.log(`KDM v${latest} is available. You have v${installed}.`);
  if (options.check) return;
  if (!await canSelfUpdate()) {
    return fail(`This copy of KDM is not a global npm installation, so it cannot update itself. Run npm install -g kdm-cli@${latest}`);
  }
  if (!options.yes) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return fail('Run kdm update --yes to install without a prompt.');
    if (!await confirm('Install it now?')) {
      console.log('Not updated.');
      return;
    }
  }
  if (await installWithMessages(latest)) console.log(`KDM is now v${latest}.`);
}

export function registerUpdateCommand(program: Command): void {
  program.command('update')
    .description('Update KDM to the latest version from npm')
    .option('--check', 'Only report whether a newer version is available')
    .option('-y, --yes', 'Install without asking')
    .action(update);
}

import { checkDashboardUpdate, installUpdate, restartDashboard, UpdateRolledBack } from '../utils/self-update';
import { program } from 'commander';
import chalk from 'chalk';
import { checkDockerConnection } from '../docker/client';
import { checkK8sConnection } from '../kubernetes/client';
import { checkMinikubeConnection } from '../minikube/client';
import { registerRemediateCommand } from './remediate';
import { registerShowCommand } from './show';
import { registerHealthCommand } from './health';
import { registerWatchCommand } from './watch';
import { registerLogsCommand } from './logs';
import { registerConfigCommand } from './config';
import { registerAnalyzeCommand } from './analyze';
import { registerFiltersCommand } from './filters';
import { registerAuthCommand } from './auth';
import { registerCacheCommand } from './cache';
import { registerServeCommand } from './serve';
import { registerCustomAnalyzerCommand, registerSavedAnalyzers } from './custom-analyzer';
import { registerCopilotCommand } from './copilot';
import { showWelcomeBanner } from '../ui/banner';
import { createSpinner } from '../ui/spinner';
import { checkForUpdates, getInstalledVersion, updatesEnabled } from '../utils/version-check';
import { registerIntegrations } from '../integrations/integrations';

const VERSION = getInstalledVersion();

program
  .name('kdm')
  .description('Kubernetes and Docker Monitoring CLI')
  .version(VERSION);

// Register modular commands
registerShowCommand(program);
registerRemediateCommand(program);
registerHealthCommand(program);
registerWatchCommand(program);
registerLogsCommand(program);
registerConfigCommand(program);
registerAnalyzeCommand(program);
registerFiltersCommand(program);
registerAuthCommand(program);
registerCacheCommand(program);
registerServeCommand(program);
registerCustomAnalyzerCommand(program);
registerCopilotCommand(program);

// Register integration analyzers
registerIntegrations();
registerSavedAnalyzers();

import React from 'react';
import { render } from 'ink';
import { InitialDashboard } from '../ui/InitialDashboard';

/**
 * Renders connection status badges and resource metrics in non-interactive mode.
 * @param dockerStatus Result from checkDockerConnection.
 * @param k8sStatus Result from checkK8sConnection.
 * @param minikubeStatus Result from checkMinikubeConnection.
 */
function printStatusBadges(
  dockerStatus: { connected: boolean; containerCount: number },
  k8sStatus: { connected: boolean; podCount: number | null },
  minikubeStatus: { installed: boolean; running: boolean; unknown?: boolean }
): void {
  const badge = (text: string, color: 'green' | 'red' | 'yellow') => {
    const styles = {
      green: chalk.bgGreen.black.bold,
      red: chalk.bgRed.white.bold,
      yellow: chalk.bgYellow.black.bold,
    };
    return styles[color](` ${text} `);
  };

  const dockerStr = dockerStatus.connected ? badge('CONNECTED', 'green') : badge('DISCONNECTED', 'red');
  const k8sStr = k8sStatus.connected ? badge('CONNECTED', 'green') : badge('DISCONNECTED', 'red');

  let minikubeStr = badge('NOT INSTALLED', 'red');
  if (minikubeStatus.installed) {
    minikubeStr = minikubeStatus.unknown ? badge('UNKNOWN', 'yellow')
      : minikubeStatus.running ? badge('RUNNING', 'green') : badge('STOPPED', 'yellow');
  }

  console.log(`${chalk.bold('Docker:')}      ${dockerStr}`);
  console.log(`${chalk.bold('Kubernetes:')}  ${k8sStr}`);
  console.log(`${chalk.bold('Minikube:')}    ${minikubeStr}\n`);

  console.log(`Running Containers: ${chalk.yellow.bold(dockerStatus.connected ? dockerStatus.containerCount : 'unavailable')}`);
  console.log(`Running Pods:       ${chalk.yellow.bold(k8sStatus.podCount ?? 'unavailable')}`);
  console.log();
  console.log(chalk.bold('Commands:\n'));
  console.log(`  kdm show runners\n  kdm health all\n  kdm watch\n  kdm logs <name>\n`);
}

/**
 * Runs the fallback non-interactive connection check and prints output.
 */
async function runNonInteractiveSummary(): Promise<void> {
  showWelcomeBanner(VERSION);
  const spinner = createSpinner('Checking connections...').start();
  let hadError = false;
  try {
    const [dockerStatus, k8sStatus, minikubeStatus] = await Promise.all([
      checkDockerConnection(),
      checkK8sConnection(),
      checkMinikubeConnection(),
    ]);
    hadError = !dockerStatus.connected && !k8sStatus.connected;
    if (hadError) spinner.fail('Docker and Kubernetes are unreachable');
    else spinner.stop('Connection check complete');
    console.log();
    printStatusBadges(dockerStatus, k8sStatus, minikubeStatus);
  } catch (error) {
    hadError = true;
    spinner.fail(`Connection check failed: ${(error as Error).message}`);
  } finally {
    program.outputHelp();
    process.exit(hadError ? 1 : 0);
  }
}

/**
 * Launches the interactive InitialDashboard TUI.
 */
async function launchInteractiveDashboard(): Promise<void> {
  process.stdout.write('\x1Bc');
  let requestedVersion: string | undefined;
  const instance = render(
    React.createElement(InitialDashboard, {
      version: VERSION,
      checkUpdate: updatesEnabled() ? checkDashboardUpdate : undefined,
      onUpdate: (version: string) => {
        requestedVersion = version;
        instance.unmount();
      },
      onExit: () => {
        instance.unmount();
        process.exit(0);
      },
    }),
    { alternateScreen: true }
  );
  await instance.waitUntilExit();
  if (!requestedVersion) return;
  console.log(`Installing KDM v${requestedVersion} from npm…`);
  let entry: string;
  try {
    entry = await installUpdate(requestedVersion);
  } catch (error) {
    const { code, path } = error as NodeJS.ErrnoException;
    if (error instanceof UpdateRolledBack) console.error(error.message);
    else if (code === 'EEXIST') console.error('Another KDM update may be running. If not, delete ' + path + ' and try again.');
    else console.error(`Update failed. Check npm access, permissions and Node compatibility. Retry with npm install -g kdm-cli@${requestedVersion}`);
    process.exitCode = 1;
    return;
  }
  console.log('Update verified. Restarting KDM…');
  try {
    process.exitCode = await restartDashboard(entry);
  } catch {
    console.error('Restart failed. Run kdm to reopen the dashboard.');
    process.exitCode = 1;
  }
}

const run = async () => {
  if (!process.argv.slice(2).length) {
    if (process.stdout.isTTY && process.stdin.isTTY) {
      await launchInteractiveDashboard();
      return;
    }
    await runNonInteractiveSummary();
    return;
  }

  await program.parseAsync(process.argv);

  // Non-blocking version check (fires after command execution)
  if (updatesEnabled() && process.stdout.isTTY && process.stdin.isTTY) void checkForUpdates();
};

run();

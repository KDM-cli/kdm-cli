import { Command } from 'commander';
import { vi } from 'vitest';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerShowCommand } from '../../../commands/show';
import { registerHealthCommand } from '../../../commands/health';
import { registerWatchCommand } from '../../../commands/watch';
import { registerLogsCommand } from '../../../commands/logs';
import { registerConfigCommand } from '../../../commands/config';
import { registerAnalyzeCommand } from '../../../commands/analyze';
import { registerFiltersCommand } from '../../../commands/filters';
import { registerAuthCommand } from '../../../commands/auth';
import { registerCacheCommand } from '../../../commands/cache';
import { registerServeCommand } from '../../../commands/serve';
import { registerCustomAnalyzerCommand } from '../../../commands/custom-analyzer';
import { registerIntegrations } from '../../../integrations/integrations';
import { getInstalledVersion } from '../../../utils/version-check';
import { checkDockerConnection } from '../../../docker/client';
import { checkK8sConnection } from '../../../kubernetes/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../../../');

export interface CLIExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface RunCLIOptions {
  isTTY?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

function formatArgs(msgs: unknown[]): string {
  return msgs.map((m) => (typeof m === 'object' ? JSON.stringify(m) : String(m))).join(' ') + '\n';
}

function overrideTTY(isTTY?: boolean): () => void {
  if (isTTY === undefined) return () => {};
  const originalStdout = process.stdout.isTTY;
  const originalStdin = process.stdin.isTTY;
  Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true });
  Object.defineProperty(process.stdin, 'isTTY', { value: isTTY, configurable: true });
  return () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: originalStdout, configurable: true });
    Object.defineProperty(process.stdin, 'isTTY', { value: originalStdin, configurable: true });
  };
}

function captureProcessIO() {
  let stdout = '';
  let stderr = '';
  let exitCode = 0;

  const writeSpy = (stream: NodeJS.WriteStream, append: (str: string) => void) =>
    vi.spyOn(stream, 'write').mockImplementation(((chunk: any, encoding?: any, cb?: any) => {
      append(typeof chunk === 'string' ? chunk : chunk.toString(encoding));
      if (typeof cb === 'function') cb();
      return true;
    }) as any);

  const spies = [
    vi.spyOn(console, 'log').mockImplementation((...msgs) => { stdout += formatArgs(msgs); }),
    vi.spyOn(console, 'error').mockImplementation((...msgs) => { stderr += formatArgs(msgs); }),
    vi.spyOn(console, 'warn').mockImplementation((...msgs) => { stderr += formatArgs(msgs); }),
    writeSpy(process.stdout, (s) => { stdout += s; }),
    writeSpy(process.stderr, (s) => { stderr += s; }),
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCode = typeof code === 'number' ? code : 0;
      const err: any = new Error(`process.exit(${exitCode})`);
      err.exitCode = exitCode;
      throw err;
    }) as any),
  ];

  return {
    read: () => ({ stdout, stderr, exitCode }),
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}

function resolveParseErrorExitCode(err: any, currentExitCode: number): number {
  if (err.exitCode !== undefined) return err.exitCode;
  if (err.code === 'commander.helpDisplayed' || err.code === 'commander.version') return 0;
  return currentExitCode === 0 ? 1 : currentExitCode;
}

function isFulfilledConnected(res: PromiseSettledResult<{ connected: boolean }>): boolean {
  return res.status === 'fulfilled' && res.value.connected;
}

/**
 * Creates a fresh, isolated Commander instance with all KDM commands registered,
 * exitOverride() enabled, and no global side-effects.
 */
export function createE2EProgram(): Command {
  const program = new Command();
  const version = getInstalledVersion();

  program
    .name('kdm')
    .description('Kubernetes and Docker Monitoring CLI')
    .version(version)
    .exitOverride()
    .action(async () => {
      if (process.stdout.isTTY && process.stdin.isTTY) {
        console.log('Launching interactive copilot shell...');
        return;
      }
      try {
        const [dockerRes, k8sRes] = await Promise.allSettled([
          checkDockerConnection(),
          checkK8sConnection(),
        ]);
        console.log('KDM Non-Interactive Status Summary:');
        console.log(`Docker: ${isFulfilledConnected(dockerRes) ? 'Connected' : 'Disconnected'}`);
        console.log(`Kubernetes: ${isFulfilledConnected(k8sRes) ? 'Connected' : 'Disconnected'}`);
        program.outputHelp();
      } catch {
        // ignore in fallback
      }
    });

  registerShowCommand(program);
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

  registerIntegrations();

  return program;
}

/**
 * Executes a CLI command string in-process with full stream capture and process.exit protection.
 */
export async function runCLI(
  args: string[],
  options: RunCLIOptions = {}
): Promise<CLIExecutionResult> {
  const program = createE2EProgram();
  const restoreTTY = overrideTTY(options.isTTY);
  const io = captureProcessIO();
  const previousProcessExitCode = process.exitCode;
  process.exitCode = undefined;
  let exitCodeOverride: number | undefined;
  let commandProcessExitCode: number | undefined;

  try {
    await program.parseAsync(['node', 'kdm', ...args]);
    if (typeof process.exitCode === 'number') {
      commandProcessExitCode = process.exitCode;
    }
  } catch (err: any) {
    exitCodeOverride = resolveParseErrorExitCode(err, io.read().exitCode);
  } finally {
    process.exitCode = previousProcessExitCode;
    io.restore();
    restoreTTY();
  }

  const captured = io.read();
  return {
    stdout: captured.stdout,
    stderr: captured.stderr,
    exitCode: exitCodeOverride ?? (captured.exitCode !== 0 ? captured.exitCode : (commandProcessExitCode ?? 0)),
  };
}

/**
 * Executes the compiled KDM CLI binary as an external child process (black-box).
 */
export function execCLI(
  args: string[],
  options: { timeout?: number; env?: NodeJS.ProcessEnv; cwd?: string } = {}
): Promise<CLIExecutionResult> {
  const binaryPath = path.join(ROOT_DIR, 'bin', 'kdm.js');
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [binaryPath, ...args],
      {
        cwd: options.cwd || ROOT_DIR,
        timeout: options.timeout || 15000,
        env: {
          ...process.env,
          NODE_ENV: 'test',
          ...options.env,
        },
      },
      (error, stdout, stderr) => {
        const exitCode = error ? (error.code as number) || error.signal ? 1 : (error as any).status ?? 1 : 0;
        resolve({
          stdout: stdout.toString(),
          stderr: stderr.toString(),
          exitCode: typeof error?.code === 'number' ? error.code : exitCode,
        });
      }
    );
  });
}

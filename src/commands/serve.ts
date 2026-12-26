import { Command } from 'commander';
import { createServer } from '../server/server';
import { runDashboard } from '../ui/dashboard';
import { startMCPServer } from '../server/mcp';
import { logger } from '../utils/logger';

/**
 * Helper to collect multiple filter flags for serve command.
 * @param value The newly passed filter option.
 * @param previous Accumulator list of previously collected filters.
 * @returns Array containing all collected filters.
 */
const collectFilter = (value: string, previous: string[]) => [...previous, value];

/**
 * Handler for the serve command in HTTP mode.
 * @param options CLI parsed options.
 */
async function handleHTTPServe(options: { port: string; http?: boolean; backend?: string; filter?: string[] }): Promise<void> {
  const port = Number(options.port);
  if (!/^\d+$/.test(options.port) || port > 65535) {
    logger.error('Enter an HTTP port from 0 to 65535.');
    process.exitCode = 1;
    return;
  }
  const config = { port, backend: options.backend, filter: options.filter?.length ? options.filter : undefined };
  const interactive = !options.http && process.stdin.isTTY && process.stdout.isTTY;
  try {
    if (interactive) {
      await runDashboard(config);
    } else {
      const server = await createServer(config);
      logger.info(`KDM HTTP listening on http://127.0.0.1:${server.port}`);
    }
  } catch (error) {
    logger.error(`${interactive ? 'Dashboard' : 'HTTP server'} failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

/**
 * Handler for the serve command in MCP mode.
 */
async function handleMCPServe(): Promise<void> {
  await startMCPServer();
}

/**
 * Registers the `serve` command and its options on the Commander program.
 * @param program Commander program instance.
 */
export const registerServeCommand = (program: Command) => {
  program
    .command('serve')
    .description('Start KDM in server mode (HTTP or MCP)')
    .option('-p, --port <port>', 'HTTP server port', '8080')
    .option('--metrics-port <port>', 'Metrics server port')
    .option('-b, --backend <backend>', 'Default AI backend provider')
    .option('--http', 'Run the HTTP server without the interactive dashboard')
    .option('-f, --filter <filter>', 'Default analyzer filter', collectFilter, [])
    .option('--mcp', 'Start in MCP (Model Context Protocol) mode')
    .action(async (options) => {
      if (options.mcp) {
        await handleMCPServe();
      } else {
        await handleHTTPServe(options);
      }
    });
};

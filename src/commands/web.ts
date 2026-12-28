import { Command } from 'commander';
import { isApplying } from '../server/web-actions';
import { createWebServer, type WebServer } from '../server/web-server';
import { logger } from '../utils/logger';
import { openBrowser } from '../utils/open-browser';

export const DEFAULT_WEB_PORT = 4848;

/** The settings store repeats an interrupt it receives, so one press of Ctrl+C can arrive twice. */
const SAME_PRESS_MS = 500;

/** Parses the port option. Returns undefined for anything that is not a port. */
function parsePort(value: string): number | undefined {
  return /^\d+$/.test(value) && Number(value) <= 65535 ? Number(value) : undefined;
}

/** Starts on the default port, or on a free one if another program has it. */
async function startOnFreePort(): Promise<WebServer> {
  try {
    return await createWebServer({ port: DEFAULT_WEB_PORT });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    return createWebServer({ port: 0 });
  }
}

/** Closes the server on Ctrl+C. Closing its connections also cancels a running scan. A fix gets one chance to finish. */
function stopOnInterrupt(server: WebServer): void {
  let warnedAt = 0;
  process.on('SIGINT', () => {
    if (isApplying() && !warnedAt) {
      warnedAt = Date.now();
      logger.warn('A fix is still being applied. Wait for it to finish, or press Ctrl+C again to stop anyway.');
      return;
    }
    if (isApplying() && Date.now() - warnedAt < SAME_PRESS_MS) return;
    server.close();
    process.exit(0);
  });
}

/**
 * Handler for the web command.
 * @param options CLI parsed options.
 */
async function handleWeb(options: { port?: string; open: boolean }): Promise<void> {
  const port = options.port === undefined ? undefined : parsePort(options.port);
  if (options.port !== undefined && port === undefined) {
    logger.error('Enter a port from 0 to 65535.');
    process.exitCode = 1;
    return;
  }
  try {
    const server = port === undefined ? await startOnFreePort() : await createWebServer({ port });
    stopOnInterrupt(server);
    logger.info(`KDM is running at ${server.url}`);
    logger.info('Anyone with this link can change your cluster and containers and run commands as you. Keep it private. Press Ctrl+C to stop.');
    if (options.open) openBrowser(server.url);
  } catch (error) {
    logger.error(`Web app failed to start: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

/**
 * Registers the `web` command on the Commander program.
 * @param program Commander program instance.
 */
export const registerWebCommand = (program: Command) => {
  program
    .command('web')
    .description('Open KDM as a web app in your browser')
    .option('-p, --port <port>', `Port to use (default: ${DEFAULT_WEB_PORT}, or a free port if it is taken)`)
    .option('--no-open', 'Print the link without opening a browser')
    .action(handleWeb);
};

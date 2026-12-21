import { logger } from '../utils/logger';

/** Ink needs keyboard input and a terminal to redraw the screen. */
export function requireDashboardTerminal(command: string): boolean {
  if (process.stdin.isTTY && process.stdout.isTTY) return true;
  const hint = command === 'show' ? ' Use kdm show runners for a static report.' : '';
  logger.error(`kdm ${command} requires an interactive terminal.${hint}`);
  process.exitCode = 1;
  return false;
}

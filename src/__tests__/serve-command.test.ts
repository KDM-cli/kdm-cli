import { Command } from 'commander';
import { afterEach, expect, it, vi } from 'vitest';
import { registerServeCommand } from '../commands/serve';
import { createServer } from '../server/server';
import { runDashboard } from '../ui/dashboard';
import { startMCPServer } from '../server/mcp';
import { logger } from '../utils/logger';

vi.mock('../server/server', () => ({ createServer: vi.fn() }));
vi.mock('../ui/dashboard', () => ({ runDashboard: vi.fn() }));
vi.mock('../server/mcp', () => ({ startMCPServer: vi.fn() }));
vi.mock('../utils/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

function serve(tty: boolean, ...args: string[]) {
  const { stdin, stdout } = process;
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Object.create(stdin, { isTTY: { value: tty } }));
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(Object.create(stdout, { isTTY: { value: tty } }));
  const program = new Command();
  registerServeCommand(program);
  return program.parseAsync(['node', 'test', 'serve', ...args]);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

it('starts HTTP directly without a terminal and reports the actual assigned port', async () => {
  vi.mocked(createServer).mockResolvedValueOnce({ port: 41000, close: vi.fn() });
  await serve(false, '--http', '-p', '0', '-f', 'Pod', '-b', 'ollama');
  expect(createServer).toHaveBeenCalledWith({ port: 0, filter: ['Pod'], backend: 'ollama' });
  expect(runDashboard).not.toHaveBeenCalled();
  expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('127.0.0.1:41000'));
});

it('reports listener failures without claiming startup', async () => {
  vi.mocked(createServer).mockRejectedValueOnce(new Error('listen EPERM'));
  await serve(false);
  expect(process.exitCode).toBe(1);
  expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('listen EPERM'));
  expect(logger.info).not.toHaveBeenCalled();
});

it('keeps the interactive server controls', async () => {
  await serve(true);
  expect(runDashboard).toHaveBeenCalledWith(expect.objectContaining({ port: 8080 }));
  expect(createServer).not.toHaveBeenCalled();
});

it('runs HTTP without the dashboard in a terminal when --http is given', async () => {
  vi.mocked(createServer).mockResolvedValueOnce({ port: 8080, close: vi.fn() });
  await serve(true, '--http');
  expect(createServer).toHaveBeenCalledOnce();
  expect(runDashboard).not.toHaveBeenCalled();
});

it('keeps MCP on stdio without HTTP output', async () => {
  await serve(false, '--mcp');
  expect(startMCPServer).toHaveBeenCalledOnce();
  expect(createServer).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
});

it.each(['80oops', '-1', '65536'])('rejects invalid port %s before starting', async port => {
  await serve(false, '--port', port);
  expect(process.exitCode).toBe(1);
  expect(createServer).not.toHaveBeenCalled();
  expect(runDashboard).not.toHaveBeenCalled();
});

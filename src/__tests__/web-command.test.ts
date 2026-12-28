import { Command } from 'commander';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerWebCommand } from '../commands/web';
import { isApplying } from '../server/web-actions';
import { createWebServer } from '../server/web-server';
import { logger } from '../utils/logger';
import { openBrowser } from '../utils/open-browser';

vi.mock('../server/web-actions', () => ({ isApplying: vi.fn(() => false) }));
vi.mock('../server/web-server', () => ({ createWebServer: vi.fn() }));
vi.mock('../utils/open-browser', () => ({ openBrowser: vi.fn() }));
vi.mock('../utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const url = 'http://127.0.0.1:4848/#token=abc';
const taken = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' });

function web(...args: string[]) {
  const program = new Command();
  registerWebCommand(program);
  return program.parseAsync(['node', 'test', 'web', ...args]);
}

beforeEach(() => {
  vi.spyOn(process, 'on').mockReturnValue(process);
  vi.mocked(createWebServer).mockResolvedValue({ port: 4848, url, close: vi.fn() });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

it('starts on the default port, prints the link and opens it', async () => {
  await web();
  expect(createWebServer).toHaveBeenCalledWith({ port: 4848 });
  expect(logger.info).toHaveBeenCalledWith(expect.stringContaining(url));
  expect(openBrowser).toHaveBeenCalledWith(url);
});

it('only prints the link with --no-open', async () => {
  await web('--no-open');
  expect(logger.info).toHaveBeenCalledWith(expect.stringContaining(url));
  expect(openBrowser).not.toHaveBeenCalled();
});

it('uses a free port when the default is taken', async () => {
  vi.mocked(createWebServer).mockRejectedValueOnce(taken);
  await web();
  expect(createWebServer).toHaveBeenLastCalledWith({ port: 0 });
  expect(process.exitCode).toBeUndefined();
});

it('fails when the requested port is taken', async () => {
  vi.mocked(createWebServer).mockRejectedValueOnce(taken);
  await web('--port', '9000');
  expect(createWebServer).toHaveBeenCalledOnce();
  expect(process.exitCode).toBe(1);
  expect(openBrowser).not.toHaveBeenCalled();
});

it.each(['abc', '70000', '-1', ''])('rejects the port "%s"', async port => {
  await web('--port=' + port);
  expect(createWebServer).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it('does not stop during a fix until Ctrl+C is pressed twice', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  await web();
  const interrupt = vi.mocked(process.on).mock.calls.find(([event]) => event as string === 'SIGINT')![1] as () => void;
  vi.mocked(isApplying).mockReturnValue(true);
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  interrupt();
  interrupt(); // The settings store repeats the signal.
  expect(exit).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledOnce();
  now.mockReturnValue(3000);
  interrupt();
  expect(exit).toHaveBeenCalledWith(0);
});

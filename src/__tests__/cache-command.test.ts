import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCacheProvider } from '../cache';
import { encodeExplanation } from '../cache/explanation';
import { registerCacheCommand } from '../commands/cache';

const config = vi.hoisted(() => ({ type: 'file' as const, enabled: true, path: '' }));
vi.mock('../config/store', async original => ({ ...await original<object>(), getCacheConfig: () => config }));

const run = (...args: string[]) => {
  const program = new Command();
  registerCacheCommand(program);
  return program.parseAsync(['node', 'kdm', 'cache', ...args]);
};
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  config.path = fs.mkdtempSync(path.join(os.tmpdir(), 'kdm-cache-command-'));
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  process.exitCode = undefined;
});
afterEach(() => {
  fs.rmSync(config.path, { recursive: true, force: true });
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

it('prints the cached explanation rather than its storage envelope', async () => {
  await createCacheProvider(config).store('key', encodeExplanation('Raise the limit'));
  await run('get', 'key');
  expect(log).toHaveBeenCalledWith('Raise the limit');
});

it('fails when the entry to remove does not exist', async () => {
  await run('remove', 'missing');
  expect(process.exitCode).toBe(1);
});

it('removes an existing entry', async () => {
  const cache = createCacheProvider(config);
  await cache.store('key', 'text');
  await run('remove', 'key');
  expect(await cache.exists('key')).toBe(false);
  expect(process.exitCode).toBeUndefined();
});

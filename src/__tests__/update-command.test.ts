import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerUpdateCommand } from '../commands/update';
import * as self from '../utils/self-update';
import * as versions from '../utils/version-check';

describe('kdm update', () => {
  const tty = [process.stdin.isTTY, process.stdout.isTTY];
  let out: string[];
  let install: ReturnType<typeof vi.spyOn>;
  const run = async (...args: string[]) => {
    const program = new Command();
    registerUpdateCommand(program);
    await program.parseAsync(['node', 'kdm', 'update', ...args]);
    return out.join('\n');
  };
  beforeEach(() => {
    out = [];
    for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockImplementation(text => { out.push(String(text)); });
    vi.spyOn(versions, 'getInstalledVersion').mockReturnValue('1.0.0');
    vi.spyOn(versions, 'latestVersion').mockResolvedValue('1.1.0');
    vi.spyOn(self, 'canSelfUpdate').mockResolvedValue(true);
    install = vi.spyOn(self, 'installUpdate').mockResolvedValue('/kdm.js');
    process.stdin.isTTY = process.stdout.isTTY = false;
    process.exitCode = undefined;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    [process.stdin.isTTY, process.stdout.isTTY] = tty;
    process.exitCode = undefined;
  });

  it('installs the latest version with --yes', async () => {
    expect(await run('--yes')).toContain('KDM is now v1.1.0');
    expect(install).toHaveBeenCalledWith('1.1.0');
    expect(process.exitCode).toBeUndefined();
  });
  it('only reports with --check', async () => {
    expect(await run('--check')).toContain('v1.1.0 is available');
    expect(install).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
  it('does nothing when up to date', async () => {
    vi.mocked(versions.latestVersion).mockResolvedValue('1.0.0');
    expect(await run('--yes')).toContain('up to date');
    expect(install).not.toHaveBeenCalled();
  });
  it('does not claim to be up to date when npm is unreachable', async () => {
    vi.mocked(versions.latestVersion).mockRejectedValue(new Error('offline'));
    expect(await run()).not.toContain('up to date');
    expect(process.exitCode).toBe(1);
  });
  it('needs --yes without a terminal', async () => {
    expect(await run()).toContain('--yes');
    expect(install).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
  it('explains how to update another kind of copy', async () => {
    vi.mocked(self.canSelfUpdate).mockResolvedValue(false);
    expect(await run('--yes')).toContain('npm install -g kdm-cli@1.1.0');
    expect(install).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
  it('reports a restored version as a failure', async () => {
    install.mockRejectedValue(new self.UpdateRolledBack('v1.0.0 was restored.'));
    expect(await run('--yes')).toContain('restored');
    expect(process.exitCode).toBe(1);
  });
});

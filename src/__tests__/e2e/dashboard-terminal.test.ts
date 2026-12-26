import { expect, it } from 'vitest';
import { execCLI } from './harness/cli-runner';

it.each(['show', 'health all', 'watch', 'logs web'])(
  'rejects redirected input for %s before mounting Ink',
  async command => {
    const result = await execCLI(command.split(' '));
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('requires an interactive terminal');
    expect(result.stderr).not.toMatch(/Maximum update depth|Raw mode is not supported/);
    expect(result.stdout).toBe('');
  },
);

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import { registerCopilotCommand } from '../commands/copilot';
import { render } from 'ink';

// Mock process.stdout.write
const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

vi.mock('ink', async () => {
  const actual = await vi.importActual<any>('ink');
  return {
    ...actual,
    render: vi.fn().mockReturnValue({
      unmount: vi.fn(),
      waitUntilExit: vi.fn().mockResolvedValue(undefined),
    }),
  };
});

vi.mock('../ui/CopilotShell', () => ({
  CopilotShell: () => null,
}));

describe('copilot command', () => {
  let program: Command;
  const stdin = process.stdin;
  const stdout = process.stdout;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CI', 'false');
    vi.stubEnv('GITHUB_ACTIONS', 'false');
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Object.create(stdin, { isTTY: { value: true } }));
    vi.spyOn(process, 'stdout', 'get').mockReturnValue(Object.create(stdout, { isTTY: { value: true } }));
    program = new Command().exitOverride();
    registerCopilotCommand(program);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.spyOn(process, 'stdin', 'get').mockRestore();
    vi.spyOn(process, 'stdout', 'get').mockRestore();
  });

  it('should register copilot command and aliases', () => {
    const copilotCmd = program.commands.find((c) => c.name() === 'copilot');
    expect(copilotCmd).toBeDefined();
    expect(copilotCmd?.aliases()).toContain('agent');
    expect(copilotCmd?.aliases()).toContain('chat');
  });

  it('should clear screen and render CopilotShell on copilot', async () => {
    await program.parseAsync(['node', 'test', 'copilot', 'deployment/checkout-api', '--tab', '2']);
    expect(stdoutWriteSpy).toHaveBeenCalledWith('\x1Bc');
    expect(render).toHaveBeenCalledWith(expect.anything(), { alternateScreen: true });
  });

  it('rejects interactive startup in CI even when a terminal is attached', async () => {
    vi.stubEnv('CI', 'true');
    await expect(program.parseAsync(['node', 'test', 'copilot'])).rejects.toThrow(/interactive terminal/);
    expect(render).not.toHaveBeenCalled();
  });
});

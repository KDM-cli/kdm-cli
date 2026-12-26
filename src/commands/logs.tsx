import { requireDashboardTerminal } from './dashboard-terminal';
import React from 'react';
import { Command } from 'commander';
import { render } from 'ink';
import { LogsDashboard } from '../ui/LogsDashboard';

export const registerLogsCommand = (program: Command): void => {
  program
    .command('logs [name]')
    .description(
      'Show logs for a container or pod.\n' +
      'Accepts an optional container ID prefix, container name, or pod name.',
    )
    .action(async (name) => {
      if (!requireDashboardTerminal('logs')) return;
      process.stdout.write('\x1Bc');
      const app = render(<LogsDashboard initialName={name} />);
      await app?.waitUntilExit?.();
    });
};

/**
 * Copilot Command — KDM CLI
 * Launches the interactive Gemini + Multi-Agent SRE Copilot Shell.
 */

import { Command, InvalidArgumentError } from 'commander';
import { render } from 'ink';
import { CopilotShell } from '../ui/CopilotShell.js';

function parseTab(input: string) {
  if (!/^[1-4]$/.test(input)) throw new InvalidArgumentError('Choose a tab from 1 through 4.');
  return Number(input);
}

function canStartCopilot() {
  const inCI = !/^(?:false|0)?$/i.test(process.env.CI ?? '') || process.env.GITHUB_ACTIONS === 'true';
  return Boolean(!inCI && process.stdin.isTTY && process.stdout.isTTY);
}

export const registerCopilotCommand = (program: Command) => {
  program
    .command('copilot [resource]')
    .alias('agent')
    .alias('chat')
    .description('Interactive AI SRE Copilot Shell with Gemini & Multi-Agent Council')
    .option('-t, --tab <number>', 'Initial tab (1: Monitor, 2: Agents, 3: Diffs, 4: Settings)', parseTab, 1)
    .option('-n, --namespace <namespace>', 'Kubernetes namespace for diagnostics')
    .option('-e, --explain', 'Explain diagnostic findings with the selected provider')
    .option('-b, --backend <name>', 'Chat and explanation provider')
    .option('--model <name>', 'Chat and explanation model')
    .option('--anonymize', 'Mask identities in diagnostic chat')
    .option('--multi-agent', 'Use the council for initial diagnostic explanations')
    .action(async (resource, options) => {
      if (!canStartCopilot()) {
        program.error('kdm copilot requires an interactive terminal and cannot run in CI.');
      }
      // Clear terminal screen before launching the shell
      process.stdout.write('\x1Bc');

      const appInstance = render(
        <CopilotShell
          analysisOptions={{ namespace: options.namespace, explain: options.explain, backend: options.backend, model: options.model, anonymize: options.anonymize, multiAgent: options.multiAgent }}
          targetResource={resource}
          initialTab={options.tab}
          onExit={() => appInstance.unmount()}
        />,
        { alternateScreen: true }
      );

      await appInstance.waitUntilExit();
    });
};

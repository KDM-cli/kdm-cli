import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Command, Option } from 'commander';

export function registerRemediateCommand(program: Command): void {
  const command = program.command('remediate').description('Review and approve one scoped Deployment patch');
  for (const action of ['resume-deployment', 'restore-pause'] as const) {
    const operation = command.command(action + ' <name>')
      .description(action === 'restore-pause' ? 'Restore the pause on a previously resumed generation' : 'Resume a paused, incomplete rollout')
      .requiredOption('-n, --namespace <namespace>', 'Deployment namespace')
      .requiredOption('--context <context>', 'Exact kubeconfig context');
    if (action === 'restore-pause') {
      operation.addOption(new Option('--after-uid <uid>', 'UID returned by resume').makeOptionMandatory());
      operation.addOption(new Option('--after-generation <number>', 'Generation returned by resume').makeOptionMandatory());
    }
    operation.action((name, options) => {
      const script = fileURLToPath(new URL('../agents/remediation_cli.py', import.meta.url));
      const args = [action, name, '--namespace=' + options.namespace, '--context=' + options.context];
      if (action === 'restore-pause') args.push('--after-uid=' + options.afterUid, '--after-generation=' + options.afterGeneration);
      const child = spawnSync('python3', ['-EsB', script, ...args], { stdio: 'inherit' });
      if (child.error) console.error('Could not start the Python remediation workflow:', child.error.message);
      process.exitCode = child.status ?? (child.signal === 'SIGINT' ? 130 : 1);
    });
  }
}

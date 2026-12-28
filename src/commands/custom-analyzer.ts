import { Command } from 'commander';
import chalk from 'chalk';
import { createCustomAnalyzer, type CustomAnalyzerConfig } from '../analyzers/custom';
import { addCustomAnalyzer, customNameProblem, getCustomAnalyzers, removeCustomAnalyzer } from '../analyzers/custom-store';
import { registry } from '../analyzers';
import { logger } from '../utils/logger';
import React from 'react';
import { render } from 'ink';
import { CustomAnalyzerDashboard } from '../ui/CustomAnalyzerDashboard';

/**
 * Loads saved custom analyzers into the registry. Each command runs in a new
 * process, so without this `kdm analyze -f <name>` cannot find them.
 */
export function registerSavedAnalyzers(): void {
  let saved: CustomAnalyzerConfig[];
  try {
    saved = getCustomAnalyzers();
  } catch {
    return; // Commands that need the configuration report why it cannot be read.
  }
  if (!Array.isArray(saved)) return;
  for (const config of saved) {
    if (typeof config?.name === 'string' && config.name && !registry.has(config.name)) {
      registry.register(createCustomAnalyzer(config));
    }
  }
}

/**
 * Handles the `kdm custom-analyzer add` command.
 * @param name Analyzer name.
 * @param options CLI parsed options.
 */
async function handleAdd(name: string, options: any): Promise<void> {
  const problem = customNameProblem(name);
  if (problem) {
    logger.error(problem);
    process.exitCode = 1;
    return;
  }

  const config: CustomAnalyzerConfig = {
    name,
    command: options.command,
    url: options.url,
  };

  if (!config.command && !config.url) {
    logger.error('Must provide either --command or --url');
    process.exitCode = 1;
    return;
  }

  addCustomAnalyzer(config);
  logger.success(`Custom analyzer '${name}' added`);
}

/**
 * Handles the `kdm custom-analyzer list` command.
 */
async function handleList(): Promise<void> {
  const analyzers = getCustomAnalyzers();
  if (analyzers.length === 0) {
    logger.info('No custom analyzers configured');
    return;
  }
  console.log(chalk.cyan('\nCustom Analyzers:\n'));
  for (const a of analyzers) {
    const type = a.command ? `command: ${a.command}` : `url: ${a.url}`;
    console.log(`  ${chalk.yellow(a.name)} (${type})`);
  }
  console.log();
}

/**
 * Handles the `kdm custom-analyzer remove` command.
 * @param name Analyzer name to remove.
 */
async function handleRemove(name: string): Promise<void> {
  if (!removeCustomAnalyzer(name)) {
    logger.warn(`Custom analyzer '${name}' not found`);
    process.exitCode = 1;
    return;
  }
  logger.success(`Custom analyzer '${name}' removed`);
}

/**
 * Registers the `custom-analyzer` command group on the Commander program.
 * @param program Commander program instance.
 */
export const registerCustomAnalyzerCommand = (program: Command) => {
  const cmd = program
    .command('custom-analyzer')
    .description('Manage custom analyzers')
    .action(async () => {
      if (!process.stdout.isTTY || !process.stdin.isTTY) {
        logger.error('Interactive custom analyzer dashboard requires a TTY terminal.');
        process.exitCode = 1;
        return;
      }
      process.stdout.write('\u001B[?1049h');
      try {
        const instance = render(
          React.createElement(CustomAnalyzerDashboard, {
            analyzers: getCustomAnalyzers(),
            onAdd: addCustomAnalyzer,
            onRemove: removeCustomAnalyzer,
          }),
        );
        await instance.waitUntilExit();
      } finally {
        process.stdout.write('\u001B[?1049l');
      }
    });

  cmd
    .command('add <name>')
    .description('Register a new custom analyzer')
    .option('--command <cmd>', 'External command to execute')
    .option('--url <url>', 'HTTP endpoint URL to call')
    .action(handleAdd);

  cmd
    .command('list')
    .description('List all registered custom analyzers')
    .action(handleList);

  cmd
    .command('remove <name>')
    .description('Remove a custom analyzer')
    .action(handleRemove);
};

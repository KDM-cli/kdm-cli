import React from 'react';
import { render } from 'ink';
import { AuthDashboard } from '../ui/AuthDashboard';
import { Command } from 'commander';
import { DEFAULT_MODELS, acceptsSampling } from '../ai/models';
import chalk from 'chalk';
import { getAIConfig, setAIConfig } from '../config/store';
import { type AIProviderConfig } from '../config/schema';

const VALID_BACKENDS = new Set([
  'openai',
  'ollama',
  'anthropic',
  'noop',
  'customrest',
  'azure-openai',
  'cohere',
  'google-gemini',
  'google-vertex',
  'amazon-bedrock',
  'huggingface',
  'groq',
  'ibm-watsonx',
  'oci-genai',
]);

interface ProviderContext {
  backend: string;
  idx: number;
}

/**
 * Helper to collect multiple custom header flags from the CLI options into an array.
 * @param value The newly passed header.
 * @param previous Accumulator list of previously collected headers.
 * @returns Array containing all collected headers.
 */
const collectHeaders = (value: string, previous: string[]): string[] => [...previous, value];

/**
 * Parses raw Key=Value header strings into a Record object.
 * @param headers String list of headers.
 * @returns Formatted headers record.
 */
const parseCustomHeaders = (headers: string[]): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const h of headers) {
    const parts = h.split('=');
    if (parts.length >= 2) {
      const key = parts[0].trim();
      const val = parts.slice(1).join('=').trim();
      result[key] = val;
    }
  }
  return result;
};

/**
 * Returns a non-sensitive credential status for display.
 * @param provider The AI provider configuration.
 * @returns '(set)' when a password exists, otherwise '(not set)'.
 */
const getMaskedSecret = (provider: AIProviderConfig): string => {
  return provider.password ? '(set)' : '(not set)';
};

/**
 * Resolves the backend name and its configuration index in the provider list.
 * Exits with error status if the backend is not configured or unsupported.
 * @param params Object containing target name and the providers list.
 * @returns Resolved ProviderContext or null if error occurred.
 */
const resolveProviderContext = (params: {
  name: string;
  providers: AIProviderConfig[];
}): ProviderContext | null => {
  const { name, providers } = params;
  const normalized = name.toLowerCase();
  if (!VALID_BACKENDS.has(normalized)) {
    console.error(
      chalk.red(
        `Error: Unsupported backend "${name}". Supported: ${Array.from(VALID_BACKENDS).join(', ')}`,
      ),
    );
    process.exitCode = 1;
    return null;
  }

  const idx = providers.findIndex((p) => p.name.toLowerCase() === normalized);
  if (idx === -1) {
    console.error(chalk.red(`Error: AI provider "${name}" is not configured.`));
    process.exitCode = 1;
    return null;
  }

  return { backend: normalized, idx };
};

/**
 * Validates and resolves the backend name from CLI options.
 * @param options CLI parsed options.
 * @returns Resolved backend name or null.
 */
const resolveNewBackend = (options: any): string | null => {
  const backend = (options.backend || 'openai').toLowerCase();
  if (!VALID_BACKENDS.has(backend)) {
    console.error(
      chalk.red(
        `Error: Unsupported backend "${options.backend}". Supported: ${Array.from(VALID_BACKENDS).join(', ')}`,
      ),
    );
    process.exitCode = 1;
    return null;
  }
  return backend;
};

/**
 * Ensures provider does not already exist in the list.
 * @param params Object containing target name and providers list.
 * @returns true if not configured.
 */
const ensureProviderNotExists = (params: {
  name: string;
  providers: AIProviderConfig[];
}): boolean => {
  const { name, providers } = params;
  if (providers.some((p) => p.name.toLowerCase() === name)) {
    console.error(
      chalk.red(
        `Error: Provider "${name}" is already configured. Use "kdm auth update ${name}" instead.`,
      ),
    );
    process.exitCode = 1;
    return false;
  }
  return true;
};

/**
 * Updates option header configuration parameters.
 * @param provider Config to update.
 * @param options CLI flags.
 */
const updateHeaders = (provider: AIProviderConfig, options: any): void => {
  const customHeader = options.customHeader;
  if (customHeader && customHeader.length > 0) {
    provider.customHeaders = parseCustomHeaders(customHeader);
  }
};

const NUMERIC_OPTIONS = [
  { flag: 'temperature', field: 'temperature', expected: 'a number from 0 to 2', valid: (n: number) => n >= 0 && n <= 2 },
  { flag: 'topp', field: 'topP', expected: 'a number above 0, up to 1', valid: (n: number) => n > 0 && n <= 1 },
  { flag: 'topk', field: 'topK', expected: 'a positive whole number', valid: (n: number) => Number.isSafeInteger(n) && n > 0 },
  { flag: 'maxtokens', field: 'maxTokens', expected: 'a positive whole number', valid: (n: number) => Number.isSafeInteger(n) && n > 0 },
] as const;

/**
 * Reads the numeric options, reporting the first invalid one.
 * @param options User specified CLI options.
 * @returns The given settings, or undefined when one is invalid.
 */
const parseNumericFields = (options: any): Partial<AIProviderConfig> | undefined => {
  const fields: Partial<AIProviderConfig> = {};
  for (const { flag, field, expected, valid } of NUMERIC_OPTIONS) {
    const raw = options[flag];
    if (raw === undefined) continue;
    const value = String(raw).trim() === '' ? Number.NaN : Number(raw);
    if (!valid(value)) {
      console.error(chalk.red(`Invalid --${flag} "${raw}". Expected ${expected}.`));
      process.exitCode = 1;
      return undefined;
    }
    fields[field] = value;
  }
  return fields;
};

/**
 * Assigns non-undefined CLI flags to a provider configuration.
 * @param provider Config to update.
 * @param options CLI flags.
 * @param numeric Validated numeric settings.
 */
const assignProviderUpdateOptions = (provider: AIProviderConfig, options: any, numeric: Partial<AIProviderConfig>): void => {
  if (options.model) provider.model = options.model;
  if (options.password !== undefined) provider.password = options.password;
  if (options.baseurl !== undefined) provider.baseUrl = options.baseurl;
  Object.assign(provider, numeric);
  updateHeaders(provider, options);
};

/**
 * Parses options header configurations if set.
 * @param customHeader Header flags array.
 * @returns Header record or undefined.
 */
const parseHeadersOption = (customHeader?: string[]): Record<string, string> | undefined => {
  if (customHeader && customHeader.length > 0) {
    return parseCustomHeaders(customHeader);
  }
  return undefined;
};

/**
 * Resolves the configuration model.
 * @param backend Normalized backend name.
 * @param modelOption User specified model name option.
 * @returns Resolved model string.
 */
const resolveModel = (backend: string, modelOption?: string): string => {
  return modelOption || DEFAULT_MODELS[backend] || 'default';
};



/**
 * Builds the complete AIProviderConfig from inputs.
 * @param params Object containing normalized name and options object.
 * @returns Constructed AIProviderConfig.
 */
const buildProviderConfig = (params: {
  backend: string;
  options: any;
  numeric: Partial<AIProviderConfig>;
}): AIProviderConfig => {
  const { backend, options, numeric } = params;
  // Limits that were not given stay unset, so the provider's own defaults apply.
  return {
    name: backend,
    model: resolveModel(backend, options.model),
    password: options.password,
    baseUrl: options.baseurl,
    temperature: 0.7,
    customHeaders: parseHeadersOption(options.customHeader),
    ...numeric,
  };
};

/**
 * Helper to update configuration state and print success messaging.
 * @param params Object containing backend name, mutate action and success message structure.
 */
const modifyProviderConfig = (params: {
  backend: string;
  mutate: (config: ReturnType<typeof getAIConfig>, idx: number, name: string) => void;
  message: string;
}): void => {
  const { backend, mutate, message } = params;
  const aiConfig = getAIConfig();
  const ctx = resolveProviderContext({ name: backend, providers: aiConfig.providers });
  if (!ctx) return;

  mutate(aiConfig, ctx.idx, ctx.backend);
  setAIConfig(aiConfig);
  console.log(chalk.green(message.replace('%s', ctx.backend)));
};

/**
 * Adds a new AI provider to the store.
 * @param options CLI parsed option flags.
 */
const handleAuthAdd = (options: any): void => {
  const backend = resolveNewBackend(options);
  if (!backend) return;

  const numeric = parseNumericFields(options);
  if (!numeric) return;

  const aiConfig = getAIConfig();
  if (!ensureProviderNotExists({ name: backend, providers: aiConfig.providers })) return;

  aiConfig.providers.push(buildProviderConfig({ backend, options, numeric }));
  aiConfig.defaultProvider = aiConfig.defaultProvider || backend;

  setAIConfig(aiConfig);
  console.log(chalk.green(`Successfully added AI provider "${backend}".`));
};

/**
 * Updates an existing AI provider in the store.
 * @param backend Name of the backend to update.
 * @param options CLI parsed option flags.
 */
const handleAuthUpdate = (backend: string, options: any): void => {
  const numeric = parseNumericFields(options);
  if (!numeric) return;
  modifyProviderConfig({
    backend,
    mutate: (config, idx) => assignProviderUpdateOptions(config.providers[idx], options, numeric),
    message: 'Successfully updated AI provider "%s".',
  });
};

/**
 * Lists the configured AI providers.
 */
const handleAuthList = (): void => {
  const aiConfig = getAIConfig();
  if (aiConfig.providers.length === 0) {
    console.log('No AI providers configured.');
    return;
  }

  console.log(chalk.bold('Configured AI Providers:'));
  aiConfig.providers.forEach((p) => {
    const isDefault = aiConfig.defaultProvider?.toLowerCase() === p.name.toLowerCase();
    const defaultMarker = isDefault ? chalk.green(' (default)') : '';
    console.log(`- ${chalk.blue.bold(p.name)}${defaultMarker}:`);
    console.log(`    Model:       ${p.model}`);
    console.log(`    Password:    ${getMaskedSecret(p)}`);
    console.log(`    Base URL:    ${p.baseUrl || '(default)'}`);
    console.log(`    Temperature: ${acceptsSampling(p.model) ? p.temperature ?? 0.7 : '(not supported by this model)'}`);
    console.log(`    TopP:        ${p.topP ?? '(provider default)'}`);
    console.log(`    TopK:        ${p.topK ?? '(provider default)'}`);
    console.log(`    MaxTokens:   ${p.maxTokens ?? '(provider default)'}`);
  });
};

/**
 * Sets the default AI provider.
 * @param backend Name of the backend.
 */
const handleAuthDefault = (backend: string): void => {
  modifyProviderConfig({
    backend,
    mutate: (config, _, name) => {
      config.defaultProvider = name;
    },
    message: 'Successfully set default AI provider to "%s".',
  });
};

/**
 * Removes an AI provider.
 * @param backend Name of the backend.
 */
const handleAuthRemove = (backend: string): void => {
  modifyProviderConfig({
    backend,
    mutate: (config, _, name) => {
      config.providers = config.providers.filter((p) => p.name.toLowerCase() !== name);
      if (config.defaultProvider?.toLowerCase() === name) {
        config.defaultProvider =
          config.providers.length > 0 ? config.providers[0].name : undefined;
      }
    },
    message: 'Successfully removed AI provider "%s".',
  });
};

/**
 * Registers the auth subcommands on the Commander program.
 * @param program Commander program instance.
 */
export const registerAuthCommand = (program: Command): void => {
  const auth = program
    .command('auth')
    .description('Manage AI provider authentication and credentials')
    .action(async () => {
      if (!process.stdout.isTTY || !process.stdin.isTTY) {
        console.error('Interactive auth dashboard requires a TTY terminal.');
        process.exitCode = 1;
        return;
      }
      // Clear terminal screen before showing the dashboard
      process.stdout.write('\x1Bc');
      const app = render(<AuthDashboard />);
      await app?.waitUntilExit?.();
    });

  auth
    .command('add')
    .description('Add authentication details for an AI provider backend')
    .option(
      '-b, --backend <backend>',
      'AI backend provider (openai, ollama, anthropic, noop, customrest)',
      'openai',
    )
    .option(
      '-m, --model <model>',
      `AI model to use (defaults: openai=${DEFAULT_MODELS.openai}, anthropic=${DEFAULT_MODELS.anthropic}, ollama=${DEFAULT_MODELS.ollama})`,
    )
    .option('-p, --password <password>', 'API Key or password for the provider')
    .option('-u, --baseurl <baseurl>', 'Custom API Base URL')
    .option('-t, --temperature <temperature>', 'Sampling temperature')
    .option('--topp <topp>', 'Top-P value')
    .option('--topk <topk>', 'Top-K value')
    .option('--maxtokens <maxtokens>', 'Maximum tokens to generate')
    .option(
      '--custom-header <header>',
      'Custom request headers in Key=Value format',
      collectHeaders,
      [],
    )
    .action(handleAuthAdd);

  auth
    .command('list')
    .description('List configured AI providers with masked secrets')
    .action(handleAuthList);

  auth
    .command('default <backend>')
    .description('Set the default AI provider backend')
    .action(handleAuthDefault);

  auth
    .command('remove <backend>')
    .description('Remove configuration for an AI provider backend')
    .action(handleAuthRemove);

  auth
    .command('update <backend>')
    .description('Update configuration details for an AI provider backend')
    .option('-m, --model <model>', 'AI model to use')
    .option('-p, --password <password>', 'API Key or password for the provider')
    .option('-u, --baseurl <baseurl>', 'Custom API Base URL')
    .option('-t, --temperature <temperature>', 'Sampling temperature')
    .option('--topp <topp>', 'Top-P value')
    .option('--topk <topk>', 'Top-K value')
    .option('--maxtokens <maxtokens>', 'Maximum tokens to generate')
    .option(
      '--custom-header <header>',
      'Custom request headers in Key=Value format',
      collectHeaders,
      [],
    )
    .action(handleAuthUpdate);
};

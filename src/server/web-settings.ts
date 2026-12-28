import { z } from 'zod';
import { BACKENDS } from '../ai/backends';
import { acceptsSampling, DEFAULT_MODELS } from '../ai/models';
import { registry } from '../analyzers';
import { addCustomAnalyzer, customNameProblem, getCustomAnalyzers, removeCustomAnalyzer } from '../analyzers/custom-store';
import { createCacheProvider } from '../cache';
import { cachedExplanation } from '../cache/explanation';
import { DISCORD_WEBHOOK, disableNotifications, saveDiscord, saveEmail } from '../config/notifications';
import type { AIProviderConfig } from '../config/schema';
import { getActiveFilters, getAIConfig, getCacheConfig, getMultiAgentConfig, setActiveFilters, setAIConfig, setMultiAgentConfig } from '../config/store';
import { clearConfig, getConfig as getNotifications, setConfig } from '../utils/config';
import { RequestError } from './web-request';

/** Settings shown by the web app. Secrets are only reported as saved or not saved. */
export type WebSettings = ReturnType<typeof readSettings>;
/** Saved AI explanations. */
export type WebCache = Awaited<ReturnType<typeof readCache>>;

const isNamed = (name: string) => (provider: { name: string }) => provider.name.toLowerCase() === name.toLowerCase();

/** Describes a provider without its API key or header values. */
function presentProvider({ name, model, password, baseUrl, temperature, topP, topK, maxTokens, customHeaders }: AIProviderConfig) {
  return { name, model, baseUrl, temperature, topP, topK, maxTokens,
    hasKey: Boolean(password), headers: Object.keys(customHeaders ?? {}), sampling: acceptsSampling(model) };
}

/** Describes the alert settings. The Discord webhook address is a secret. */
function presentNotifications() {
  const saved = getNotifications();
  return {
    service: saved.notification_service ?? 'none', hasWebhook: Boolean(saved.discord_webhook),
    host: saved.email_host, port: saved.email_port, user: saved.email_user, to: saved.email_to,
    hasEmailPassword: Boolean(process.env.KDM_SMTP_PASSWORD), cooldown: saved.alert_cooldown ?? 300,
  };
}

/**
 * Reads all settings.
 * @returns Settings without secrets.
 */
export function readSettings() {
  const { providers, defaultProvider } = getAIConfig();
  const active = getActiveFilters();
  return {
    backends: Object.entries(BACKENDS).map(([name, label]) => ({ name, label, model: DEFAULT_MODELS[name] ?? '' })),
    providers: providers.map(presentProvider), defaultProvider,
    multiAgent: getMultiAgentConfig(),
    checks: registry.list().map(({ name }) => ({ name, custom: !registry.isBuiltIn(name) })),
    activeChecks: active.length ? active : registry.defaults(),
    customChecks: getCustomAnalyzers(),
    notifications: presentNotifications(),
  };
}

/** Wraps a change, so that each one validates its input and answers with the settings that are now saved. */
const change = <T>(schema: z.ZodType<T>, apply: (value: T) => void) => (input: unknown): WebSettings => {
  apply(schema.parse(input));
  return readSettings();
};

const text = (max: number) => z.string().trim().max(max);
const wholeNumber = z.int().positive().nullable();
const providerSchema = z.object({
  name: z.enum(Object.keys(BACKENDS)), model: text(200), baseUrl: text(2000),
  /** Left out or empty to keep the saved key. */
  key: text(20000).optional(),
  temperature: z.number().min(0).max(2).nullable(), topP: z.number().gt(0).max(1).nullable(), topK: wholeNumber, maxTokens: wholeNumber,
  /** Left out to keep the saved headers. */
  headers: z.record(z.string().regex(/^[\w!#$%&'*+.^`|~-]+$/, 'Invalid header name'), z.string().max(8000).regex(/^[^\r\n]*$/)).optional(),
}).strict();

/** Adds or updates an AI provider. Saved secrets stay unless they are replaced. */
export const saveProvider = change(providerSchema, ({ name, model, baseUrl, key, headers, temperature, topP, topK, maxTokens }) => {
  const ai = getAIConfig();
  const saved = ai.providers.find(isNamed(name));
  const provider: AIProviderConfig = {
    name: saved?.name ?? name,
    model: model || saved?.model || DEFAULT_MODELS[name] || 'default',
    password: key || saved?.password,
    baseUrl: baseUrl || undefined,
    customHeaders: headers ?? saved?.customHeaders,
    temperature: temperature ?? undefined, topP: topP ?? undefined, topK: topK ?? undefined, maxTokens: maxTokens ?? undefined,
  };
  setAIConfig({
    defaultProvider: ai.defaultProvider || provider.name,
    providers: saved ? ai.providers.map(item => item === saved ? provider : item) : [...ai.providers, provider],
  });
});

const nameSchema = z.object({ name: text(200).min(1) }).strict();

/** Finds a configured provider, or refuses the request. */
function configured(name: string): AIProviderConfig {
  const provider = getAIConfig().providers.find(isNamed(name));
  if (!provider) throw new RequestError(404, `Provider "${name}" is not configured.`);
  return provider;
}

/** Chooses the provider that explains findings by default. */
export const setDefaultProvider = change(nameSchema, ({ name }) => setAIConfig({ ...getAIConfig(), defaultProvider: configured(name).name }));

/** Removes a provider and its key. Another configured provider becomes the default if needed. */
export const removeProvider = change(nameSchema, ({ name }) => {
  const provider = configured(name);
  const ai = getAIConfig();
  const providers = ai.providers.filter(item => !isNamed(name)(item));
  const wasDefault = ai.defaultProvider !== undefined && isNamed(ai.defaultProvider)(provider);
  setAIConfig({ providers, defaultProvider: wasDefault ? providers[0]?.name : ai.defaultProvider });
});

/** Turns the multi-agent council on or off for scans that do not choose. */
export const setCouncil = change(z.object({ enabled: z.boolean() }).strict(), ({ enabled }) => setMultiAgentConfig(enabled));

/** Chooses the checks of a normal scan. An empty list would silently turn the defaults back on. */
export const setChecks = change(
  z.object({ names: z.array(z.string().refine(name => registry.has(name), 'Unknown check')).min(1, 'Keep at least one check active.').max(500) }).strict(),
  ({ names }) => setActiveFilters([...new Set(names)]),
);

const isWebUrl = (value: string) => /^https?:$/.test(URL.parse(value)?.protocol ?? '');
const customSchema = z.object({
  name: text(100).regex(/^\w[\w .-]*$/, 'Use letters, digits, spaces, dots and dashes.'),
  command: text(4000).min(1).optional(), url: text(2000).refine(isWebUrl, 'Enter an HTTP or HTTPS address.').optional(),
}).strict().refine(({ command, url }) => Boolean(command) !== Boolean(url), 'Enter either a command or an address.');

/** Adds a check that runs a command on this machine or calls an address. */
export const addCustomCheck = change(customSchema, config => {
  const problem = customNameProblem(config.name);
  if (problem) throw new RequestError(409, problem);
  addCustomAnalyzer(config);
});

/** Removes a custom check. */
export const removeCustomCheck = change(nameSchema, ({ name }) => {
  if (!removeCustomAnalyzer(name)) throw new RequestError(404, `Custom analyzer '${name}' not found`);
});

const cooldown = z.int().min(0).max(31536000);
const notificationSchema = z.discriminatedUnion('service', [
  z.object({ service: z.literal('none'), cooldown }).strict(),
  z.object({ service: z.literal('discord'), cooldown, webhook: text(500).optional() }).strict(),
  z.object({ service: z.literal('email'), cooldown, host: text(253).min(1), port: z.int().min(1).max(65535), user: z.email(), to: z.email() }).strict(),
]);

/** Chooses where alerts go. Changing the service forgets the credentials of the previous one. */
export const saveNotifications = change(notificationSchema, settings => {
  if (settings.service === 'none') disableNotifications();
  if (settings.service === 'email') saveEmail(settings);
  if (settings.service === 'discord') {
    const webhook = settings.webhook || getNotifications().discord_webhook || '';
    if (!DISCORD_WEBHOOK.test(webhook)) throw new RequestError(400, 'Enter a Discord webhook address, including its ID and token.');
    saveDiscord(webhook);
  }
  setConfig('alert_cooldown', settings.cooldown);
});

/** Forgets every setting, including API keys. */
export const clearSettings = change(z.object({}).strict(), () => {
  getCustomAnalyzers().forEach(({ name }) => removeCustomAnalyzer(name));
  clearConfig();
});

const openCache = () => createCacheProvider(getCacheConfig());
const keySchema = z.object({ key: z.string().regex(/^[\w-][\w.-]{0,254}$/) }).strict();

/**
 * Lists the saved AI explanations, newest first.
 * @returns Key, date and size of each entry.
 */
export async function readCache() {
  const entries = await openCache().list();
  return { entries: entries.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')) };
}

/**
 * Reads one saved explanation.
 * @param query Request query with the key.
 * @returns The text.
 */
export async function readCacheEntry(query: URLSearchParams) {
  const saved = await openCache().load(keySchema.parse(Object.fromEntries(query)).key);
  if (saved === null) throw new RequestError(404, 'This explanation is no longer saved.');
  return { text: cachedExplanation(saved) ?? saved };
}

/** Removes one saved explanation. */
export async function removeCacheEntry(input: unknown): Promise<WebCache> {
  await openCache().remove(keySchema.parse(input).key);
  return readCache();
}

/** Removes all saved explanations. */
export async function purgeCache(): Promise<WebCache> {
  await openCache().purge();
  return readCache();
}
